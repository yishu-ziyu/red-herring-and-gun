/** HTTP 层：认人、校验请求、把运行事件发成 SSE。产品规则在 lib/。 */
import type { NextFunction, Request, Response } from "express";
import { reserveFreeCheck } from "./lib/checkQuota.js";
import { commitReusedResult, findReusableResult } from "./lib/reuse.js";
import { ensureGuest, guestFromRequest } from "./lib/guestIdentity.js";
import { runInvestigation, type InvestigationRunDeps } from "./lib/run/investigation.js";
import { createRunService, hashRunInput } from "./lib/runService.js";
import { openRunStore, type RunRecord } from "./lib/runStore.js";
import { createShareHandlers } from "./lib/shareHandlers.js";
import { toPublicStreamEvent } from "./http/publicStream.js";
import { createSseWriter } from "./http/sseChannel.js";
import { MAX_IMAGES, MAX_MESSAGE_CHARS } from "../../shared/limits.js";
import { isOver, type RunView } from "../../shared/run.js";

const TOTAL_TIMEOUT_MS_DEFAULT = 240_000;
const EVENT_PAGE = 128;

function sendJson(res: Response, status: number, body: unknown) {
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(body);
}

function imagesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((url): url is string => typeof url === "string" && /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]{64,}$/.test(url))
    .slice(0, MAX_IMAGES);
}

export function createHandlers(env: Record<string, string>) {
  const runStore = openRunStore();
  if (!runStore) throw new Error("Investigation storage unavailable; refusing non-durable startup");
  const runs = createRunService(runStore);
  const releaseRuntime = runStore.claimRuntime();
  try { runs.markInterruptedOnBoot(); }
  catch (error) { releaseRuntime(); throw error; }
  const deps: InvestigationRunDeps = { env, runs, totalTimeoutMs: Number(env.ORCHESTRATE_TOTAL_TIMEOUT_MS) || TOTAL_TIMEOUT_MS_DEFAULT };

  /** 只有发起核查的浏览器能看它。 */
  function ownedRun(req: Request, res: Response): RunRecord | null {
    const run = runs.get(String(req.params.runId ?? ""));
    if (!run) { sendJson(res, 404, { message: "没有这次核查" }); return null; }
    if (!run.ownerHash || run.ownerHash !== guestFromRequest(req)?.ownerHash) {
      sendJson(res, 403, { message: "这次核查只能在发起它的浏览器里打开。想给别人看，请用分享链接。" });
      return null;
    }
    return run;
  }

  // Express 4 does not forward rejected async handlers automatically.
  const guarded = (handler: (req: Request, res: Response) => Promise<unknown> | unknown) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try { await handler(req, res); }
      catch (error) {
        console.error("[investigations] request failed", error);
        if (res.headersSent) next(error);
        else sendJson(res, 503, { message: "服务这会儿不可用，请稍后再试" });
      }
    };

  const health = guarded((_req, res) => {
    // Query the same run-store connection used by requests; startup success is not a live probe.
    runStore.get("__health_probe__");
    sendJson(res, 200, { status: "ok" });
  });

  const get = guarded((req, res) => {
    const run = ownedRun(req, res);
    if (!run) return;
    // 刚建好、还没有第一份快照时，先把原话显示出来。
    const snapshot = run.snapshot ?? { schemaVersion: 1 as const, originalClaim: runs.getInput(run.runId)?.claim ?? "", phase: "received" as const, claims: [], sources: [] };
    sendJson(res, 200, { runId: run.runId, status: run.status, createdAt: run.createdAt, lastEventSeq: run.lastEventSeq, snapshot } satisfies RunView);
  });

  const list = guarded((req, res) => {
    const ownerHash = guestFromRequest(req)?.ownerHash;
    sendJson(res, 200, { investigations: ownerHash ? runs.listByOwner(ownerHash) : [] });
  });

  const cancel = guarded((req, res) => {
    const run = ownedRun(req, res);
    if (!run) return;
    const result = runs.cancel(run.runId);
    sendJson(res, 200, { status: result.kind === "not-found" ? run.status : result.run.status });
  });

  const remove = guarded((req, res) => {
    const run = ownedRun(req, res);
    if (!run) return;
    if (!isOver(run.status)) return sendJson(res, 409, { message: "还在查，先停止再删除" });
    if (!runs.deleteOwned(run.runId, run.ownerHash!)) return sendJson(res, 409, { message: "这条记录暂时删不掉" });
    sendJson(res, 200, { deleted: true });
  });

  const events = guarded(async (req, res) => {
    const run = ownedRun(req, res);
    if (!run) return;
    const after = Number(req.headers["last-event-id"] ?? req.query.afterEvent ?? 0);
    if (!Number.isSafeInteger(after) || after < 0 || after > run.lastEventSeq) return sendJson(res, 400, { message: "事件位置不对" });
    // Bound each SQLite read; live arrivals during replay stay in the journal, not another queue.
    let cursor = after;
    let replayThrough = run.lastEventSeq;
    let replaying = true;
    const writer = createSseWriter(res);
    const send = async (event: Record<string, unknown>) => {
      const visible = toPublicStreamEvent(event);
      return visible ? writer.send(visible) : true;
    };
    writer.onClose(runs.subscribe(run.runId, (event) => {
      const seq = Number(event.eventSeq);
      if (replaying) { replayThrough = Math.max(replayThrough, seq); return; }
      if (seq <= cursor) return;
      cursor = seq;
      void send(event);
      if (event.type === "run_state" && event.terminal === true) writer.finish();
    }));
    try {
      while (!writer.closed && cursor < replayThrough) {
        const page = runs.replayEvents(run.runId, cursor, EVENT_PAGE);
        if (!page.length) throw new Error("Durable event cursor has a gap");
        for (const event of page) {
          if (writer.closed || !await send(event)) break;
          cursor = event.eventSeq;
        }
      }
      // No await between the catch-up check and live mode: no event can fall between them.
      replaying = false;
      if (!writer.closed && isOver(runs.get(run.runId)?.status ?? run.status)) writer.finish();
    } catch (error) {
      writer.close();
      throw error;
    }
  });

  const create = guarded((req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    // 请求体里叫 claim（不能改名，页面和老请求都这么发）；进来以后一律叫 message，claim 只指其中一点。
    let message = typeof body.claim === "string" ? body.claim.trim() : "";
    let images = imagesOf(body.images);
    // 再查一次：用那次收到的原文和原图。页面上的原话可能是图里读出来的字，或者链接里文章的标题，拿它去查就变了。
    if (typeof body.again === "string") {
      const earlier = runs.get(body.again);
      const input = earlier?.ownerHash && earlier.ownerHash === guestFromRequest(req)?.ownerHash ? runs.getInput(earlier.runId) : null;
      if (!input) return sendJson(res, 404, { message: "找不到那一次贴的内容了，回首页重新贴一遍" });
      message = input.claim.trim();
      images = imagesOf(input.intake?.images?.map((image) => image.dataUrl));
    }
    if (!message && !images.length) return sendJson(res, 400, { message: "先贴一段话或一张图" });
    if (message.length > MAX_MESSAGE_CHARS) return sendJson(res, 400, { message: `太长了，一次最多 ${MAX_MESSAGE_CHARS} 字。挑最想查的那一段贴进来。` });
    const clientRequestId = typeof body.clientRequestId === "string" ? body.clientRequestId.trim() : "";
    if (!clientRequestId || clientRequestId.length > 120) return sendJson(res, 400, { message: "请求缺少编号，刷新页面再试" });
    const fresh = body.fresh === true || typeof body.again === "string";

    const ownerHash = ensureGuest(req, res).ownerHash;
    const inputHash = hashRunInput(message, { images, fresh });
    // 断线重试同一个请求：接回原来那次，不重复扣次数。
    const existing = runs.findExisting(ownerHash, clientRequestId);
    if (existing) {
      if (existing.inputHash !== inputHash) return sendJson(res, 409, { message: "同一个请求编号对应了不同的内容，刷新页面再试" });
      return sendJson(res, 202, { runId: existing.runId });
    }
    // 新请求会扇出到多家目录和多个网页。满载时先拒绝，不建任务、不占额度；断线重连仍能接回原任务。
    const configured = Number(env.MAX_CONCURRENT_CHECKS);
    const capacity = Number.isSafeInteger(configured) && configured > 0 ? configured : 16;
    if (runs.activeCount() >= capacity) {
      res.setHeader("Retry-After", "5");
      return sendJson(res, 503, { message: "正在核查的人较多，原话还在输入框里。请稍后再试，这次不扣次数。" });
    }
    const reservation = reserveFreeCheck(req, res);
    if (!reservation) return;
    const started = runs.start({
      ownerHash, clientRequestId, inputHash, kind: fresh ? "recheck" : "initial", reservation,
      input: { claim: message, intake: { images: images.map((dataUrl) => ({ dataUrl })) } },
    });
    if (started.kind === "conflict") return sendJson(res, 409, { message: "同一个请求编号对应了不同的内容，刷新页面再试" });
    const { runId } = started.run;
    if (started.kind === "created" && !(!fresh && !images.length && answerFromEarlier(runId, message))) {
      setImmediate(() => { void runInvestigation(deps, { runId, message, images }); });
    }
    sendJson(res, 202, { runId });
  });

  /** 同一段话 30 天内查过：直接给那次的结果，页面上写明是哪天查的。 */
  function answerFromEarlier(runId: string, message: string): boolean {
    try {
      const earlier = findReusableResult(runs, message);
      if (!earlier) return false;
      commitReusedResult(runs, { runId, message }, earlier);
      return true;
    } catch (error) {
      console.error(`[investigations] reusing an earlier result failed, checking afresh runId=${runId}`, error);
      return false;
    }
  }

  const shares = createShareHandlers({ ownedRun, getResult: runs.getResult });
  return {
    health, create, list, get, events, cancel, remove,
    createShare: guarded(shares.create), revokeShare: guarded(shares.revoke), readShare: guarded(shares.read), sharePage: guarded(shares.page),
  };
}
