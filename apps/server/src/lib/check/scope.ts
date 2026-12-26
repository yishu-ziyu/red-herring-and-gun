import type { Evidence, Point } from "./types.js";
import { dateFromUrl } from "../../../../shared/investigation/sourceDate.js";

export type SourceScope = {
  id: number;
  /** 规定适用的具体地区。全国性条文、非地方性事实留空。 */
  region: string;
  /** 该句本身能否证明已生效的长期规则或稳定事实。 */
  lasting: boolean;
};

export function currentSource(page: Evidence["page"], today: string) {
  const age = Date.parse(today) - Date.parse(page.date);
  return Number.isFinite(age) && age >= -86_400_000 && age <= 365 * 86_400_000 && !page.site.endsWith(".wikipedia.org");
}

const policy = /政策|规定|通知|公告|执行|施行|补贴|待遇|医保|社保|工资|退休|登记|办理|收费|营业|票价|免签|免票|免费|限行|放假|通行|管制|停运|暂停.{0,14}运营|班次|申请|法规|报销|税|有效期|policy|regulation|benefits?|eligibility/i;
const occasions = /元旦|春节|除夕|清明|劳动节|五一|端午|中秋|国庆|假期|暑运|春运|寒假|暑假|演出|赛事|节假日|活动|限行|班次|排班|票价|开放时间|holiday|schedule/i;
const shortLived = /试点|试行期间|暂行至|临时|限时|本次|截至.{0,10}止|仅限.{0,8}期间|名额|调价|价格|票价|费率|班次|时刻表|营业时间|开放时间|开馆|闭馆|现任|征求意见|草案|拟于|有望|预计|pilot program|temporary|expires? on/i;

export function scopedPoint(point: Point) {
  const text = point.quote + " " + point.claim;
  return !!point.timeSensitive || policy.test(text) || occasions.test(text) || allRegions(text);
}

const askingNow = /现行|当前|现在|如今|目前|至今|今天|仍然|仍[在能可]|还[能可在]|还有效|是否继续|继续[执适]|是否有效|有效吗|适用吗|currently|still|today|now in effect/i;

/** 所问年份与提到的政策出台年份可能不同。 */
function requestedYear(text: string, year: number, sensitive: boolean) {
  const years = (text.match(/(?:19|20)\d{2}(?=年|[./-]\d|\s|$)/g) ?? []).map(Number);
  const future = years.find(y => y > year);
  if (future) return future;
  // “曾实施过”核查当年的事实。若问的是旧规今天是否仍适用，不能借出台年份放行。
  if (occasions.test(text) && /明年|next year/i.test(text)) return year + 1;
  if (occasions.test(text) && /今年|this year/i.test(text)) return year;
  if (!askingNow.test(text)) {
    if (/去年|last year/i.test(text)) return year - 1;
    const past = years.find(y => y < year);
    if (past && (!sensitive || /曾|当时|当年|那年|历史|过去|\b(?:was|were|did)\b/i.test(text))) return past;
  }
  if (!occasions.test(text)) return;
  if (years.length && !askingNow.test(text) && !/(?:自|从)\s*(?:19|20)\d{2}年.{0,15}(?:起|开始|实施|施行)/.test(text)) return years[0];
}

function namesYear(text: string, year: number, published: string) {
  if (new RegExp(`(?:^|[^0-9])${year}(?:年|[./-]|\\b)`).test(text)) return true;
  const base = Number(published.slice(0, 4));
  return (base === year && /今年|本年度|this year/i.test(text)) ||
    (base + 1 === year && /明年|次年|next year/i.test(text)) ||
    (base - 1 === year && /去年|上年度|last year/i.test(text));
}

/** 用户已指明历史年份，同日发布的通告常省略年。网址、发布日期、正文的发布动作和引文月日须一致。 */
export function sameDayNotice(point: Point, { page, quote }: Evidence, today: string) {
  if (point.timeSensitive || askingNow.test(point.quote + point.claim) || !page.date || dateFromUrl(page.url) !== page.date) return;
  const [year, month, day] = page.date.split("-").map(Number);
  if (year >= Number(today.slice(0, 4)) || !point.quote.includes(`${year}年`)) return;
  const when = `${month}月${day}日`;
  const start = page.text.indexOf(quote);
  if (start < 0 || !new RegExp(`(?<!\\d)${when}`).test(quote)) return;
  const paragraph = page.text.slice(Math.max(0, start - 260), start + quote.length).split("\n").at(-1) ?? "";
  if (/(?:19|20)\d{2}年|去年|明年|往年|回顾|追忆|纪念|曾经|当年|此前/.test(paragraph) || /回顾|往年|纪念|追忆/.test(page.title)) return;
  if (!new RegExp(`(?<!\\d)${when}[^。；]{0,72}(?:发布|通报|宣布|发出通知|电[（(])`).test(paragraph)) return;
  return { year, when };
}

/** 错期引文先退回背景，不让它挤掉同一点其他真正适用的证明。 */
export function periodOf(point: Point, item: Evidence, today: string) {
  const asked = point.quote + " " + point.claim;
  const currentYear = Number(today.slice(0, 4));
  const year = scopedPoint(point) && requestedYear(asked, currentYear, !!point.timeSensitive);
  if (!year) return { historic: false, gap: "" };
  // 原话把年份说错，或让人在两个年份里选时，写着另一年的原句正是答案。每年各有安排的事不能这样用。
  const years = new Set(asked.match(/(?:19|20)\d{2}(?=年)/g));
  const corrects = item.stance === "refutes" || (point.kind === "question" && years.size > 1);
  if (corrects && !occasions.test(asked) && /(?:19|20)\d{2}年/.test(item.quote)) return { historic: year < currentYear && !askingNow.test(asked), gap: "" };
  const dated = namesYear(item.quote, year, item.page.date) || sameDayNotice(point, item, today)?.year === year;
  return {
    historic: dated && year < currentYear && !askingNow.test(asked),
    gap: dated ? "" : `还缺直接写明 ${year} 年安排的公告，其他年份的材料只能作参考。`,
  };
}

// 区域只从明确的限制语提取，不把转载网站的所在地当作条文的适用地。
function localRule(quote: string) {
  return /(?:^|[，。：“、；\s])(?:目前|现行|按照|根据|限于|仅限|在|自)?([\p{Script=Han}]{2,5}(?:市|省|自治区|特别行政区|县))(?=职工|居民|参保|办理|规定|实行|执行|实施|施行|适用|范围|医保|社保|政策|补贴|行政区域)/u.exec(quote)?.[1];
}

/** “年限全部清零”中的“全部”不表示用户问所有地区。 */
export function allRegions(text: string) {
  return /(?:全国|国内|全中国).{0,48}(?:所有|一律|全部|全都|都|一概|均|无一|统一|没有一个|没有任何)|(?:^|[，。：“；\s])(?:中国的?)?(?:每个|每一[个座]|所有|全部|任何)(?:城市|地区|省份|省市)|\b(?:all|every|no) (?:city|cities|states?|regions?)\b/i.test(text);
}

/** 每条引文单独过关，近期材料不能替同一分点的旧材料证明时效。 */
export function scopeGap(point: Point, item: Evidence, scope: SourceScope | undefined, today: string, original: string, fact: string, counter?: string) {
  if (!scopedPoint(point)) return "";
  const { page, quote } = item;
  const asked = point.quote + " " + point.claim;
  const at = page.text.indexOf(quote);
  const lead = at > 0 ? page.text.slice(Math.max(0, at - 120), at).split(/[。！？”\n]/u).at(-1) : "";
  const region = localRule(quote) || localRule((lead ?? "") + quote) || scope?.region.trim();
  if (region && !/^(?:全国|全国性|中国|无|none|national)$/i.test(region)) {
    const name = region.replace(/(?:自治区|特别行政区|[省市县])$/u, "");
    const universal = allRegions(point.quote) || (allRegions(point.claim) && allRegions(original));
    // 地方条文不能证明全国都如此，但明确标出地区的原句可以反驳“全国无一例外”。
    const exception = item.stance === "refutes" && counter && counter.length >= 2 && quote.includes(counter)
      && quote.includes(name) && fact.includes(name);
    const matches = asked.includes(name) && (original.includes(name) || point.quote.includes(name));
    if (name.length < 2 || !(universal ? exception : matches)) {
      return "还缺适用于所问地区的依据，不能把一地的规则直接套用。";
    }
  }
  const period = periodOf(point, item, today);
  if (period.gap) return period.gap;
  if (!scope) return "还缺能确认适用时间和地区的依据。";
  if (/本市|我市|本省|我省|本县|我县|本区|我区/.test(quote) && !region) return "还缺明确当地适用范围的依据。";
  if (currentSource(page, today)) return "";
  if (period.historic) return "";
  if (!scope.lasting || shortLived.test(quote) || (!page.date && !/(?:19|20)\d{2}年(?:.{0,24}(?:施行|实施|生效|执行)|(?:\d{1,2}月)?(?:\d{1,2}日)?起)/.test(quote))) {
    return "还缺所问时段有效的资料，旧的临时安排或预告不能证明现在仍适用。";
  }
  return "";
}
