/** 第四步：程序核对模型的草稿。引文要在网页里逐字找得到，标签要有对应方向的引文撑着，否则退回查不清。 */
import { labelText, type LabelKey } from "../../../../shared/domain/labels.js";
import { quoteMatcher } from "../../../../shared/investigation/quote.js";
import type { Evidence, Page, Point, PointVerdict, Verdict } from "./types.js";
import type { Draft } from "./weigh.js";

const NOT_FACT: Record<Exclude<Point["kind"], "fact" | "question">, { label: LabelKey; reason: string }> = {
  opinion: { label: "opinion", reason: "这是评价，没有真假可查。" },
  forecast: { label: "uncheckable", reason: "还没发生的事，现在没人能证实。" },
  private: { label: "uncheckable", reason: "没有公开记录，网上查不到。" },
};

const backed = (label: LabelKey, evidence: Evidence[]): boolean => {
  const supports = evidence.some((e) => e.stance === "supports");
  const refutes = evidence.some((e) => e.stance === "refutes");
  switch (label) {
    case "answered":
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
  labels.delete("answered");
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

type Source = { page: Page; match: ReturnType<typeof quoteMatcher> };
type DraftPoint = Draft["points"][number];

/** 模型抄来的句子，只留下在网页里逐字找得到的。差一个“未”字意思就反了，所以不拿相近的句子顶替。source 形如 S1，是 pages 的第几页。 */
function realQuotes(point: Point, drafted: DraftPoint | undefined, pages: Source[], lost: string[]): Evidence[] {
  const evidence: Evidence[] = [];
  for (const item of drafted?.evidence ?? []) {
    const source = pages[Number(/\d+/.exec(item.source)?.[0] ?? 0) - 1];
    const quote = source?.match(item.quote, point.claim);
    if (!quote && item.quote?.trim()) lost.push(item.quote.trim());
    if (!source || !quote || evidence.some((e) => e.quote === quote)) continue;
    evidence.push({ page: source.page, quote, stance: item.stance === "supports" || item.stance === "refutes" ? item.stance : "background" });
  }
  return evidence;
}

/** 一点的判断：模型的标签有原句撑着才算数，否则退回查不清。 */
function judgePoint(point: Point, drafted: DraftPoint | undefined, pages: Source[], lost: string[]): PointVerdict {
  if (point.kind === "opinion" || point.kind === "private") return { point, ...NOT_FACT[point.kind], evidence: [], missing: "" };
  const evidence = realQuotes(point, drafted, pages, lost);
  if (point.kind === "forecast" && drafted?.label !== "false") return { point, ...NOT_FACT.forecast, evidence, missing: "" };
  const missing = drafted?.missing ?? "";
  if (!drafted || !backed(drafted.label, evidence)) return { point, label: "unresolved", evidence, reason: "没有找到能直接证明或推翻它的原文。", missing };
  if (point.kind === "question" && drafted.label !== "unresolved" && drafted.label !== "disputed") {
    return backed("answered", evidence)
      ? { point, label: "answered", evidence, reason: drafted.reason, missing }
      : { point, label: "unresolved", evidence, reason: "没有找到能直接回答问题的原文。", missing };
  }
  const harm = drafted.label === "false" && drafted.harm !== "none" ? { harm: drafted.harm } : {};
  return { point, label: drafted.label, evidence, reason: drafted.reason, missing, ...harm };
}

/**
 * 整段的判断。平时听模型的，它看得到整段话的轻重；三种情况改用各点推出来的：
 * 有一个主要的点不是模型原来那个判断（被退回，或本来就不是事实）；主要的点里有错的、也有不全错的；整段的标签没有原句撑着。
 */
function wholeLabel(verdicts: PointVerdict[], draftedLabel: (v: PointVerdict) => LabelKey | undefined, draft: Draft): LabelKey {
  const derived = wholeFrom(verdicts);
  const main = verdicts.filter((v) => v.point.main);
  const asDrafted = main.length > 0 && main.every((v) => v.point.kind === "fact" && draftedLabel(v) === v.label);
  const mixed = main.some((v) => v.label === "false") && main.some((v) => v.label !== "false");
  if (!asDrafted || mixed) return derived;
  return backed(draft.label, main.flatMap((v) => v.evidence)) ? draft.label : derived;
}

export function verifyDraft(points: Point[], pages: Page[], draft: Draft): Verdict {
  const drafted = new Map(draft.points.map((p) => [p.id, p] as const).reverse());
  const sources = pages.map((page) => ({ page, match: quoteMatcher(page.text) }));
  const lostQuotes = new Set<string>();
  const verdicts = points.map((point) => {
    const lost: string[] = [];
    const proposal = drafted.get(point.id);
    const verdict = judgePoint(point, proposal, sources, lost);
    if (point.main && verdict.label === "unresolved" && proposal && proposal.label !== "unresolved") {
      for (const quote of lost) lostQuotes.add(quote);
    }
    return verdict;
  });
  const draftedLabel = (v: PointVerdict) => drafted.get(v.point.id)?.label;
  const label = wholeLabel(verdicts, draftedLabel, draft);
  // 总结和建议属于原标签，改判后只使用核对过的主要分点。
  const keepWords = label === draft.label || (label === "answered" && verdicts.every(v => !v.point.main || v.label === "answered"));
  const main = verdicts.some((v) => v.point.main) ? verdicts.filter((v) => v.point.main) : verdicts;
  const reasons = main.filter((v) => v.label === label || label === "partly-true").map((v) => v.reason.trim()).filter(Boolean);
  const fallback = label === "unresolved" ? UNSETTLED_ANSWER : [...new Set(reasons)].join("") || `这段话${labelText(label)}。`;
  const hasTwist = keepWords && !["answered", "true", "mostly-true", "unresolved"].includes(label);
  return {
    label,
    answer: (keepWords && draft.answer.trim()) || fallback,
    twist: hasTwist ? draft.twist.trim() : "",
    advice: keepWords ? draft.advice.trim() : "",
    points: verdicts,
    quotesFailed: lostQuotes.size > 0,
    lostQuotes: [...lostQuotes],
    nextQueries: [...new Set(draft.next_queries.map((q) => q.trim()).filter(Boolean))].slice(0, 3),
  };
}

/** 全是评价或外人查不到的事：不搜索，直接说明。 */
export function verdictWithoutSearch(points: Point[]): Verdict {
  const verdicts = points.map((point): PointVerdict => {
    if (point.kind !== "opinion" && point.kind !== "private") throw new Error("Public point requires search");
    return { point, ...NOT_FACT[point.kind], evidence: [], missing: "" };
  });
  const opinion = verdicts.every((v) => v.label === "opinion");
  return {
    label: opinion ? "opinion" : "uncheckable",
    answer: opinion ? "这句话在表达看法，没有能查的事实，信不信由你自己判断。" : "这件事没有公开记录，网上查不出真假。",
    twist: "", nextQueries: [], quotesFailed: false, lostQuotes: [], points: verdicts,
    advice: opinion ? "" : "想确认，直接问当事人或管这件事的部门。",
  };
}
