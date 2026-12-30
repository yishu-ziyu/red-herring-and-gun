import type { Evidence, Point } from "./types.js";
import { dateFromUrl } from "../../../../shared/investigation/sourceDate.js";

export type SourceScope = {
  id: number;
  /** 规定适用的具体地区。全国性条文、非地方性事实留空。 */
  region: string;
  /** 这个地方的规定管得到所问的地点，如广东省的规定用于广州。 */
  covers?: boolean;
  /** 该句本身能否证明已生效的长期规则或稳定事实。 */
  lasting: boolean;
  /** 该引文直接否定全称说法的原文片段。 */
  counter?: string;
};

export function currentSource(page: Evidence["page"], today: string) {
  const age = Date.parse(today) - Date.parse(page.date);
  return Number.isFinite(age) && age >= -86_400_000 && age <= 365 * 86_400_000 && !page.site.endsWith(".wikipedia.org");
}

const policy = /政策|规定|通知|公告|执行|施行|补贴|待遇|医保|社保|工资|退休|登记|办理|收费|营业|票价|免签|免票|免费|限行|放假|通行|管制|停运|暂停.{0,14}运营|班次|申请|法规|报销|税|有效期|policy|regulation|benefits?|eligibility/i;
const occasions = /元旦|春节|除夕|清明|劳动节|五一|端午|中秋|国庆|假期|暑运|春运|寒假|暑假|演出|赛事|节假日|活动|限行|班次|排班|票价|开放时间|holiday|schedule/i;
// “临时居民身份证”“价格法”可能是长期条文的对象。只把临时执行、预告或会变的具体数值视为反证。
const temporary = /试点(?:期间|阶段|政策|范围|工作|地区|城市|项目)|开展.{0,12}试点|试行期间|暂行至|临时(?:性|交通|实施|实行|采取|执行)?(?:管制|措施|调整|安排|限行|停运|关闭|通知|政策|办法|规定|开放|停业|取消|改为)|限时(?:开放|优惠|免费|实施|活动)|本次(?:活动|调整|公告|实施)|截至.{0,10}止|仅限.{0,8}期间|征求意见|草案|拟于|有望|预计|pilot program|temporary (?:measure|policy|closure|restriction|change)|expires? on/i;
const changing = /调价|现任|(?:名额|价格|票价|费率|班次|时刻表|营业时间|开放时间|开馆|闭馆)[^。；]{0,20}(?:\d|[一二三四五六七八九十]+[元点时人]|为|调整|暂停|变更)|\d{1,2}[:时点][^。；]{0,12}(?:开馆|闭馆|开放|营业)/;

export function scopedPoint(point: Point) {
  const text = point.quote + " " + (point.scopeClaim ?? point.claim);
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

/** 比较多个时期时，双方都是核查对象。只提到旧通知的年份不算比较。 */
function comparedYears(text: string, year: number) {
  if (!/(?:年|\d{4})\s*(?:和|与|、|及|跟|比|对比|相比|vs\.?|and)\s*(?:去年|今年|明年|(?:19|20)\d{2})|比较|相比|对比|差别|有何不同|有什么不同|区别|分别|哪年.{0,8}(?:多|少|长|短)|\bcompare\b/i.test(text)) return [];
  const years = new Set((text.match(/(?:19|20)\d{2}(?=年|[./-]\d|[和与、及跟比]|\s|$)/g) ?? []).map(Number));
  if (/去年|last year/i.test(text)) years.add(year - 1);
  if (/今年|this year/i.test(text)) years.add(year);
  if (/明年|next year/i.test(text)) years.add(year + 1);
  return years.size > 1 ? [...years] : [];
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
  const asked = point.quote + " " + (point.scopeClaim ?? point.claim);
  const currentYear = Number(today.slice(0, 4));
  if (!scopedPoint(point)) return { historic: false, gap: "", standing: 0 };
  const comparison = comparedYears(point.scopeClaim ?? point.quote, currentYear);
  const year = requestedYear(asked, currentYear, !!point.timeSensitive);
  if (!year && !comparison.length) return { historic: false, gap: "", standing: 0 };
  // 原话把年份说错，或让人在两个年份里选时，写着另一年的原句正是答案。每年各有安排的事不能这样用。
  const years = new Set(asked.match(/(?:19|20)\d{2}(?=年)/g));
  const choice = point.kind === "question" && years.size > 1 && /还是|抑或|哪(?:一)?年|或是|\bor\b/i.test(asked);
  const milestone = /首次|第一次|正式(?:实施|施行|生效|颁布|发布|启用)|开始(?:实施|施行|执行)|(?:年|月|日)起(?:实施|施行|执行)|出台|颁布|生效|成立|创立|建成|开通|首发|首飞|诞生/;
  const corrects = choice || (item.stance === "refutes" && milestone.test(asked));
  // 单次事件的日期可被纠正。两份不同年份的临时安排并不互相否定。
  if (corrects && !comparison.length && !occasions.test(asked) && !askingNow.test(asked)) {
    const cited = item.quote.match(/(?:19|20)\d{2}(?=年|[./-]\d)/);
    if (cited && (choice || milestone.test(item.quote))) return { historic: Number(cited[0]) < currentYear, gap: "", standing: 0 };
  }
  const targets = comparison.length ? comparison : [year!];
  const notice = sameDayNotice(point, item, today);
  const matches = targets.filter(y => namesYear(item.quote, y, item.page.date) || notice?.year === y);
  // 问某年适用的长期条文时，条文公布在前、没写那一年也可能有效，留给复核确认。逐年变化的安排不在此列。
  const rule = !matches.length && !comparison.length && !occasions.test(asked) && !temporary.test(item.quote) && !changing.test(item.quote) &&
    !/(?:19|20)\d{2}年/.test(item.quote) && !!item.page.date && Number(item.page.date.slice(0, 4)) <= year!;
  return {
    standing: rule ? year! : 0,
    historic: matches.length > 0 && matches.every(y => y < currentYear) && !askingNow.test(asked),
    gap: matches.length ? "" : `还缺直接写明 ${targets.join("、")} 年安排的公告，其他年份的材料只能作参考。`,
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

export function negatesUniversal(text: string) {
  return /并非|并不|不全|不是所有|并无统一|有例外|存在例外|并没有全国|并未全部|^不是[，。]/.test(text);
}

/** 每条引文单独过关，近期材料不能替同一分点的旧材料证明时效。 */
export function scopeGap(point: Point, item: Evidence, scope: SourceScope | undefined, today: string, original: string, fact: string, counter?: string) {
  if (!scopedPoint(point)) return "";
  const { page, quote } = item;
  const asked = point.quote + " " + (point.scopeClaim ?? point.claim);
  const at = page.text.indexOf(quote);
  const lead = at > 0 ? page.text.slice(Math.max(0, at - 120), at).split(/[。！？”\n]/u).at(-1) : "";
  const region = localRule(quote) || localRule((lead ?? "") + quote) || scope?.region.trim();
  if (region && !/^(?:全国|全国性|中国|无|none|national)$/i.test(region)) {
    const name = region.replace(/(?:自治区|特别行政区|[省市县])$/u, "");
    const universal = allRegions(point.quote) || (allRegions(point.claim) && allRegions(original));
    // 地方条文不能证明全国都如此，但明确标出地区的原句可以反驳“全国无一例外”。
    // 提问的引文一律标作“支持答案”。只允许用明确写出例外的否定回答反驳全称问题。
    const negative = point.kind === "question" && negatesUniversal(fact);
    const example = scope?.counter?.trim() || counter;
    const localName = region.split(/(?<=[省市])/u).at(-1) ?? region;
    const named = quote.includes(name) && (fact.includes(name) || (localName.length >= 3 && fact.includes(localName)));
    const exception = (item.stance === "refutes" || negative) && named && example && example.length >= 2 && quote.includes(example);
    const matches = scope?.covers || (asked.includes(name) && (original.includes(name) || point.quote.includes(name)));
    if (name.length < 2 || !(universal ? exception : matches)) {
      return "还缺适用于所问地区的依据，不能把一地的规则直接套用。";
    }
  }
  const period = periodOf(point, item, today);
  if (period.gap && !(period.standing && scope?.lasting)) return period.gap;
  if (!scope) return "还缺能确认适用时间和地区的依据。";
  if (/本市|我市|本省|我省|本县|我县|本区|我区/.test(quote) && !region) return "还缺明确当地适用范围的依据。";
  if (currentSource(page, today)) return "";
  if (period.historic) return "";
  // 没有网页发布日期不等于条文未生效。复核仍须逐句确证长期有效，并在结果中标注日期不明。
  if (!scope.lasting || temporary.test(quote) || changing.test(quote)) {
    return "还缺所问时段有效的资料，旧的临时安排或预告不能证明现在仍适用。";
  }
  return "";
}
