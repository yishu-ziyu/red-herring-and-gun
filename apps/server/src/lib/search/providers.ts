import { randomUUID } from "node:crypto";

import { getTimeoutMs, withExecutionBudget, type ExecutionBudget } from "../executionBudget.js";
import { isQuotaReply } from "../models/provider.js";

type Env = Record<string, string>;

type SearchProviderId =
  | "360_search"
  | "any_search"
  | "metaso_search"
  | "tavily_search"
  | "exa_search"
  | "minimax_search"
  | "stepfun_search";

/** 各家搜索返回的都整理成这样。不带摘要：核查只看打开的正文。哪些网站排前面，在 check/gather.ts。 */
export type SearchSource = {
  title: string;
  url: string;
  publishedAt?: string;
  publisher?: string;
  foundBy?: string;
};

interface SearchProvider {
  id: SearchProviderId;
  label: string;
  configured(env: Env): boolean;
  search(query: string, ctx: { env: Env; signal: AbortSignal }): Promise<SearchSource[]>;
}

function setting(env: Env, key: string, fallback = ""): string {
  return env[key] || process.env[key] || fallback;
}

const SEARCH_QUOTA_SKIP_MS = 10 * 60 * 1000;
const searchQuotaExhaustedUntil = new Map<string, number>();

/** Some search APIs report an exhausted plan as HTTP 432. */
function isHardSearchQuotaError(message: string): boolean {
  return isQuotaReply(message) || /HTTP 432\b|quota (?:is )?exhausted/i.test(message);
}

async function timedFetch(url: string | URL, init: RequestInit, env: Env, label: string) {
  const timeoutMs = getTimeoutMs(env, "SEARCH_FETCH_TIMEOUT_MS", 10000);
  init.signal?.throwIfAborted();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal });
  } catch (error) {
    init.signal?.throwIfAborted();
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`${label} 超时 ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJson(label: string, url: string | URL, init: RequestInit, env: Env, signal: AbortSignal) {
  const response = await timedFetch(url, { ...init, signal }, env, label);
  const data: any = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (response.ok && (!data || typeof data !== "object" || Array.isArray(data))) {
    throw new Error(`${label} 未返回有效的 JSON 对象`);
  }
  return { response, data };
}

function httpFailMessage(name: string, response: Response, data: unknown): string {
  const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const error = rec.error;
  const errorMessage =
    error && typeof error === "object" && error !== null && "message" in error
      ? String((error as { message: unknown }).message ?? "")
      : typeof error === "string"
        ? error
        : "";
  const detail =
    errorMessage ||
    (typeof rec.message === "string" ? rec.message : "") ||
    response.statusText ||
    "";
  return `${name} 调用失败：HTTP ${response.status}${detail ? ` ${detail}` : ""}`;
}

function mapProviderSources(items: unknown): SearchSource[] {
  if (!Array.isArray(items)) throw new Error("搜索响应缺少结果列表");
  const out: SearchSource[] = [];
  for (let index = 0; index < items.length && out.length < 8; index += 1) {
    const source = items[index];
    if (!source || typeof source !== "object") continue;
    const url = String(source?.url || source?.link || source?.href || source?.web_url || source?.display_url || "").trim();
    if (!url || !/^https?:\/\//i.test(url)) continue; // 无有效 URL = 不可追溯，直接丢
    const publishedAt = String(source?.publishedAt || source?.date || source?.time || "").trim();
    // 发布者只取 provider 实际返回的字段；拿不到就是缺失，不用站点名或抓取信息补造。
    const publisher = String(source?.publisher || source?.siteName || source?.site_name || source?.site || "").trim();
    const row: SearchSource = {
      // 没标题时不用搜索服务名充当标题：标题会进核查模型输入和来源列表。
      title: String(source?.title || source?.name || source?.site_name || `未命名网页 ${out.length + 1}`).slice(0, 200),
      url,
    };
    if (publishedAt) row.publishedAt = publishedAt;
    if (publisher) row.publisher = publisher;
    out.push(row);
  }
  return out;
}

function parseJsonOrSse(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // 可能是 SSE 夹了 JSON
    }
  }
  let last: unknown = null;
  for (const line of trimmed.split(/\r?\n/)) {
    const match = line.match(/^data:\s*(.+)$/);
    if (!match) continue;
    const payload = match[1].trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      last = JSON.parse(payload);
    } catch {
      // 跳过非 JSON 行
    }
  }
  return last;
}

function minimaxCodingPlanSearchUrl(env: Env): string {
  const raw = (env.MINIMAX_BASE_URL || env.MINIMAX_API_HOST || "https://api.minimaxi.com").trim();
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const host = new URL(withScheme).hostname.toLowerCase();
    if (host === "api.minimax.io" || host.endsWith(".minimax.io")) {
      return "https://api.minimax.io/v1/coding_plan/search";
    }
    if (host === "api.minimax.cn" || host.endsWith(".minimax.cn")) {
      return "https://api.minimax.cn/v1/coding_plan/search";
    }
  } catch {
    // 无法解析时走国内默认 host
  }
  return "https://api.minimaxi.com/v1/coding_plan/search";
}

// 本地模型网关只提供推理，不能把它的凭据转给搜索服务。
function searchKey(env: Env, vendor: "MINIMAX" | "STEPFUN"): string {
  const dedicated = setting(env, vendor + "_SEARCH_API_KEY").trim();
  if (dedicated) return dedicated;
  const base = setting(env, vendor + "_BASE_URL") || (vendor === "MINIMAX" ? setting(env, "MINIMAX_API_HOST") : "");
  if (base) {
    try {
      const host = new URL(base).origin;
      const allowed = vendor === "STEPFUN" ? ["https://api.stepfun.com"]
        : ["https://api.minimaxi.com", "https://api.minimax.io", "https://api.minimax.cn"];
      if (!allowed.includes(host)) return "";
    } catch { return ""; }
  }
  return setting(env, vendor + "_API_KEY").trim();
}

function throwIfMiniMaxSearchFailed(data: unknown): void {
  if (!data || typeof data !== "object") return;
  const base = (data as { base_resp?: { status_code?: unknown; status_msg?: unknown } }).base_resp;
  if (!base || typeof base !== "object") return;
  const code = Number(base.status_code);
  if (!Number.isFinite(code) || code === 0) return;
  const msg = String(base.status_msg ?? `status_code ${code}`);
  throw new Error(`MiniMax 调用失败：${msg}`);
}

function mcpSearchRows(data: unknown): unknown[] {
  if (!data || typeof data !== "object") throw new Error("阶跃 Step Plan 未返回有效 JSON");
  const rec = data as Record<string, unknown>;
  if (rec.error && typeof rec.error === "object") {
    const message = String((rec.error as { message?: unknown }).message ?? "MCP error");
    throw new Error(`阶跃 Step Plan 调用失败：${message}`);
  }
  const result =
    rec.result && typeof rec.result === "object" ? (rec.result as Record<string, unknown>) : rec;
  if (result.isError === true) {
    const content = result.content;
    const text =
      Array.isArray(content) && content[0] && typeof content[0] === "object" && "text" in content[0]
        ? String((content[0] as { text: unknown }).text ?? "")
        : "MCP error";
    throw new Error(`阶跃 Step Plan 调用失败：${text.slice(0, 300)}`);
  }
  const structured = result.structuredContent;
  if (structured && typeof structured === "object") {
    const rows = (structured as { results?: unknown }).results;
    if (Array.isArray(rows)) return rows;
  }
  const content = result.content;
  if (!Array.isArray(content)) throw new Error("阶跃 Step Plan 缺少搜索内容");
  if (!content.length) return [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const text = "text" in block ? String((block as { text: unknown }).text ?? "") : "";
    if (!text.trim()) continue;
    try {
      const parsed = JSON.parse(text) as { results?: unknown };
      if (Array.isArray(parsed?.results)) return parsed.results;
    } catch {
      // 非 JSON 文本块
    }
  }
  throw new Error("阶跃 Step Plan 缺少有效的搜索结果列表");
}

function parseAnySearchMarkdownResults(text: string) {
  const sections = `\n${text}`.split(/\n###\s+\d+\.\s+/).slice(1);
  return sections.map((section) => {
    const lines = section.split("\n").map((line) => line.trim()).filter(Boolean);
    const title = lines[0] ?? "";
    const urlLine = lines.find((line) => line.startsWith("- **URL**:"));
    const url = urlLine?.replace("- **URL**:", "").trim() ?? "";
    const dateLine = lines.find((line) => /^date:/i.test(line));
    const publishedAt = dateLine?.replace(/^date:/i, "").trim() ?? "";
    return { title, url, publishedAt };
  }).filter((item) => item.url);
}

const provider360: SearchProvider = {
  id: "360_search",
  label: "360 Search",
  configured: (env) => Boolean(setting(env, "QIHOO_360_API_KEY")),
  async search(query, { env, signal }) {
    const refProm = setting(env, "SEARCH360_REF_PROM", "aiso-max");
    const url = new URL("https://api.360.cn/v2/mwebsearch");
    url.searchParams.set("q", query);
    url.searchParams.set("ref_prom", refProm);
    url.searchParams.set("sid", randomUUID());
    url.searchParams.set("count", "8");
    url.searchParams.set("summary_len", "500");
    url.searchParams.set("freshness", "1");
    // 提供方侧轻度控噪：偏可信源、尽量排除 AIGC 页（非全量质量保证）
    url.searchParams.set("trusted_sources", "1");
    url.searchParams.set("exclude_aigc", "true");

    const label = `360 智搜 ${refProm}`;
    const { response, data } = await fetchJson(label, url, {
      method: "GET",
      headers: { Authorization: `Bearer ${setting(env, "QIHOO_360_API_KEY")}`, "Content-Type": "application/json" },
    }, env, signal);
    if (!response.ok) {
      throw new Error(`${label} 调用失败：${data?.error?.message || data?.message || response.statusText}`);
    }
    if (data?.errno != null && Number(data.errno) !== 0) {
      throw new Error(`${label} 调用失败：${data?.message || `errno ${data.errno}`}`);
    }
    const rawItems =
      data?.items ||
      data?.results ||
      data?.data?.items ||
      data?.data?.results ||
      data?.data?.list ||
      data?.result ||
      data?.data;
    return mapProviderSources(rawItems);
  },
};

const providerAnySearch: SearchProvider = {
  id: "any_search",
  label: "AnySearch",
  // The endpoint also answers without a key.
  configured: () => true,
  async search(query, { env, signal }) {
    const apiKey = setting(env, "ANYSEARCH_API_KEY");
    const { response, data } = await fetchJson("AnySearch", "https://api.anysearch.com/mcp", {
      method: "POST",
      headers: {
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "search",
          arguments: {
            query,
            max_results: Number(setting(env, "ANYSEARCH_MAX_RESULTS", "6")),
            zone: setting(env, "ANYSEARCH_ZONE", "cn"),
          },
        },
      }),
    }, env, signal);
    if (!response.ok) {
      throw new Error(`AnySearch 调用失败：${data?.error?.message || data?.message || response.statusText}`);
    }
    if (data?.error) {
      throw new Error(`AnySearch 调用失败：${data.error?.message || JSON.stringify(data.error)}`);
    }
    if (!Array.isArray(data?.result?.content)) throw new Error("AnySearch 缺少搜索内容");
    const text = String(
      data?.result?.content?.find?.((item: any) => item?.type === "text")?.text ||
      data?.result?.content?.[0]?.text ||
      ""
    );
    if (data.result.isError === true) throw new Error(`AnySearch 调用失败：${text.slice(0, 120)}`);
    // 限流和额度用完时，它照样回 200，只在正文里写一句话；不当成“没有结果”。
    if (!text.includes("### 1.") && /rate.?limit|quota|api key/i.test(text)) throw new Error(`AnySearch 调用失败：${text.slice(0, 120)}`);
    return mapProviderSources(parseAnySearchMarkdownResults(text));
  },
};

const providerMetaso: SearchProvider = {
  id: "metaso_search",
  label: "Metaso Search",
  configured: (env) => Boolean(setting(env, "METASO_API_KEY")),
  async search(query, { env, signal }) {
    const { response, data } = await fetchJson("Metaso Search", "https://metaso.cn/api/v1/search", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${setting(env, "METASO_API_KEY")}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        q: query,
        scope: setting(env, "METASO_SEARCH_SCOPE", "webpage"),
        size: Number(setting(env, "METASO_SEARCH_SIZE", "10")),
        includeSummary: false,
        includeRawContent: false,
        conciseSnippet: true,
      }),
    }, env, signal);
    if (!response.ok) {
      throw new Error(`Metaso Search 调用失败：${data?.error?.message || data?.error || data?.message || response.statusText}`);
    }
    if (data?.errCode || data?.code) {
      throw new Error(`Metaso Search 调用失败：${data?.errMsg || data?.message || data?.error || `错误码 ${data.errCode || data.code}`}`);
    }
    const rawItems =
      data?.results ||
      data?.items ||
      data?.list ||
      data?.data?.results ||
      data?.data?.items ||
      data?.data?.list ||
      data?.data?.webpages ||
      data?.webpages;
    return mapProviderSources(rawItems);
  },
};

const providerTavily: SearchProvider = {
  id: "tavily_search",
  label: "Tavily Search",
  configured: (env) => Boolean(setting(env, "TAVILY_API_KEY")),
  async search(query, { env, signal }) {
    const { response, data } = await fetchJson("Tavily Search", "https://api.tavily.com/search", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${setting(env, "TAVILY_API_KEY")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query,
        search_depth: setting(env, "TAVILY_SEARCH_DEPTH", "basic"),
        max_results: Number(setting(env, "TAVILY_MAX_RESULTS", "6")),
        include_raw_content: false,
        include_favicon: false,
        include_usage: false,
      }),
    }, env, signal);
    if (!response.ok) {
      throw new Error(`Tavily Search 调用失败：${data?.error || data?.message || response.statusText}`);
    }
    return mapProviderSources(data?.results);
  },
};

const providerExa: SearchProvider = {
  id: "exa_search",
  label: "Exa Search",
  configured: (env) => Boolean(setting(env, "EXA_API_KEY")),
  async search(query, { env, signal }) {
    const { response, data } = await fetchJson("Exa Search", "https://api.exa.ai/search", {
      method: "POST",
      headers: {
        "x-api-key": setting(env, "EXA_API_KEY"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query,
        type: setting(env, "EXA_SEARCH_TYPE", "auto"),
        numResults: Number(setting(env, "EXA_MAX_RESULTS", "6")),
      }),
    }, env, signal);
    if (!response.ok) {
      throw new Error(`Exa Search 调用失败：${data?.error?.message || data?.error || data?.message || response.statusText}`);
    }
    return mapProviderSources(data?.results);
  },
};

const providerMiniMax: SearchProvider = {
  id: "minimax_search",
  label: "MiniMax Token Plan",
  configured: (env) => Boolean(searchKey(env, "MINIMAX")),
  async search(query, { env, signal }) {
    const { response, data } = await fetchJson("MiniMax", minimaxCodingPlanSearchUrl(env), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${searchKey(env, "MINIMAX")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ q: query }),
    }, env, signal);
    if (!response.ok) throw new Error(httpFailMessage("MiniMax", response, data));
    throwIfMiniMaxSearchFailed(data);
    return mapProviderSources(data?.organic);
  },
};

const providerStepFun: SearchProvider = {
  id: "stepfun_search",
  label: "阶跃 Step Plan",
  configured: (env) => Boolean(searchKey(env, "STEPFUN")),
  async search(query, { env, signal }) {
    const response = await timedFetch("https://api.stepfun.com/step_plan/v1/mcp/web_search/mcp", {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${searchKey(env, "STEPFUN")}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "web_search",
          arguments: { query, n: Number(setting(env, "STEPFUN_SEARCH_SIZE", "8")) },
        },
      }),
    }, env, "阶跃 Step Plan");
    const data = parseJsonOrSse(await response.text().catch(() => ""));
    if (!response.ok) throw new Error(httpFailMessage("阶跃 Step Plan", response, data));
    return mapProviderSources(mcpSearchRows(data));
  },
};

const SEARCH_PROVIDERS: readonly SearchProvider[] = [
  provider360,
  providerAnySearch,
  providerMetaso,
  providerTavily,
  providerExa,
  providerMiniMax,
  providerStepFun,
];

export function configuredProviders(env: Env): SearchProvider[] {
  if (env.SEARCH_MODE === "public") return [];
  return SEARCH_PROVIDERS.filter((provider) => provider.configured(env) && (searchQuotaExhaustedUntil.get(provider.id) ?? 0) <= Date.now());
}

/** One provider call under the per-call budget; a hard quota failure parks the provider for 10 minutes. */
export async function callProvider(
  provider: SearchProvider,
  query: string,
  ctx: ExecutionBudget & { env: Env },
): Promise<SearchSource[]> {
  ctx.signal?.throwIfAborted();
  const until = searchQuotaExhaustedUntil.get(provider.id);
  if (typeof until === "number" && until > Date.now()) {
    throw new Error(`${provider.label} 额度耗尽，本进程已跳过`);
  }
  try {
    return await withExecutionBudget((signal) => provider.search(query, { env: ctx.env, signal }), {
      signal: ctx.signal,
      deadlineMs: ctx.deadlineMs,
      timeoutMs: getTimeoutMs(ctx.env, "SEARCH_PROVIDER_TIMEOUT_MS", 25000),
      label: provider.label,
    });
  } catch (reason) {
    ctx.signal?.throwIfAborted();
    const message = reason instanceof Error ? reason.message : String(reason);
    if (isHardSearchQuotaError(message) || /HTTP 401\b|incorrect api key|invalid api key/i.test(message)) {
      searchQuotaExhaustedUntil.set(provider.id, Date.now() + SEARCH_QUOTA_SKIP_MS);
    }
    throw reason;
  }
}
