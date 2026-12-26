/** Single-process durable runs. Snapshot revisions and event cursors are independent. */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase, REUSE_CLAIM_SQL } from "./sqliteStore.js";
import type { InvestigationSnapshot } from "../../../shared/investigation/schema.js";
import { FINAL_STATUSES, isOver, type HistoryRow, type RunStatus } from "../../../shared/run.js";

/** follow-up 只在旧记录里出现。 */
type RunKind = "initial" | "follow-up" | "recheck";

export type RunRecord = {
  runId: string;
  caseId: string;
  ownerHash: string | null;
  clientRequestId: string | null;
  inputHash: string | null;
  kind: RunKind;
  status: RunStatus;
  revision: number;
  snapshot: InvestigationSnapshot | null;
  lastEventSeq: number;
  resultId: string | null;
  createdAt: number;
  updatedAt: number;
};
/** claim 是用户贴的整段话。库里已经这么存了，不能改名。 */
type StoredRunInput = { claim: string; intake: { images: Array<{ dataUrl: string }> } | null };
type DurableRunEvent = Record<string, unknown> & { runId: string; eventSeq: number; timestamp: number };
export type PublishedRunResult = {
  resultId: string;
  runId: string;
  revision: number;
  kind: "partial" | "final";
  snapshot: InvestigationSnapshot;
  createdAt: number;
};
export type CreateRunInput = {
  runId: string;
  caseId: string;
  ownerHash?: string | null;
  clientRequestId?: string | null;
  inputHash?: string | null;
  kind?: RunKind;
  input?: StoredRunInput;
  now: number;
};
export type CommitRunInput = {
  events: Record<string, unknown>[];
  status?: RunStatus;
  snapshot?: InvestigationSnapshot;
  publication?: "partial" | "final";
};
type RunRow = Omit<RunRecord, "snapshot"> & { snapshot: string | null };
type ResultRow = Omit<PublishedRunResult, "snapshot"> & { snapshot: string };
function toRecord(row: RunRow): RunRecord {
  let snapshot: InvestigationSnapshot | null = null;
  if (row.snapshot) {
    try { snapshot = JSON.parse(row.snapshot) as InvestigationSnapshot; } catch { /* Legacy corrupt snapshots stay unavailable. */ }
  }
  return {
    runId: row.runId, caseId: row.caseId, ownerHash: row.ownerHash,
    clientRequestId: row.clientRequestId, inputHash: row.inputHash,
    kind: row.kind ?? "initial", status: row.status, revision: row.revision,
    snapshot, lastEventSeq: row.lastEventSeq ?? 0,
    resultId: row.resultId ?? null, createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}
const RESULT_COLUMNS = "resultId, runId, revision, kind, snapshot, createdAt";
function toResult(row: ResultRow): PublishedRunResult {
  return { ...row, snapshot: JSON.parse(row.snapshot) as InvestigationSnapshot };
}

/** Input and diagnostic payloads are private. Never persist transport credentials. */
function json(value: unknown): string {
  const encoded = JSON.stringify(value, (key, entry: unknown) =>
    /^(?:authorization|proxy-authorization|cookie|set-cookie|api[_-]?key|access[_-]?token|refresh[_-]?token|password|client[_-]?secret|secret|credentials)$/i.test(key)
      ? undefined : entry);
  if (encoded === undefined) throw new Error("Cannot persist undefined JSON");
  return encoded;
}

export type RunStore = ReturnType<typeof createRunStore>;
function createRunStore(db: DatabaseSync) {
  const selectRun = db.prepare("SELECT * FROM runs WHERE runId = ?");
  const read = (runId: string): RunRecord | null => {
    const row = selectRun.get(runId) as RunRow | undefined;
    return row ? toRecord(row) : null;
  };
  function transaction<T>(work: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try { const value = work(); db.exec("COMMIT"); return value; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function appendEvents(run: RunRecord, payloads: Record<string, unknown>[], now: number): DurableRunEvent[] {
    const insert = db.prepare("INSERT INTO run_events (runId, eventSeq, payload, createdAt) VALUES (?, ?, ?, ?)");
    const events = payloads.map((payload, index) => {
      const encoded = json({ ...payload, runId: run.runId, eventSeq: run.lastEventSeq + index + 1, timestamp: now });
      const event = JSON.parse(encoded) as DurableRunEvent;
      insert.run(run.runId, event.eventSeq, encoded, now);
      return event;
    });
    if (events.length) db.prepare("UPDATE runs SET lastEventSeq = ?, updatedAt = ? WHERE runId = ?")
      .run(events[events.length - 1]!.eventSeq, now, run.runId);
    return events;
  }
  function commitInside(runId: string, input: CommitRunInput, now: number): { run: RunRecord; events: DurableRunEvent[]; result?: PublishedRunResult } {
    const current = read(runId);
    if (!current) throw new Error(`run not found: ${runId}`);
    if (isOver(current.status)) return { run: current, events: [] };
    const status = input.status ?? current.status;
    if (current.status === "cancelling" && (
      !["cancelling", "cancelled", "interrupted"].includes(status) ||
      input.publication === "final" || input.snapshot?.phase === "complete" ||
      input.events.some((event) => event.type === "run_state" &&
        !["cancelling", "cancelled", "interrupted"].includes(String(event.status)))
    )) return { run: current, events: [] };
    const snapshot = input.snapshot ?? current.snapshot;
    const encodedSnapshot = snapshot ? json(snapshot) : null;
    const revision = current.revision + (input.snapshot ? 1 : 0);
    let result: PublishedRunResult | undefined;
    if (input.publication) {
      if (!snapshot) throw new Error("Cannot publish a run without a snapshot");
      const last = db.prepare("SELECT COALESCE(MAX(revision), 0) AS revision FROM run_results WHERE runId = ?").get(runId) as { revision: number };
      result = {
        resultId: randomUUID(), runId, revision: last.revision + 1,
        kind: input.publication, snapshot,
        createdAt: now,
      };
      db.prepare("INSERT INTO run_results (resultId, runId, revision, kind, snapshot, createdAt) VALUES (?, ?, ?, ?, ?, ?)")
        .run(result.resultId, runId, result.revision, result.kind, encodedSnapshot, now);
    }
    db.prepare("UPDATE runs SET status = ?, snapshot = ?, revision = ?, resultId = ?, updatedAt = ? WHERE runId = ?")
      .run(status, encodedSnapshot, revision, result?.resultId ?? current.resultId, now, runId);
    const events = appendEvents(current, input.events, now);
    return { run: read(runId)!, events, ...(result ? { result } : {}) };
  }
  return {
    /** Claim before boot recovery. Merely opening a store does not claim execution authority. */
    claimRuntime(): () => void {
      const token = randomUUID();
      const localHost = hostname();
      transaction(() => {
        const owner = db.prepare("SELECT pid, hostname FROM runtime_owner WHERE singleton = 1").get() as
          { pid: number; hostname: string } | undefined;
        if (owner) {
          if (owner.hostname !== localHost) throw new Error("Runtime storage belongs to another host; refusing takeover");
          if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw new Error("Invalid runtime owner PID; refusing takeover");
          // Signal 0 checks existence only. EPERM and unknown errors are not proof of death.
          let dead = false;
          try { process.kill(owner.pid, 0); }
          catch (error) { dead = (error as NodeJS.ErrnoException).code === "ESRCH"; }
          if (!dead) throw new Error(`Runtime already owned by a live process (pid=${owner.pid})`);
        }
        db.prepare(`INSERT INTO runtime_owner (singleton, pid, hostname, token, claimedAt)
          VALUES (1, ?, ?, ?, ?) ON CONFLICT(singleton) DO UPDATE SET
          pid = excluded.pid, hostname = excluded.hostname, token = excluded.token, claimedAt = excluded.claimedAt`)
          .run(process.pid, localHost, token, Date.now());
      });
      let released = false;
      const release = () => {
        if (released) return;
        transaction(() => { db.prepare("DELETE FROM runtime_owner WHERE singleton = 1 AND token = ?").run(token); });
        released = true;
        process.off("exit", onExit);
      };
      const onExit = () => {
        try { release(); }
        catch (error) { console.error("[runtime] Could not release runtime ownership on exit", error); }
      };
      process.once("exit", onExit);
      return release;
    },
    create(input: CreateRunInput): RunRecord {
      return transaction(() => {
        const ownerHash = input.ownerHash ?? null;
        db.prepare(`INSERT INTO runs (runId, caseId, ownerHash, clientRequestId, inputHash, kind,
          status, revision, snapshot, activities, lastSeq, lastEventSeq, createdAt, updatedAt)
          VALUES (?, ?, ?, ?, ?, ?, 'accepted', 0, NULL, '[]', 0, 0, ?, ?)`)
          .run(input.runId, input.caseId, ownerHash, input.clientRequestId ?? null, input.inputHash ?? null,
            input.kind ?? "initial", input.now, input.now);
        if (input.input) db.prepare("INSERT INTO run_inputs (runId, payload) VALUES (?, ?)").run(input.runId, json(input.input));
        appendEvents(read(input.runId)!, [{ type: "run_state", status: "accepted", terminal: false }], input.now);
        return read(input.runId)!;
      });
    },
    get: read,
    getInput(runId: string): StoredRunInput | null {
      const row = db.prepare("SELECT payload FROM run_inputs WHERE runId = ?").get(runId) as { payload: string } | undefined;
      return row ? JSON.parse(row.payload) as StoredRunInput : null;
    },
    findByIdempotencyKey(ownerHash: string | null, clientRequestId: string): RunRecord | null {
      const row = db.prepare("SELECT * FROM runs WHERE ownerHash IS ? AND clientRequestId = ? ORDER BY createdAt ASC LIMIT 1")
        .get(ownerHash, clientRequestId) as RunRow | undefined;
      return row ? toRecord(row) : null;
    },
    commit(runId: string, input: CommitRunInput, now = Date.now()) {
      return transaction(() => commitInside(runId, input, now));
    },
    listEvents(runId: string, afterEventSeq = 0, limit?: number): DurableRunEvent[] {
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new RangeError("Event page limit must be a positive integer");
      const rows = (limit === undefined
        ? db.prepare("SELECT payload FROM run_events WHERE runId = ? AND eventSeq > ? ORDER BY eventSeq ASC").all(runId, afterEventSeq)
        : db.prepare("SELECT payload FROM run_events WHERE runId = ? AND eventSeq > ? ORDER BY eventSeq ASC LIMIT ?")
          .all(runId, afterEventSeq, Math.min(limit, 1000))) as Array<{ payload: string }>;
      return rows.map((row) => JSON.parse(row.payload) as DurableRunEvent);
    },
    /** 最近一次发布的结果。分享和复用读它；页面读 runs.snapshot。 */
    getResult(runId: string): PublishedRunResult | null {
      const row = db.prepare(`SELECT ${RESULT_COLUMNS} FROM run_results WHERE runId = ? ORDER BY revision DESC LIMIT 1`).get(runId) as ResultRow | undefined;
      return row ? toResult(row) : null;
    },
    *listReuseCandidates(message: string, sinceMs: number): Iterable<string> {
      const rows = db.prepare(`SELECT r.runId FROM run_inputs i JOIN runs r ON r.runId = i.runId
        WHERE ${REUSE_CLAIM_SQL} = ? AND r.status = 'completed' AND r.kind IN ('initial', 'recheck')
          AND COALESCE(json_array_length(i.payload, '$.intake.images'), 0) = 0
          AND COALESCE(json_array_length(i.payload, '$.intake.links'), 0) = 0
          AND CASE WHEN json_valid(r.snapshot) THEN json_type(r.snapshot, '$.reusedFrom') IS NULL END
          AND EXISTS (SELECT 1 FROM run_results rr WHERE rr.runId = r.runId AND rr.kind = 'final' AND rr.createdAt >= ?)
        ORDER BY r.updatedAt DESC, r.runId DESC`).iterate(message, sinceMs);
      for (const row of rows) yield row.runId as string;
    },
    listByOwner(ownerHash: string, limit = 50): HistoryRow[] {
      const boundedLimit = Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.floor(limit))) : 50;
      // 只把摘要送出 SQLite。旧快照损坏或还没生成时，才读取原始输入。
      return db.prepare(`WITH recent AS (
        SELECT runId, status, createdAt, CASE WHEN json_valid(snapshot) THEN snapshot END AS doc
        FROM runs WHERE ownerHash = ? ORDER BY createdAt DESC, runId DESC LIMIT ?
      ) SELECT runId, status, createdAt,
        COALESCE(json_extract(doc, '$.originalClaim'),
          (SELECT CASE WHEN json_valid(payload) THEN json_extract(payload, '$.claim') END
           FROM run_inputs WHERE runId = recent.runId), '') AS claim,
        json_extract(doc, '$.conclusion.label') AS label,
        CASE WHEN json_type(doc, '$.conclusion') = 'object' AND EXISTS (
          SELECT 1 FROM json_each(doc, '$.claims') AS point
          WHERE CASE WHEN point.type = 'object' THEN json_extract(point.value, '$.harm') END IN ('body', 'money')
        ) THEN '别照做' ELSE '' END AS warning
        FROM recent ORDER BY createdAt DESC, runId DESC`).all(ownerHash, boundedLimit) as HistoryRow[];
    },
    deleteOwned(runId: string, ownerHash: string): boolean {
      return transaction(() => {
        const current = read(runId);
        if (!current || current.ownerHash !== ownerHash || !isOver(current.status)) return false;
        db.prepare(`UPDATE shares SET revokedAt = COALESCE(revokedAt, ?), projection = '{}'
          WHERE runId = ? OR resultId IN (SELECT resultId FROM run_results WHERE runId = ?)`)
          .run(Date.now(), runId, runId);
        // All run-private tables have ON DELETE CASCADE.
        db.prepare("DELETE FROM runs WHERE runId = ?").run(runId);
        return true;
      });
    },
    markInterruptedOnBoot(lastSnapshotOf: (run: RunRecord) => InvestigationSnapshot, now = Date.now()): number {
      return transaction(() => {
        const rows = db.prepare(`SELECT * FROM runs WHERE status NOT IN (${FINAL_STATUSES.map(() => "?").join(",")})`).all(...FINAL_STATUSES) as RunRow[];
        for (const row of rows) {
          const current = toRecord(row);
          const snapshot = lastSnapshotOf(current);
          commitInside(current.runId, {
            status: "interrupted", snapshot, publication: "partial",
            events: [{ type: "investigation_snapshot", investigation: snapshot }, { type: "run_state", status: "interrupted", terminal: true }],
          }, now);
        }
        return rows.length;
      });
    },
  };
}

export function openRunStore(): RunStore | null {
  const db = openDatabase();
  return db ? createRunStore(db) : null;
}
