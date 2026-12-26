/**
 * 一次调查的执行（请求通过校验、run 建好之后）：读材料 → 核查 → 结局 → RunService.end 落终态。
 *
 * 不认识 SSE：订阅者来去不影响执行，取消是 run 自己的操作。
 */
import type { InterruptionReason } from "../../../../shared/investigation/schema.js";
import { ProviderFallbackError } from "../providerRouter.js";
import { InvalidPlanError } from "../check/understand.js";
import { SearchUnavailableError } from "../check/gather.js";
import { readInput, UnreadableMaterialError } from "../check/readInput.js";
import { runCheck } from "../check/runCheck.js";
import { ExecutionTimeoutError, withExecutionBudget } from "../executionBudget.js";
import { createRunRecorder } from "../runRecorder.js";
import type { RunService } from "../runService.js";
import type { RunEnding } from "./outcome.js";

export type InvestigationRunDeps = {
  env: Record<string, string>;
  runs: RunService;
  /** 总时限（ORCHESTRATE_TOTAL_TIMEOUT_MS）。 */
  totalTimeoutMs: number;
};

/** 已通过校验、已建好 run 的一次调查请求。images 是 data URL。 */
type InvestigationRequest = { runId: string; message: string; images: string[] };

/** 执行并落终态；从不抛出，任何意外都按服务端失败收尾。 */
export async function runInvestigation(deps: InvestigationRunDeps, request: InvestigationRequest): Promise<void> {
  const { runs } = deps;
  const { runId } = request;
  try {
    const ending = await execute(deps, request);
    runs.end(runId, ending);
  } catch (error) {
    console.error(`[run] result could not be published runId=${runId}`, error);
    try { runs.end(runId, { outcome: "server-error", reason: "server-error", message: request.message }); }
    catch (storageError) {
      console.error(`[run] failure could not be persisted runId=${runId}`, storageError);
      runs.abandon(runId);
    }
  }
}

function reasonOf(error: unknown): Exclude<InterruptionReason, "cancelled"> {
  if (error instanceof UnreadableMaterialError) return "material-unreadable";
  if (error instanceof SearchUnavailableError) return "search-unavailable";
  if (error instanceof ExecutionTimeoutError) return "timed-out";
  if (error instanceof ProviderFallbackError) return "model-unavailable";
  if (error instanceof InvalidPlanError) return "invalid-plan";
  return "server-error";
}

async function execute({ env, runs, totalTimeoutMs }: InvestigationRunDeps, request: InvestigationRequest): Promise<RunEnding> {
  const deadlineMs = Date.now() + totalTimeoutMs;
  const { runId, images } = request;
  let { message } = request;
  const cancelled = runs.signalFor(runId);
  try {
    cancelled?.throwIfAborted();
    const recorder = createRunRecorder(runId);
    // run_inputs 已随任务原子写入，原图重查直接读取它。
    runs.begin(runId);
    const result = await withExecutionBudget(async (signal) => {
      const read = await readInput(message, images, { env, signal, deadlineMs });
      message = read.message;
      return runCheck({
        ...read, env, signal, deadlineMs, recorder,
        onSnapshot: (progress) => runs.emitSnapshot(runId, progress),
      });
    }, { signal: cancelled ?? undefined, timeoutMs: totalTimeoutMs, label: "整体核查" });
    recorder.assertHealthy();
    return { ...result, message };
  } catch (error) {
    if (cancelled?.aborted) return { outcome: "cancelled", message, reason: "cancelled" };
    const reason = reasonOf(error);
    console.error(`[run] ${reason} runId=${runId}`, error);
    return reason === "timed-out" ? { outcome: "timed-out", message, reason } : { outcome: "server-error", message, reason };
  }
}
