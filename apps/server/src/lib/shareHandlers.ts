/**
 * 不登录也能分享一次核查。
 *
 *   1. 内容只取服务端为这次核查发布的最终结果，不收浏览器发来的任何正文：没人能借分享发布自己写的文字。
 *   2. 只有发起核查的浏览器能建、能撤。
 *   3. 链接令牌随机、猜不出，库里只存哈希；30 天后失效，撤销后不再显示正文。
 *
 * 分享页和结果页是同一个前端页面；这里只给数据，另外往网页头里写标题和摘要，发到微信里才有预览。
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Request, Response } from "express";
import { isLabelKey, labelText } from "../../../shared/domain/labels.js";
import type { InvestigationSnapshotV1 } from "../../../shared/investigation/schema.js";
import { doNotFollow } from "../../../shared/investigation/harm.js";
import { guestFromRequest } from "./guestIdentity.js";
import { reserveQuota } from "./quotaLedger.js";
import type { PublishedRunResult, RunRecord } from "./runStore.js";
import { openDatabase } from "./sqliteStore.js";

const TOKEN_BYTES = 24;
const SHARE_TTL_MS = 30 * 86_400_000;

type ShareRow = { shareId: string; runId: string | null; resultId: string | null; createdAt: number; revokedAt: number | null };
type Lookup = { state: "ok"; snapshot: InvestigationSnapshotV1 } | { state: "revoked" | "missing" };

const MESSAGES = { revoked: "发出这条链接的人把它撤回了", missing: "这条链接打不开，可能已经过期（分享链接保留 30 天）" } as const;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

function database() {
  const db = openDatabase();
  if (!db) throw new Error("Share storage unavailable");
  return db;
}

function findShare(token: string): ShareRow | undefined {
  return database().prepare("SELECT shareId, runId, resultId, createdAt, revokedAt FROM shares WHERE shareId = ?").get(hash(token)) as ShareRow | undefined;
}

/** 内部的材料编号不给外人。 */
function publicSnapshot(snapshot: InvestigationSnapshotV1): InvestigationSnapshotV1 {
  return JSON.parse(JSON.stringify(snapshot, (key, value: unknown) => (key === "materialId" || key === "quoteRange" ? undefined : value)));
}

function lookUp(token: string): Lookup {
  const row = findShare(token);
  if (!row?.resultId || Date.now() - row.createdAt > SHARE_TTL_MS) return { state: "missing" };
  if (row.revokedAt) return { state: "revoked" };
  const result = database().prepare("SELECT snapshot FROM run_results WHERE resultId = ?").get(row.resultId) as { snapshot: string } | undefined;
  return result ? { state: "ok", snapshot: publicSnapshot(JSON.parse(result.snapshot)) } : { state: "missing" };
}

/** 线上在 server 的旁边（deploy.sh 放的 web/），本机是 vite build 出来的 dist/。 */
function webPage(): string {
  for (const path of ["../web/index.html", "../dist/index.html"]) {
    try { return readFileSync(resolve(process.cwd(), path), "utf8"); } catch { /* 换下一处 */ }
  }
  throw new Error("Web page is not built");
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export function createShareHandlers(deps: {
  ownedRun: (req: Request, res: Response) => RunRecord | null;
  getResult: (runId: string) => PublishedRunResult | null;
}) {
  return {
    /** 请求体一律不读。 */
    create(req: Request, res: Response) {
      const run = deps.ownedRun(req, res);
      if (!run) return;
      const published = deps.getResult(run.runId);
      if (run.status !== "completed" || published?.kind !== "final" || !published.snapshot.conclusion) {
        return res.status(409).json({ message: "还没有查完，查完才能分享" });
      }
      const reservation = reserveQuota(guestFromRequest(req)!, "share");
      if (!reservation) return res.status(429).json({ message: "今天建的分享链接太多了，明天再试" });
      const token = randomBytes(TOKEN_BYTES).toString("base64url");
      try {
        database().prepare("INSERT INTO shares (shareId, caseId, runId, resultId, projection, createdAt, revokedAt) VALUES (?, ?, ?, ?, '{}', ?, NULL)")
          .run(hash(token), run.caseId, run.runId, published.resultId, Date.now());
      } catch (error) {
        reservation.release();
        throw error;
      }
      reservation.commit();
      res.status(201).json({ shareId: token, url: `/s/${token}` });
    },

    /** 只标记，不删行；幂等。 */
    revoke(req: Request, res: Response) {
      const run = deps.ownedRun(req, res);
      if (!run) return;
      const row = findShare(String(req.params.shareId ?? ""));
      if (!row || row.runId !== run.runId) return res.status(404).json({ message: "没有这个分享" });
      database().prepare("UPDATE shares SET revokedAt = COALESCE(revokedAt, ?) WHERE shareId = ?").run(Date.now(), row.shareId);
      res.json({ revoked: true });
    },

    read(req: Request, res: Response) {
      const found = lookUp(String(req.params.shareId ?? ""));
      res.setHeader("Cache-Control", "no-store");
      if (found.state === "ok") return res.json({ snapshot: found.snapshot });
      res.status(found.state === "revoked" ? 410 : 404).json({ message: MESSAGES[found.state] });
    },

    page(req: Request, res: Response) {
      const found = lookUp(String(req.params.shareId ?? ""));
      const conclusion = found.state === "ok" ? found.snapshot.conclusion : undefined;
      const claim = found.state === "ok" ? found.snapshot.originalClaim.replace(/\s+/g, " ").slice(0, 40) : "";
      const stop = found.state === "ok" ? doNotFollow(found.snapshot) : null;
      const title = conclusion && isLabelKey(conclusion.label) ? `${stop?.headline ?? labelText(conclusion.label)}：${claim}` : "红鲱鱼与枪";
      const description = conclusion ? `${stop ? `${stop.why}。` : ""}${conclusion.reason ?? conclusion.directAnswer}` : found.state === "ok" ? "" : MESSAGES[found.state];
      const head = [
        `<title>${escapeHtml(title)}</title>`,
        `<meta name="description" content="${escapeHtml(description)}">`,
        `<meta property="og:type" content="article"><meta property="og:title" content="${escapeHtml(title)}">`,
        `<meta property="og:description" content="${escapeHtml(description)}"><meta property="og:image" content="/logo.png">`,
        `<meta name="robots" content="noindex">`,
      ].join("\n    ");
      res.setHeader("Cache-Control", "no-cache");
      res.status(found.state === "ok" ? 200 : found.state === "revoked" ? 410 : 404).type("html").send(webPage().replace(/<title>[\s\S]*?<\/title>/, () => head));
    },
  };
}
