import { fetchPage } from "../publicWeb.js";
import type { SearchSource } from "./providers.js";

type Topics = {
  field: "health" | "space" | "general";
  zh: string;
  en: string;
  subject: string;
};

const ready = Symbol("validated public topics");
export type PublicPlan = Readonly<Topics> & { readonly entities: readonly string[]; readonly [ready]: true };

/** 入口与实际发往目录的词使用同一套清洗，避免有计划却发不出任何请求。 */
export function publicPlan(raw: Partial<Topics> & { entities?: readonly string[] }, queries: string[]): PublicPlan | undefined {
  const field = raw.field ?? "general";
  const candidates = queries.map(topic).filter(Boolean);
  const zh = topic(raw.zh) || candidates.find(q => /\p{Script=Han}/u.test(q)) || "";
  const subject = topic(raw.subject);
  const en = topic(raw.en) || candidates.find(q => /^[a-z][a-z0-9 -]*$/i.test(q)) || subject;
  if (!zh && !en) return undefined;
  const entities = [...new Set((raw.entities?.length ? raw.entities : [subject]).map(topic).filter(q => /\p{L}/u.test(q)))].slice(0, 3);
  return { field, zh, en, subject, entities, [ready]: true };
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
  return out.slice(0, 5);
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
  if (plan.field === "space" && en) jobs.push(["NASA", space(en, signal)]);
  if (zh) {
    const [name, ...conditions] = zh.split(" ");
    // 长查询容易漏掉同时包含金额和年龄的报道，优先分开搜最重要的两个条件。
    const numbers = conditions.filter(c => /\d/.test(c));
    const newsQueries = numbers.length ? numbers.slice(0, 2).map(c => `${name} ${c}`) : [zh];
    for (const q of new Set(newsQueries)) jobs.push(["央视网", news(q, signal)]);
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
