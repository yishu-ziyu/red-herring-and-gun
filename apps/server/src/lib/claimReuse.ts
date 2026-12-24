import type { InvestigationSnapshotV1 } from "../../../shared/investigation/schema.js";
import { CHECK_METHOD } from "./check/snapshot.js";
import { createRunRecorder } from "./runRecorder.js";
import type { RunService } from "./runService.js";
import type { PublishedRunResult } from "./runStore.js";

const REUSE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

function normalizeClaimForReuse(text: string): string {
  return text
    .trim()
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, " ")
    .toLowerCase()
    .replace(/[\s\p{P}~`^|]/gu, "");
}

export function findReusableResult(runs: RunService, claim: string, now = Date.now()): PublishedRunResult | null {
  const key = normalizeClaimForReuse(claim);
  // 带链接的不复用：网址没变，里面的文章可能改了。
  if (!key || /https?:\/\//.test(claim)) return null;
  const since = now - REUSE_WINDOW_MS;
  for (const candidate of runs.listReuseCandidates(since)) {
    if (normalizeClaimForReuse(candidate.claim) !== key) continue;
    const result = runs.getResult(candidate.runId);
    const snapshot = result?.snapshot;
    if (!result || result.kind !== "final" || result.createdAt < since) continue;
    if (!snapshot || snapshot.method !== CHECK_METHOD || snapshot.phase !== "complete" || !snapshot.conclusion || snapshot.reusedFrom) continue;
    try {
      createRunRecorder(candidate.runId).validateSnapshot(snapshot, { requireEvidenceMaterials: true });
    } catch {
      continue;
    }
    return result;
  }
  return null;
}

function relocateSpans(snapshot: InvestigationSnapshotV1, claim: string): InvestigationSnapshotV1 {
  if (snapshot.originalClaim === claim) return snapshot;
  const previous = snapshot.originalClaim;
  return {
    ...snapshot,
    originalClaim: claim,
    claims: snapshot.claims.map((item) => {
      if (!item.originalSpan) return item;
      const { originalSpan, ...rest } = item;
      const piece = previous.slice(originalSpan.start, originalSpan.end);
      const start = piece ? claim.indexOf(piece) : -1;
      return start >= 0 ? { ...rest, originalSpan: { start, end: start + piece.length } } : rest;
    }),
  };
}

export function commitReusedResult(runs: RunService, run: { runId: string; claim: string }, source: PublishedRunResult): void {
  const { runId, claim } = run;
  const recorder = createRunRecorder(runId);
  recorder.recordMaterial({ kind: "original-input", content: JSON.stringify(runs.getInput(runId) ?? { claim }) });
  const sourceRecorder = createRunRecorder(source.runId);
  const copied = new Map<string, string>();
  const copy = (materialId: string | undefined): string | undefined => {
    if (!materialId) return undefined;
    const existing = copied.get(materialId);
    if (existing) return existing;
    const material = sourceRecorder.getMaterial(materialId);
    if (!material) throw new Error("Reused result references a missing material");
    const next = recorder.recordMaterial({
      ...(material.url ? { url: material.url } : {}),
      kind: material.kind,
      content: material.content,
      metadata: material.metadata,
    });
    copied.set(materialId, next);
    return next;
  };
  const base = relocateSpans(structuredClone(source.snapshot), claim);
  const checkedAt = base.checkedAt ?? new Date(source.createdAt).toISOString();
  const snapshot: InvestigationSnapshotV1 = {
    ...base,
    sources: base.sources.map((item) => (item.materialId ? { ...item, materialId: copy(item.materialId)! } : item)),
    claims: base.claims.map((item) => ({
      ...item,
      evidence: item.evidence.map((link) => (link.materialId ? { ...link, materialId: copy(link.materialId)! } : link)),
    })),
    reusedFrom: { checkedAt },
  };
  runs.settle(runId, {
    outcome: "reused",
    message: claim,
    snapshot,
  });
}
