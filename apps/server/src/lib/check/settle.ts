/** 第四步：程序核对。引文要在网页里逐字找得到，标签要有对应方向的引文撑着，否则退回查不清。 */
import type { LabelKey } from "../../../../shared/domain/labels.js";
import { verbatimQuote } from "../../../../shared/investigation/quote.js";
import { bigrams, splitSentences } from "./passage.js";
import type { Evidence, Page, Point, PointVerdict, Verdict } from "./types.js";
import type { Draft } from "./weigh.js";

const NOT_FACT: Record<Exclude<Point["kind"], "fact">, { label: LabelKey; reason: string }> = {
  opinion: { label: "opinion", reason: "这是评价，没有真假可查。" },
  forecast: { label: "uncheckable", reason: "还没发生的事，现在没人能证实。" },
  private: { label: "uncheckable", reason: "没有公开记录，网上查不到。" },
};

/** 模型偶尔抄错一两个字：换成网页里最像的那一句原文；不够像就不要。 */
function closestSentence(quote: string, page: Page): string {
  const want = bigrams(quote);
  if (want.size < 6) return "";
  let best = "";
  let score = 0;
  for (const sentence of splitSentences(page.passage)) {
    const have = bigrams(sentence);
    let shared = 0;
    for (const g of want) if (have.has(g)) shared += 1;
    const dice = (2 * shared) / (want.size + have.size);
    if (dice > score) { score = dice; best = sentence; }
  }
  return score >= 0.85 ? verbatimQuote(best, page.text) : "";
}

const backed = (label: LabelKey, evidence: Evidence[]): boolean => {
  const supports = evidence.some((e) => e.stance === "supports");
  const refutes = evidence.some((e) => e.stance === "refutes");
  switch (label) {
    case "true":
    case "mostly-true": return supports;
    case "false": return refutes;
    case "partly-true":
    case "exaggerated": return supports || refutes;
    case "disputed": return supports && refutes;
    default: return true;
  }
};

/** 整段的标签由各点推出。只有一点时就是那一点的标签。 */
function wholeFrom(points: PointVerdict[]): LabelKey {
  const main = points.filter((p) => p.point.main);
  const labels = new Set((main.length ? main : points).map((p) => p.label));
  if (labels.size === 1) return [...labels][0]!;
  const settled = [...labels].filter((l) => !["unresolved", "uncheckable", "opinion"].includes(l));
  if (!settled.length) return "unresolved";
  // 有一点对、另一点查不清：不能说整段都对。
  if (settled.every((l) => TRUEISH.has(l))) return labels.size > settled.length ? "unresolved" : "mostly-true";
  return settled.length === 1 ? settled[0]! : "partly-true";
}

const TRUEISH: ReadonlySet<LabelKey> = new Set(["true", "mostly-true"]);
const UNSETTLED_ANSWER = "找到的公开资料没有直接回答这件事，现在还不能说真假。";

export function settle(points: Point[], pages: Page[], draft: Draft): Verdict {
  const verdicts = points.map((point): PointVerdict => {
    if (point.kind === "opinion" || point.kind === "private") return { point, ...NOT_FACT[point.kind], evidence: [], missing: "" };
    const row = draft.points.find((p) => p.id === point.id);
    const evidence: Evidence[] = [];
    for (const item of row?.evidence ?? []) {
      const page = pages[Number(/\d+/.exec(item.source)?.[0] ?? 0) - 1];
      const quote = page && (verbatimQuote(item.quote, page.text, point.claim) || closestSentence(item.quote, page));
      if (page && quote && !evidence.some((e) => e.quote === quote)) evidence.push({ page, quote, stance: item.stance === "supports" || item.stance === "refutes" ? item.stance : "background" });
    }
    if (point.kind === "forecast" && row?.label !== "false") return { point, ...NOT_FACT.forecast, evidence, missing: "" };
    const label = row && backed(row.label, evidence) ? row.label : "unresolved";
    return { point, label, evidence, reason: row && label === row.label ? row.reason : "没有找到能直接证明或推翻它的原文。", missing: row?.missing ?? "", ...(label === "false" && row && row.harm !== "none" ? { harm: row.harm } : {}) };
  });

  const quotesFailed = verdicts.some((v) => v.point.main && v.label === "unresolved" && (draft.points.find((p) => p.id === v.point.id)?.label ?? "unresolved") !== "unresolved");
  const derived = wholeFrom(verdicts);
  // 模型看得到整段话的轻重，标签和各点对得上时听它的；有一点被程序退回时，以推出来的为准。
  const mains = verdicts.filter((v) => v.point.main && v.point.kind === "fact");
  const intact = mains.length > 0 && mains.every((v) => draft.points.find((p) => p.id === v.point.id)?.label === v.label);
  const allEvidence = mains.flatMap((v) => v.evidence);
  // 几件主要的事有真有假：真的那件最能让人放松警惕，不能笼统说成全假或全真。
  const mixed = mains.some((v) => TRUEISH.has(v.label)) && mains.some((v) => v.label === "false");
  const label = !mixed && intact && mains.length === verdicts.filter((v) => v.point.main).length && backed(draft.label, allEvidence) ? draft.label : derived;
  // 退回查不清时，模型写的那几句话也跟着作废。
  const kept = label !== "unresolved" || draft.label === "unresolved";
  const first = verdicts[0]!;
  const answer = kept ? draft.answer : UNSETTLED_ANSWER;
  return {
    label,
    answer: (answer || first.reason).trim(),
    twist: kept && !["true", "mostly-true", "unresolved"].includes(label) ? draft.twist.trim() : "",
    advice: kept ? draft.advice.trim() : "",
    points: verdicts, quotesFailed,
    nextQueries: draft.next_queries.map((q) => q.trim()).filter(Boolean).slice(0, 3),
  };
}

/** 全是评价或外人查不到的事：不搜索，直接说明。 */
export function settleWithoutSearch(points: Point[]): Verdict {
  const verdicts = points.map((point): PointVerdict => ({ point, ...NOT_FACT[point.kind === "fact" ? "private" : point.kind], evidence: [], missing: "" }));
  const opinion = verdicts.every((v) => v.label === "opinion");
  return {
    label: opinion ? "opinion" : "uncheckable",
    answer: opinion ? "这句话在表达看法，没有能查的事实，信不信由你自己判断。" : "这件事没有公开记录，网上查不出真假。",
    twist: "", nextQueries: [], quotesFailed: false, points: verdicts,
    advice: opinion ? "" : "想确认，直接问当事人或管这件事的部门。",
  };
}
