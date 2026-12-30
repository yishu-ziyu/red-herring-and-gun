/** 第零步：把用户给的东西读成文字。图片读出字，链接打开读正文。读不出来就说读不出来，不假装查过。 */
import type { ExecutionBudget } from "../executionBudget.js";
import { MAX_IMAGES } from "../../../../shared/limits.js";
import { canonicalizeUrl } from "../publicWeb.js";
import { callJson } from "../providerRouter.js";
import { readPageText } from "../sourceContent.js";
import type { Page } from "./types.js";

const MAX_LINKS = 3;
/** 原话、图片里读出的字和链接里的文章，合起来最多给模型这么多。 */
const MAX_PROMPT_CHARS = 20_000;
const IMAGE_TIMEOUT_MS = 60_000;
// 路径、查询和片段允许中文。句读或空白结束链接，避免把网址里的字当成另一条说法。
const URL_RE = /https?:\/\/[^\s\u3000-\u303f\uff00-\uffef"'<>“”‘’/?#\p{Script=Han}]+(?:[/?#][^\s\u3000-\u303f\uff00-\uffef"'<>“”‘’]*)?/gu;

export class UnreadableMaterialError extends Error {
  constructor(readonly what: "image" | "link") {
    super(`unreadable-${what}`);
    this.name = "UnreadableMaterialError";
  }
}

export type ReadInput = {
  /** 页面上显示的原话。 */
  message: string;
  /** 用户另写的问题。图片文字仍保留在 message 中，供定位引用。 */
  typedWithImage?: string;
  /** 原话里的链接打开后的网页。passage 先是全文，拆出要查的点以后才挑段落。 */
  linkedPages: Page[];
  missingArticle?: boolean;
  /** 有一部分没读出来时，页面上要写明的那句话。 */
  notice?: string;
};

const schema = {
  type: "object",
  properties: { text: { type: "string" }, scene: { type: "string" } },
  required: ["text", "scene"],
};
const system = `读图片，不判断真假。
text：图里能看见的文字，按阅读顺序逐字抄。聊天记录保留谁说的；界面按钮、时间栏、水印不抄。没有字就留空。
scene：没有字、或者画面本身就是要人相信的内容时，用一句话写画面里有什么；不猜图里看不见的事。`;

async function readImages(images: string[], ctx: ExecutionBudget & { env: Record<string, string> }): Promise<string> {
  const read = () => callJson<{ text: string; scene: string }>({
    step: "vision", system, schema, images, env: ctx.env, signal: ctx.signal, maxTokens: 6000,
    deadlineMs: Math.min(ctx.deadlineMs ?? Infinity, Date.now() + IMAGE_TIMEOUT_MS),
    user: images.length > 1 ? `按顺序读这 ${images.length} 张图。` : "读这张图。",
  });
  // 读图服务偶尔失败一次，重试一次再算读不出来。
  const { text, scene } = await read().catch((error) => {
    ctx.signal?.throwIfAborted();
    console.warn("[check] 读图失败，重试一次", error);
    return read();
  });
  return [text.trim(), scene.trim() && `（画面：${scene.trim()}）`].filter(Boolean).join("\n");
}

const joined = (message: string, linkedPages: Page[]) => [message, ...linkedPages.map((page) => `【链接里的文章：${page.title}】\n${page.passage}`)].join("\n\n");
/** 给模型看的：原话，带链接时后面接上链接里的文章。 */
export const promptOf = (message: string, linkedPages: Page[]) => joined(message, linkedPages).slice(0, MAX_PROMPT_CHARS);

export async function readInput(pasted: string, images: string[], ctx: ExecutionBudget & { env: Record<string, string> }): Promise<ReadInput> {
  const own = pasted.trim();
  const distinct = new Map<string, string>();
  for (const raw of own.match(URL_RE) ?? []) {
    const key = canonicalizeUrl(raw);
    if (!key || distinct.has(key)) continue;
    // 去重键会省略尾斜杠。实际打开时保留用户给出的路径，避免多一次跳转或读取另一篇文章。
    const target = new URL(key);
    target.pathname = new URL(raw).pathname;
    distinct.set(key, target.href);
  }
  const links = [...distinct.values()];
  const urls = links.slice(0, MAX_LINKS);
  const signal = ctx.signal ?? new AbortController().signal;
  const [seen, reads] = await Promise.all([
    images.length ? readImages(images.slice(0, MAX_IMAGES), ctx).catch(() => { ctx.signal?.throwIfAborted(); return ""; }) : "",
    Promise.all(urls.map((url) => readPageText(url, signal).catch(() => { ctx.signal?.throwIfAborted(); return null; }))),
  ]);
  const linkedPages = reads.flatMap((read, i): Page[] => read ? [{
    url: urls[i]!, title: read.title || urls[i]!, site: new URL(urls[i]!).hostname.replace(/^www\./, ""), date: read.date,
    text: read.text, passage: read.text, truncated: read.truncated, retrievedAt: new Date().toISOString(),
  }] : []);

  const words = own.replace(URL_RE, "").trim();
  if (!words && !seen && !linkedPages.length) throw new UnreadableMaterialError(images.length ? "image" : "link");
  const missing = [images.length && !seen ? "图片没读出来" : "", urls.length > linkedPages.length ? `${urls.length > 1 ? "有链接" : "链接"}打不开` : ""].filter(Boolean);
  // 只贴了链接：页面上显示那篇文章的标题，不只显示一串网址。
  const message = [words ? own : "", seen, !words && !seen ? linkedPages.map((page) => page.title).join("\n") : ""].filter(Boolean).join("\n\n");
  const tooLong = joined(message, linkedPages).length > MAX_PROMPT_CHARS || linkedPages.some((page) => page.truncated);
  const notice = [
    links.length > MAX_LINKS ? `只尝试打开前 ${MAX_LINKS} 个不同的链接，其余 ${links.length - MAX_LINKS} 个已跳过。` : "",
    missing.length ? `${missing.join("，")}，只按读到的部分查。` : "",
    tooLong ? "内容太长，后面的部分没有查。" : "",
  ].join("");
  return {
    message,
    ...(words && seen ? { typedWithImage: own } : {}),
    linkedPages,
    missingArticle: !!urls.length && !linkedPages.length && /这篇|该文|文中|这条链接|这个链接|这网页|this (?:link|article|page)/i.test(words),
    ...(notice ? { notice } : {}),
  };
}
