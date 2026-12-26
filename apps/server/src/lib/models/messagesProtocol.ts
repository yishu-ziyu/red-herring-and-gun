/** MiniMax 和阶跃的套餐接口都用这种消息格式（最早是 Anthropic 定的）。真正调 Claude 的是 anthropic.ts。 */
import { emptyReplyError, fetchModel, ProviderError, providerHttpError } from "./provider.js";

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

function imageBlock(label: string, url: string) {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!match) return { type: "image", source: { type: "url", url } };
  const mediaType = match[1]!.toLowerCase();
  if (!IMAGE_TYPES.has(mediaType)) {
    throw new ProviderError("http", `${label} 不支持的图片格式：${match[1]}`);
  }
  return { type: "image", source: { type: "base64", media_type: mediaType, data: match[2]! } };
}

export async function callMessages({
  label,
  url,
  headers,
  model,
  system,
  user,
  images,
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
  images?: string[];
  maxTokens: number;
  extraBody?: Record<string, unknown>;
  stream?: boolean;
  signal?: AbortSignal;
}): Promise<{ text: string }> {
  const content = images?.length
    ? [...images.map((url) => imageBlock(label, url)), { type: "text", text: user }]
    : user;
  const response = await fetchModel(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "anthropic-version": "2023-06-01", ...headers },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content }],
      ...extraBody,
      ...(stream ? { stream: true } : {}),
    }),
    signal,
  });
  if (!response.ok) throw providerHttpError(label, (await response.text()).slice(0, 500));

  const { text, thinking, ending } = response.body
    ? await readStream(response.body)
    : parseMessage(await response.text());
  if (!text.trim()) {
    throw emptyReplyError(label, `。${ending}, max_tokens=${maxTokens}, content_types=${thinking ? "thinking" : "none"}`);
  }
  return { text: text.trim() };
}

function parseMessage(raw: string) {
  let data: {
    content?: string | Array<{ type?: string; text?: unknown; thinking?: unknown }>;
    stop_reason?: string;
    usage?: { output_tokens?: number };
  } | null;
  try {
    data = JSON.parse(raw);
  } catch {
    data = null;
  }
  const content = data?.content;
  const blocks = Array.isArray(content) ? content : [];
  const text = typeof content === "string" ? content : blocks.map((b) => typeof b?.text === "string" ? b.text : "").join("");
  const thinking = blocks.some((b) => typeof b?.thinking === "string" && b.thinking.trim());
  const ending = `content_blocks=${blocks.map((b) => b?.type).join(",") || "empty"}, stop_reason=${data?.stop_reason ?? "?"}, output_tokens=${data?.usage?.output_tokens ?? "?"}`;
  return { text, thinking, ending };
}

async function readStream(body: ReadableStream<Uint8Array>) {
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
  if (format === "json") return parseMessage(buffer);
  const ending = `stop_reason=${stopReason ?? (sawMessageStop ? "none" : "stream-ended-early")}, output_tokens=${outputTokens ?? "?"}`;
  return { text, thinking: Boolean(thinking), ending };
}
