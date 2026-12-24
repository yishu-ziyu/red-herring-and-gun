/** 第四步：程序核对模型的草稿。引文要在网页里逐字找得到，标签要有对应方向的引文撑着，否则退回查不清。 */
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
  if (settled.every((l) => TRUEISH.has(l))) {
    // 有一点对、另一点查不清：不能说整段都对。事实没错、剩下的是看法：整段算看法。
    if (labels.has("unresolved") || labels.has("uncheckable")) return "unresolved";
    return labels.has("opinion") ? "opinion" : "mostly-true";
  }
  return settled.length === 1 ? settled[0]! : "partly-true";
}

const TRUEISH: ReadonlySet<LabelKey> = new Set(["true", "mostly-true"]);
const UNSETTLED_ANSWER = "找到的公开资料没有直接回答这件事，现在还不能说真假。";

type DraftPoint = Draft["points"][number];

/** 模型抄来的句子，只留下在网页里真找得到的。source 形如 S1，是 pages 的第几页。 */
function realQuotes(point: Point, drafted: DraftPoint | undefined, pages: Page[]): Evidence[] {
  const evidence: Evidence[] = [];
  for (const item of drafted?.evidence ?? []) {
    const page = pages[Number(/\d+/.exec(item.source)?.[0] ?? 0) - 1];
    if (!page) continue;
    const quote = verbatimQuote(item.quote, page.text, point.claim) || closestSentence(item.quote, page);
    if (!quote || evidence.some((e) => e.quote === quote)) continue;
    evidence.push({ page, quote, stance: item.stance === "supports" || item.stance === "refutes" ? item.stance : "background" });
  }
  return evidence;
}

/** 一点的判断：模型的标签有原句撑着才算数，否则退回查不清。 */
function judgePoint(point: Point, drafted: DraftPoint | undefined, pages: Page[]): PointVerdict {
  if (point.kind === "opinion" || point.kind === "private") return { point, ...NOT_FACT[point.kind], evidence: [], missing: "" };
  const evidence = realQuotes(point, drafted, pages);
  if (point.kind === "forecast" && drafted?.label !== "false") return { point, ...NOT_FACT.forecast, evidence, missing: "" };
  const missing = drafted?.missing ?? "";
  if (!drafted || !backed(drafted.label, evidence)) return { point, label: "unresolved", evidence, reason: "没有找到能直接证明或推翻它的原文。", missing };
  const harm = drafted.label === "false" && drafted.harm !== "none" ? { harm: drafted.harm } : {};
  return { point, label: drafted.label, evidence, reason: drafted.reason, missing, ...harm };
}

/**
 * 整段的判断。平时听模型的，它看得到整段话的轻重；三种情况改用各点推出来的：
 * 有一个主要的点不是模型原来那个判断（被退回，或本来就不是事实）；主要的点里有真有假；整段的标签没有原句撑着。
 */
function wholeLabel(verdicts: PointVerdict[], draftedLabel: (v: PointVerdict) => LabelKey | undefined, draft: Draft): LabelKey {
  const derived = wholeFrom(verdicts);
  const main = verdicts.filter((v) => v.point.main);
  const asDrafted = main.length > 0 && main.every((v) => v.point.kind === "fact" && draftedLabel(v) === v.label);
  const trueAndFalse = main.some((v) => TRUEISH.has(v.label)) && main.some((v) => v.label === "false");
  if (!asDrafted || trueAndFalse) return derived;
  return backed(draft.label, main.flatMap((v) => v.evidence)) ? draft.label : derived;
}

export function verifyDraft(points: Point[], pages: Page[], draft: Draft): Verdict {
  const drafted = new Map(draft.points.map((p) => [p.id, p] as const).reverse());
  const verdicts = points.map((point) => judgePoint(point, drafted.get(point.id), pages));
  const draftedLabel = (v: PointVerdict) => drafted.get(v.point.id)?.label;
  const label = wholeLabel(verdicts, draftedLabel, draft);
  const failed = verdicts.filter((v) => v.point.main && v.label === "unresolved" && (draftedLabel(v) ?? "unresolved") !== "unresolved");
  // 退回查不清时，模型写的那几句话也跟着作废。
  const keepWords = label !== "unresolved" || draft.label === "unresolved";
  const hasTwist = keepWords && !["true", "mostly-true", "unresolved"].includes(label);
  return {
    label,
    answer: ((keepWords ? draft.answer : UNSETTLED_ANSWER) || verdicts[0]!.reason).trim(),
    twist: hasTwist ? draft.twist.trim() : "",
    advice: keepWords ? draft.advice.trim() : "",
    points: verdicts,
    quotesFailed: failed.length > 0,
    lostQuotes: failed.flatMap((v) => (drafted.get(v.point.id)?.evidence ?? []).map((e) => e.quote).filter((quote) => quote && !v.evidence.some((e) => e.quote === quote))),
    nextQueries: draft.next_queries.map((q) => q.trim()).filter(Boolean).slice(0, 3),
  };
}

/** 全是评价或外人查不到的事：不搜索，直接说明。 */
export function verdictWithoutSearch(points: Point[]): Verdict {
  const verdicts = points.map((point): PointVerdict => ({ point, ...NOT_FACT[point.kind === "fact" ? "private" : point.kind], evidence: [], missing: "" }));
  const opinion = verdicts.every((v) => v.label === "opinion");
  return {
    label: opinion ? "opinion" : "uncheckable",
    answer: opinion ? "这句话在表达看法，没有能查的事实，信不信由你自己判断。" : "这件事没有公开记录，网上查不出真假。",
    twist: "", nextQueries: [], quotesFailed: false, lostQuotes: [], points: verdicts,
    advice: opinion ? "" : "想确认，直接问当事人或管这件事的部门。",
  };
}
