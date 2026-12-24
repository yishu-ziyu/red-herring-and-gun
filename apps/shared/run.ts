/** 一次核查对外的样子：后端回什么，页面收什么。 */
import type { LabelKey } from "./domain/labels.js";
import type { InvestigationSnapshot } from "./investigation/schema.js";

/** 这次运行开没开始、结没结束。查到哪一步看 snapshot.phase。 */
export type RunStatus = "accepted" | "running" | "cancelling" | "completed" | "cancelled" | "interrupted";
export const isOver = (status: RunStatus): boolean => status === "completed" || status === "cancelled" || status === "interrupted";

export type RunView = { runId: string; status: RunStatus; createdAt: number; lastEventSeq: number; snapshot: InvestigationSnapshot };

/** 历史记录里的一行。claim 是用户贴的整段话。warning 是“别照做”那几个字，不用提醒时为空。 */
export type HistoryRow = { runId: string; status: RunStatus; createdAt: number; claim: string; label: LabelKey | null; warning: string };
