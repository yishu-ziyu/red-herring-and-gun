/** MiniMax 和阶跃的套餐接口都用这种消息格式（最早是 Anthropic 定的）。真正调 Claude 的是 anthropic.ts。 */
import { emptyReplyError, fetchModel, providerHttpError } from "./provider.js";

export async function callMessages({
  label,
  url,
  headers,
  model,
  system,
  user,
  maxTokens,
  extraBody = {},
  stream = false,
  signal,
}: {
  label: string;
  url: string;
  headers: Record<string, string>;
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  extraBody?: Record<string, unknown>;
  stream?: boolean;
  signal?: AbortSignal;
}): Promise<{ text: string }> {
  const response = await fetchModel(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "anthropic-version": "2023-06-01", ...headers },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: user }],
      ...extraBody,
      ...(stream ? { stream: true } : {}),
    }),
    signal,
  });
  if (!response.ok) throw providerHttpError(label, (await response.text()).slice(0, 500));

  let text: string;
  let reasoning: string;
  let ending: string;
  if (stream && response.body) {
    const streamed = await readStream(response.body);
    text = streamed.text;
    reasoning = streamed.thinking;
    ending = `stop_reason=${streamed.stopReason ?? (streamed.sawMessageStop ? "none" : "stream-ended-early")}, output_tokens=${streamed.outputTokens ?? "?"}`;
  } else {
    const raw = await response.text();
    text = textOf(raw);
    reasoning = thinkingOf(raw);
    ending = describeMessage(raw);
  }
  text = text.trim();
  if (!text) {
    throw emptyReplyError(label, `。${ending}, max_tokens=${maxTokens}, content_types=${reasoning ? "thinking" : "none"}`);
  }
  return { text };
}

function describeMessage(raw: string): string {
  let data: {
    content?: Array<{ type?: string }>;
    stop_reason?: string;
    usage?: { output_tokens?: number };
  } | null = null;
  try {
    data = JSON.parse(raw);
  } catch {
    data = null;
  }
  const blocks = Array.isArray(data?.content) ? data.content : [];
  return `content_blocks=${blocks.map((b) => b.type).join(",") || "empty"}, stop_reason=${data?.stop_reason ?? "?"}, output_tokens=${data?.usage?.output_tokens ?? "?"}`;
}

/**
 * 从 Anthropic 兼容响应中提取 text。
 * 支持两种入口：
 *   1. 完整 JSON 响应（{content:[{text}]}）
 *   2. SSE 流式（每行 `data: {delta:{text}}` 或 `data: {content_block:{text}}`）
 *
 * 任意 JSON 解析失败均静默返回 ""，避免单条坏事件中断整次提取。
 */
function textOf(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  if (trimmed.startsWith("{")) {
    try {
      const data = JSON.parse(trimmed);
      return textOfContent(data);
    } catch {
      return "";
    }
  }

  const parts: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;

    const dataText = line.slice(5).trim();
    if (!dataText || dataText === "[DONE]") continue;

    try {
      const event = JSON.parse(dataText);
      const deltaText = event?.delta?.text;
      if (typeof deltaText === "string") parts.push(deltaText);
      const blockText = event?.content_block?.text;
      if (event?.type === "content_block_start" && typeof blockText === "string") parts.push(blockText);
    } catch {
      continue;
    }
  }

  return parts.join("");
}

/** 从 Anthropic 完整响应对象中拼接 content[*].text。保持纯净，避免 thinking 污染 JSON 解析。 */
function textOfContent(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const content = (data as { content?: unknown }).content;
  if (typeof content === "string") return content;
  const items = Array.isArray(content) ? content : [];
  const parts: string[] = [];
  for (const item of items) {
    if (item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string") {
      parts.push((item as { text: string }).text);
    }
  }
  return parts.join("");
}

/** 从 Anthropic 兼容响应中提取思考文本（MiniMax-M3 的 content[*].thinking）。无则返回空串。 */
function thinkingOf(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{")) {
    try {
      const data = JSON.parse(trimmed);
      const content = (data as { content?: unknown }).content;
      const items = Array.isArray(content) ? content : [];
      const thoughts: string[] = [];
      for (const item of items) {
        if (item && typeof item === "object") {
          const th = (item as { thinking?: unknown }).thinking;
          if (typeof th === "string" && th.trim()) thoughts.push(th);
        }
      }
      return thoughts.join("\n\n");
    } catch {
      return "";
    }
  }
  return "";
}

async function readStream(
  body: ReadableStream<Uint8Array>
): Promise<{ text: string; thinking: string; stopReason?: string; outputTokens?: number; sawMessageStop: boolean }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let format: "json" | "sse" | undefined;
  let text = "";
  let thinking = "";
  let blockType = "";
  // 停止原因和用量（message_delta / message_stop）：分清「额度用完只剩思考」和「流中途断了」。
  let stopReason: string | undefined;
  let outputTokens: number | undefined;
  let sawMessageStop = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      // 套餐代理可能忽略 stream，按首个非空白字符识别完整 JSON。
      if (!format && buffer.trimStart()) format = buffer.trimStart().startsWith("{") ? "json" : "sse";
      if (format !== "sse") {
        if (done) break;
        continue;
      }
      if (done) buffer += "\n";
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const dataText = line.slice(5).trim();
        if (!dataText || dataText === "[DONE]") continue;
        let event: {
          type?: string;
          delta?: { type?: string; text?: unknown; thinking?: unknown; stop_reason?: unknown };
          usage?: { output_tokens?: unknown };
          content_block?: { type?: string; text?: unknown; thinking?: unknown };
        };
        try {
          event = JSON.parse(dataText);
        } catch {
          continue;
        }
        if (!event) continue;
        if (event.type === "content_block_start") {
          blockType = typeof event.content_block?.type === "string" ? event.content_block.type : "";
        }
        const delta = event.delta ?? {};
        const thinkingPiece =
          typeof delta.thinking === "string"
            ? delta.thinking
            : blockType === "thinking" && typeof delta.text === "string"
              ? delta.text
              : event.type === "content_block_start" &&
                  event.content_block?.type === "thinking" &&
                  typeof event.content_block.thinking === "string"
                ? event.content_block.thinking
                : "";
        const textPiece =
          blockType === "thinking"
            ? ""
            : typeof delta.text === "string"
              ? delta.text
              : event.type === "content_block_start" &&
                  event.content_block?.type === "text" &&
                  typeof event.content_block.text === "string"
                ? event.content_block.text
                : "";
        thinking += thinkingPiece;
        text += textPiece;
        if (event.type === "content_block_stop") blockType = "";
        if (event.type === "message_delta") {
          if (typeof event.delta?.stop_reason === "string") stopReason = event.delta.stop_reason;
          if (typeof event.usage?.output_tokens === "number") outputTokens = event.usage.output_tokens;
        }
        if (event.type === "message_stop") sawMessageStop = true;
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  const rawTail = buffer.trim();
  if (!text && !thinking && rawTail) {
    text = textOf(rawTail);
    thinking = thinkingOf(rawTail);
  }
  return { text, thinking, stopReason, outputTokens, sawMessageStop };
}
