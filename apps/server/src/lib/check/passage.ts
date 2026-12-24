/** 从一页正文里挑出和问题最相关的段落，省得把整页塞给模型。 */
const MAX_CHARS = 1_500;
const LEAD_CHARS = 160;

export function bigrams(text: string): Set<string> {
  const out = new Set<string>();
  const clean = text.toLowerCase().replace(/[\s\p{P}]/gu, "");
  for (let i = 0; i < clean.length - 1; i += 1) out.add(clean.slice(i, i + 2));
  return out;
}

export function splitSentences(text: string): string[] {
  return text.split(/(?<=[。！？!?；;\n])/).map((s) => s.trim()).filter((s) => s.length > 1);
}

export function relevantPassage(text: string, focus: string[]): string {
  if (text.length <= MAX_CHARS) return text;
  const wanted = new Map<string, number>();
  for (const f of focus) for (const g of bigrams(f)) wanted.set(g, (wanted.get(g) ?? 0) + 1);
  const sentences = splitSentences(text);
  const scores = sentences.map((s) => { let n = 0; for (const g of bigrams(s)) n += Math.min(2, wanted.get(g) ?? 0); return n / Math.sqrt(s.length + 20); });
  const keep = new Set<number>();
  let used = 0;
  for (let i = 0; i < sentences.length && used < LEAD_CHARS; i += 1) { keep.add(i); used += sentences[i]!.length; }
  const order = scores.map((score, i) => ({ score, i })).sort((a, b) => b.score - a.score);
  for (const { i, score } of order) {
    if (score <= 0 || used >= MAX_CHARS) break;
    // 前后各带一句：限制条件往往在紧挨着的那句里。
    for (const j of [i, i + 1, i - 1]) {
      if (j < 0 || j >= sentences.length || keep.has(j) || used + sentences[j]!.length > MAX_CHARS) continue;
      keep.add(j);
      used += sentences[j]!.length;
    }
  }
  let out = "";
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) { out += (last >= 0 && i !== last + 1 ? "\n……\n" : "") + sentences[i]; last = i; }
  return out;
}
