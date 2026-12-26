/** 快照 → 页面和转发文字要的话。旧版存下的快照也从这里走，所以老记录、老分享照样能看。 */
import type { InvestigationClaim, InvestigationSource, InterruptionReason } from "@shared/investigation/schema";
import { isLabelKey, judgmentToLabel, LABEL_TONE, labelText, type LabelKey } from "@shared/domain/labels";
import type { Snapshot } from "./api";
import { doNotFollow } from "@shared/investigation/harm";

export type Tone = "yes" | "half" | "no" | "open";
const TONE: Record<(typeof LABEL_TONE)[LabelKey], Tone> = { positive: "yes", mixed: "half", negative: "no", muted: "open" };
export const toneOf = (label: LabelKey | null): Tone => (label ? TONE[LABEL_TONE[label]] : "open");
export const TONE_TEXT: Record<Tone, string> = { yes: "text-yes", half: "text-half", no: "text-no", open: "text-open" };
export const TONE_MARK: Record<Tone, string> = {
  yes: "bg-yes/10 decoration-yes", half: "bg-half/12 decoration-half", no: "bg-no/10 decoration-no", open: "bg-open/8 decoration-open/60",
};

/** 旧版把读图结果、追问说明拼在原话后面。 */
export function messageOf(originalClaim: string): string {
  const [own, marker] = originalClaim.split(/(?:^|\r?\n)(【用户上传材料的真实工具预处理结果】(?=\s|$)|（同一条核查的追问[^）\n]*）)/, 2);
  const text = own.trim();
  return !text || (marker && text.startsWith("请核查用户上传的")) ? "（图片）" : text;
}

export function dayOf(value: string | number | undefined): string {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? "" : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 核查时打开的网页。用户自己贴的链接不算：它是被核查的东西，不能证明它自己。 */
export const openedPages = (snapshot: Snapshot): InvestigationSource[] => snapshot.sources.filter((source) => source.material !== "user-intake");

export type Quote = { text: string; around: string; role: "support" | "contradict" | "background"; source: InvestigationSource; href: string };
export type PointView = { id: string; n: number; claim: string; span: { start: number; end: number } | null; label: LabelKey | null; reason: string; missing: string; harmful: boolean; calculation?: InvestigationClaim["calculation"]; quotes: Quote[] };

const labelOf = (row: { label?: string; judgment: InvestigationClaim["judgment"] }): LabelKey | null =>
  isLabelKey(row.label) ? row.label : row.judgment ? judgmentToLabel(row.judgment) : null;

/** 点开就跳到网页里那句话。引文开头取一小段：太长时网页里一个换行就对不上了。 */
function hrefTo(source: InvestigationSource, quote: string): string {
  const start = quote.split(/[\n，。；：、！？,.;:!?]/).find((part) => part.trim().length >= 6)?.trim();
  return start && !source.url.includes("#") ? `${source.url}#:~:text=${encodeURIComponent(Array.from(start).slice(0, 24).join("").replace(/[\uD800-\uDFFF]/gu, "�"))}` : source.url;
}

export function pointsOf(snapshot: Snapshot): PointView[] {
  const sources = new Map(snapshot.sources.map((source) => [source.id, source]));
  return snapshot.claims.map((claim, i) => ({
    id: claim.id, n: i + 1, claim: claim.text, span: claim.originalSpan ?? null, label: labelOf(claim), reason: claim.reason ?? "",
    harmful: claim.harm !== undefined, calculation: claim.calculation,
    missing: claim.gaps.find((gap) => gap.status === "open")?.description ?? "",
    quotes: claim.evidence.flatMap((link): Quote[] => {
      const source = sources.get(link.sourceId);
      if (!source || !link.quote || link.role === "unassessed") return [];
      return [{ text: link.quote, around: link.passage ?? "", role: link.role === "context-only" ? "background" : link.role, source, href: hrefTo(source, link.quote) }];
    }).sort((a, b) => Number(a.role === "background") - Number(b.role === "background")),
  }));
}

/** headline 是页面上最大的几个字，平时就是判断本身；照做会伤到人时先说别照做，danger 说明是哪几点。whole 说每一点各判成什么。 */
export type VerdictView = { label: LabelKey; headline: string; danger: string; whole: string; tone: Tone; harmful: boolean; answer: string; twist: string; advice: string };

/** “第 1 点基本属实，第 2、3 点不属实”。各点都一样时不用说。 */
function eachPoint(snapshot: Snapshot): string {
  const byLabel = new Map<string, number[]>();
  snapshot.claims.forEach((claim, i) => {
    const label = labelOf(claim);
    if (label) byLabel.set(labelText(label), [...(byLabel.get(labelText(label)) ?? []), i + 1]);
  });
  return byLabel.size > 1 ? [...byLabel].map(([label, at]) => `第 ${at.join("、")} 点${label}`).join("，") : "";
}

/** 查不清的时候，着急的人也要知道下一步。 */
const NEXT_STEP: Partial<Record<LabelKey, string>> = {
  unresolved: "如果有原始通知、出处或更具体的条件，可以补上再查。",
  disputed: "先不照做，也不转发，等说法一致了再说。",
};

export function verdictOf(snapshot: Snapshot): VerdictView | null {
  const { conclusion } = snapshot;
  if (!conclusion) return null;
  const label = labelOf(conclusion) ?? "unresolved";
  const answer = (conclusion.reason ?? conclusion.directAnswer).trim();
  const stop = doNotFollow(snapshot);
  return {
    label, headline: stop?.headline ?? labelText(label), danger: stop?.why ?? "", whole: [stop ? labelText(label) : "", eachPoint(snapshot)].filter(Boolean).join("："), tone: stop ? "no" : toneOf(label), harmful: stop !== null,
    answer: answer.startsWith(`${labelText(label)}。`) ? answer.slice(labelText(label).length + 1).trim() : answer, twist: conclusion.twist ?? "", advice: conclusion.advice || (NEXT_STEP[label] ?? ""),
  };
}

const SPOKEN: Record<Exclude<LabelKey, "answered">, string> = {
  true: "是真的", "mostly-true": "大体是真的", "partly-true": "有真有假", exaggerated: "说得太重了", false: "不是真的",
  unresolved: "现在还说不准", uncheckable: "没法查证", disputed: "各家说法不一样", opinion: "是个人看法，没有真假",
};

/** 整段话判成什么，由最站不住的那一点决定，所以引的也是那一点的原文；照做会出事的排最前。 */
const WORST_FIRST: LabelKey[] = ["false", "exaggerated", "partly-true", "disputed"];
const weight = (label: LabelKey | null | undefined) => { const i = label ? WORST_FIRST.indexOf(label) : -1; return i < 0 ? WORST_FIRST.length : i; };

/** 能直接发回给转发的人：先说结论，再给一句原文和出处，不教训人。 */
export function replyText(snapshot: Snapshot, shareUrl = ""): string {
  const verdict = verdictOf(snapshot);
  if (!verdict) return "";
  // 争议或无法判断时，单引一方会误导。混合结论优先说明哪里有误。
  const direction = verdict.harmful || ["false", "exaggerated", "partly-true"].includes(verdict.label) ? "contradict"
    : ["true", "mostly-true", "answered"].includes(verdict.label) ? "support" : null;
  const quote = pointsOf(snapshot)
    .filter((point) => (!verdict.harmful || point.harmful) && (direction === "support"
      ? point.label === "answered" || point.label === "true" || point.label === "mostly-true"
      : point.label === "false" || point.label === "exaggerated" || point.label === "partly-true"))
    .sort((a, b) => weight(a.label) - weight(b.label))
    .flatMap((point) => point.quotes)
    .find((q) => q.role === direction && q.source.material !== "user-intake");
  return [
    verdict.label === "answered" ? "" : verdict.harmful ? `我查了一下，这段话别照做，${doNotFollow(snapshot)!.why}。` : `我查了一下，这段话${SPOKEN[verdict.label]}。`,
    verdict.answer,
    quote ? `${siteOf(quote.source)}原文：“${quote.text}”\n${quote.source.url}` : "",
    shareUrl ? `完整的核对过程：${shareUrl}` : "",
  ].filter(Boolean).join("\n");
}

/** 常见网站写中文名：看到“光明网”心里有数，看到 gmw.cn 没有。其余照写域名。 */
const SITES: Record<string, string> = {
  "who.int": "世界卫生组织", "gov.cn": "中国政府网", "nhc.gov.cn": "国家卫健委", "caac.gov.cn": "民航局", "pbc.gov.cn": "中国人民银行",
  "piyao.org.cn": "中国互联网联合辟谣平台", "news.cn": "新华网", "xinhuanet.com": "新华网", "people.com.cn": "人民网", "cctv.com": "央视网",
  "gmw.cn": "光明网", "chinanews.com": "中国新闻网", "chinanews.com.cn": "中国新闻网", "thepaper.cn": "澎湃新闻", "huanqiu.com": "环球网",
  "bjnews.com.cn": "新京报", "jiemian.com": "界面新闻", "yicai.com": "第一财经", "caixin.com": "财新", "huxiu.com": "虎嗅", "guokr.com": "果壳",
  "sohu.com": "搜狐", "163.com": "网易", "qq.com": "腾讯", "sina.com.cn": "新浪", "sina.cn": "新浪", "ifeng.com": "凤凰网", "baidu.com": "百度", "zhihu.com": "知乎",
};
export function siteOf(source: InvestigationSource): string {
  let host = "";
  try { host = new URL(source.url).hostname.replace(/^(www|m|wap)\./, ""); } catch { return source.publisher ?? source.url; }
  if (SITES[host]) return SITES[host];
  const parent = Object.keys(SITES).find((site) => site !== "gov.cn" && host.endsWith(`.${site}`));
  return parent ? SITES[parent]! : host;
}

/** 网页标题常带“栏目 | ”的头和“_频道_站名”的尾，站名旁边已经写了：取第一段像标题的。 */
export function titleOf(source: InvestigationSource): string {
  const parts = source.title.split(/_|\s*[|｜丨]\s*|\s+-\s+|-(?=[^-]{2,12}$)/).map((part) => part.trim()).filter(Boolean);
  return parts.find((part) => part.length >= 8) ?? parts[0] ?? siteOf(source);
}

export const WHY_STOPPED: Record<InterruptionReason, { title: string; detail: string }> = {
  cancelled: { title: "已经停下", detail: "你停下了这次核查，还没有结论。" },
  "timed-out": { title: "没查完", detail: "查太久了，先停在这里，还没有结论。这次不算次数，换个时间再查。" },
  "search-unavailable": { title: "搜索未完成", detail: "这次未能从搜索服务取得可用资料，暂时无法判断真假。原话已保留，不扣核查次数。" },
  "model-unavailable": { title: "没查成", detail: "这次没能从模型取得可用的回答。原话已保留，不扣核查次数，可以稍后重试。" },
  "invalid-plan": { title: "没能整理出核查要点", detail: "这次没能从原话生成可靠的检索词。原话已保留，不扣核查次数，可以重试。" },
  "server-error": { title: "核查中断", detail: "处理这次核查时出了错。原话已保留，不扣核查次数，可以重试。" },
  "material-unreadable": { title: "没读出来", detail: "没有读到可核查的内容。可以直接粘贴原文，或换一张清晰的截图。这次不扣次数。" },
  restarted: { title: "没查完", detail: "服务刚重启，还没有结论。这次不算次数，再查一次就好。" },
};
