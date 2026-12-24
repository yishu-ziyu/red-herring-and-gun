/** 一次执行的结局词表：run 落什么终态、额度退不退，都从这里查。 */
import type { InterruptionReason, InvestigationSnapshotV1 } from "../../../../shared/investigation/schema.js";

export type RunOutcome =
  /** 正常查完，“查不清”也算查完。 */
  | "completed"
  /** 同一说法的早先结果直接作答，没有跑新的核查。 */
  | "reused"
  /** 用户点了停止。 */
  | "cancelled"
  /** 总时限到了还没查完。 */
  | "timed-out"
  /** 材料读不出来、搜索或模型整体不可用、存储失败。 */
  | "server-error";

export const RUN_FINAL_STATUS: Record<RunOutcome, "completed" | "cancelled" | "interrupted"> = {
  completed: "completed",
  reused: "completed",
  cancelled: "cancelled",
  "timed-out": "interrupted",
  "server-error": "interrupted",
};

/** 一次执行交给 RunService.settle 的全部材料。 */
export type RunEnding = {
  outcome: RunOutcome;
  /** 页面上显示的原话；没有任何快照时中断帧用它。 */
  message: string;
  /** 这次执行最后产出的快照：完成帧，或中断前最后一帧。 */
  snapshot?: InvestigationSnapshotV1;
  /** 没查完的原因；查完的没有。 */
  reason?: InterruptionReason;
};
