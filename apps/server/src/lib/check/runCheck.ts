/**
 * 一次核查：读懂这段话 → 搜索并打开网页 → 对着正文判断 → 程序核对引文 → 证据不够时换个找法再来一轮。
 * 每走一步发一份快照。只有搜索整体不可用、模型整体不可用才算没查成；这两种情况抛错，不冒充“查不清”。
 */
import type { InvestigationSnapshotV1 } from "../../../../shared/investigation/schema.js";
import type { ExecutionBudget } from "../executionBudget.js";
import type { RunRecorder } from "../runRecorder.js";
import { gather } from "./gather.js";
import { verdictWithoutSearch, verifyDraft } from "./verify.js";
import { toSnapshot, type CheckState } from "./snapshot.js";
import type { Page, Verdict } from "./types.js";
import { understand, wholeMessageAsPoint } from "./understand.js";
import { weigh } from "./weigh.js";

/** 剩下的时间不够再搜、再判一轮时，就用第一轮的结果。 */
const SECOND_ROUND_NEEDS_MS = 60_000;

type CheckInput = ExecutionBudget & {
  /** 页面上显示的原话。 */
  message: string;
  /** 给模型看的内容；带链接时比原话多出链接里的正文。 */
  material?: string;
  /** 原话里的链接打开后的正文：是被核查的东西，不能拿来证明它自己。 */
  intake?: Page[];
  /** 有一部分没读出来时，页面上要写明的那句话。 */
  notice?: string;
  env: Record<string, string>;
  recorder?: RunRecorder;
  onSnapshot?: (snapshot: InvestigationSnapshotV1) => void;
};

const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });

export async function runCheck(input: CheckInput): Promise<InvestigationSnapshotV1> {
  const { message, recorder } = input;
  const material = input.material ?? message;
  const ctx = { env: input.env, signal: input.signal, deadlineMs: input.deadlineMs };
  const state: CheckState = { message, phase: "received", points: [], pages: [], intake: input.intake, notice: input.notice };
  const publish = (change: Partial<CheckState>) => {
    input.signal?.throwIfAborted();
    Object.assign(state, change);
    const snapshot = toSnapshot(state);
    input.onSnapshot?.(snapshot);
    return snapshot;
  };
  const timeLeft = () => (input.deadlineMs ?? Infinity) - Date.now();
  const finish = (verdict: Verdict) => publish({ phase: "complete", verdict });
  const keep = (page: Page) => {
    page.materialId = recorder?.recordMaterial({ url: page.url, kind: "page-excerpt", content: page.text, metadata: { title: page.title, retrievedAt: page.retrievedAt } });
    publish({ pages: [...state.pages, page] });
  };

  /** 模型每一步的原始回答留底，出错时能查是哪一步错的；不发给浏览器。 */
  const note = (step: string, output: unknown) => { recorder?.recordMaterial({ kind: "model-output", content: JSON.stringify(output), metadata: { step } }); };

  const own = input.intake ?? [];
  for (const page of own) page.materialId ??= recorder?.recordMaterial({ url: page.url, kind: "page-excerpt", content: page.text, metadata: { title: page.title } });
  publish({});
  const { points, queries } = await understand(material, today(), ctx).catch((error) => {
    input.signal?.throwIfAborted();
    console.warn("[check] 读懂这一步失败，整段当成一点继续", error);
    return wholeMessageAsPoint(message);
  });
  note("understand", { points, queries });
  publish({ phase: "decomposed", points });
  if (!queries.length) return finish(verdictWithoutSearch(points));

  const focus = points.map((p) => p.claim);
  publish({ phase: "investigating" });
  await gather(queries, focus, own, ctx, keep);
  publish({ phase: "judging" });
  const judge = async () => {
    const draft = await weigh(material, points, state.pages, today(), ctx);
    note("weigh", draft);
    return verifyDraft(points, state.pages, draft);
  };
  let verdict = await judge();
  // 判断下了、原句却对不上网页：多半是抄错，让它重抄一次。
  if (verdict.quotesFailed && timeLeft() > SECOND_ROUND_NEEDS_MS) verdict = await judge().catch(() => verdict);

  const undecided = verdict.label === "unresolved" || verdict.label === "disputed" || verdict.points.some((p) => p.point.main && p.label === "unresolved");
  if (undecided && verdict.nextQueries.length && timeLeft() > SECOND_ROUND_NEEDS_MS) {
    const before = state.pages.length;
    publish({ phase: "investigating" });
    // 第二轮是加分项：搜不到、判不出，都退回第一轮的结果。
    try {
      await gather(verdict.nextQueries, focus, [...own, ...state.pages], ctx, keep);
      if (state.pages.length > before) verdict = await judge();
    } catch (error) {
      input.signal?.throwIfAborted();
      console.warn("[check] 第二轮没有完成，用第一轮的结果", error);
    }
  }
  return finish(verdict);
}
