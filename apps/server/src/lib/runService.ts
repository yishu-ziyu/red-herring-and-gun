/** Durable run authority: commit before broadcasting; no in-memory persistence fallback. */
import { createHash, randomUUID } from "node:crypto";
import { validateInvestigationSnapshot, type InterruptionReason, type InvestigationSnapshotV1 } from "../../../shared/investigation/schema.js";
import type { Reservation } from "./quotaLedger.js";
import { RUN_FINAL_STATUS, type RunEnding, type RunOutcome } from "./run/outcome.js";
import { createRunRecorder } from "./runRecorder.js";
import { isTerminalStatus, type CommitRunInput, type CreateRunInput, type RunRecord, type RunStatus, type RunStore } from "./runStore.js";

type StartRunInput = Omit<CreateRunInput, "runId" | "caseId" | "now"> & { reservation: Reservation };
type StartRunResult = { kind: "created" | "existing"; run: RunRecord } | { kind: "conflict"; existing: RunRecord };
type CancelResult = { kind: "cancelling" | "already-terminal"; run: RunRecord } | { kind: "not-found" };

export function hashRunInput(claim: string, extras: unknown): string {
  return createHash("sha256").update(`${claim}\u0000${JSON.stringify(extras)}`).digest("hex").slice(0, 32);
}

/** 没跑完的最后一帧：已经读到的网页都留着，没判断完的点标成中断。 */
function interrupted(last: InvestigationSnapshotV1 | undefined, message: string, reason: InterruptionReason | undefined): InvestigationSnapshotV1 {
  const base = last ?? { schemaVersion: 1 as const, originalClaim: message, claims: [], sources: [], conflicts: [] };
  return {
    ...base,
    phase: "interrupted",
    claims: base.claims.map((claim) => (claim.progress === "complete" ? claim : { ...claim, progress: "interrupted" as const })),
    ...(reason ? { interruptionReason: reason } : {}),
  };
}

const snapshotEvent = (snapshot: InvestigationSnapshotV1) => ({ type: "investigation_snapshot", investigation: snapshot });

export type RunService = ReturnType<typeof createRunService>;
export function createRunService(store: RunStore) {
  const active = new Map<string, AbortController>();
  const reservations = new Map<string, Reservation>();
  const endingOutcomes = new Map<string, RunOutcome>();
  const subscribers = new Map<string, Set<(event: Record<string, unknown>) => void>>();

  function commit(runId: string, input: CommitRunInput) {
    const result = store.commit(runId, input);
    if (isTerminalStatus(result.run.status)) ended(runId);
    for (const event of result.events) {
      for (const listener of [...(subscribers.get(runId) ?? [])]) {
        try { listener(event); } catch { subscribers.get(runId)?.delete(listener); }
      }
    }
    return result;
  }

  /** The only place a run's quota is settled: when it actually ends, by the outcome it ended with. */
  function ended(runId: string) {
    const reservation = reservations.get(runId);
    const outcome = endingOutcomes.get(runId);
    if (reservation && !outcome) console.error(`[quota] run 没有结局就结束了，按服务端失败退还 runId=${runId}`);
    reservation?.settle(outcome ?? "server-error");
    reservations.delete(runId);
    const controller = active.get(runId);
    active.delete(runId);
    controller?.abort(new Error("execution-ended"));
  }

  return {
    signalFor: (runId: string) => active.get(runId)?.signal,
    findExisting: store.findByIdempotencyKey,
    /** A created run owns the reservation; any other result returns it. */
    start({ reservation, ...input }: StartRunInput): StartRunResult {
      const existingResult = (run: RunRecord): StartRunResult => {
        reservation.release();
        return input.inputHash === run.inputHash ? { kind: "existing", run } : { kind: "conflict", existing: run };
      };
      const find = () => input.clientRequestId ? store.findByIdempotencyKey(input.ownerHash ?? null, input.clientRequestId) : null;
      const existing = find();
      if (existing) return existingResult(existing);
      const runId = randomUUID();
      try {
        const run = store.create({ ...input, runId, caseId: runId.slice(0, 8), now: Date.now() });
        active.set(runId, new AbortController());
        reservations.set(runId, reservation);
        return { kind: "created", run };
      } catch (error) {
        const raced = find();
        if (raced) return existingResult(raced);
        reservation.release();
        throw error;
      }
    },
    advance(runId: string, status: RunStatus): void {
      const current = store.get(runId);
      if (!current || isTerminalStatus(current.status) || current.status === status) return;
      commit(runId, { status, events: [{ type: "run_state", status, terminal: isTerminalStatus(status) }] });
    },
    cancel(runId: string): CancelResult {
      const current = store.get(runId);
      if (!current) return { kind: "not-found" };
      if (isTerminalStatus(current.status)) return { kind: "already-terminal", run: current };
      const result = commit(runId, { status: "cancelling", events: [{ type: "run_state", status: "cancelling", terminal: false }] });
      active.get(runId)?.abort(new Error("cancelled-by-user"));
      return { kind: "cancelling", run: result.run };
    },
    /** In-progress snapshots only; a run's last snapshot is published by settle. */
    emitSnapshot(runId: string, snapshot: InvestigationSnapshotV1): void {
      if (!active.has(runId) || snapshot.phase === "complete" || snapshot.phase === "interrupted") return;
      commit(runId, { snapshot, status: snapshot.phase === "judging" ? "judging" : "investigating", events: [snapshotEvent(snapshot)] });
    },
    /**
     * End a run: publish its last snapshot and result, then the terminal state; the quota settles by outcome as it ends.
     * A final result whose evidence is not in this run's saved materials throws before anything is written;
     * the caller ends the run as a failure instead.
     */
    settle(runId: string, ending: RunEnding): void {
      const current = store.get(runId);
      if (!current || isTerminalStatus(current.status)) return;
      const outcome = current.status === "cancelling" ? "cancelled" : ending.outcome;
      const status = RUN_FINAL_STATUS[outcome];
      let snapshot: InvestigationSnapshotV1;
      if (status === "completed") {
        if (!ending.snapshot) throw new Error("Final result has no recorded investigation");
        snapshot = validateInvestigationSnapshot(ending.snapshot);
        createRunRecorder(runId).validateSnapshot(snapshot, { requireEvidenceMaterials: true });
      } else {
        snapshot = interrupted(ending.snapshot ?? current.snapshot ?? undefined, ending.message, status === "cancelled" ? "cancelled" : ending.reason);
      }
      endingOutcomes.set(runId, outcome);
      try {
        commit(runId, {
          status, snapshot, publication: status === "completed" ? "final" : "partial",
          events: [snapshotEvent(snapshot), { type: "run_state", status, terminal: true }],
        });
      } finally {
        endingOutcomes.delete(runId);
      }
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
