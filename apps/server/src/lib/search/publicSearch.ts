import { fetchPage } from "../publicWeb.js";
import type { SearchSource } from "./providers.js";

type Topics = {
  field: "health" | "space" | "general";
  zh: string;
  en: string;
  subject: string;
  timeSensitive: boolean;
  topic: string;
  phrase?: string;
  years: readonly string[];
};

const ready = Symbol("validated public topics");
export type PublicPlan = Readonly<Topics> & { readonly entities: readonly string[]; readonly keywords: readonly string[]; readonly [ready]: true };

/** 入口与实际发往目录的词使用同一套清洗，避免有计划却发不出任何请求。 */
export function publicPlan(raw: Partial<Topics> & { entities?: readonly string[] }, queries: string[]): PublicPlan | undefined {
  const field = raw.field ?? "general";
  const candidates = queries.map(topic).filter(Boolean);
  const zh = topic(raw.zh) || candidates.find(q => /\p{Script=Han}/u.test(q)) || "";
  const subject = topic(raw.subject);
  const en = topic(raw.en) || candidates.find(q => /^[a-z][a-z0-9 -]*$/i.test(q)) || subject;
  if (!zh && !en) return undefined;
  const entities = [...new Set((raw.entities?.length ? raw.entities : [subject]).map(topic).filter(q => /\p{L}/u.test(q)))].slice(0, 3);
  // 搜索服务失效时，两个拆开的英文名词可能对应一个合写的条目。只尝试与实体开头一致的短词。
  const parts = en.split(" ");
  if (parts.length > 1 && /^[a-z]{3,12}$/i.test(parts[1]) && /^[a-z]{3,12}$/i.test(parts[0])
      && entities.some(e => e.toLowerCase() === parts[0].toLowerCase())) {
    const joined = (parts[0] + parts[1]).toLowerCase();
    const compound = subject.toLowerCase() === parts.slice(0, 2).join(" ").toLowerCase() || candidates.some(q => q.toLowerCase().includes(joined));
    if (compound && !entities.some(e => e.toLowerCase() === joined)) entities.push(joined);
  }
  // 目录常把日期当成最重要的词。保留原检索条件给正文排序，另找跨查询重复的主题词。
  const counts = new Map<string, number>();
  for (const q of [zh, ...candidates]) {
    for (const term of new Set(q.split(" "))) {
      if (!/^\p{Script=Han}{2,10}$/u.test(term) || /^(?:最新|国家|全国|政策|规定|新规|官方|通知|公告|原文|新闻|辟谣|真假|核实|核查|是否|可以|必须|什么|中国|事实|要求|时间|现在|开始|明年|今年|不能)$/.test(term)) continue;
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
  }
  const key = topic(raw.topic);
  // 新闻标题常使用紧凑的业务名，不能把前两个词（可能互为同义词）当作唯一入口。
  const phrases = [...counts.keys()].filter(term => term.length >= 4 && term !== key && !/规定|通知|政策|宣布|最新|官方|要求|中国|国家|咨询|核实/.test(term));
  const weight = (s: string) => [...counts.keys()].filter(k => s.includes(k) && s !== k).length + (counts.get(s) ?? 0);
  const phrase = phrases.sort((a, b) => weight(b) - weight(a))[0];
  const keywords = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!).slice(0, 5);
  for (const word of [key, phrase]) if (word && !keywords.includes(word)) keywords.push(word);
  // 只取已经清洗过的公开检索词里的年份，不把原话拼进搜索请求。
  const years = [...new Set([zh, ...candidates].join(" ").match(/(?<!\d)(?:19|20)\d{2}(?=年|\s|$)/g) ?? [])].slice(0, 3);
  return { field, zh, en, subject, entities, topic: key, phrase, years, keywords, timeSensitive: !!raw.timeSensitive, [ready]: true };
}

type Link = SearchSource;
const headers = { "User-Agent": "RedHerring/1.0 (+https://github.com/yishu-ziyu/red-herring-and-gun)" };
const clean = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").trim();

// 检索只传公开主题词，候选网页仍须单独读取、定位和校验原句。
function topic(value: string | undefined): string {
  if (!value || /@|https?:|\d{7,}/i.test(value)) return "";
  return value.replace(/[^\p{L}\p{N} -]/gu, " ").trim().replace(/\s+/g, " ").slice(0, 64);
}

async function read(url: string, signal: AbortSignal) {
  for (let i = 0; ; i++) {
    try {
      const page = await fetchPage(url, { signal, headers, timeoutMs: 4500, maxBytes: 600_000 });
      if (page.status !== 200) throw new Error(`HTTP ${page.status}`);
      return page.text;
    } catch (error) {
      signal.throwIfAborted();
      if (i || (error as NodeJS.ErrnoException).code !== "ECONNRESET") throw error;
    }
  }
}

async function news(query: string, signal: AbortSignal): Promise<Link[]> {
  const html = await read(`https://search.cctv.com/search.php?qtext=${encodeURIComponent(query)}&type=web`, signal);
  const out: Link[] = [];
  for (const row of html.split('<span lanmu1="').slice(1)) {
    const url = row.split('"', 1)[0]!.replace(/^http:/, "https:");
    const title = clean(/<a\s+id="web_content_\d+"[^>]*>([\s\S]*?)<\/a>/i.exec(row)?.[1] ?? "");
    if (title && /^https:\/\/[\w.-]+\.cctv\.com\/\d{4}\/\d+\/\d+\/ARTI\w+\.shtml$/i.test(url)) out.push({ title, url });
  }
  if (!out.length && !/没有找到|未找到|没有搜到|抱歉|web_content_\d+/.test(html)) throw new Error("无法读取新闻列表");
  return out.slice(0, 10);
}

async function encyclopedia(lang: "zh" | "en", query: string, signal: AbortSignal): Promise<Link[]> {
  const base = `https://${lang}.wikipedia.org`;
  const data = JSON.parse(await read(`${base}/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=3`, signal));
  if (!Array.isArray(data.pages)) throw new Error("缺少条目列表");
  return data.pages.flatMap((item: { key?: string; title?: string }) => item.key && item.title
    ? [{ title: item.title, url: `${base}/wiki/${encodeURIComponent(item.key)}` }] : []);
}

async function medicine(subject: string, signal: AbortSignal): Promise<Link[]> {
  const xml = await read(`https://wsearch.nlm.nih.gov/ws/query?db=healthTopics&term=${encodeURIComponent(subject)}&retmax=2`, signal);
  if (!xml.includes("<nlmSearchResult>") || !/<count>\d+<\/count>/.test(xml)) throw new Error("医学主题查询失败");
  const topics = [...xml.matchAll(/<document\b[^>]*url="(https:\/\/medlineplus\.gov\/[^"?]+\.html)"[^>]*>\s*<content name="title">(.*?)<\/content>/g)]
    .map(([, url, title]) => ({ url: url!, title: clean(title!) }));
  if (!topics.length) return [];
  // 从主题页继续找发布机构的一手资料。目录不可读时仍交回主题页供正文读取器重试。
  const html = await read(topics[0]!.url, signal).catch(() => { signal.throwIfAborted(); return ""; });
  const terms = subject.toLowerCase().split(" ").filter((x) => x.length > 2);
  const references: Link[] = [];
  for (const [, url, text] of html.matchAll(/<a\b[^>]*href="(https:\/\/[\w.-]+\.gov\/[^"#]+)"[^>]*>([^<]+)<\/a>/gi)) {
    const title = clean(text!);
    if (!terms.some((term) => title.toLowerCase().includes(term))) continue;
    if (/^https:\/\/(?:clinicaltrials|pubmed|www\.ncbi|medlineplus)\./i.test(url!)) continue;
    references.push({ title, url: url!.replace(/&amp;/g, "&") });
  }
  return [...references.slice(0, 2), ...topics];
}

async function studies(query: string, signal: AbortSignal): Promise<Link[]> {
  const terms = query.match(/[a-z]{3,}/gi)?.slice(0, 4) ?? [];
  if (!terms.length) return [];
  const params = new URLSearchParams({ query: [...terms.map(t => `TITLE_ABS:"${t}"`), "SRC:MED", "HAS_ABSTRACT:Y"].join(" AND "), format: "json", pageSize: "3" });
  const data = JSON.parse(await read(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?${params}`, signal));
  if (!Array.isArray(data.resultList?.result)) throw new Error("缺少文献列表");
  return data.resultList.result.flatMap((item: { pmid?: string; title?: string }) => item.title && /^\d+$/.test(item.pmid ?? "")
    ? [{ title: item.title, url: `https://pubmed.ncbi.nlm.nih.gov/${item.pmid}/` }] : []);
}

async function space(query: string, signal: AbortSignal): Promise<Link[]> {
  const docs = JSON.parse(await read(`https://www.nasa.gov/wp-json/wp/v2/search?search=${encodeURIComponent(query)}&per_page=4`, signal));
  if (!Array.isArray(docs)) throw new Error("缺少文章列表");
  return docs.filter((row: Link) => row.title && row.url && /^https:\/\/[\w.-]+\.nasa\.gov\//.test(row.url));
}

export async function publicSearch(plan: PublicPlan, signal: AbortSignal): Promise<Link[][]> {
  const { zh, en, subject } = plan;
  const jobs: [string, Promise<Link[]>][] = [];
  if (plan.field === "health" && subject) jobs.push(["MedlinePlus", medicine(subject, signal)]);
  if (plan.field === "health" && en) jobs.push(["Europe PMC", studies(en, signal)]);
  if (plan.field === "space") {
    for (const q of new Set([en, subject || plan.entities[0]])) if (q) jobs.push(["NASA", space(q, signal)]);
  }
  if (zh) {
    const [first, second] = plan.keywords;
    // 长查询容易被地名和发布日期主导。先检索业务名及其短词，再加入完整条件。
    const newsQueries = new Set([plan.topic, zh]);
    if (plan.years.length > 1) {
      // 跨年比较在原有五次查询内给每年留一个位置，不能只检索第一个年份。
      const subject = [plan.topic, ...zh.split(" "), ...plan.keywords].find(word => /^\p{Script=Han}{2,16}$/u.test(word));
      if (subject) for (const y of plan.years) newsQueries.add(y + "年 " + subject);
    } else if (plan.years.length) {
      const terms = zh.split(" ").filter(term => /\p{Script=Han}{2}/u.test(term));
      if (terms.length > 1) newsQueries.add([terms[0], terms.at(-1), plan.years[0]].join(" "));
    }
    if (!plan.timeSensitive && first && plan.keywords[2]) newsQueries.add(first + " " + plan.keywords[2]);
    if (plan.timeSensitive) {
      if (plan.phrase) newsQueries.add(plan.phrase);
      if (plan.topic.length > 4) newsQueries.add(plan.topic.slice(0, 4));
      if (!plan.topic && first) newsQueries.add(first);
    }
    if (first && second) newsQueries.add([first, second].join(" "));
    for (const q of [...newsQueries].slice(0, 5)) if (q) jobs.push(["央视网", news(q, signal)]);
    jobs.push(["中文百科", encyclopedia("zh", zh, signal)]);
  }
  if (en) jobs.push(["英文百科", encyclopedia("en", en, signal)]);
  for (const name of plan.entities) {
    const zhName = /\p{Script=Han}/u.test(name);
    // 标准条目名可直接寻址；和目录命中一样，只有实际读到正文才能用于判断。
    const key = name.charAt(0).toUpperCase() + name.slice(1).replace(/ /g, "_");
    const url = `https://${zhName ? "zh" : "en"}.wikipedia.org/wiki/${encodeURIComponent(key)}`;
    jobs.push([zhName ? "中文百科" : "英文百科", Promise.resolve([{ title: name, url }])]);
  }
  const settled = await Promise.allSettled(jobs.map(([, task]) => task));
  signal.throwIfAborted();
  return settled.flatMap((result, i) => {
    const name = jobs[i]![0];
    if (result.status === "rejected") {
      console.warn(`[search] ${name} unavailable`);
      return [];
    }
    console.info(`[search] ${name} candidates=${result.value.length}`);
    return [result.value.map((row) => ({ title: row.title, url: row.url, foundBy: name }))];
  });
}
