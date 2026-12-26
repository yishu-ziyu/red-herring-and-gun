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
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z]{2,}|\d+(?:\.\d+)?/g) ?? []);
  // 英文按整词匹配，中文正文沿用原来的双字评分（包括数字、单位和缩写）。
  const english = focus.some((f) => /[a-z]{2,}/i.test(f)) && (text.match(/[a-z]/gi)?.length ?? 0) > text.length / 2;
  const terms = english ? words : bigrams;
  const wanted = new Map<string, number>();
  for (const f of focus) for (const g of terms(f)) wanted.set(g, (wanted.get(g) ?? 0) + 1);
  // 保留原文分隔符，避免拼接英文单词或表格数字。
  const structured = english || text.includes("\t");
  const lines = structured ? text.split(/(?<=\n)/).flatMap((line) => {
    if (line.includes("\t")) return [line];
    if (!english) return line.split(/(?<=[。！？!?；;])(?=\S)/);
    return line.length > 400 ? line.split(/(?<=[.!?] )(?=[A-Z])/) : [line];
  }) : splitSentences(text);
  const sentences = lines.flatMap((s) => s.length > MAX_CHARS ? s.match(/.{1,300}/gsu) ?? [] : [s]);
  if (!sentences.length) return text.slice(0, MAX_CHARS);
  const scores = sentences.map((s) => {
    let n = 0;
    for (const g of terms(s)) n += Math.min(2, wanted.get(g) ?? 0);
    // 比较和数量关系常在带数值的完整句里，单独的标题或表头不应挤掉它们。
    const measurement = /\d/.test(s) && n >= 2;
    return (measurement ? n * 1.6 : n) / Math.sqrt(s.length + 20);
  });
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
    // 短列表连同引导句、标题一起读。长表优先带上表题和列名。
    const context = [i];
    if (sentences[i]!.includes("\t")) {
      const list = sentences[i]!.startsWith("\t");
      const sameGroup = (s: string) => list ? s.startsWith("\t") : s.includes("\t") && !s.startsWith("\t");
      let start = i;
      while (start > 0 && sameGroup(sentences[start - 1]!)) start--;
      context.push(start - 1, list ? start - 2 : start);
      let size = 0;
      for (let j = start; j < sentences.length && sameGroup(sentences[j]!); j++) {
        size += sentences[j]!.length;
        if (size > MAX_CHARS / 3) break;
        context.push(j);
      }
    }
    // 前后各带一句：限制条件往往在紧挨着的那句里。
    for (const j of [...context, i + 1, i - 1]) {
      if (j < 0 || j >= sentences.length || keep.has(j)) continue;
      // 新开一段需要省略号，连起两段则省掉一个。避免最后裁掉列表中的长项。
      const gaps = structured && keep.size ? 1 - Number(keep.has(j - 1)) - Number(keep.has(j + 1)) : 0;
      const cost = sentences[j].length + gaps * gap.length;
      if (used + cost > MAX_CHARS) continue;
      keep.add(j);
      used += cost;
    }
  }
  if (!keep.size) return text.slice(0, MAX_CHARS);
  // 先保留限制条件，再按实际分段数算上省略号，超长时从相关性最低的句子减起。
  const selected = [...keep].sort((a, b) => a - b);
  if (!structured) {
    for (const i of selected.slice(1)) if (!keep.has(i - 1)) used += gap.length;
  }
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
