import type { PointVerdict } from "./types.js";

// 只解析完整的等式、换算或四则运算。剂量、价格等情境中的数字不能脱离原意单独作答。
type Ratio = { n: bigint; d: bigint };
const num = (s: string): Ratio => ({
  n: BigInt(s.replace(".", "")), d: 10n ** BigInt(s.split(".")[1]?.length ?? 0),
});
function format({ n, d }: Ratio): string {
  const negative = n * d < 0n;
  let a = n < 0n ? -n : n, b = d < 0n ? -d : d;
  const sign = negative ? "-" : "";
  let out = sign + String(a / b);
  a %= b;
  if (!a) return out;
  out += ".";
  for (let i = 0; i < 15 && a; ++i) {
    a *= 10n;
    out += String(a / b);
    a %= b;
  }
  if (!a) return out;
  const gcd = (x: bigint, y: bigint): bigint => y ? gcd(y, x % y) : x;
  const factor = gcd(n < 0n ? -n : n, b);
  return sign + String((n < 0n ? -n : n) / factor) + "/" + String(b / factor);
}

const units = new Map<string, { dimension: string; scale: bigint }>();
function define(dimension: string, entries: Record<string, number>) {
  for (const [names, scale] of Object.entries(entries)) {
    for (const name of names.split("|")) units.set(name, { dimension, scale: BigInt(scale) });
  }
}
define("长度", { "毫米|mm": 1, "厘米|公分|cm": 10, "分米|dm": 100, "米|公尺|m": 1000, "千米|公里|km": 1_000_000 });
define("质量", { "毫克|mg": 1, "克|g": 1000, "千克|公斤|kg": 1_000_000, "吨|公吨|t": 1_000_000_000 });
define("时间", { "毫秒|ms": 1, "秒|秒钟|s": 1000, "分钟|min": 60_000, "小时|时|h": 3_600_000, "天": 86_400_000 });
define("体积", { "毫升|mL|ml|立方厘米|cm³": 1, "升|L|l|立方分米|dm³": 1000, "立方米|m³": 1_000_000 });
define("面积", { "平方厘米|cm²": 1, "平方米|平米|m²": 10_000, "公顷": 100_000_000, "平方千米|平方公里|km²": 10_000_000_000 });
define("信息量", { "位|比特|bit|bits": 1, "字节|Byte|byte|bytes|B": 8, "kB": 8000, "KiB": 8192, "MB": 8_000_000, "MiB": 8_388_608 });

const number = "([+-]?\\d{1,16}(?:\\.\\d{1,12})?)";
const unit = "([a-zA-Z²³\\p{Script=Han}]{1,6}?)";
const conversion = new RegExp("^" + number + unit + "(?:换算成|换成|等于|相当于|合|是|=|→)(?:" + number + "|多少|几|\\?|？)?" + unit + "$", "u");
const arithmetic = new RegExp("^" + number + "([+×*÷/\\-])" + number + "(?:(?:等于|是|=)(?:" + number + "|多少|几)?)?$");
function one(quote: string, index: number): PointVerdict | null {
  if (/[0-9０-９]\s+[0-9０-９]/.test(quote)) return null;
  const input = quote.replace(/\s/g, "").replace(/[０-９＋－＝．]/g, c => String.fromCharCode(c.charCodeAt(0) - 65248))
    .replace(/^(?:请问|请计算|帮我算一下|算一下|请核对|计算)[:：]?/, "").replace(/(?:对吗|是吗|吗|对不对)$/, "");
  const normalized = input.replace(/^一(?=[\p{Script=Han}])/u, "1").replace(/^(?:电脑|计算机)(?:里|中)?的?(?=[+-]?\d+个?(?:[Bb]yte|字节|[Bb]it|比特))/, "")
    .replace(/(?<=\d)个(?=Byte|byte|bit|字节|比特)/g, "");
  const change = conversion.exec(normalized);
  const op = arithmetic.exec(input.replace(/(?:是多少|等于多少)$/, "="));
  let result: Ratio, expression: string, basis: string, target = "", expected: string | undefined;
  if (change) {
    const [, amount, from, rhs, to] = change;
    const a = units.get(from), b = units.get(to);
    if (!a || !b || a.dimension !== b.dimension) return null;
    const value = num(amount);
    result = { n: value.n * a.scale, d: value.d * b.scale };
    expression = amount + from;
    target = to;
    expected = rhs;
    basis = a.scale >= b.scale ? `1${from} = ${format({ n: a.scale, d: b.scale })}${to}`
      : `1${to} = ${format({ n: b.scale, d: a.scale })}${from}`;
  } else if (op) {
    const [, left, operator, right, rhs] = op;
    const a = num(left), b = num(right);
    if ((operator === "/" || operator === "÷") && !b.n) {
      return {
        point: { id: "p" + (index + 1), quote, claim: quote, main: true, kind: rhs ? "fact" : "question" },
        label: rhs ? "false" : "answered", reason: "除数不能为零，这个算式没有定义。",
        calculation: { equation: `${left} ÷ 0 没有定义`, basis: "除法要求除数不为零" }, missing: "", evidence: [],
      };
    }
    result = operator === "+" || operator === "-"
      ? { n: a.n * b.d + (operator === "+" ? 1n : -1n) * b.n * a.d, d: a.d * b.d }
      : operator === "×" || operator === "*" ? { n: a.n * b.n, d: a.d * b.d } : { n: a.n * b.d, d: a.d * b.n };
    expression = `${left} ${operator} ${right}`;
    expected = rhs;
    basis = "按输入的十进制数精确计算";
  } else return null;
  const truth = expected ? num(expected) : null;
  const label = !truth ? "answered" : truth.n * result.d === result.n * truth.d ? "true" : "false";
  const equation = `${expression} = ${format(result)}${target}`;
  return {
    point: { id: "p" + (index + 1), quote, claim: quote, main: true, kind: truth ? "fact" : "question" },
    label, reason: equation + "。", calculation: { equation, basis }, missing: "", evidence: [],
  };
}

export function calculate(message: string): PointVerdict[] | null {
  if (/^[0-9０-９]{4}[-/]\d{1,2}$/.test(message.trim()) || message.length > 500 || !/\d|[０-９]/.test(message)) return null;
  const parts = message.trim().replace(/^(?:帮我看(?:看|一下|下)?|检查一下|核对一下)(?:孩子的?|小朋友的?)?作业[：:,，]?/, "")
    .replace(/[，,。；;！？?！\s]*(?:帮我看(?:看|一下|下)?(?:孩子的?|小朋友的?)?作业|都对吗|对不对|对吗|请核对)?[。！？?!]*$/, "")
    .split(/[,，。;；\n]+/).map(x => x.trim());
  if (!parts.length || parts.length > 8) return null;
  const rows = parts.map(one);
  return rows.every((x): x is PointVerdict => x !== null) ? rows : null;
}

// 混合输入只能计算原话中完整、独立的算式，不能把模型改写的数字当成用户原文。
export function calculateClause(message: string, quote: string): PointVerdict | undefined {
  if (!quote || !message.split(/[,，。;；\n]+/).some(part => part.trim() === quote)) return;
  const rows = calculate(quote);
  return rows?.length === 1 && rows[0].point.quote === quote ? rows[0] : undefined;
}
