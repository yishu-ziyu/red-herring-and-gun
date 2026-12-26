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
  // 没有句号的长段也要分块评分，避免开头挤掉后面的相关内容。
  const sentences = splitSentences(text).flatMap((s) => s.length > MAX_CHARS ? s.match(/.{1,300}/gsu) ?? [] : [s]);
  if (!sentences.length) return text.slice(0, MAX_CHARS);
  const scores = sentences.map((s) => { let n = 0; for (const g of bigrams(s)) n += Math.min(2, wanted.get(g) ?? 0); return n / Math.sqrt(s.length + 20); });
  const keep = new Set<number>();
  let used = 0;
  const gap = "…";
  const order = scores.map((score, i) => ({ score, i })).sort((a, b) => b.score - a.score);
  const best = order[0]!;
  const leadLimit = best.score > 0 ? Math.min(400, MAX_CHARS - sentences[best.i]!.length - gap.length) : MAX_CHARS;
  for (let i = 0; i < sentences.length && used < LEAD_CHARS && used + sentences[i]!.length <= leadLimit; i += 1) {
    keep.add(i);
    used += sentences[i]!.length;
  }
  for (const { i, score } of order) {
    if (score <= 0 || used >= MAX_CHARS) break;
    // 前后各带一句：限制条件往往在紧挨着的那句里。
    for (const j of [i, i + 1, i - 1]) {
      if (j < 0 || j >= sentences.length || keep.has(j) || used + sentences[j]!.length > MAX_CHARS) continue;
      keep.add(j);
      used += sentences[j]!.length;
    }
  }
  if (!keep.size) return text.slice(0, MAX_CHARS);
  // 先保留限制条件，再按实际分段数算上省略号，超长时从相关性最低的句子减起。
  const selected = [...keep].sort((a, b) => a - b);
  for (const i of selected.slice(1)) if (!keep.has(i - 1)) used += gap.length;
  if (used > MAX_CHARS) {
    for (const i of selected.sort((a, b) => scores[a]! - scores[b]! || sentences[b]!.length - sentences[a]!.length)) {
      const neighbors = Number(keep.has(i - 1)) + Number(keep.has(i + 1));
      const saved = sentences[i]!.length + (1 - neighbors) * gap.length;
      if (saved <= 0) continue;
      keep.delete(i);
      used -= saved;
      if (used <= MAX_CHARS) break;
    }
  }
  let out = "";
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) { out += (last >= 0 && i !== last + 1 ? gap : "") + sentences[i]; last = i; }
  return out;
}
