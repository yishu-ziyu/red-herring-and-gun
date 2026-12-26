/**
 * 一次核查存下来的样子。后端写它，页面和分享页读它。
 *
 * 只校验刚查完的新结果（RunService.end），而且多一个字段就拒绝：加字段时，这里和 check/snapshot.ts 要一起改。
 * 老记录、老分享不校验，直接显示；它们比这里多出来的旧字段，没有人读。
 */
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { LABEL_KEYS } from "../domain/labels.js";

const closed = { additionalProperties: false } as const;
const oneOf = <const T extends readonly string[]>(...values: T) => Type.Unsafe<T[number]>(Type.Enum([...values]));

/** 核查进行到哪一步。页面显示进度只看它。 */
const PhaseSchema = oneOf("received", "decomposed", "investigating", "judging", "complete", "clarify", "interrupted");
export type InvestigationPhase = Static<typeof PhaseSchema>;

/** 老记录只有 judgment，没有 label；显示时由 judgment 推出 label。 */
const JudgmentSchema = oneOf("supported", "refuted", "mixed", "disputed", "unresolved", "not-applicable");
const LabelSchema = oneOf(...LABEL_KEYS);

const ExcerptKindSchema = oneOf("search-snippet", "page-excerpt");
const SpanSchema = Type.Object({ start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 0 }) }, closed);

const SourceSchema = Type.Object(
  {
    /** 只由网址决定（sourceIdentity）。 */
    id: Type.String(),
    url: Type.String(),
    title: Type.String(),
    /** 站点名。 */
    publisher: Type.Optional(Type.String()),
    publishedAt: Type.Optional(Type.String()),
    /** 存下来的网页原文是哪一份；老记录没有。 */
    materialId: Type.Optional(Type.String({ minLength: 1 })),
    excerptKind: Type.Optional(ExcerptKindSchema),
    /** 用户贴的链接：是被核查的东西，不能拿来证明它自己。 */
    material: Type.Optional(Type.Literal("user-intake")),
    // 以下只存档，页面不读。
    excerpt: Type.Optional(Type.String()),
    retrievedAt: Type.Optional(Type.String()),
    reachable: Type.Optional(Type.Boolean()),
    fetchStatus: Type.Optional(oneOf("fetched", "truncated")),
  },
  closed,
);
export type InvestigationSource = Static<typeof SourceSchema>;

const EvidenceSchema = Type.Object(
  {
    sourceId: Type.String(),
    /** unassessed 只在老记录里有：搜到了、没判断过。 */
    role: oneOf("support", "contradict", "context-only", "unassessed"),
    /** 网页里逐字找得到的一句。 */
    quote: Type.Optional(Type.String()),
    /** 这条原句直接证明的分句序号，旧存档没有。 */
    facts: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }))),
    /** 这句话前后各带一点的原文。 */
    passage: Type.Optional(Type.String()),
    /** 这句话在哪一份存下来的原文里、第几个字到第几个字。发布前靠它再核对一遍。 */
    materialId: Type.Optional(Type.String({ minLength: 1 })),
    quoteRange: Type.Optional(SpanSchema),
    excerptKind: Type.Optional(ExcerptKindSchema),
  },
  closed,
);

/** 还缺什么才能判得更死。 */
const GapSchema = Type.Object(
  { id: Type.String(), claimId: Type.String(), description: Type.String(), status: oneOf("open", "resolved") },
  closed,
);

/** 整段话里要查的一点。 */
const ClaimSchema = Type.Object(
  {
    id: Type.String(),
    text: Type.String(),
    /** 在 originalClaim 里的位置；对不回去就没有。 */
    originalSpan: Type.Optional(SpanSchema),
    progress: oneOf("pending", "searching", "complete", "interrupted"),
    judgment: Type.Union([JudgmentSchema, Type.Null()]),
    label: Type.Optional(LabelSchema),
    reason: Type.Optional(Type.String()),
    /** 照着原话操作可能直接伤身体或丢钱。预警与真假标签分别记录。 */
    harm: Type.Optional(oneOf("body", "money")),
    calculation: Type.Optional(Type.Object({ equation: Type.String(), basis: Type.String() }, closed)),
    evidence: Type.Array(EvidenceSchema),
    gaps: Type.Array(GapSchema),
    // 以下只存档，页面不读。
    order: Type.Integer({ minimum: 0 }),
    checkability: oneOf("checkable", "not-applicable"),
  },
  closed,
);
export type InvestigationClaim = Static<typeof ClaimSchema>;

const ConclusionSchema = Type.Object(
  {
    judgment: JudgmentSchema,
    label: Type.Optional(LabelSchema),
    /** 事实是什么，一句话。老记录里 directAnswer 是长段解释，reason 可能没有。 */
    directAnswer: Type.String(),
    reason: Type.Optional(Type.String()),
    /** 这段话在哪一步把人带偏；属实或查不清时没有。 */
    twist: Type.Optional(Type.String()),
    /** 看完能做的一步；材料里有依据才有。 */
    advice: Type.Optional(Type.String()),
    // 以下只存档，页面不读。
    claimIds: Type.Array(Type.String()),
    sourceIds: Type.Array(Type.String()),
  },
  closed,
);

const SnapshotSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    /** 用户贴的整段话；代码里别处都叫 message。 */
    originalClaim: Type.String(),
    /** 核查方法的版本，见 check/snapshot.ts 的 CHECK_METHOD。 */
    method: Type.Optional(Type.Integer({ minimum: 1 })),
    phase: PhaseSchema,
    /** 没查完的原因；老记录只有 cancelled 或不写。 */
    interruptionReason: Type.Optional(oneOf("cancelled", "timed-out", "search-unavailable", "model-unavailable", "invalid-plan", "server-error", "material-unreadable", "restarted")),
    /** 有一部分没读出来或没查到时，页面上要写明的那句话。 */
    notice: Type.Optional(Type.String()),
    question: Type.Optional(Type.String()),
    /** 退次超限时记录本次待补充或取消是否实际扣除了次数，避免页面误承诺不扣次。 */
    quotaCharged: Type.Optional(Type.Boolean()),
    activity: Type.Optional(oneOf("search", "review", "supplement", "recheck")),
    timeSensitive: Type.Optional(Type.Boolean()),
    claims: Type.Array(ClaimSchema),
    sources: Type.Array(SourceSchema),
    conclusion: Type.Optional(ConclusionSchema),
    checkedAt: Type.Optional(Type.String()),
    /** 这是早先一次核查的结果，那次是什么时候查的。 */
    reusedFrom: Type.Optional(Type.Object({ checkedAt: Type.String() }, closed)),
  },
  closed,
);
export type InvestigationSnapshot = Static<typeof SnapshotSchema>;
export type InterruptionReason = NonNullable<InvestigationSnapshot["interruptionReason"]>;

/** 不合法就抛错，写明是哪个字段。 */
export function validateInvestigationSnapshot(input: unknown): InvestigationSnapshot {
  if (Value.Check(SnapshotSchema, input)) return input as InvestigationSnapshot;
  throw new Error(Value.Errors(SnapshotSchema, input).map((err) => `${err.instancePath || "/"}: ${err.message}`).join("\n") || "invalid");
}
