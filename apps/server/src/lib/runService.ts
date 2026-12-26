/** Durable run authority: commit before broadcasting; no in-memory persistence fallback. */
import { createHash, randomUUID } from "node:crypto";
import { validateInvestigationSnapshot, type InterruptionReason, type InvestigationSnapshot } from "../../../shared/investigation/schema.js";
import type { Reservation } from "./quotaLedger.js";
import { RUN_FINAL_STATUS, type RunEnding, type RunOutcome } from "./run/outcome.js";
import { createRunRecorder } from "./runRecorder.js";
import { isOver } from "../../../shared/run.js";
import type { CommitRunInput, CreateRunInput, RunRecord, RunStore } from "./runStore.js";

type StartRunInput = Omit<CreateRunInput, "runId" | "caseId" | "now"> & { reservation: Reservation };
type StartRunResult = { kind: "created" | "existing"; run: RunRecord } | { kind: "conflict"; existing: RunRecord };
type CancelResult = { kind: "cancelling" | "already-terminal"; run: RunRecord } | { kind: "not-found" };

export function hashRunInput(message: string, extras: unknown): string {
  return createHash("sha256").update(`${message}\u0000${JSON.stringify(extras)}`).digest("hex").slice(0, 32);
}

/** 没跑完的最后一帧：已经读到的网页都留着，没判断完的点标成中断。 */
function interrupted(
  last: InvestigationSnapshot | undefined,
  message: string,
  reason: InterruptionReason | undefined,
  quotaCharged = false,
): InvestigationSnapshot {
  const base = last && last.phase !== "complete" && !last.conclusion ? last : { schemaVersion: 1 as const, originalClaim: message, claims: [], sources: [] };
  return {
    ...base,
    phase: "interrupted",
    claims: base.claims.map((claim) => (claim.progress === "complete" ? claim : { ...claim, progress: "interrupted" as const })),
    ...(reason ? { interruptionReason: reason } : {}),
    ...(quotaCharged ? { quotaCharged: true } : {}),
  };
}

const snapshotEvent = (snapshot: InvestigationSnapshot) => ({ type: "investigation_snapshot", investigation: snapshot });

export type RunService = ReturnType<typeof createRunService>;
export function createRunService(store: RunStore) {
  const active = new Map<string, AbortController>();
  const reservations = new Map<string, Reservation>();
  const subscribers = new Map<string, Set<(event: Record<string, unknown>) => void>>();

  function commit(runId: string, input: CommitRunInput, outcome?: RunOutcome) {
    const result = store.commit(runId, input);
    if (isOver(result.run.status)) ended(runId, outcome);
    for (const event of result.events) {
      for (const listener of [...(subscribers.get(runId) ?? [])]) {
        try { listener(event); } catch { subscribers.get(runId)?.delete(listener); }
      }
    }
    return result;
  }

  /** The only place a run's quota is settled: when it actually ends, by the outcome it ended with. */
  function ended(runId: string, outcome?: RunOutcome) {
    const reservation = reservations.get(runId);
    if (reservation && !outcome) console.error(`[quota] run 没有结局就结束了，按服务端失败退还 runId=${runId}`);
    try { reservation?.settle(outcome ?? "server-error"); }
    catch (error) { console.error(`[quota] settlement failed runId=${runId}`, error); }
    reservations.delete(runId);
    const controller = active.get(runId);
    active.delete(runId);
    controller?.abort(new Error("execution-ended"));
  }

  return {
    activeCount: () => active.size,
    signalFor: (runId: string) => active.get(runId)?.signal,
    findExisting: store.findByIdempotencyKey,
    /** A created run owns the reservation; any other result returns it. */
    start({ reservation, ...input }: StartRunInput): StartRunResult {
      let transferred = false;
      try {
        const runId = randomUUID();
        const controller = new AbortController();
        let run: RunRecord;
        try {
          run = store.create({ ...input, runId, caseId: runId.slice(0, 8), now: Date.now() });
        } catch (error) {
          const existing = input.clientRequestId && store.findByIdempotencyKey(input.ownerHash ?? null, input.clientRequestId);
          if (!existing) throw error;
          return input.inputHash === existing.inputHash ? { kind: "existing", run: existing } : { kind: "conflict", existing };
        }
        active.set(runId, controller);
        reservations.set(runId, reservation);
        transferred = true;
        return { kind: "created", run };
      } finally {
        if (!transferred) reservation.release();
      }
    },
    /** 开始执行。查到哪一步由快照的 phase 说，不记在 status 里。 */
    begin(runId: string): void {
      if (store.get(runId)?.status === "accepted") commit(runId, { status: "running", events: [{ type: "run_state", status: "running", terminal: false }] });
    },
    cancel(runId: string): CancelResult {
      const current = store.get(runId);
      if (!current) return { kind: "not-found" };
      if (isOver(current.status)) return { kind: "already-terminal", run: current };
      const result = commit(runId, { status: "cancelling", events: [{ type: "run_state", status: "cancelling", terminal: false }] });
      active.get(runId)?.abort(new Error("cancelled-by-user"));
      return { kind: "cancelling", run: result.run };
    },
    /** In-progress snapshots only; a run's last snapshot is published by end. */
    emitSnapshot(runId: string, snapshot: InvestigationSnapshot): void {
      if (active.get(runId)?.signal.aborted !== false || snapshot.conclusion || snapshot.phase === "complete" || snapshot.phase === "clarify" || snapshot.phase === "interrupted") return;
      commit(runId, { snapshot, events: [snapshotEvent(snapshot)] });
    },
    /**
     * End a run: publish its last snapshot and result, then the terminal state; the quota settles by outcome as it ends.
     * A final result whose evidence is not in this run's saved materials throws before anything is written;
     * the caller ends the run as a failure instead.
     */
    end(runId: string, ending: RunEnding): void {
      const current = store.get(runId);
      if (!current || isOver(current.status)) return;
      if (current.status === "cancelling") ending = { outcome: "cancelled", reason: "cancelled", message: ending.message };
      const { outcome } = ending;
      const status = RUN_FINAL_STATUS[outcome];
      const quotaCharged =
        (outcome === "clarify" || outcome === "cancelled") &&
        Boolean(reservations.get(runId)?.willCharge(outcome));
      let snapshot: InvestigationSnapshot;
      if (outcome === "completed" || outcome === "reused") {
        snapshot = validateInvestigationSnapshot(ending.snapshot);
        if (snapshot.phase !== "complete" || !snapshot.conclusion) throw new Error("Missing final conclusion");
        createRunRecorder(runId).validateSnapshot(snapshot);
      } else if (outcome === "clarify") {
        const received = current.snapshot;
        if (!received || received.phase !== "received" || received.claims.length || received.conclusion) throw new Error("Cannot clarify after investigation");
        snapshot = validateInvestigationSnapshot({
          ...received,
          phase: "clarify",
          question: ending.question,
          ...(quotaCharged ? { quotaCharged: true } : {}),
        });
      } else {
        snapshot = interrupted(current.snapshot ?? undefined, ending.message, ending.reason, quotaCharged);
      }
      commit(runId, {
        status, snapshot, publication: status === "completed" ? "final" : "partial",
        events: [snapshotEvent(snapshot), { type: "run_state", status, terminal: true }],
      }, outcome);
    },
    /** 两次写入都失败时，持久状态留给重启恢复，先退还进程内的占位。 */
    abandon(runId: string) {
      ended(runId, "server-error");
    },
    get: store.get,
    getInput: store.getInput,
    getResult: store.getResult,
    listByOwner: store.listByOwner,
    listReuseCandidates: store.listReuseCandidates,
    deleteOwned: store.deleteOwned,
    replayEvents: store.listEvents,
    markInterruptedOnBoot: () => store.markInterruptedOnBoot((run) =>
      interrupted(run.snapshot ?? undefined, run.snapshot?.originalClaim ?? store.getInput(run.runId)?.claim ?? "", "restarted")),
    subscribe(runId: string, listener: (event: Record<string, unknown>) => void): () => void {
      const listeners = subscribers.get(runId) ?? new Set();
      listeners.add(listener);
      subscribers.set(runId, listeners);
      return () => { listeners.delete(listener); if (!listeners.size) subscribers.delete(runId); };
    },
  };
}
