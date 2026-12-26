/** 模型回的 JSON：取出来、修好漏转义的引号、按字段要求校验。缺的字不猜。 */
import type { TSchema } from "typebox";
import { Value } from "typebox/value";

/**
 * 截取首个 `{` 到末个 `}` 之间的内容；容忍 ```json ``` 包裹。
 * 找不到匹配时返回 trimmed 原文。
 */
function extractJsonObject(text: string): string {
  const trimmed = text
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end < start) return trimmed;
  return trimmed.slice(start, end + 1);
}

function stripJsonNoise(text: string): string {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u00A0/g, " ")
    .trim();
}

/**
 * 修复字符串值内部未转义的引号（"他说"不会"…" 这类中文文本常见 slip，
 * JSON.parse 报 Expected ',' or '}' after property value）。
 * 启发式：字符串内遇到 `"` 时，向后看第一个非空白字符——
 * 是 `,` `}` `]` `:` 或 EOF 才算真正的闭合引号，否则当内容转义。
 * 逗号还要再看一步：后面接得上 JSON 才算闭合，标题里的 `"饿肚子睡觉",哪个危害更大` 不算。
 */
function escapeUnescapedInnerQuotes(json: string): string {
  let out = "";
  let inString = false;
  let escape = false;
  for (let i = 0; i < json.length; i += 1) {
    const ch = json[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escape) {
      escape = false;
      out += ch;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < json.length && /\s/.test(json[j])) j += 1;
      const next = j < json.length ? json[j] : "";
      let afterComma = j + 1;
      while (afterComma < json.length && /\s/.test(json[afterComma])) afterComma += 1;
      const commaCloses = next === "," && /^["{\[\]}\d\-tfn]/.test(json[afterComma] ?? "");
      if (commaCloses || next === "}" || next === "]" || next === ":" || next === "") {
        inString = false;
        out += ch;
      } else {
        out += '\\"';
      }
      continue;
    }
    out += ch;
  }
  return out;
}

export class ModelOutputError extends Error {
  kind: "unparsable" | "schema";
  details: string[];
  constructor(kind: "unparsable" | "schema", message: string, details: string[] = []) {
    super(message);
    this.name = "ModelOutputError";
    this.kind = kind;
    this.details = details;
  }
}

/** Live output must be complete and satisfy the job schema; never guess missing tokens. */
export function parseModelJson(text: string, label: string, schema: object): unknown {
  let output: unknown;
  const candidate = extractJsonObject(text);
  try {
    try {
      output = JSON.parse(candidate);
    } catch {
      // 修复字符串内部未转义的双引号；解析后仍须通过字段校验。
      output = JSON.parse(escapeUnescapedInnerQuotes(stripJsonNoise(candidate)));
    }
  } catch (error) {
    // 在解析错误中附上出错位置附近的内容，便于定位格式问题。
    const reason = error instanceof Error ? error.message : "";
    const at = Number(/position (\d+)/.exec(reason)?.[1] ?? NaN);
    const near = Number.isFinite(at) ? ` 附近：${JSON.stringify(candidate.slice(Math.max(0, at - 60), at + 20))}` : "";
    throw new ModelOutputError("unparsable", `${label} 返回 JSON 无法解析（输出不完整或语法错误：${reason.slice(0, 120)}${near}）`);
  }
  if (!output || typeof output !== "object" || Array.isArray(output) || !Value.Check(schema as TSchema, output)) {
    const details =
      !output || typeof output !== "object" || Array.isArray(output)
        ? ["/: 顶层必须是 JSON 对象"]
        : [...Value.Errors(schema as TSchema, output)]
            .slice(0, 8)
            .map((err) => `${err.instancePath || "/"}: ${err.message}`);
    const summary = details.slice(0, 3).join("; ");
    throw new ModelOutputError(
      "schema",
      `${label} 输出字段不符合 responseSchema${summary ? `（${summary}）` : ""}`,
      details,
    );
  }
  return output;
}

export function repairRequest(
  brokenText: string,
  originalUserContent: string,
  parseError?: ModelOutputError,
): string {
  const broken = brokenText.length > 14000 ? `${brokenText.slice(0, 14000)}\n…[truncated]` : brokenText;
  const original =
    originalUserContent.length > 6000
      ? `${originalUserContent.slice(0, 6000)}\n…[truncated]`
      : originalUserContent;
  if (parseError?.kind === "schema") {
    const issues = parseError.details.length
      ? parseError.details.map((line) => `- ${line}`).join("\n")
      : `- ${parseError.message}`;
    return [
      "你上一次输出虽然是 JSON，但以下字段不符合 RESPONSE SCHEMA 要求：",
      issues,
      "",
      '请严格按 RESPONSE SCHEMA 补齐所有 required 必填字段并修正字段类型（字符串缺省填 ""，数组缺省填 []，布尔填 true/false，禁止省略必填字段或用 null 替代）。',
      "只输出修正后的单个 JSON 对象，不要 markdown 代码块，不要解释。",
      "",
      "## 上一次需要修正的 JSON",
      broken,
      "",
      "## 原任务（仅作字段参考）",
      original,
    ].join("\n");
  }
  return [
    "你上一次输出不是合法 JSON，解析失败。",
    ...(parseError?.message ? [`错误详情：${parseError.message}`] : []),
    "请只输出一个可被 JSON.parse 接受的 JSON 对象，不要 markdown 代码块，不要解释。",
    "字段结构必须与原任务要求一致；字符串里的引号必须正确转义；不要尾随逗号。",
    "",
    "## 上一次坏输出",
    broken,
    "",
    "## 原任务（仅作字段参考）",
    original,
  ].join("\n");
}
