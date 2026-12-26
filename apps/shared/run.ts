/** 一次核查对外的样子：后端回什么，页面收什么。 */
import type { LabelKey } from "./domain/labels.js";
import type { InvestigationSnapshot } from "./investigation/schema.js";

/** 这次运行开没开始、结没结束。查到哪一步看 snapshot.phase。 */
export const FINAL_STATUSES = ["completed", "clarify", "cancelled", "interrupted"] as const;
export type FinalStatus = (typeof FINAL_STATUSES)[number];
export type RunStatus = "accepted" | "running" | "cancelling" | FinalStatus;
/** 只认结束的几种。旧库里还有 extracting、judging 这类查到一半的写法，都算没结束。 */
export const isOver = (status: RunStatus): status is FinalStatus => FINAL_STATUSES.some((s) => s === status);

export type RunView = { runId: string; status: RunStatus; createdAt: number; lastEventSeq: number; snapshot: InvestigationSnapshot };

/** 历史记录里的一行。claim 是用户贴的整段话。warning 是“别照做”那几个字，不用提醒时为空。 */
export type HistoryRow = { runId: string; status: RunStatus; createdAt: number; claim: string; label: LabelKey | null; warning: string };
