/** 第二步：所有搜索词一起搜，挑出最可能有答案的网页，打开读正文。 */
import type { ExecutionBudget } from "../executionBudget.js";
import { normalizePublishedDate } from "../../../../shared/investigation/sourceDate.js";
import { canonicalizeUrl, isPublicHttpUrl } from "../publicWeb.js";
import { callProvider, configuredProviders, type SearchSource } from "../search/providers.js";
import { readPageText } from "../sourceContent.js";
import { relevantPassage } from "./passage.js";
import type { Page } from "./types.js";

/** 最多开几页；读到 enough 页后，剩下的慢网页只再等一小会儿。要查的点多，就多读几页。 */
const pageLimits = (points: number) => (points > 4 ? { most: 16, enough: 10 } : { most: 10, enough: 6 });
const STRAGGLER_MS = 1_500;
const MAX_PER_SITE = 2;

type Env = Record<string, string>;
type Hit = SearchSource & { score: number };

/** 每一路搜索都没有答复：不能当成“没有证据”。 */
export class SearchUnavailableError extends Error {
  constructor(readonly reasons: string[]) {
    super("search-unavailable");
    this.name = "SearchUnavailableError";
  }
}

const OFFICIAL = /(\.gov(\.cn)?|\.edu(\.cn)?|who\.int|iarc\.who\.int|chinacdc\.cn|npc\.gov\.cn)$/;
const CHECKS_FACTS = /(piyao\.org\.cn|cofacts\.tw|factcheck|snopes\.com)/;
/** 打开也读不到正文的地址：视频、跳转链接、要登录的平台。 */
const UNREADABLE = /(youtube\.com|bilibili\.com\/video|douyin\.com|facebook\.com|instagram\.com|google\.[a-z.]+\/(goto|url)|kuaishou\.com)/;

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^(www|m|wap)\./, ""); } catch { return ""; } };

function rank(lists: SearchSource[][]): Hit[] {
  const byUrl = new Map<string, Hit>();
  for (const list of lists) {
    list.forEach((source, index) => {
      const url = canonicalizeUrl(source.url);
      if (!url || !isPublicHttpUrl(url) || UNREADABLE.test(url)) return;
      const host = hostOf(url);
      const points = 1 / (index + 3);
      const known = byUrl.get(url);
      if (known) { known.score += points; return; }
      byUrl.set(url, { ...source, url, score: points + (OFFICIAL.test(host) ? 0.15 : 0) + (CHECKS_FACTS.test(host) ? 0.15 : 0) });
    });
  }
  const perSite = new Map<string, number>();
  return [...byUrl.values()].sort((a, b) => b.score - a.score).filter((hit) => {
    const host = hostOf(hit.url);
    const n = perSite.get(host) ?? 0;
    perSite.set(host, n + 1);
    return n < MAX_PER_SITE;
  });
}

async function searchAll(queries: string[], ctx: ExecutionBudget & { env: Env }): Promise<SearchSource[][]> {
  const providers = configuredProviders(ctx.env);
  const reasons: string[] = [];
  const lists = await Promise.all(queries.flatMap((query) => providers.map(async (provider) => {
    for (let attempt = 0; ; attempt += 1) {
      try { return await callProvider(provider, query, ctx); }
      catch (error) {
        ctx.signal?.throwIfAborted();
        // 握手阶段断开很常见，马上再试一次基本能通。
        if (attempt === 0 && /fetch failed|ECONNRESET|socket/i.test(String(error))) continue;
        reasons.push(`${provider.label}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    }
  })));
  const answered = lists.filter((list): list is SearchSource[] => list !== null);
  if (queries.length && !answered.length) throw new SearchUnavailableError([...new Set(reasons)]);
  return answered;
}

export async function gather(
  queries: string[],
  focus: string[],
  known: Page[],
  ctx: ExecutionBudget & { env: Env },
  onPage: (page: Page) => void,
): Promise<Page[]> {
  const limits = pageLimits(focus.length);
  const have = new Set(known.map((page) => page.url));
  const targets = rank(await searchAll(queries, ctx)).filter((hit) => !have.has(hit.url)).slice(0, limits.most);
  const signal = ctx.signal ?? new AbortController().signal;
  const pages: Page[] = [];
  let open = true;
  let enough: () => void = () => {};
  const readEnough = new Promise<void>((resolve) => { enough = resolve; });
  const reads = targets.map(async (hit) => {
    const read = await readPageText(hit.url, signal).catch(() => { ctx.signal?.throwIfAborted(); return null; });
    if (!open) return;
    // 打不开正文的网页不当证据：搜索摘要经常缺了“但是”后面那半句。
    if (!read) return;
    const page: Page = {
      url: hit.url,
      title: read.title || hit.title,
      site: hit.publisher || hostOf(hit.url),
      date: read.date || normalizePublishedDate(hit.publishedAt) || "",
      text: read.text,
      passage: relevantPassage(read.text, [...focus, ...queries]),
      truncated: read.truncated,
      retrievedAt: new Date().toISOString(),
    };
    pages.push(page);
    onPage(page);
    if (pages.length >= limits.enough) enough();
  });
  const all = Promise.all(reads);
  await Promise.race([all, readEnough.then(() => new Promise((resolve) => setTimeout(resolve, STRAGGLER_MS)))]);
  open = false;
  all.catch(() => {});
  ctx.signal?.throwIfAborted();
  return pages;
}
