/** 第二步：所有搜索词一起搜，挑出最可能有答案的网页，打开读正文。 */
import type { ExecutionBudget } from "../executionBudget.js";
import { dateFromUrl, normalizePublishedDate } from "../../../../shared/investigation/sourceDate.js";
import { canonicalizeUrl, isPublicHttpUrl } from "../publicWeb.js";
import { callProvider, configuredProviders, type SearchSource } from "../search/providers.js";
import { readPageText } from "../sourceContent.js";
import { publicPlan, publicSearch, type PublicPlan } from "../search/publicSearch.js";
import { bigrams, relevantPassage, searchWord } from "./passage.js";
import type { Page } from "./types.js";

/** 最多开几页；读到 enough 页后，剩下的慢网页只再等一小会儿。要查的点多，就多读几页。 */
const pageLimits = (points: number) => (points > 4 ? { most: 16, enough: 10 } : { most: 10, enough: 6 });
const STRAGGLER_MS = 1_200;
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

function rank(lists: SearchSource[][], have: Set<string>, focus: string[] = [], plan?: PublicPlan): Hit[] {
  const entities = plan?.entities ?? [];
  const keywords = plan?.keywords ?? [];
  // 同站只取少量网页。英文标题命中点名对象时也应优先，不能只看目录返回次序。
  const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .map(searchWord);
  const names = [...new Set([plan?.subject ?? "", ...entities])]
    .filter(name => /^[a-z][a-z0-9 -]{2,}$/i.test(name)).map(words);
  const topicPairs = bigrams(plan?.topic || "");
  const anchorPairs = [...new Set(keywords.flatMap(word => [...bigrams(word)]))];
  const constraints = new Set(focus.join(" ").match(/\d+(?:\.\d+)?(?:周岁|岁|元|年|月|日|毫克|克|%)/g) ?? []);
  const byUrl = new Map<string, Hit>();
  for (const list of lists) {
    list.forEach((source, index) => {
      const url = canonicalizeUrl(source.url);
      if (!url || have.has(url) || !isPublicHttpUrl(url) || UNREADABLE.test(url)) return;
      const host = hostOf(url);
      const matched = keywords.filter(word => source.title.includes(word)).length;
      const title = bigrams(source.title);
      const topicMatches = anchorPairs.filter(g => title.has(g)).length;
      if (source.foundBy === "央视网" && keywords.length && !topicMatches) return;
      const business = [...topicPairs].filter(pair => title.has(pair)).length;
      if (source.foundBy === "央视网" && plan?.timeSensitive && topicPairs.size >= 3 && business < 2 && matched < 3) return;
      const points = 1 / (index + 3);
      const known = byUrl.get(url);
      if (known) { known.score += points; return; }
      const overlap = [...constraints].filter(term => source.title.includes(term)).length;
      const published = dateFromUrl(url) || normalizePublishedDate(source.publishedAt);
      const ageDays = published ? Math.max(0, (Date.now() - Date.parse(published)) / 86_400_000) : Infinity;
      const freshness = plan?.timeSensitive ? 0.5 / (1 + ageDays / 180) : 0;
      // 历史问题优先打开当期且同主题的网页，不能按年代代替原句复核。
      const years = plan?.years ?? [];
      const namedYear = years.some(year => source.title.includes(year + "年"));
      const publishedInYear = years.some(year => published?.startsWith(year));
      const inPeriod = (matched || business) && !plan?.timeSensitive ? (namedYear ? 1.5 : publishedInYear ? 1 : 0) : 0;
      const weight = (host.endsWith(".wikipedia.org") ? -0.14 : 0) + freshness + inPeriod + Math.min(3, matched) * 0.28 + Math.min(6, topicMatches) * 0.24 + Math.min(4, business) * 0.35;
      byUrl.set(url, { ...source, url, score: points + weight + Math.min(overlap, 2) * 0.12 + (OFFICIAL.test(host) ? 0.15 : 0) + (CHECKS_FACTS.test(host) ? 0.15 : 0) });
    });
  }
  const exact = new Set(entities.map(name => name.toLowerCase()));
  for (const hit of byUrl.values()) {
    if (exact.has(hit.title.toLowerCase())) hit.score += 0.5;
    else if (names.length) {
      const title = new Set(words(hit.title));
      if (names.some(name => name.every(word => title.has(word)))) hit.score += 0.35;
    }
  }
  const perSite = new Map<string, number>();
  return [...byUrl.values()].sort((a, b) => b.score - a.score).filter((hit) => {
    const host = hostOf(hit.url);
    const n = perSite.get(host) ?? 0;
    const limit = (plan?.timeSensitive || plan?.years.length) && host.endsWith(".cctv.com") ? 5 : MAX_PER_SITE;
    if (n >= limit && (n >= limit + exact.size || !exact.has(hit.title.toLowerCase()))) return false;
    perSite.set(host, n + 1);
    return true;
  });
}

async function searchAll(queries: string[], have: Set<string>, most: number, ctx: ExecutionBudget & { env: Env }): Promise<SearchSource[][]> {
  const providers = configuredProviders(ctx.env);
  const reasons: string[] = [];
  const round = new AbortController();
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, round.signal]) : round.signal;
  // 首词让每家都搜，其他词轮换两家。保留原顺序，避免响应快慢改变同分排名。
  const jobs = queries.flatMap((query, i) => providers.map((provider, j) => ({
    query, provider, first: i === 0 || (j + i) % providers.length < 2,
    list: null as SearchSource[] | null,
  })));
  type Job = typeof jobs[number];
  async function run(job: Job) {
    for (let attempt = 0; ; attempt += 1) {
      try { job.list = await callProvider(job.provider, job.query, { ...ctx, signal }); return; }
      catch (error) {
        if (signal.aborted) return;
        if (attempt === 0 && /fetch failed|ECONNRESET|socket/i.test(String(error))) continue;
        reasons.push(`${job.provider.label}: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
  }
  const answers = () => jobs.flatMap(({ list, provider }) => list ? [list.map(row => ({ ...row, foundBy: provider.label }))] : []);
  function covered() {
    if (providers.length < 2) return false;
    const candidates = rank(answers(), have);
    if (candidates.length < most) return false;
    const urls = new Set(candidates.map((hit) => hit.url));
    const useful = jobs.filter(({ list }) => list?.some(({ url }) => urls.has(canonicalizeUrl(url) ?? "")));
    return new Set(useful.map((job) => job.query)).size === queries.length
      && new Set(useful.map((job) => job.provider)).size >= 2;
  }

  const pending = new Set<Promise<void>>();
  function start(first: boolean) {
    for (const job of jobs) {
      if (job.first !== first) continue;
      const task = run(job).finally(() => pending.delete(task));
      pending.add(task);
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    start(true);
    let expanded = !jobs.some((job) => !job.first);
    let cutoff = Date.now() + STRAGGLER_MS;
    let enough = false;
    while (pending.size || !expanded) {
      ctx.signal?.throwIfAborted();
      if (!enough && covered()) {
        enough = true;
        cutoff = Date.now() + STRAGGLER_MS;
      }
      if (!pending.size || Date.now() >= cutoff) {
        if (enough) break;
        start(false);
        expanded = true;
        cutoff = Infinity;
      }
      if (cutoff === Infinity) await Promise.race(pending);
      else {
        const wake = new Promise<void>((resolve) => { timer = setTimeout(resolve, cutoff - Date.now()); });
        await Promise.race([...pending, wake]);
        clearTimeout(timer);
      }
    }
    ctx.signal?.throwIfAborted();
    const answered = answers();
    if (queries.length && !answered.length) throw new SearchUnavailableError([...new Set(reasons)]);
    return answered;
  } finally {
    clearTimeout(timer);
    round.abort();
  }
}

export async function gather(
  queries: string[],
  focus: string[],
  known: Page[],
  ctx: ExecutionBudget & { env: Env; plan: PublicPlan },
  onPage: (page: Page) => void,
): Promise<Page[]> {
  queries = [...new Set(queries.map((query) => query.trim()).filter(Boolean))];
  const limits = pageLimits(focus.length);
  const have = new Set(known.map((page) => canonicalizeUrl(page.url) ?? page.url));
  const mode = ctx.env.SEARCH_MODE;
  const plan = ctx.plan;
  let lists: SearchSource[][] = [];
  if (mode !== "public") {
    try { lists = await searchAll(queries, have, limits.most, ctx); }
    catch (error) {
      if (mode !== "fallback" || !(error instanceof SearchUnavailableError)) throw error;
    }
  }
  const targets = rank(lists, have, focus, plan);
  if (targets.length) {
    const pages = await readTargets(targets.slice(0, limits.most), focus, queries, ctx, onPage);
    if (pages.length) return pages;
    if (mode !== "fallback") throw new SearchUnavailableError(["候选网页均未读到正文"]);
    for (const attempted of targets.slice(0, limits.most)) have.add(attempted.url);
  }
  if (mode !== "public" && mode !== "fallback") return [];
  const signal = ctx.signal ?? new AbortController().signal;
  // 目录有响应、找到了候选、读到了正文是三个不同条件。一次放宽检索，仍然只用公开主题。
  const wider = publicPlan({ field: plan.field, timeSensitive: plan.timeSensitive, zh: plan.zh.split(" ")[0] ?? "", en: plan.subject || plan.en.split(" ").slice(0, 2).join(" "), subject: plan.subject }, []);
  let responded = false;
  let unreadable = targets.length > 0;
  for (const attempt of [plan, wider]) {
    if (!attempt || (attempt === wider && (ctx.deadlineMs ?? Infinity) - Date.now() < 15_000)) break;
    signal.throwIfAborted();
    const extra = await publicSearch(attempt, signal);
    responded ||= extra.length > 0;
    const candidates = rank(extra, have, focus, attempt).slice(0, limits.most);
    if (!candidates.length) continue;
    const pages = await readTargets(candidates, focus, queries, { ...ctx, plan: attempt }, onPage);
    if (pages.length) return pages;
    unreadable = true;
    for (const failed of candidates) have.add(failed.url);
  }
  if (unreadable || !responded) throw new SearchUnavailableError([unreadable ? "候选网页均未读到正文" : "公开检索暂时不可用"]);
  return [];
}

async function readTargets(
  targets: Hit[], focus: string[], queries: string[],
  ctx: ExecutionBudget & { plan: PublicPlan }, onPage: (page: Page) => void,
): Promise<Page[]> {
  const { plan } = ctx;
  const limits = pageLimits(focus.length);
  const round = new AbortController();
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, round.signal]) : round.signal;
  signal.throwIfAborted();
  const pages: Page[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish!: () => void;
  const enough = new Promise<void>((resolve) => { finish = resolve; });
  const reads = targets.map(async (hit) => {
    let url = hit.url;
    const open = (target: string) => readPageText(target, signal).catch(() => { ctx.signal?.throwIfAborted(); return null; });
    let read = await open(url);
    // 英文百科的复数条目有时只返回重定向提示。若原条目没有正文，才试读单数候选。
    if (!read && !signal.aborted && plan.entities.includes(hit.title) && /^https:\/\/en\.wikipedia\.org\/wiki\/[A-Za-z_]{2,}[^sui]s$/.test(url)) {
      url = url.slice(0, -1);
      read = await open(url);
    }
    if (signal.aborted) return;
    // 打不开正文的网页不当证据：搜索摘要经常缺了“但是”后面那半句。
    if (!read) return;
    const page: Page = {
      url,
      title: read.title || hit.title,
      site: hit.publisher || hostOf(url),
      date: read.date || normalizePublishedDate(hit.publishedAt) || "",
      text: read.text,
      passage: relevantPassage(read.text, [...focus, ...queries, plan.en, plan.zh]),
      foundBy: hit.foundBy,
      truncated: read.truncated,
      retrievedAt: new Date().toISOString(),
    };
    pages.push(page);
    onPage(page);
    if (pages.length === limits.enough) {
      clearTimeout(timer);
      timer = setTimeout(finish, STRAGGLER_MS);
    } else if (pages.length === 3 && !plan.timeSensitive && plan.entities.every(entity => pages.some(p =>
      p.title.toLowerCase().includes(entity.toLowerCase())))) {
      timer = setTimeout(finish, 4_000);
    }
  });
  try {
    await Promise.race([Promise.all(reads), enough]);
    ctx.signal?.throwIfAborted();
  } finally {
    clearTimeout(timer);
    round.abort();
  }
  return pages;
}
