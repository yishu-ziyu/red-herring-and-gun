/** 第四步：程序核对模型的草稿。引文要在网页里逐字找得到，标签要有对应方向的引文撑着，否则退回查不清。 */
import { labelText, type LabelKey } from "../../../../shared/domain/labels.js";
import { quoteMatcher } from "../../../../shared/investigation/quote.js";
import type { Evidence, Page, Point, PointVerdict, Verdict } from "./types.js";
import type { Draft } from "./weigh.js";
import { quantitiesMatch, reviewEvidence, type ReviewContext } from "./review.js";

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

/** 主要的点都站得住，铺垫却查实是错的，就把错的那点也算进来。否则“电笔一亮说明漏电，会电死人”只剩后半句，会判成大体属实。 */
function headline(points: PointVerdict[]): PointVerdict[] {
  const upheld = points.filter(p => p.point.main).every(p => TRUEISH.has(p.label));
  return points.filter(p => p.point.main || (upheld && p.point.kind === "fact" && p.label === "false"));
}

/** 整段的标签由各点推出。只有一点时就是那一点的标签。 */
function wholeFrom(points: PointVerdict[]): LabelKey {
  const main = headline(points);
  const labels = new Set((main.length ? main : points).map((p) => p.label));
  if (labels.size === 1) return [...labels][0]!;
  if (labels.has("unresolved") || labels.has("uncheckable")) return "unresolved";
  labels.delete("answered");
  if (labels.size === 1) return [...labels][0]!;
  const settled = [...labels].filter((l) => l !== "opinion");
  if (settled.every((l) => TRUEISH.has(l))) return labels.has("opinion") ? "opinion" : "mostly-true";
  return settled.length === 1 ? settled[0]! : "partly-true";
}

const TRUEISH: ReadonlySet<LabelKey> = new Set(["true", "mostly-true"]);
const UNSETTLED_ANSWER = "现有资料还不足以判断。";

type Source = { page: Page; match: ReturnType<typeof quoteMatcher> };
type DraftPoint = Draft["points"][number];

/** 年度通知常把年份写在“现将…安排通知如下”，分项只写月日。只扩到同一正文的短连续原文。 */
function withScheduleYear(source: Source, quote: string, point: Point) {
  if (!/\d{1,2}月\d{1,2}日/.test(quote) || /(?:19|20)\d{2}年/.test(quote)) return quote;
  const text = source.page.text;
  const start = text.indexOf(quote);
  if (start < 1) return quote;
  const lead = text.slice(Math.max(0, start - 180), start);
  const heading = [...lead.matchAll(/现将((?:19|20)\d{2})年[^。；\n]{1,66}(?:安排|通知|事项)如下[：:。]/g)].at(-1);
  if (!heading || !point.claim.includes(heading[1])) return quote;
  const between = lead.slice(heading.index! + heading[0].length);
  if (/(?:19|20)\d{2}年|去年|明年|往年|原定|更正|取消|另附|编者按/.test(between)) return quote;
  const span = lead.slice(heading.index) + quote;
  return source.match(span, point.claim) === span ? span : quote;
}

/** 模型抄来的句子，只留下在网页里逐字找得到的。差一个“未”字意思就反了，所以不拿相近的句子顶替。source 形如 S1，是 pages 的第几页。 */
function realQuotes(point: Point, drafted: DraftPoint | undefined, pages: Source[], lost: string[]): Evidence[] {
  const evidence: Evidence[] = [];
  for (const item of drafted?.evidence ?? []) {
    const source = pages[Number(/^(?:【|\[)?S(\d+)(?:】|\])?$/i.exec(item.source.trim())?.[1] ?? 0) - 1];
    const located = source?.match(item.quote, point.claim);
    const quote = source && located ? withScheduleYear(source, located, point) : located;
    if (!quote && item.quote?.trim()) lost.push(item.quote.trim());
    if (!source || !quote || evidence.some((e) => e.quote === quote)) continue;
    // 草稿偶尔漏标方向。先保留候选，后面的独立复核决定它能否用来判定。
    const stance = item.stance === "background" ? "background" : point.kind === "question" ? "supports"
      : item.stance === "refutes" || item.stance === "supports" ? item.stance : drafted?.label === "false" ? "refutes" : "supports";
    // 相邻引文可能分别交代时间和事件。只能取连续的原文，不能跳过中间的文字。
    const previous = evidence[evidence.length - 1];
    if (previous?.page === source.page && previous.stance === stance) {
      const start = source.page.text.indexOf(previous.quote);
      const end = source.page.text.indexOf(quote);
      const between = end - start - previous.quote.length;
      if (between >= 0 && between <= 6 && /^[\s。？！.?!]*$/.test(source.page.text.slice(start + previous.quote.length, end))) {
        const span = source.page.text.slice(start, end + quote.length);
        if (source.match(span, point.claim) === span) { previous.quote = span; continue; }
      }
    }
    evidence.push({ page: source.page, quote, stance });
  }
  return evidence;
}

/** 只在原话确实提议了动作时保留预警。风险不作为真假或证据有效性的依据。 */
function actionRisk(point: Point, draft?: DraftPoint) {
  if (point.kind !== "fact") return;
  if (point.caution) return point.caution;
  const act = draft?.act?.trim();
  if (!draft || draft.harm === "none" || !act || act === "无") return;
  if (draft.label === "false" || (act.length >= 2 && point.quote.includes(act))) return draft.harm;
}

/** 一点的判断：模型的标签有原句撑着才算数，否则退回查不清。 */
function judgePoint(point: Point, drafted: DraftPoint | undefined, pages: Source[], lost: string[]): PointVerdict {
  if (point.kind === "opinion" || point.kind === "private") return { point, ...NOT_FACT[point.kind], evidence: [], missing: "" };
  const evidence = realQuotes(point, drafted, pages, lost);
  if (point.kind === "forecast" && drafted?.label !== "false") return { point, ...NOT_FACT.forecast, evidence, missing: "" };
  const missing = drafted?.missing ?? "";
  const harm = actionRisk(point, drafted);
  if (!drafted || !evidence.length) return { point, label: "unresolved", evidence, reason: "没有找到能直接证明或推翻它的原文。", missing, harm };
  if (point.kind === "question" && drafted.label !== "unresolved" && drafted.label !== "disputed") {
    return { point, label: "answered", evidence, reason: drafted.reason, missing };
  }
  return { point, label: drafted.label, evidence, reason: drafted.reason, missing, harm };
}

/** 只有可复核的分点可以进入摘要。补查不能用一份整段草稿覆盖已核实的其他点。 */
export function fromPoints(points: PointVerdict[]): Verdict {
  const label = wholeFrom(points);
  const main = headline(points);
  const confirmed = main.filter(p => !["unresolved", "disputed", "uncheckable", "opinion"].includes(p.label));
  const facts = [...new Set(confirmed.map(p => p.reason).filter(Boolean))];
  const open = main.filter(p => p.label === "unresolved");
  const missing = open.find(p => p.missing)?.missing.trim().replace(/[。；，]+$/, "");
  const gap = missing && missing.length <= 62 ? missing : "";
  const partial = facts.length ? (gap && gap.length < 42 && /^(还|缺|暂|没|需|未)/.test(gap) ? gap + "。" : "其余要点还缺直接依据。")
    : gap && /^(?:尚|若|还|需|没有|未|缺|暂|无|请|要|以|现有)/.test(gap) ? gap + "。"
    : gap ? `还需要核对：${gap}。` : UNSETTLED_ANSWER;
  const answer = [...facts, open.length ? partial : ""].join("") ||
    main.map(p => p.reason).filter(Boolean).join("") || labelText(label);
  return { label, points, answer, twist: "", advice: "", nextQueries: [], quotesFailed: false, lostQuotes: [] };
}

const WEIGHT: LabelKey[] = ["true", "mostly-true", "exaggerated", "false"];

function uncertain(row: PointVerdict) {
  row.label = "unresolved";
  row.reason = row.evidence.length ? "这段原文只能提供背景，还不能证明这一点。" : "没找到能直接核实这一点的原句。";
  row.evidence = row.evidence.map(e => ({ ...e, stance: "background" }));
}

export function combineRounds(first: Verdict, next: Verdict): Verdict {
  const rank = (v: PointVerdict) => v.label === "unresolved" ? 0 : v.label === "disputed" ? 1 : 2;
  const selected = first.points.map((a, i) => {
    const b = next.points[i];
    if (!b || a.point.id !== b.point.id) return a;
    // 未发生的事无法证实，不代表先前查到的反证失效。
    if (a.point.kind === "forecast") {
      if (b.label === "false") return b;
      if (a.label === "false" && b.label === "uncheckable") return a;
    }
    if (rank(a) !== rank(b)) return rank(a) > rank(b) ? a : b;
    if (a.label === "unresolved") {
      const seen = new Set<string>();
      const evidence = [...b.evidence, ...a.evidence].sort((x, y) => y.page.date.localeCompare(x.page.date)).filter(e => !seen.has(e.quote) && seen.add(e.quote));
      return { ...b, evidence, missing: b.missing || a.missing };
    }
    // “大意没错”和“说重了”、“说重了”和“不属实”只差分量，以资料更全的后一次为准。
    const near = (x: PointVerdict, y: PointVerdict) => Math.abs(WEIGHT.indexOf(x.label) - WEIGHT.indexOf(y.label)) === 1 &&
      WEIGHT.includes(x.label) && WEIGHT.includes(y.label);
    if (a.label !== b.label && !near(a, b)) {
      const conflict = { ...b, evidence: [...a.evidence, ...b.evidence], missing: "两次核查的结论不同，需要更直接的原始资料" };
      uncertain(conflict);
      return conflict;
    }
    return b;
  });
  // 同一分点补查后可能只剩背景，也可能核实原话是安全的。只在仍有疑问或已判错时合并风险。
  for (const row of selected) {
    if (TRUEISH.has(row.label) || row.point.kind !== "fact") continue;
    const same = (v: Verdict) => v.points.find(p => p.point.id === row.point.id && p.point.quote === row.point.quote);
    row.harm ??= same(first)?.harm ?? same(next)?.harm;
  }
  if (selected.every((v, i) => v === next.points[i])) return next;
  if (selected.every((v, i) => v === first.points[i])) return first;
  return { ...fromPoints(selected), nextQueries: next.nextQueries.length ? next.nextQueries : first.nextQueries };
}

export async function verifyDraft(points: Point[], pages: Page[], draft: Draft, ctx: ReviewContext): Promise<Verdict> {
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
  const review = await reviewEvidence(verdicts, draft, ctx);
  for (const row of verdicts) {
    if (row.label === "unresolved" || !backed(row.label, row.evidence)) uncertain(row);
    if (TRUEISH.has(row.label)) delete row.harm;
    if (row.harm && row.label === "unresolved") row.reason = "还不能确认这项做法安全，先别照做。";
    if (row.label === "unresolved" && !row.missing) row.missing = "能直接回答这个问题的公开资料";
  }
  const summary = fromPoints(verdicts);
  const { label } = summary;
  const direct = verdicts.flatMap(v => v.evidence.filter(e => e.stance !== "background"));
  // 整段标签由程序汇总。只要主要分点仍成立，就可保留独立复核通过的建议；有改判时只展示分点依据。
  const consistent = direct.length > 0 && verdicts.every(v => {
    if (v.harm && v.label !== "false") return false;
    if (!v.point.main) return true;
    if (["unresolved", "disputed", "uncheckable", "opinion"].includes(v.label)) return false;
    const proposed = drafted.get(v.point.id)?.label;
    return v.label === "answered" ? proposed === "true" : proposed === v.label;
  });
  const approved = (value: string, ok?: boolean) => consistent && ok && quantitiesMatch(value, direct) ? value : "";
  // 正文只使用核对过的分句，避免另写的整段摘要引入无出处的事实。
  const needs = verdicts.filter(v => v.point.main && v.label === "unresolved");
  // 不把用户的原始叙述拼进补搜请求，搜索只用模型给出的公开主题。
  const queries = [...(review?.queries ?? []), ...draft.next_queries].map(q => q.trim()).filter(Boolean);
  return {
    ...summary,
    twist: label !== draft.label || ["answered", "true", "mostly-true"].includes(label) ? "" : approved(draft.twist, review?.twist),
    advice: approved(draft.advice, review?.advice),
    quotesFailed: lostQuotes.size > 0 && needs.length > 0,
    lostQuotes: [...lostQuotes],
    nextQueries: [...new Set(queries)].slice(0, 3), topics: draft.topics.slice(0, 2),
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
    advice: opinion ? "" : "可以向当事人核实，或查看当时留下的记录。",
  };
}
