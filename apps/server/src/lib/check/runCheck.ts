/**
 * 一次核查：读懂这段话 → 搜索并打开网页 → 对着正文判断 → 程序核对引文 → 证据不够时换个找法再来一轮。
 * 需要补充时不进入检索。执行故障交给任务层分类，只有证据不足才显示“查不清”。
 */
import type { InvestigationSnapshot } from "../../../../shared/investigation/schema.js";
import { withExecutionBudget, type ExecutionBudget } from "../executionBudget.js";
import type { RunRecorder } from "../runRecorder.js";
import { gather } from "./gather.js";
import { promptOf, type ReadInput } from "./readInput.js";
import { calculate, calculateClause } from "./calculate.js";
import { MAX_CHARS, relevantPassage } from "./passage.js";
import { combineRounds, fromPoints, verdictWithoutSearch, verifyDraft } from "./verify.js";
import { toSnapshot, type CheckState } from "./snapshot.js";
import type { Page, Verdict } from "./types.js";
import { publicPlan } from "../search/publicSearch.js";
import { agedBasis } from "./review.js";
import { understand } from "./understand.js";
import { weigh } from "./weigh.js";

/** 剩下的时间不够再搜、再判一轮时，就用第一轮的结果。 */
const SECOND_ROUND_NEEDS_MS = 60_000;

type CheckInput = ExecutionBudget & ReadInput & {
  env: Record<string, string>;
  recorder?: RunRecorder;
  onSnapshot?: (snapshot: InvestigationSnapshot) => void;
};

const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });

type CheckResult = { outcome: "clarify"; question: string } | { outcome: "completed"; snapshot: InvestigationSnapshot };

export async function runCheck(input: CheckInput): Promise<CheckResult> {
  const { message, linkedPages, recorder } = input;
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
  const finish = (verdict: Verdict): CheckResult => {
    const aged = agedBasis(verdict.points, today());
    const basis = aged === undefined ? "" : `依据的网页${aged ? `是 ${aged.slice(0, 4)} 年的` : "没写日期"}，没查到之后有改动。`;
    return { outcome: "completed", snapshot: publish({ phase: "complete", verdict, notice: `${state.notice ?? ""}${basis}` }) };
  };
  const keep = (page: Page) => {
    if (linkedPages.some(p => p.url === page.url) || state.pages.some(p => p.url === page.url)) return;
    page.materialId = recorder?.recordMaterial({ url: page.url, kind: "page-excerpt", content: page.text, metadata: { title: page.title, retrievedAt: page.retrievedAt, foundBy: page.foundBy } });
    publish({ pages: [...state.pages, page] });
  };

  /** 模型每一步的原始回答留底，出错时能查是哪一步错的；不发给浏览器。 */
  const note = (step: string, output: unknown) => { recorder?.recordMaterial({ kind: "model-output", content: JSON.stringify(output), metadata: { step } }); };

  for (const page of linkedPages) page.materialId ??= recorder?.recordMaterial({ url: page.url, kind: "page-excerpt", content: page.text, metadata: { title: page.title } });
  publish({});
  if (input.missingArticle) return { outcome: "clarify", question: "没有读到这篇文章。可以贴出要核对的原文吗？" };
  const calculations = !linkedPages.length && !input.notice ? calculate(message) : null;
  if (calculations) {
    state.points = calculations.map(v => v.point);
    return finish(fromPoints(calculations));
  }
  const date = today();
  const parsed = await understand(promptOf(message, linkedPages), date, ctx);
  input.signal?.throwIfAborted();
  note("understand", parsed);
  if (parsed.kind === "clarify") return { outcome: "clarify", question: parsed.question };
  const { points, notice = "" } = parsed;
  publish({ phase: "decomposed", points, notice: `${input.notice ?? ""}${notice}` });
  if (parsed.kind === "local") return finish(verdictWithoutSearch(points));
  const { queries, plan } = parsed;
  const local = new Map(points.flatMap(p => {
    if (p.kind !== "fact" && p.kind !== "question") return [];
    const row = calculateClause(message, p.quote);
    return row ? [[p.id, { ...row, point: { ...row.point, id: p.id, main: p.main } }] as const] : [];
  }));
  const toSearch = points.filter(p => !local.has(p.id));
  if (!toSearch.length) return finish(fromPoints(points.map(p => local.get(p.id)!)));
  const focus = toSearch.map((p) => p.claim);
  for (const page of linkedPages) page.passage = relevantPassage(page.text, focus);
  const prompt = promptOf(message, linkedPages);
  const isComparison = points.length > 1 || plan.entities.length > 1;
  publish({ phase: "investigating", activity: "search", timeSensitive: plan.timeSensitive });
  await gather(queries, focus, linkedPages, { ...ctx, plan }, keep);
  // 多条件的回答需要一开始就能看到各维度，避免先漏掉证据再多走一轮模型和网络。
  const expand = (page: Page, terms: string[]) => {
    const extra = relevantPassage(page.text, terms, page.passage);
    if (extra) page.passage += "\n…\n" + extra;
    return !!extra;
  };
  if (isComparison) for (const page of state.pages) expand(page, [...focus, ...queries, plan.zh, plan.en]);
  const judge = async (budget: typeof ctx, lostQuotes: string[] = [], missing: string[] = []) => {
    budget.signal?.throwIfAborted();
    publish({ phase: "judging", activity: state.activity === "supplement" ? "recheck" : undefined });
    const pages = plan.timeSensitive ? [...state.pages].sort((a, b) => b.date.localeCompare(a.date)) : state.pages;
    const draft = await weigh(prompt, toSearch, pages, date, lostQuotes, { ...budget, timeSensitive: plan.timeSensitive, gaps: missing });
    budget.signal?.throwIfAborted();
    note("weigh", draft);
    publish({ activity: "review" });
    const result = await verifyDraft(toSearch, pages, draft, { ...budget, today: date, timeSensitive: plan.timeSensitive, allowShortening: plan.field !== "health", record: note });
    if (!local.size) return result;
    const byId = new Map(result.points.map(row => [row.point.id, row]));
    const combined = points.map(p => local.get(p.id) ?? byId.get(p.id)!);
    return { ...fromPoints(combined), nextQueries: result.nextQueries, topics: result.topics,
      lostQuotes: result.lostQuotes, quotesFailed: result.quotesFailed };
  };
  let verdict = await judge(ctx);
  if (timeLeft() <= SECOND_ROUND_NEEDS_MS) return finish(verdict);
  // 重抄、补搜、补判共用一分钟，给最终快照留出余量。
  const retry = { ...ctx, deadlineMs: Math.min(Date.now() + SECOND_ROUND_NEEDS_MS, (ctx.deadlineMs ?? Infinity) - 5_000) };
  const canRetry = () => retry.deadlineMs - Date.now() > 15_000;
  const budget = { ...retry, timeoutMs: SECOND_ROUND_NEEDS_MS, label: "补充核查" };
  const gaps = verdict.points.filter(v => v.point.main && (v.label === "unresolved" || v.label === "disputed"));
  if (gaps.length && canRetry()) {
    const before = state.pages.length;
    const rejudge = () => withExecutionBudget(signal => judge({ ...retry, signal }, verdict.lostQuotes,
      gaps.map(v => v.point.id + " " + v.missing)), budget);
    publish({ phase: "investigating", activity: "supplement" });
    const followUp = publicPlan({ field: plan.field, timeSensitive: plan.timeSensitive, entities: [...(verdict.topics ?? []), ...plan.entities], subject: plan.subject, topic: plan.topic },
      verdict.nextQueries.length ? verdict.nextQueries : queries);
    // 只回读已有页面里暂未展示的片段，原摘录和引文仍在。检索失败不影响这次回读。
    const terms = [...gaps.flatMap(v => [v.point.claim, v.missing]), ...verdict.nextQueries, ...queries, plan.zh, plan.en];
    let reread = false;
    for (const page of state.pages) {
      if (page.passage.length <= MAX_CHARS && expand(page, terms)) reread = true;
    }
    if (followUp) {
      try {
        await withExecutionBudget((signal) => gather(verdict.nextQueries.length ? verdict.nextQueries : queries, focus, [...linkedPages, ...state.pages], { ...retry, signal, plan: followUp }, page => {
          if (!signal.aborted) keep(page);
        }), { ...budget, timeoutMs: 9_000 });
      } catch (error) {
        input.signal?.throwIfAborted();
        console.warn("[check] 补搜未完成，保留上轮资料", error);
      }
    }
    if ((state.pages.length > before || reread || verdict.quotesFailed) && canRetry()) {
      try { verdict = combineRounds(verdict, await rejudge()); }
      catch (error) {
        input.signal?.throwIfAborted();
        console.warn("[check] 补判未完成，用第一轮结果", error);
      }
    }
  }
  return finish(verdict);
}
