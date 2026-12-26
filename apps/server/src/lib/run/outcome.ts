import type { InterruptionReason, InvestigationSnapshot } from "../../../../shared/investigation/schema.js";
import type { FinalStatus } from "../../../../shared/run.js";

/** 只有完成和复用能带结论。需要补充时直接保留已收到的原文，不能附上判断。 */
export type RunEnding = { message: string } & (
  | { outcome: "completed"; snapshot: InvestigationSnapshot }
  | { outcome: "reused"; snapshot: InvestigationSnapshot }
  | { outcome: "clarify"; question: string }
  | { outcome: "cancelled"; reason: "cancelled" }
  | { outcome: "timed-out"; reason: "timed-out" }
  | { outcome: "server-error"; reason: Exclude<InterruptionReason, "cancelled" | "timed-out"> }
);
export type RunOutcome = RunEnding["outcome"];
export const RUN_FINAL_STATUS = {
  completed: "completed",
  reused: "completed",
  clarify: "clarify",
  cancelled: "cancelled",
  "timed-out": "interrupted",
  "server-error": "interrupted",
} as const satisfies Record<RunOutcome, FinalStatus>;
