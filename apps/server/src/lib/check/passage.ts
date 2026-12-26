/** 从一页正文里挑出和问题最相关的段落，省得把整页塞给模型。 */
export const MAX_CHARS = 1_500;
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

/** 仅用于排序。英文单复数常有一个 s 的差别，不能因此漏掉正文中的条件。 */
export const searchWord = (word: string) => word.replace(/^([a-z]{4,}[^siu])s$/, "$1");

export function relevantPassage(text: string, focus: string[], previous = ""): string {
  if (text.length <= MAX_CHARS) return previous ? "" : text;
  const words = (s: string) => new Set((s.toLowerCase().match(/[a-z]{2,}|\d+(?:\.\d+)?/g) ?? [])
    .map(searchWord)
    .filter(w => !previous || !/^(of|in|the|on|an|to|and|or|are|is|for|at|from|www|com|https|site|gov|org|which|what|how)$/.test(w)));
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
    return previous || line.length > 400 ? line.split(/(?<=[.!?] )(?=[A-Z])/) : [line];
  }) : splitSentences(text);
  const sentences = lines.flatMap((s) => s.length > MAX_CHARS ? s.match(/.{1,300}/gsu) ?? [] : [s]);
  if (!sentences.length) return text.slice(0, MAX_CHARS);
  // 不让每段都出现的主体名称压过只在答案里出现一次的属性或关系。
  // 一个比较问题通常包含多个维度；仅靠名词频次容易把比较对象的定义当成全部答案。
  const matches = sentences.map(s => [...terms(s)].filter(g => wanted.has(g)));
  const coordinates = /\b(?:latitude|longitude|hemisphere|coordinates)\b|纬度|经度|半球|坐标/i.test(focus.join(" "));
  const count = new Map<string, number>();
  for (const row of matches) for (const g of row) count.set(g, (count.get(g) ?? 0) + 1);
  const scores = sentences.map((s, i) => {
    const hits = matches[i];
    if (!previous) {
      const overlap = hits.reduce((n, g) => n + Math.min(2, wanted.get(g)!), 0);
      return (/\d/.test(s) && overlap >= 2 ? overlap * 1.6 : overlap) / Math.sqrt(s.length + 20);
    }
    if (previous.includes(s.trim())) return 0;
    // 页首的坐标和换算表经常只有数字与符号，按属性回读时要把表头和数值一起带上。
    if (coordinates &&
        /(?:Coordinates:|坐标[：:]|\d+°[^\n]{0,24}[NS]\b)/i.test(s)) return 10;
    if (!hits.length) return 0;
    const total = hits.reduce((n, g) => n + (1 + Math.log((sentences.length + 1) / (1 + count.get(g)!))) *
      (1 + 0.2 * Math.min(2, wanted.get(g)! - 1)), 0);
    const measurement = /\d/.test(s) && hits.length >= 2;
    const relation = english && /\b(?:than|most|least|only|[a-z]{3,}est|compared|whereas|unlike|twice|half|larger|smaller)\b/i.test(s);
    const comparative = relation && /\b(?:the|only|first|second|than|as)\b/i.test(s);
    const useful = (measurement ? 1.2 : 1) * (comparative ? 1.8 : 1);
    return total * useful / Math.pow(s.length + 80, 0.34);
  });
  const keep = new Set<number>();
  let used = 0;
  const gap = "…";
  const order = scores.map((score, i) => ({ score, i })).sort((a, b) => b.score - a.score);
  const best = order[0]!;
  const leadLimit = previous ? 0 : best.score > 0 ? Math.min(400, MAX_CHARS - sentences[best.i]!.length - gap.length) : MAX_CHARS;
  for (let i = 0; i < sentences.length && used < LEAD_CHARS && used + sentences[i]!.length <= leadLimit; i += 1) {
    keep.add(i);
    used += sentences[i]!.length;
  }
  // 先给高相关的完整句留位置，再用余量补足上下文。长文不能只剩首个命中的邻句。
  for (const { i, score } of order) {
    if (!previous || score <= 0 || used >= MAX_CHARS * 0.55) break;
    const cost = sentences[i].length + (keep.size ? gap.length : 0);
    if (keep.has(i) || cost + used > MAX_CHARS * 0.66 || sentences[i].includes("\t")) continue;
    keep.add(i);
    used += cost;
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
      const gaps = keep.size ? 1 - Number(keep.has(j - 1)) - Number(keep.has(j + 1)) : 0;
      const cost = sentences[j].length + gaps * gap.length;
      if (used + cost > MAX_CHARS) continue;
      keep.add(j);
      used += cost;
    }
  }
  if (!keep.size) return previous ? "" : text.slice(0, MAX_CHARS);
  let out = "";
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) { out += (last >= 0 && i !== last + 1 ? gap : "") + sentences[i]; last = i; }
  return out;
}
