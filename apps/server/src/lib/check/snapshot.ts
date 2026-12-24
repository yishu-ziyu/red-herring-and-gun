/** 把核查进行到哪一步、查到了什么，写成页面和存档共用的快照。 */
import { labelToJudgment } from "../../../../shared/domain/labels.js";
import { investigationSourceId } from "../../../../shared/investigation/sourceIdentity.js";
import type { InvestigationClaim, InvestigationPhase, InvestigationSnapshotV1, InvestigationSource } from "../../../../shared/investigation/schema.js";
import type { Evidence, Page, Point, Verdict } from "./types.js";

export const CHECK_METHOD = 2;

export type CheckState = {
  message: string;
  phase: InvestigationPhase;
  points: Point[];
  pages: Page[];
  verdict?: Verdict;
  intake?: Page[];
  notice?: string;
};

const ROLE = { supports: "support", refutes: "contradict", background: "context-only" } as const;
const AROUND = 90;

function toSource(page: Page, intake: boolean): InvestigationSource {
  return {
    id: investigationSourceId(page.url), url: page.url, title: page.title, publisher: page.site,
    excerpt: page.text.slice(0, 200),
    ...(page.date ? { publishedAt: page.date } : {}),
    ...(page.materialId ? { materialId: page.materialId } : {}),
    retrievedAt: page.retrievedAt, reachable: true, excerptKind: "page-excerpt",
    fetchStatus: page.truncated ? "truncated" : "fetched",
    ...(intake ? { material: "user-intake" as const } : {}),
  };
}

function toEvidence({ page, quote, stance }: Evidence): InvestigationClaim["evidence"][number] {
  const start = page.text.indexOf(quote);
  return {
    sourceId: investigationSourceId(page.url), role: ROLE[stance], quote, excerptKind: "page-excerpt",
    ...(page.materialId && start >= 0 ? { materialId: page.materialId, quoteRange: { start, end: start + quote.length } } : {}),
    ...(start >= 0 ? { passage: page.text.slice(Math.max(0, start - AROUND), start + quote.length + AROUND).trim() } : {}),
  };
}

export function toSnapshot(state: CheckState): InvestigationSnapshotV1 {
  const { message, phase, points, pages, verdict } = state;
  const claims = points.map((point, order): InvestigationClaim => {
    const start = point.quote ? message.indexOf(point.quote) : -1;
    const judged = verdict?.points.find((v) => v.point.id === point.id);
    return {
      id: point.id, text: point.claim, order,
      ...(start >= 0 ? { originalSpan: { start, end: start + point.quote.length } } : {}),
      checkability: point.kind === "opinion" ? "not-applicable" : "checkable",
      progress: judged ? "complete" : phase === "interrupted" ? "interrupted" : phase === "decomposed" ? "pending" : "searching",
      judgment: judged ? labelToJudgment(judged.label) : null,
      ...(judged ? { label: judged.label, reason: judged.reason, ...(judged.harm ? { harm: judged.harm } : {}) } : {}),
      evidence: judged?.evidence.map(toEvidence) ?? [],
      gaps: judged?.missing ? [{ id: `${point.id}-gap`, claimId: point.id, description: judged.missing, status: "open" }] : [],
    };
  });
  return {
    schemaVersion: 1, method: CHECK_METHOD, originalClaim: message, phase, claims, conflicts: [],
    sources: [...(state.intake ?? []).map((p) => toSource(p, true)), ...pages.map((p) => toSource(p, false))],
    ...(state.notice ? { notice: state.notice } : {}),
    ...(verdict ? {
      conclusion: {
        directAnswer: verdict.answer, judgment: labelToJudgment(verdict.label), label: verdict.label, reason: verdict.answer,
        ...(verdict.twist ? { twist: verdict.twist } : {}), ...(verdict.advice ? { advice: verdict.advice } : {}),
        boundaries: [], claimIds: claims.map((c) => c.id),
        sourceIds: [...new Set(claims.flatMap((c) => c.evidence.filter((e) => e.role !== "context-only").map((e) => e.sourceId)))],
      },
      checkedAt: new Date().toISOString(),
    } : {}),
  };
}
