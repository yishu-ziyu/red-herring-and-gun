/**
 * 一次调查的执行（请求通过校验、run 建好之后）：读材料 → 核查 → 结局 → RunService.settle 落终态。
 *
 * 不认识 SSE：订阅者来去不影响执行，取消是 run 自己的操作。
 */
import type { InterruptionReason, InvestigationSnapshotV1 } from "../../../../shared/investigation/schema.js";
import { SearchUnavailableError } from "../check/gather.js";
import { readMaterial, UnreadableMaterialError } from "../check/intake.js";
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
type InvestigationRequest = { runId: string; claim: string; images: string[] };

/** 执行并落终态；从不抛出，任何意外都按服务端失败收尾。 */
export async function runInvestigation(deps: InvestigationRunDeps, request: InvestigationRequest): Promise<void> {
  const { runs } = deps;
  const { runId } = request;
  const ending = await execute(deps, request);
  try {
    runs.settle(runId, ending);
  } catch (error) {
    console.error(`[run] result could not be published runId=${runId}`, error);
    try { runs.settle(runId, { outcome: "server-error", message: ending.message, snapshot: ending.snapshot }); }
    catch (storageError) { console.error(`[run] failure could not be persisted runId=${runId}`, storageError); }
  }
}

function reasonOf(error: unknown): InterruptionReason {
  if (error instanceof UnreadableMaterialError) return "material-unreadable";
  if (error instanceof SearchUnavailableError) return "search-unavailable";
  if (error instanceof ExecutionTimeoutError) return "timed-out";
  return "model-unavailable";
}

async function execute({ env, runs, totalTimeoutMs }: InvestigationRunDeps, { runId, claim, images }: InvestigationRequest): Promise<RunEnding> {
  const cancelled = runs.signalFor(runId);
  const deadlineMs = Date.now() + totalTimeoutMs;
  let message = claim;
  let snapshot: InvestigationSnapshotV1 | undefined;
  try {
    const recorder = createRunRecorder(runId);
    recorder.recordMaterial({ kind: "original-input", content: JSON.stringify(runs.getInput(runId) ?? { claim }) });
    runs.advance(runId, "extracting");
    await withExecutionBudget(async (signal) => {
      const read = await readMaterial(claim, images, { env, signal, deadlineMs });
      message = read.message;
      await runCheck({
        message, material: read.material, intake: read.pages, env, signal, deadlineMs, recorder,
        onSnapshot: (next) => {
          snapshot = read.notice ? { ...next, notice: read.notice } : next;
          runs.emitSnapshot(runId, snapshot);
        },
      });
    }, { signal: cancelled ?? undefined, timeoutMs: totalTimeoutMs, label: "整体核查" });
    recorder.assertHealthy();
    return { outcome: "completed", message, snapshot };
  } catch (error) {
    if (cancelled?.aborted) return { outcome: "cancelled", message, snapshot, reason: "cancelled" };
    const reason = reasonOf(error);
    console.error(`[run] ${reason} runId=${runId}`, error);
    return { outcome: reason === "timed-out" ? "timed-out" : "server-error", message, snapshot, reason };
  }
}
