// Model router: provider order, process-wide skip state, connect retry, one JSON repair (modelJson.ts),
// and the stage deadline. Everything a provider needs to know about its own API lives in ./models.
// Timeouts are layered: the provider's per-attempt budget (ORCHESTRATE_PROVIDER_TIMEOUT_MS unless the
// provider overrides it for a model) and the caller's stage deadline; the shorter one applies.

import { setTimeout as sleep } from "node:timers/promises";
import { ExecutionTimeoutError, getTimeoutMs, withExecutionBudget } from "./executionBudget.js";
import { ModelOutputError, parseModelJson, repairRequest } from "./modelJson.js";
import { stepEnvKey, envValue, MODEL_PROVIDERS, ProviderError, type ModelProvider, type ModelReply, type ModelStep } from "./models/index.js";

/** 进程内冷却十分钟，适用于额度、鉴权失败或超时达到阈值。 */
const skippedUntil = new Map<string, number>();
const timeoutStrikes = new Map<string, number>();
const PROVIDER_SKIP_MS = 10 * 60 * 1000;

function isProviderSkipped(provider: ModelProvider): boolean {
  const until = skippedUntil.get(provider.id);
  return typeof until === "number" && until > Date.now();
}

function skipProvider(provider: ModelProvider): void {
  skippedUntil.set(provider.id, Date.now() + PROVIDER_SKIP_MS);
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

/**
 * ORCHESTRATE_<STEP>_PROVIDER_ORDER, then ORCHESTRATE_TEXT_PROVIDER_ORDER, then the registry order.
 * Unknown names and duplicates are dropped; an empty result falls back to the registry order.
 * Image calls use the same order, keeping only providers with vision (registry order if none is listed).
 */
function providersFor(env: Record<string, string>, step: ModelStep, withImages: boolean): ModelProvider[] {
  const ordered = configuredOrder(env, step);
  if (!withImages) return ordered;
  const supportsImages = (provider: ModelProvider) =>
    provider.vision && (provider.acceptsImages?.(provider.modelFor(env, step, true)) ?? true);
  const vision = ordered.filter(supportsImages);
  return vision.length > 0 ? vision : MODEL_PROVIDERS.filter(supportsImages);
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
export class ProviderFallbackError extends Error {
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

// 每家先重试一次。整轮只有连接错误时，短暂等待后再试一轮。
const CONNECT_ATTEMPTS = 2;
const CONNECT_OUTAGE_WAITS_MS = [1_000];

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

  /**
   * 调一次 provider 拿文本，本地 parse；若是坏 JSON，同 provider 再修一次（仅 1 次），
   * 一次坏格式不该让整步失败。
   */
  const repairAttempted = new Set<ModelProvider>();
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
          kind: parseError.kind,
          message: parseError.message,
          ...(parseError.details.length ? { details: parseError.details } : {}),
          textChars: raw.text?.length ?? 0,
        });

        repairAttempted.add(provider);
        logger.info("[orchestrate-provider] json_repair_retry", {
          step, provider: provider.id, model,
          tag: parseError.kind === "schema" ? "schema_repair" : "syntax_repair",
        });
        const repairPrompt = [
          prompt,
          "",
          "# CRITICAL OUTPUT RULE",
          "Return ONLY one valid JSON object. No markdown fences. No commentary.",
          "Every required field in # RESPONSE SCHEMA must be present with the exact declared type (never omit required fields or substitute null).",
          "Escape all quotes inside strings. No trailing commas. Complete all braces.",
        ].join("\n");
        const repairedRaw = await call(repairPrompt, repairRequest(raw.text, user, parseError), budgetSignal);
        budgetSignal.throwIfAborted();
        try {
          return parseModelJson(repairedRaw.text, repairedRaw.model, schema) as T;
        } catch (secondError) {
          if (!(secondError instanceof ModelOutputError) || stageBudgetExpired()) throw secondError;
          budgetSignal.throwIfAborted();
          logger.info("[orchestrate-provider] json_repair_retry", {
            step, provider: provider.id, model, tag: "fresh_retry",
          });
          const reminder = secondError.details.length
            ? `\n\n# STRICT SCHEMA CHECKLIST (DO NOT REPEAT THESE ERRORS)\n${secondError.details.map((line) => `- ${line}`).join("\n")}`
            : "";
          const freshRaw = await call(repairPrompt + reminder, user, budgetSignal);
          budgetSignal.throwIfAborted();
          return parseModelJson(freshRaw.text, freshRaw.model, schema) as T;
        }
      }
    }, { signal, deadlineMs: stageDeadlineMs, timeoutMs, label: `${step} ${provider.id}:${model}` });
  };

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
        // 只有连接错误参与整轮重试，空回复只在本轮重试。
        const connectFailure = error instanceof ProviderError && error.kind === "connect";
        // 已发起修复说明服务端返回过正文，修复失败直接换提供方。
        if (!repairAttempted.has(provider) && !stageBudgetExpired()) {
          if (connectFailure && attempt < CONNECT_ATTEMPTS) continue;
          if (error instanceof ProviderError && error.kind === "empty" && attempt < 2) continue;
        }
        if (!stageBudgetExpired()) noteProviderFailure(provider, model, error);
        return { ok: false, msg: message, connectFailure: connectFailure && !repairAttempted.has(provider) };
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
        errors.push(`[${provider.id}] 暂时跳过（额度、鉴权或超时）`);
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
