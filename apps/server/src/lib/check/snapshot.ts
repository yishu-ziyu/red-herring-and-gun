/**
 * 把核查进行到哪一步、查到了什么，写成页面和存档共用的快照。三处叫法不同，只在这里翻译：
 *
 * 核查时（check/types）          存档（schema）                      页面（present）
 * message                       originalClaim                      text
 * Point.claim                   claims[].text                      PointView.claim
 * Page                          sources[]                          Quote.source
 * supports/refutes/background   support/contradict/context-only    support/contradict/background
 * PointVerdict.missing          claims[].gaps[0].description       PointView.missing
 * Verdict.answer                conclusion.directAnswer 和 reason   VerdictView.answer
 */
import { labelToJudgment } from "../../../../shared/domain/labels.js";
import { investigationSourceId } from "../../../../shared/investigation/sourceIdentity.js";
import type { InvestigationClaim, InvestigationPhase, InvestigationSnapshot, InvestigationSource } from "../../../../shared/investigation/schema.js";
import type { Evidence, Page, Point, Verdict } from "./types.js";

/** 核查方法的版本。改了判断规则就加一：旧规则的结果不再直接拿来回答同一段话。 */
export const CHECK_METHOD = 19;

export type CheckState = {
  message: string;
  phase: InvestigationPhase;
  points: Point[];
  pages: Page[];
  verdict?: Verdict;
  linkedPages: Page[];
  notice?: string;
  activity?: InvestigationSnapshot["activity"];
  timeSensitive?: boolean;
};

const ROLE = { supports: "support", refutes: "contradict", background: "context-only" } as const;
const AROUND = 90;

function toSource(page: Page, fromUser: boolean): InvestigationSource {
  return {
    id: investigationSourceId(page.url), url: page.url, title: page.title, publisher: page.site,
    excerpt: page.text.slice(0, 200),
    ...(page.date ? { publishedAt: page.date } : {}),
    ...(page.materialId ? { materialId: page.materialId } : {}),
    retrievedAt: page.retrievedAt, reachable: true, excerptKind: "page-excerpt",
    fetchStatus: page.truncated ? "truncated" : "fetched",
    ...(fromUser ? { material: "user-intake" as const } : {}),
  };
}

function toEvidence({ page, quote, stance, facts }: Evidence): InvestigationClaim["evidence"][number] {
  const start = page.text.indexOf(quote);
  return {
    sourceId: investigationSourceId(page.url), role: ROLE[stance], quote, excerptKind: "page-excerpt",
    ...(stance !== "background" && facts?.length ? { facts } : {}),
    ...(page.materialId && start >= 0 ? { materialId: page.materialId, quoteRange: { start, end: start + quote.length } } : {}),
    ...(start >= 0 ? { passage: page.text.slice(Math.max(0, start - AROUND), start + quote.length + AROUND).trim() } : {}),
  };
}

export function toSnapshot(state: CheckState): InvestigationSnapshot {
  const { message, phase, points, pages, verdict } = state;
  const claims = points.map((point, order): InvestigationClaim => {
    const start = point.quote ? message.indexOf(point.quote) : -1;
    const judged = verdict?.points.find((v) => v.point.id === point.id);
    return {
      id: point.id, text: point.claim, order,
      ...(start >= 0 ? { originalSpan: { start, end: start + point.quote.length } } : {}),
      checkability: point.kind === "opinion" ? "not-applicable" : "checkable",
      progress: judged ? "complete" : phase === "decomposed" ? "pending" : "searching",
      judgment: judged ? labelToJudgment(judged.label) : null,
      ...(judged ? { label: judged.label, reason: judged.reason, ...(judged.harm ? { harm: judged.harm } : {}) } : {}),
      ...(judged?.calculation ? { calculation: judged.calculation } : {}),
      evidence: judged?.evidence.map(toEvidence) ?? [],
      gaps: judged?.missing ? [{ id: `${point.id}-gap`, claimId: point.id, description: judged.missing, status: "open" }] : [],
    };
  });
  return {
    schemaVersion: 1, method: CHECK_METHOD, originalClaim: message, phase, claims,
    sources: [...state.linkedPages.map((p) => toSource(p, true)), ...pages.map((p) => toSource(p, false))],
    ...(state.activity && !verdict ? { activity: state.activity } : {}),
    ...(state.timeSensitive ? { timeSensitive: true } : {}),
    ...(state.notice ? { notice: state.notice } : {}),
    ...(verdict ? {
      conclusion: {
        directAnswer: verdict.answer, judgment: labelToJudgment(verdict.label), label: verdict.label, reason: verdict.answer,
        ...(verdict.twist ? { twist: verdict.twist } : {}), ...(verdict.advice ? { advice: verdict.advice } : {}),
        claimIds: claims.map((c) => c.id),
        sourceIds: [...new Set(claims.flatMap((c) => c.evidence.filter((e) => e.role !== "context-only").map((e) => e.sourceId)))],
      },
      checkedAt: new Date().toISOString(),
    } : {}),
  };
}
