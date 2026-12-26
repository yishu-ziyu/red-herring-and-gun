import type { InvestigationSnapshot } from "../../../shared/investigation/schema.js";
import { CHECK_METHOD } from "./check/snapshot.js";
import { createRunRecorder } from "./runRecorder.js";
import type { RunService } from "./runService.js";
import type { PublishedRunResult } from "./runStore.js";

const REUSE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function findReusableResult(runs: RunService, message: string, now = Date.now()): PublishedRunResult | null {
  // 请求入库前已去掉首尾空白。单位大小写、内部空格和标点都可能改变含义。
  const key = message.trim();
  if (!key || /https?:\/\//i.test(key)) return null;
  const since = now - REUSE_WINDOW_MS;
  for (const candidate of runs.listReuseCandidates(since)) {
    if (candidate.message !== key) continue;
    const result = runs.getResult(candidate.runId);
    const snapshot = result?.snapshot;
    if (!result || result.kind !== "final" || result.createdAt < since) continue;
    if (!snapshot || snapshot.originalClaim !== key || snapshot.method !== CHECK_METHOD || snapshot.phase !== "complete" || !snapshot.conclusion || snapshot.reusedFrom) continue;
    try {
      createRunRecorder(candidate.runId).validateSnapshot(snapshot, { requireEvidenceMaterials: true });
    } catch {
      continue;
    }
    return result;
  }
  return null;
}

function relocateSpans(snapshot: InvestigationSnapshot, message: string): InvestigationSnapshot {
  if (snapshot.originalClaim === message) return snapshot;
  const previous = snapshot.originalClaim;
  return {
    ...snapshot,
    originalClaim: message,
    claims: snapshot.claims.map((claim) => {
      if (!claim.originalSpan) return claim;
      const { originalSpan, ...rest } = claim;
      const piece = previous.slice(originalSpan.start, originalSpan.end);
      const start = piece ? message.indexOf(piece) : -1;
      return start >= 0 ? { ...rest, originalSpan: { start, end: start + piece.length } } : rest;
    }),
  };
}

export function commitReusedResult(runs: RunService, run: { runId: string; message: string }, source: PublishedRunResult): void {
  const { runId, message } = run;
  const recorder = createRunRecorder(runId);
  recorder.recordMaterial({ kind: "original-input", content: JSON.stringify(runs.getInput(runId) ?? { claim: message }) });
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
  const base = relocateSpans(structuredClone(source.snapshot), message);
  const checkedAt = base.checkedAt ?? new Date(source.createdAt).toISOString();
  const snapshot: InvestigationSnapshot = {
    ...base,
    sources: base.sources.map((item) => (item.materialId ? { ...item, materialId: copy(item.materialId)! } : item)),
    claims: base.claims.map((item) => ({
      ...item,
      evidence: item.evidence.map((link) => (link.materialId ? { ...link, materialId: copy(link.materialId)! } : link)),
    })),
    reusedFrom: { checkedAt },
  };
  runs.end(runId, { outcome: "reused", message, snapshot });
}
