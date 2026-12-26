import { getTimeoutMs } from "../executionBudget.js";
import { callMessages } from "./messagesProtocol.js";
import { minimaxAuthHeaders, minimaxMessagesUrl } from "./minimax.js";
import { envValue, modelFromEnv, type ModelProvider } from "./provider.js";

const DEFAULT_MIN_MAX_TOKENS = 8192;
const DEFAULT_TIMEOUT_MS = 120000;

function maxTokensFor(env: Record<string, string>, requested: number): number {
  const explicitFloor = Number(envValue(env, "DEEPSEEK_MIN_MAX_TOKENS"));
  const floor = Number.isFinite(explicitFloor) && explicitFloor > 0 ? explicitFloor : DEFAULT_MIN_MAX_TOKENS;
  return Math.max(requested, Math.floor(floor));
}

/**
 * DeepSeek 1214（deepseek-flash）：支持文字与识图。
 * 未单独配置 DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL 时，直接复用 MiniMax M Plan 的 Anthropic 接口与密钥作为异构备胎。
 */
export const deepseek: ModelProvider = {
  id: "deepseek",
  vision: true,
  apiKeyEnv: "DEEPSEEK_API_KEY",
  configured: (env) => Boolean(envValue(env, "DEEPSEEK_API_KEY") || envValue(env, "MINIMAX_API_KEY")),
  modelFor: (env, step) => modelFromEnv(env, "DEEPSEEK", step, "deepseek-flash"),
  timeoutMs: (env) => getTimeoutMs(env, "DEEPSEEK_PROVIDER_TIMEOUT_MS", DEFAULT_TIMEOUT_MS),
  skipAfterTimeouts: () => 2,
  async call({ env, model, system, user, images, maxTokens, signal }) {
    const dedicatedKey = envValue(env, "DEEPSEEK_API_KEY");
    const apiKey = dedicatedKey || envValue(env, "MINIMAX_API_KEY");
    const baseUrl =
      envValue(env, "DEEPSEEK_BASE_URL") ||
      envValue(env, "MINIMAX_BASE_URL") ||
      "https://api.minimaxi.com/anthropic";
    const headers = dedicatedKey
      ? { Authorization: `Bearer ${apiKey}`, "x-api-key": apiKey }
      : minimaxAuthHeaders(env, apiKey);

    const reply = await callMessages({
      label: "DeepSeek",
      url: minimaxMessagesUrl(baseUrl),
      headers,
      model,
      system,
      user,
      images,
      maxTokens: maxTokensFor(env, maxTokens),
      stream: true,
      signal,
    });
    return { ...reply, model: `deepseek:${model}` };
  },
};
