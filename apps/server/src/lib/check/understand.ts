/** 第一步：这段话要人相信什么，去哪儿能查到。不判断真假。 */
import { callJson } from "../providerRouter.js";
import type { ExecutionBudget } from "../executionBudget.js";
import type { Point, PointKind, Understanding } from "./types.js";

const MAX_POINTS = 4;
const MAX_QUERIES = 8;

const schema = {
  type: "object",
  properties: {
    points: {
      type: "array",
      items: {
        type: "object",
        properties: {
          quote: { type: "string" },
          claim: { type: "string" },
          kind: { type: "string", enum: ["fact", "forecast", "opinion", "private"] },
          main: { type: "boolean" },
        },
        required: ["quote", "claim", "kind", "main"],
      },
    },
    queries: { type: "array", items: { type: "string" } },
  },
  required: ["points", "queries"],
};

const system = `有人收到一段话，想知道能不能信。你先不判断真假，只找出要查的点，再写搜索词。

points：这段话里，读者会分别相信或不信的点，1 到 ${MAX_POINTS} 个。
- 一个意思只算一点，不拆成碎片。只有原话确实说了几件能各自成立的事，才分开。
- “千万别买”“转给家人”这类劝告不单列。但叫人用偏方、停药、不打针、不去医院、转钱、填账号这类做法一定要查：算 fact，claim 写成“这么做有用”或“这么做没事”。同一件事的理由和做法合成一点。
- quote：从原话里逐字抄一段连续的字，能让人一眼看出说的是哪儿。
- claim：离开原话也能看懂的完整说法。补上原话能看出的人、地方、时间，原话没写日期就说“最近”，不要自己填；保留“都、一定、已经证实”这类轻重词；原话没说“一律、全部”，就不要加上。
- kind：fact 是能查的事实；forecast 是还没发生的事；opinion 是评价、猜别人的动机，没有真假；private 是没有公开记录、外人查不到的事（没写明是哪里、是谁的身边事也算）。
- main：这段话最想让人相信的点填 true，并列的几件事都填 true。

queries：3 到 ${MAX_QUERIES} 条搜索词，合起来要覆盖每个 fact 点。像人在搜索框里打的那样短，不带预设答案。
- 至少一条去找能拍板的一方：发布规定的机构、法规原文、做研究的机构。
- 至少一条去找有没有人已经核实过。
- 说的是具体事件时，写上地点、时间。
- 没有 fact 或 forecast 点就给空数组。`;

function locateQuote(message: string, quote: string): string {
  const q = quote.trim();
  if (q && message.includes(q)) return q;
  const squash = (s: string) => s.replace(/[\s\p{P}]/gu, "");
  const target = squash(q);
  if (!target) return "";
  // 模型抄漏标点时，按去掉标点后的字对回原话。
  const at: number[] = [];
  let flat = "";
  for (let i = 0; i < message.length; i += 1) if (squash(message[i]!)) { flat += message[i]; at.push(i); }
  const start = flat.indexOf(target);
  return start < 0 ? "" : message.slice(at[start]!, at[start + target.length - 1]! + 1);
}

/** 模型没跑通时：整段当成一点去搜，查证照常继续。 */
export function wholeMessageAsPoint(message: string): Understanding {
  const text = message.replace(/\s+/g, " ").trim();
  return { points: [{ id: "p1", quote: message.trim(), claim: text.slice(0, 200), kind: "fact", main: true }], queries: [text.slice(0, 60)] };
}

export async function understand(message: string, today: string, ctx: ExecutionBudget & { env: Record<string, string> }): Promise<Understanding> {
  const { output } = await callJson({
    agentId: "understand", system, schema, env: ctx.env, signal: ctx.signal, deadlineMs: ctx.deadlineMs, maxTokens: 6000,
    user: `今天是 ${today}。\n\n原话：\n${message.slice(0, 4000)}`,
  });
  const seen = new Set<string>();
  const points: Point[] = [];
  for (const raw of output.points as Array<{ quote: string; claim: string; kind: PointKind; main: boolean }>) {
    const claim = raw.claim.trim();
    if (!claim || seen.has(claim) || points.length >= MAX_POINTS) continue;
    seen.add(claim);
    points.push({ id: `p${points.length + 1}`, quote: locateQuote(message, raw.quote), claim, kind: raw.kind, main: raw.main });
  }
  if (!points.length) return wholeMessageAsPoint(message);
  if (!points.some((p) => p.main)) points[0]!.main = true;
  const queries = [...new Set((output.queries as string[]).map((q) => q.trim()).filter(Boolean))].slice(0, MAX_QUERIES);
  if (points.every((p) => p.kind === "opinion" || p.kind === "private")) return { points, queries: [] };
  return { points, queries: queries.length ? queries : points.map((p) => p.claim.slice(0, 60)) };
}
