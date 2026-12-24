// Model router: provider order, process-wide skip state, connect retry, one JSON repair (modelJson.ts),
// and the stage deadline. Everything a provider needs to know about its own API lives in ./models.
// Timeouts are layered: the provider's per-attempt budget (ORCHESTRATE_PROVIDER_TIMEOUT_MS unless the
// provider overrides it for a model) and the caller's stage deadline; the shorter one applies.

import { setTimeout as sleep } from "node:timers/promises";
import { ExecutionTimeoutError, getTimeoutMs, withExecutionBudget } from "./executionBudget.js";
import { ModelOutputError, parseModelJson, repairRequest } from "./modelJson.js";
import { stepEnvKey, envValue, MODEL_PROVIDERS, ProviderError, type ModelProvider, type ModelReply, type ModelStep } from "./models/index.js";

/** Process-local: once a provider returns hard quota/balance, skip it for later calls in this process. */
const quotaExhaustedUntil = new Map<string, number>();
const timeoutStrikes = new Map<string, number>();
const QUOTA_SKIP_MS = 10 * 60 * 1000;

function isProviderSkipped(provider: ModelProvider): boolean {
  const until = quotaExhaustedUntil.get(provider.id);
  return typeof until === "number" && until > Date.now();
}

function skipProvider(provider: ModelProvider): void {
  quotaExhaustedUntil.set(provider.id, Date.now() + QUOTA_SKIP_MS);
}

// An empty reply (the stream ended while the model was still thinking) is not a hard failure:
// skipping MiniMax for it once sent every investigation for the next 10 minutes to the fallback.
function noteProviderFailure(provider: ModelProvider, model: string, error: unknown): void {
  if (error instanceof ProviderError && (error.kind === "quota" || error.kind === "auth")) {
    skipProvider(provider);
    return;
  }
  if (error instanceof ExecutionTimeoutError) {
    const strikes = (timeoutStrikes.get(provider.id) || 0) + 1;
    timeoutStrikes.set(provider.id, strikes);
    if (strikes >= provider.skipAfterTimeouts(model, error.timeoutMs)) skipProvider(provider);
  }
}

function areCloudProvidersHardSkipped(providers: ModelProvider[], env: Record<string, string>): boolean {
  const configured = providers.filter((provider) => provider.configured(env));
  return configured.length > 0 && configured.every(isProviderSkipped);
}

/**
 * ORCHESTRATE_<STEP>_PROVIDER_ORDER, then ORCHESTRATE_TEXT_PROVIDER_ORDER, then the registry order.
 * Unknown names and duplicates are dropped; an empty result falls back to the registry order.
 * Image calls use the same order, keeping only providers with vision (registry order if none is listed).
 */
function providersFor(env: Record<string, string>, step: ModelStep, withImages: boolean): ModelProvider[] {
  const ordered = configuredOrder(env, step);
  if (!withImages) return ordered;
  const vision = ordered.filter((provider) => provider.vision);
  return vision.length > 0 ? vision : MODEL_PROVIDERS.filter((provider) => provider.vision);
}

function configuredOrder(env: Record<string, string>, step: ModelStep): ModelProvider[] {
  const raw =
    envValue(env, `ORCHESTRATE_${stepEnvKey(step)}_PROVIDER_ORDER`) ||
    envValue(env, "ORCHESTRATE_TEXT_PROVIDER_ORDER");
  const order: ModelProvider[] = [];
  for (const item of raw.split(",")) {
    const provider = MODEL_PROVIDERS.find((candidate) => candidate.id === item.trim().toLowerCase());
    if (provider && !order.includes(provider)) order.push(provider);
  }
  return order.length > 0 ? order : [...MODEL_PROVIDERS];
}

interface CallJsonParams {
  step: ModelStep;
  system: string;
  user: string;
  schema: object;
  /** Image data URLs; the call then goes only to providers that can read them. */
  images?: string[];
  maxTokens: number;
  env: Record<string, string>;
  signal?: AbortSignal;
  /**
   * 阶段级硬预算：绝对时间戳，本次调用含全部 provider 尝试合计不得超过它。
   * 到点不再开下一次尝试，已开的那次用剩余时长封顶。
   */
  deadlineMs?: number;
}

/**
 * 所有备用 provider 均失败时抛出。message 只承载用户可读的友好文案，
 * 完整诊断（每家的 provider/model + 原始错误串）放在 providerErrors 上，
 * 供结构化日志/事件透传，绝不上屏。
 */
class ProviderFallbackError extends Error {
  providerErrors: string[];
  constructor(message: string, providerErrors: string[]) {
    super(message);
    this.name = "ProviderFallbackError";
    this.providerErrors = providerErrors;
  }
}

/** 非正数 / NaN / undefined 一律当「没给」，不因为一个坏值把阶段预算写成 0。 */
function positiveMs(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** 对可重试的连接失败，在同一提供方内最多尝试 3 次。 */
const CONNECT_ATTEMPTS = 3;
/**
 * 所有提供方都连不上说明是本机网络断了，换提供方没有用，而调查还有时间：等一下再整轮试。
 * 次数有上限；有任何一家连上了（哪怕回了错误）就不算断网。
 */
const CONNECT_OUTAGE_WAITS_MS = [15_000, 30_000];

/** 调一次模型，拿回按 schema 校验过的对象。 */
export async function callJson<T>(params: CallJsonParams): Promise<T> {
  const { step, system, user, schema, images, maxTokens, env, signal } = params;
  const logger = console;
  signal?.throwIfAborted();
  const providerTimeoutMs = getTimeoutMs(env, "ORCHESTRATE_PROVIDER_TIMEOUT_MS", 45000);
  const withImages = Boolean(images?.length);

  const startTime = Date.now();
  const errors: string[] = [];
  const providers = providersFor(env, step, withImages);


  // 阶段级硬预算
  // deadlineMs 限制所有提供方和重试的总耗时，避免逐次调用各自耗尽预算。

  const stageDeadlineMs = positiveMs(params.deadlineMs);
  const stageRemainingMs = () =>
    stageDeadlineMs === undefined ? undefined : stageDeadlineMs - Date.now();
  const stageBudgetExpired = () => {
    const left = stageRemainingMs();
    return left !== undefined && left <= 0;
  };
  /** 单次尝试的生效超时 = min(per-provider 预算, 阶段剩余) */
  const attemptTimeoutMs = (perProviderMs: number) => {
    const limits = [perProviderMs];
    const left = stageRemainingMs();
    if (left !== undefined) limits.push(left);
    return Math.max(1, Math.min(...limits));
  };
  const noteStageBudgetExhausted = () => {
    logger.error("[orchestrate-provider] stage_budget_exhausted", {
      step,
      budgetMs: stageDeadlineMs === undefined ? undefined : stageDeadlineMs - startTime,
      elapsedMs: Date.now() - startTime,
    });
  };

  if (areCloudProvidersHardSkipped(providers, env)) {
    throw new ProviderFallbackError("所有备用模型均已调用失败，请检查模型配置或稍后重试", [
      "configured cloud providers already skipped this process",
    ]);
  }

  /**
   * 调一次 provider 拿文本，本地 parse；若是坏 JSON，同 provider 再修一次（仅 1 次），
   * 一次坏格式不该让整步失败。
   */
  const invokeAndParse = async (
    provider: ModelProvider,
    model: string,
    timeoutMs: number
  ): Promise<T> => {
    const call = (callSystem: string, callUser: string, callSignal: AbortSignal): Promise<ModelReply> =>
      provider.call({ env, step, model, system: callSystem, user: callUser, images, maxTokens, signal: callSignal });
    return withExecutionBudget(async (budgetSignal) => {
      const prompt = `${system}\n\n# RESPONSE SCHEMA\n${JSON.stringify(schema)}`;
      const raw = await call(prompt, user, budgetSignal);
      budgetSignal.throwIfAborted();
      try {
        return parseModelJson(raw.text, raw.model, schema) as T;
      } catch (parseError) {
        if (!(parseError instanceof ModelOutputError)) throw parseError;
        budgetSignal.throwIfAborted();
        logger.error("[orchestrate-provider] json_parse_error", {
          step, provider: provider.id, model,
          message: parseError.message, textChars: raw.text?.length ?? 0,
        });

        // One schema-constrained rewrite, within the same deadline; no guessed JSON completion.
        logger.info("[orchestrate-provider] json_repair_retry", {
          step, provider: provider.id, model, tag: "fallback",
        });
        const repairPrompt = [
          prompt,
          "",
          "# CRITICAL OUTPUT RULE",
          "Return ONLY one valid JSON object. No markdown fences. No commentary.",
          "Escape all quotes inside strings. No trailing commas. Complete all braces.",
        ].join("\n");
        const repairedRaw = await call(repairPrompt, repairRequest(raw.text, user), budgetSignal);
        budgetSignal.throwIfAborted();
        return parseModelJson(repairedRaw.text, repairedRaw.model, schema) as T;
      }
    }, { signal, deadlineMs: stageDeadlineMs, timeoutMs, label: `${step} ${provider.id}:${model}` });
  };

  /**
   * 包装单个 provider 调用：start 日志 → 执行(+JSON repair retry) → complete/error 日志。
   * 返回的 Promise<{ ok: true; result } | { ok: false; error }> 便于外层累积 errors 数组。
   */
  const runOne = async (
    provider: ModelProvider,
    model: string
  ): Promise<{ ok: true; result: T } | { ok: false; msg: string; connectFailure: boolean }> => {
    for (let attempt = 1; ; attempt += 1) {
      const providerStart = Date.now();
      const attemptTimeout = attemptTimeoutMs(provider.timeoutMs(env, model) ?? providerTimeoutMs);
      logger.info("[orchestrate-provider] start", {
        step,
        provider: provider.id,
        model,
        timeoutMs: attemptTimeout,
        ...(attempt > 1 ? { attempt } : {}),
      });
      try {
        const result = await invokeAndParse(provider, model, attemptTimeout);
        logger.info("[orchestrate-provider] complete", {
          step,
          provider: provider.id,
          model,
          latencyMs: Date.now() - providerStart,
        });
        timeoutStrikes.delete(provider.id);
        return { ok: true, result };
      } catch (error) {
        signal?.throwIfAborted();
        const message = error instanceof Error ? error.message : `${provider.id} 调用失败`;
        logger.error("[orchestrate-provider] error", {
          step,
          provider: provider.id,
          model,
          latencyMs: Date.now() - providerStart,
          timeoutMs: attemptTimeout,
          message,
          // fetch failed 本身不说原因；底层的连接错误（如 ECONNRESET、证书握手失败）在 cause 里。
          cause: (error as { cause?: { code?: string; message?: string } })?.cause?.code
            ?? (error as { cause?: { message?: string } })?.cause?.message,
          attempt,
        });
        // 没连上服务器才算连接失败：服务器回了错误（额度、鉴权、内容）或超时都不重试。
        const connectFailure = error instanceof ProviderError && error.kind === "connect";
        // A reply cut off mid-stream or JSON still broken after the repair pass is usually a one-off;
        // with the fallback provider unavailable, one more try is what keeps the run from failing.
        const brokenReply =
          (error instanceof ProviderError && error.kind === "empty") ||
          (error instanceof ModelOutputError && error.kind === "unparsable");
        if (connectFailure && attempt < CONNECT_ATTEMPTS && !stageBudgetExpired()) continue;
        if (brokenReply && attempt < 2 && !stageBudgetExpired()) continue;
        if (!stageBudgetExpired()) noteProviderFailure(provider, model, error);
        return { ok: false, msg: message, connectFailure };
      }
    }
  };

  for (let outageRound = 0; ; outageRound += 1) {
    let attempted = 0;
    let onlyConnectFailures = true;
    for (const provider of providers) {
      signal?.throwIfAborted();
      if (stageBudgetExpired()) {
        noteStageBudgetExhausted();
        errors.push(
          `[stage] 阶段硬预算 ${stageDeadlineMs === undefined ? 0 : stageDeadlineMs - startTime}ms 已用尽，不再尝试后续 provider`
        );
        break;
      }
      if (isProviderSkipped(provider)) {
        errors.push(`[${provider.id}] 本进程已因额度耗尽跳过`);
        continue;
      }
      const model = provider.modelFor(env, step, withImages);
      if (!provider.configured(env)) {
        errors.push(`[${provider.id}:${model}] 未配置 ${provider.apiKeyEnv}`);
        continue;
      }
      const out = await runOne(provider, model);
      if (out.ok) return out.result;
      errors.push(`[${provider.id}:${model}] ${out.msg}`);
      attempted += 1;
      if (!out.connectFailure) onlyConnectFailures = false;
    }
    const waitMs = CONNECT_OUTAGE_WAITS_MS[outageRound];
    if (waitMs === undefined || attempted === 0 || !onlyConnectFailures) break;
    const left = stageRemainingMs();
    if (left !== undefined && left <= waitMs) break;
    logger.warn("[orchestrate-provider] connect_outage_retry", { step, round: outageRound + 1, waitMs, providers: attempted });
    await sleep(waitMs, undefined, { signal });
  }

  const friendlyMessage =
    errors.length > 0 ? "所有备用模型均已调用失败，请检查模型配置或稍后重试" : "没有配置可用的模型";
  throw new ProviderFallbackError(friendlyMessage, errors);
}
