/** 判断标签：每一点和整段话共用这一组词。服务端、结果页、分享页共用这一份。 */
export const LABEL_KEYS = ["answered", "true", "mostly-true", "partly-true", "exaggerated", "false", "unresolved", "uncheckable", "disputed", "opinion"] as const;
export type LabelKey = (typeof LABEL_KEYS)[number];

const LABEL_TEXT: Record<LabelKey, string> = {
  answered: "查到的答案",
  true: "属实",
  "mostly-true": "基本属实",
  "partly-true": "部分属实",
  exaggerated: "夸大了",
  false: "不属实",
  unresolved: "还查不清",
  uncheckable: "无法核对",
  disputed: "说法不一",
  opinion: "是观点，不分对错",
};
export const labelText = (label: LabelKey): string => LABEL_TEXT[label];

/** 颜色只做辅助：绿 / 黄 / 红 / 灰。 */
export const LABEL_TONE: Record<LabelKey, "positive" | "mixed" | "negative" | "muted"> = {
  answered: "positive",
  true: "positive",
  "mostly-true": "positive",
  "partly-true": "mixed",
  exaggerated: "mixed",
  false: "negative",
  unresolved: "muted",
  uncheckable: "muted",
  disputed: "muted",
  opinion: "muted",
};

export function isLabelKey(value: unknown): value is LabelKey {
  return typeof value === "string" && (LABEL_KEYS as readonly string[]).includes(value);
}

type Judgment = "supported" | "refuted" | "mixed" | "disputed" | "unresolved" | "not-applicable";

/** 改版前存下的快照只有 judgment。 */
const FROM_JUDGMENT: Record<Judgment, LabelKey> = {
  supported: "true", refuted: "false", mixed: "partly-true", disputed: "disputed", unresolved: "unresolved", "not-applicable": "opinion",
};
export const judgmentToLabel = (judgment: Judgment): LabelKey => FROM_JUDGMENT[judgment];

/** 快照里的 judgment 跟着标签走，两者不会互相矛盾。 */
const TO_JUDGMENT: Record<LabelKey, Judgment> = {
  answered: "supported",
  true: "supported", "mostly-true": "supported", "partly-true": "mixed", exaggerated: "mixed", false: "refuted",
  unresolved: "unresolved", uncheckable: "unresolved", disputed: "disputed", opinion: "not-applicable",
};
export const labelToJudgment = (label: LabelKey): Judgment => TO_JUDGMENT[label];
