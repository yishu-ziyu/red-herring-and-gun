/**
 * 一次核查：读懂这段话 → 搜索并打开网页 → 对着正文判断 → 程序核对引文 → 证据不够时换个找法再来一轮。
 * 每走一步发一份快照。只有搜索整体不可用、模型整体不可用才算没查成；这两种情况抛错，不冒充“查不清”。
 */
import type { InvestigationSnapshot } from "../../../../shared/investigation/schema.js";
import { withExecutionBudget, type ExecutionBudget } from "../executionBudget.js";
import type { RunRecorder } from "../runRecorder.js";
import { gather } from "./gather.js";
import type { ReadInput } from "./readInput.js";
import { verdictWithoutSearch, verifyDraft } from "./verify.js";
import { toSnapshot, type CheckState } from "./snapshot.js";
import type { Page, Verdict } from "./types.js";
import { publicPlan } from "../search/publicSearch.js";
import { understand } from "./understand.js";
import { weigh } from "./weigh.js";

/** 剩下的时间不够再搜、再判一轮时，就用第一轮的结果。 */
const SECOND_ROUND_NEEDS_MS = 60_000;

/** 两轮按相同顺序核对同一组点。只有主要判断有进展且没有退步，才替换整份答案。 */
function preferVerdict(first: Verdict, next: Verdict): Verdict {
  const rank = (label: Verdict["label"]) => label === "unresolved" ? 0 : label === "disputed" ? 1 : 2;
  let improved = rank(next.label) > rank(first.label);
  if (rank(next.label) < rank(first.label)) return first;
  for (const [i, previous] of first.points.entries()) {
    if (!previous.point.main) continue;
    const current = next.points[i]!;
    if (rank(current.label) < rank(previous.label)) return first;
    // 预测通常无法证实，但补搜可能找到足以驳斥它的原始证据。
    const refuted = previous.point.kind === "forecast" && previous.label === "uncheckable" && current.label === "false";
    if (refuted || rank(current.label) > rank(previous.label)) improved = true;
    else if (previous.label !== current.label) return first;
  }
  return improved ? next : first;
}

type CheckInput = ExecutionBudget & ReadInput & {
  env: Record<string, string>;
  recorder?: RunRecorder;
  onSnapshot?: (snapshot: InvestigationSnapshot) => void;
};

const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });

type CheckResult = { outcome: "clarify" } | { outcome: "completed"; snapshot: InvestigationSnapshot };

export async function runCheck(input: CheckInput): Promise<CheckResult> {
  const { message, prompt, linkedPages, recorder } = input;
  const ctx = { env: input.env, signal: input.signal, deadlineMs: input.deadlineMs };
  const state: CheckState = { message, phase: "received", points: [], pages: [], linkedPages, notice: input.notice };
  const publish = (change: Partial<CheckState>) => {
    input.signal?.throwIfAborted();
    Object.assign(state, change);
    const snapshot = toSnapshot(state);
    input.onSnapshot?.(snapshot);
    return snapshot;
  };
  const timeLeft = () => (input.deadlineMs ?? Infinity) - Date.now();
  const finish = (verdict: Verdict): CheckResult => ({ outcome: "completed", snapshot: publish({ phase: "complete", verdict }) });
  const keep = (page: Page) => {
    page.materialId = recorder?.recordMaterial({ url: page.url, kind: "page-excerpt", content: page.text, metadata: { title: page.title, retrievedAt: page.retrievedAt, foundBy: page.foundBy } });
    publish({ pages: [...state.pages, page] });
  };

  /** 模型每一步的原始回答留底，出错时能查是哪一步错的；不发给浏览器。 */
  const note = (step: string, output: unknown) => { recorder?.recordMaterial({ kind: "model-output", content: JSON.stringify(output), metadata: { step } }); };

  for (const page of linkedPages) page.materialId ??= recorder?.recordMaterial({ url: page.url, kind: "page-excerpt", content: page.text, metadata: { title: page.title } });
  publish({});
  const parsed = await understand(prompt, today(), ctx);
  input.signal?.throwIfAborted();
  note("understand", parsed);
  if (parsed.kind === "clarify") return { outcome: "clarify" };
  const { points, notice = "" } = parsed;
  publish({ phase: "decomposed", points, notice: `${input.notice ?? ""}${notice}` });
  if (parsed.kind === "local") return finish(verdictWithoutSearch(points));
  const { queries, plan } = parsed;
  const focus = points.map((p) => p.claim);
  publish({ phase: "investigating" });
  await gather(queries, focus, linkedPages, { ...ctx, plan }, keep);
  publish({ phase: "judging" });
  const judge = async (budget: typeof ctx, lostQuotes: string[] = []) => {
    const draft = await weigh(prompt, points, state.pages, today(), lostQuotes, budget);
    note("weigh", draft);
    return verifyDraft(points, state.pages, draft);
  };
  let verdict = await judge(ctx);
  if (timeLeft() <= SECOND_ROUND_NEEDS_MS) return finish(verdict);
  // 重抄、补搜、补判共用一分钟，给最终快照留出余量。
  const retry = { ...ctx, deadlineMs: Math.min(Date.now() + SECOND_ROUND_NEEDS_MS, (ctx.deadlineMs ?? Infinity) - 5_000) };
  const canRetry = () => retry.deadlineMs - Date.now() > 15_000;
  const budget = { ...retry, timeoutMs: SECOND_ROUND_NEEDS_MS, label: "补充核查" };
  const rejudge = (lost?: string[]) => withExecutionBudget((signal) => judge({ ...retry, signal }, lost), budget);
  if (verdict.quotesFailed) {
    verdict = preferVerdict(verdict, await rejudge(verdict.lostQuotes).catch(() => verdict));
    input.signal?.throwIfAborted();
  }

  const undecided = verdict.label === "unresolved" || verdict.label === "disputed" || verdict.points.some((p) => p.point.main && p.label === "unresolved");
  if (undecided && verdict.nextQueries.length && canRetry()) {
    const before = state.pages.length;
    publish({ phase: "investigating" });
    // 第二轮是加分项：搜不到、判不出，都退回第一轮的结果。
    try {
      const followUp = publicPlan({ field: plan.field }, verdict.nextQueries);
      if (!followUp) return finish(verdict);
      await withExecutionBudget((signal) => gather(verdict.nextQueries, focus, [...linkedPages, ...state.pages], { ...retry, signal, plan: followUp }, (page) => {
        if (!signal.aborted) keep(page);
      }), budget);
      if (state.pages.length > before && canRetry()) verdict = preferVerdict(verdict, await rejudge());
    } catch (error) {
      input.signal?.throwIfAborted();
      console.warn("[check] 第二轮没有完成，用第一轮的结果", error);
    }
  }
  return finish(verdict);
}
