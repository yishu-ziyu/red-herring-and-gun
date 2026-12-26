/** 读一个公开网页的正文：先直接读，正文太短再走转读服务。 */
import { fetchPage, isPublicHttpUrl, UnreachablePageError } from "./publicWeb.js";
import { isBlockedUrl } from "./ssrfGuard.js";
import { dateFromHtml, dateFromUrl } from "../../../shared/investigation/sourceDate.js";

const MAX_CHARS = 12_000;
const JINA_TIMEOUT_MS = 12_000;
const JINA_MAX_BYTES = 64_000;
const MIN_CONTENT_CHARS = 200;
const SHORT_PAGE_CHARS = 600;
const ACCESS_WALL = /sina visitor system|登录后查看|登录可见|登录后可见|请先登录|需要登录|sign in to continue|log in to continue|\bpassport\.[a-z0-9-]+\.(?:com|cn|net)\b|captcha|access denied|verify you are human/i;

/** 跨境线路在握手阶段常被断开，马上再试一次基本能通。 */
const DROPPED = "connection-dropped";

type Attempt = { ok: true; text: string; date?: string } | { ok: false; reason: string };

const ENTITIES: Record<string, string> = { nbsp: " ", ensp: " ", emsp: " ", thinsp: "", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", mdash: "—", hellip: "…", middot: "·" };
function stripTags(html: string): string {
  return html
    .replace(/<\/?(?:br|p|div|section|li|dt|dd|h[1-6]|blockquote|tr|td|th)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
    .replace(/[ \t　]+/g, " ")
    .trim();
}

// 只让最外层列表参与整块匹配，保留嵌套的条目和换行。否则第一个内层结束标签会截掉外层后续条目。
function flattenLists(html: string) {
  const stack: string[] = [];
  return html.replace(/<(\/?)(ul|ol|dl)\b[^>]*>/gi, (tag, close, kind) => {
    const name = kind.toLowerCase();
    if (!close) {
      stack.push(name);
      return stack.length === 1 ? tag : "\n";
    }
    if (stack[stack.length - 1] !== name) return "\n";
    stack.pop();
    return stack.length ? "\n" : tag;
  });
}

function extractArticleText(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|template|iframe|header|footer|nav|aside|form|select|button)\b[\s\S]*?<\/\1>/gi, "");
  const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(cleaned)?.[1] ?? "");
  // Related-link lists ("·标题 2014年10月15日") look like paragraphs but are not article text.
  const isLinkLine = (t: string) => /^[·•]/.test(t) || /\d{4}[-年]\d{1,2}[-月]\d{1,2}日?$/.test(t) && t.length < 60;
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(cleaned)?.[1] ?? cleaned;
  const plain = (s: string) => stripTags(s).replace(/\s+/g, " ");
  const blocks = new Set<string>();
  const articles = body.match(/<article\b[^>]*>[\s\S]*?<\/article>/gi);
  const article = articles?.length === 1 && plain(articles[0]!).length >= SHORT_PAGE_CHARS ? articles[0]! : body;
  // 按整组判断导航，正文列表中也可能有带链接的短条目。
  const content = flattenLists(article)
    .replace(/<(section|div)\b[^>]*(?:role=["']navigation["']|(?:id|class)=["'](?:toc|table-of-contents)\b)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(ul|ol)\b([^>]*)>([\s\S]*?)<\/\1>/gi, (all, _tag, attrs, inner) => {
      if (/\b(?:nav|navigation|menu|breadcrumb|pagination|social|share)\b/i.test(attrs)) return "";
      const outside = plain(inner.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ""));
      return /<a\b/i.test(inner) && !/[\p{L}\p{N}]/u.test(outside) ? "" : all;
    });
  const tags = /<(p|h[1-6]|blockquote|ul|ol|dl|caption|tr)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const pick = (tag: string, inner: string) => {
    const kind = tag.toLowerCase();
    if (kind === "tr") {
      const cells = inner.split(/<t[hd]\b[^>]*>/i).slice(1).map(plain);
      if (cells.some(Boolean)) blocks.add(cells.join("\t"));
    } else if (/^(ul|ol|dl)$/.test(kind)) {
      // 制表符标明列表项，方便摘录时回找标题和引导句。
      const items = inner.split(/<(?:li|dt|dd)\b[^>]*>/i).slice(1).map(plain).filter(Boolean);
      if (items.length) blocks.add([...new Set(items)].map((item) => `\t${item}`).join("\n"));
    } else {
      const line = plain(inner);
      if (line && !isLinkLine(line) && (kind !== "p" || line.length >= 12 || /[:：]$/.test(line))) blocks.add(line);
    }
  };
  for (const [, tag, inner] of content.matchAll(tags)) pick(tag, inner);
  let text = [...blocks].join("\n");
  if (text.length < MIN_CONTENT_CHARS) {
    // 缺少段落标签时，按原位置补入块之间的正文，保留已识别的列表和表格。
    blocks.clear();
    const fill = (html: string) => {
      for (const line of stripTags(html.replace(/<\/(div|section|article)>/gi, "\n")).split("\n")) {
        const value = line.trim();
        if (value.length >= 12 && !isLinkLine(value)) blocks.add(value);
      }
    };
    let offset = 0;
    for (const match of content.matchAll(tags)) {
      fill(content.slice(offset, match.index));
      pick(match[1], match[2]);
      offset = match.index + match[0].length;
    }
    fill(content.slice(offset));
    text = [...blocks].join("\n");
  }
  return (title ? `${title}\n\n${text}` : text).trim();
}

/**
 * 转读服务返回整页 Markdown，导航、推荐阅读、评论区都在里面，常把一篇几百字的新闻撑过字数上限，
 * 被截断的正文又不能用来支持或反驳。只留正文样子的行。
 */
function cleanReaderText(markdown: string): string {
  return markdown
    .split("\n")
    .map((line) => {
      const withoutImages = line.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
      const links = withoutImages.match(/\[[^\]]*\]\([^)]*\)/g) ?? [];
      const text = withoutImages.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^[\s*#>|-]+/, "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
      const outsideLinks = withoutImages.replace(/\[[^\]]*\]\([^)]*\)/g, "").replace(/[\s*#>|·•\-]+/g, "");
      // A line that is only a link (menu item, related headline) is not article text.
      if (links.length > 0 && outsideLinks.length < 10) return "";
      return text;
    })
    // Login prompts and widget labels are short and have no sentence punctuation; article sentences do.
    .filter((line) => line.length >= 40 || (line.length >= 12 && /[。！？!?]/.test(line)))
    .join("\n");
}

function failure(error: unknown, parent: AbortSignal): Attempt {
  parent.throwIfAborted();
  if (error instanceof UnreachablePageError) return { ok: false, reason: error.reason };
  const code = (error as { code?: string })?.code ?? "";
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, reason: /ECONNRESET|EPIPE|socket hang up|socket disconnected/i.test(code + message) ? DROPPED : message.slice(0, 80) };
}

function judgeContent(content: string): Attempt {
  if (ACCESS_WALL.test(content.slice(0, 3000))) return { ok: false, reason: "access-wall" };
  if (content.length < MIN_CONTENT_CHARS) return { ok: false, reason: "too-short" };
  if (content.length < SHORT_PAGE_CHARS && /正在阅读[：:]|ICP备/.test(content) && !/[。！？]/.test(content)) {
    return { ok: false, reason: "no-article" };
  }
  return { ok: true, text: content };
}

async function readDirect(url: string, parent: AbortSignal, retry = true): Promise<Attempt> {
  try {
    const res = await fetchPage(url, { signal: parent });
    if (res.status < 200 || res.status >= 300) return { ok: false, reason: `HTTP ${res.status}` };
    const type = String(res.headers["content-type"] || "");
    if (type && !/html|xml|text\/plain/i.test(type)) return { ok: false, reason: "not-a-page" };
    const date = dateFromHtml(res.text);
    return { ...judgeContent(extractArticleText(res.text)), ...(date ? { date } : {}) };
  } catch (error) {
    const result = failure(error, parent);
    if (retry && !result.ok && result.reason === DROPPED) return readDirect(url, parent, false);
    return result;
  }
}

async function readViaJina(url: string, parent: AbortSignal, timeoutMs = JINA_TIMEOUT_MS): Promise<Attempt> {
  try {
    const res = await fetchPage(`https://r.jina.ai/${encodeURIComponent(url)}`, { signal: parent, timeoutMs, maxBytes: JINA_MAX_BYTES, headers: { Accept: "text/plain" } });
    if (res.status < 200 || res.status >= 300) return { ok: false, reason: `HTTP ${res.status}` };
    const text = res.text;
    const returnedUrl = text.match(/^URL Source:\s*(https?:\/\/\S+)/m)?.[1];
    if (returnedUrl && isBlockedUrl(returnedUrl)) return { ok: false, reason: "blocked-url" };
    if (/^Warning:.*(?:[45]\d\d|error)/im.test(text)) return { ok: false, reason: "refused" };
    const start = text.search(/^Markdown Content:\s*$/m);
    return judgeContent(cleanReaderText(start >= 0 ? text.slice(start).replace(/^Markdown Content:\s*/, "") : text));
  } catch (error) {
    return failure(error, parent);
  }
}

type PageText = { title: string; text: string; truncated: boolean; /** 网页自己写的发布日期；没写就空着，不猜。 */ date: string };

/** 读不到正文时返回 null。 */
export async function readPageText(url: string, signal: AbortSignal): Promise<PageText | null> {
  if (!isPublicHttpUrl(url)) return null;
  const direct = await readDirect(url, signal);
  let content = direct.ok ? direct.text : "";
  // 直接读到的字太少，多半是正文靠脚本渲染；转读服务常能读到更多。
  if (content.length < SHORT_PAGE_CHARS) {
    // 有可读的短正文时，转读只是补充，避免它拖住所有已经成功的页面。
    const reader = await readViaJina(url, signal, content ? 2_500 : JINA_TIMEOUT_MS);
    if (reader.ok && reader.text.length > content.length) content = reader.text;
  }
  if (!content) return null;
  const [first = "", ...rest] = content.slice(0, MAX_CHARS).split("\n\n");
  const hasTitle = rest.length > 0 && first.length < 120;
  return { title: hasTitle ? first.trim() : "", text: hasTitle ? rest.join("\n\n") : content.slice(0, MAX_CHARS), truncated: content.length > MAX_CHARS, date: dateFromUrl(url) ?? ("date" in direct ? direct.date : undefined) ?? "" };
}
