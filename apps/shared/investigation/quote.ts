/**
 * 证据行上引用的那一句。
 *
 * 模型从打开过的网页里挑出支持或反驳这一点的那句话。
 * 忽略空白、全角半角和引号写法后，这句话必须出自那份正文，而且只有一句；核对不过就不用。
 */

/** 控制阅读长度时，连续英文按词算，汉字逐字算。另设总字符上限，避免整段正文充当引文。 */
function concise(quote: string) {
  if (quote.length < 6 || quote.length > 300) return false;
  const units = quote.match(/[\p{Script=Latin}\p{N}]+|[^\s\p{P}]/gu) ?? [];
  return units.length <= 100;
}

// 比对时忽略空白、全角半角（｡ 与 。、, 与 ，）和引号样式：模型常把这些抄成另一种写法。
// 存下来的仍是来源里的原字，跳转片段才能在原网页上找到。
const QUOTE_MARKS: Record<string, string> = { "“": '"', "”": '"', "„": '"', "「": '"', "」": '"', "‘": "'", "’": "'" };
function folded(text: string): { chars: string; at: number[] } {
  let chars = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (/\s/.test(ch)) continue;
    // 只折叠宽度，避免把 10² 变成 102。数字之间保留分隔，不能把两列拼成一个数。
    const norm = QUOTE_MARKS[ch] ?? (/[！-～｡]/.test(ch) ? ch.normalize("NFKC") : ch);
    if (at[at.length - 1]! < i - 1 && /\d/.test(norm) && /\d/.test(chars[chars.length - 1]!)) {
      chars += " ";
      at.push(i - 1);
    }
    chars += norm;
    at.push(i);
  }
  return { chars, at };
}

/** 一句话在来源里的原文，一个字都不改，所以能按位置对回去；不在来源里返回空串。 */
function locate(sentence: string, source: string, index: () => ReturnType<typeof folded>): string {
  // 句末标点不比：模型常把原文里的「，」抄成「。」。
  const needle = folded(sentence.replace(/[。｡！？!?，,；;：:]+$/, "")).chars;
  if (!needle) return "";
  const hay = index();
  // 同一短语可能分别出现在特殊人群和普通人群段落。保留唯一可定位的引文，歧义交回重选。
  const start = hay.chars.indexOf(needle);
  if (start < 0 || hay.chars.indexOf(needle, start + 1) >= 0) return "";
  const end = start + needle.length;
  // 不能从负数、小数、百分数或更长数字中截出另一个数。
  const left = hay.at[start]!;
  const right = hay.at[end - 1]! + 1;
  if (/^\d/.test(needle) && /(?:[\d０-９+＋−.．－-]|[\d０-９][,，])$/u.test(source.slice(Math.max(0, left - 2), left))) return "";
  if (/\d$/.test(needle) && /^(?:[\d０-９%％‰²³]|[.,．，][\d０-９])/u.test(source.slice(right, right + 2))) return "";
  return source.slice(left, right);
}

/** 和这一点共有的汉字数：模型抄了好几句时，用它挑出讲这一点的那一句。 */
function overlap(sentence: string, partText: string): number {
  const own = new Set(partText.match(/\p{Script=Han}/gu) ?? []);
  return new Set((sentence.match(/\p{Script=Han}/gu) ?? []).filter((ch) => own.has(ch))).size;
}

/**
 * 核对通过返回来源里的一句（原字），否则返回空串。
 * 按句号和省略号切开，逐句核对是不是原文，再挑和这一点共有汉字最多的那一句。
 */
export function verbatimQuote(quote: unknown, sourceText: unknown, partText = ""): string {
  return quoteMatcher(typeof sourceText === "string" ? sourceText : "")(quote, partText);
}

/** 每页一个匹配器，遇到第一句可核对的引文才建立原文索引。 */
export function quoteMatcher(source: string) {
  let cached: ReturnType<typeof folded> | undefined;
  const index = () => cached ??= folded(source);
  return (quote: unknown, partText = ""): string => {
    const text = typeof quote === "string" ? quote.replace(/\s+/g, " ").trim() : "";
    // 记下被拒的句子和比对的来源开头，下次运行就能看出是模型改写了还是比对太严。
    const reject = (reason: string) => {
      if (text) console.warn(`[quote] rejected (${reason}) quote=${JSON.stringify(text.slice(0, 120))} source=${JSON.stringify(source.slice(0, 160).replace(/\s+/g, " "))}`);
      return "";
    };
    if (!text) return "";
    // 相邻句可能分别交代时间和事件。能在原文连续定位时保留完整语境。
    const continuous = locate(text, source, index);
    if (concise(continuous)) return continuous;
    const sentences = text
      .split(/(?<=[。｡！？!?])|…+|\.{3,}/)
      .map((x) => x.trim())
      .filter((x) => x.length >= 6);
    const found = sentences
      .map((sentence) => locate(sentence, source, index))
      .filter(concise);
    if (found.length === 0) return reject(sentences.length === 0 ? "too short" : "not in source text");
    return found.reduce((best, cur) => (overlap(cur, partText) > overlap(best, partText) ? cur : best));
  };
}
