/**
 * Investigation Snapshot v1 — 白盒调查语义契约。
 *
 * 用户语义契约：原始说法 → 拆分命题 → 出处及其与命题的关系 → 尚缺什么 →
 * 是否存在实质争议 → 当前/最终判断。实现层（Agent / provider / tool / token /
 * 内部 verdict enum）不出现在本契约。
 */
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import type { LABEL_KEYS } from "../domain/labels.js";

const closed = { additionalProperties: false } as const;

const InvestigationPhaseSchema = Type.Union([
  Type.Literal("received"),
  Type.Literal("decomposed"),
  Type.Literal("investigating"),
  Type.Literal("judging"),
  Type.Literal("complete"),
  Type.Literal("interrupted"),
]);
export type InvestigationPhase = Static<typeof InvestigationPhaseSchema>;

const InvestigationCheckabilitySchema = Type.Union([
  Type.Literal("checkable"),
  Type.Literal("not-applicable"),
  Type.Literal("trace-only"),
]);

const InvestigationProgressSchema = Type.Union([
  Type.Literal("pending"),
  Type.Literal("searching"),
  Type.Literal("complete"),
  Type.Literal("interrupted"),
]);

const InvestigationJudgmentSchema = Type.Union([
  Type.Literal("supported"),
  Type.Literal("refuted"),
  Type.Literal("mixed"),
  Type.Literal("disputed"),
  Type.Literal("unresolved"),
  Type.Literal("not-applicable"),
]);

/** 9 个判断标签（domain/labels）。改版前的快照没有这个字段，显示时由 judgment 推出。 */
const InvestigationLabelSchema = Type.Union([
  Type.Literal("true"),
  Type.Literal("mostly-true"),
  Type.Literal("partly-true"),
  Type.Literal("exaggerated"),
  Type.Literal("false"),
  Type.Literal("unresolved"),
  Type.Literal("uncheckable"),
  Type.Literal("disputed"),
  Type.Literal("opinion"),
]);
// 与 domain/labels 的 LABEL_KEYS 必须一致：少一个这里就编译不过。
const _labelsMatch: Static<typeof InvestigationLabelSchema> extends (typeof LABEL_KEYS)[number]
  ? (typeof LABEL_KEYS)[number] extends Static<typeof InvestigationLabelSchema> ? true : never
  : never = true;
void _labelsMatch;

const InvestigationEvidenceRoleSchema = Type.Union([
  Type.Literal("unassessed"),
  Type.Literal("support"),
  Type.Literal("contradict"),
  Type.Literal("context-only"),
]);
const InvestigationSourceSchema = Type.Object(
  {
    /** 由规范化 URL 确定性派生；跨 Snapshot 稳定，不是注册序号。 */
    id: Type.String(),
    url: Type.String(),
    /** 本次取得的不可变材料记录；旧数据缺省表示未知。 */
    materialId: Type.Optional(Type.String({ minLength: 1 })),
    title: Type.String(),
    excerpt: Type.Optional(Type.String()),
    publishedAt: Type.Optional(Type.String()),
    retrievedAt: Type.Optional(Type.String()),
    reachable: Type.Optional(Type.Boolean()),
    /**
     * 材料复用来源：prior-round 是同一案上一轮。老快照无此字段，照常渲染。
     * knowledge 来自已删除的证据库，不再产生；只为让存下来的老快照仍能通过校验。
     */
    provenance: Type.Optional(Type.Union([Type.Literal("knowledge"), Type.Literal("prior-round")])),
    /** 复用条目的已核日期（YYYY-MM-DD）；只有带 provenance 时才有意义。 */
    originDate: Type.Optional(Type.String()),
    /** 发布者/站点名；检索方实际给出才填，缺省按「未知」显示。 */
    publisher: Type.Optional(Type.String()),
    /**
     * excerpt 的真实来历：search-snippet=检索返回的摘要；page-excerpt=实际读到正文后摘的片段。
     * 只有实际读取过正文才允许标 page-excerpt——摘要不得冒充原文。旧数据缺省按未知显示。
     */
    excerptKind: Type.Optional(Type.Union([Type.Literal("search-snippet"), Type.Literal("page-excerpt")])),
    /**
     * 获取状态：snippet-only=只有检索摘要；fetched=读到正文；truncated=正文被截断；
     * restricted=访问受限拿不到正文；failed=获取失败。
     */
    fetchStatus: Type.Optional(
      Type.Union([
        Type.Literal("snippet-only"),
        Type.Literal("fetched"),
        Type.Literal("truncated"),
        Type.Literal("restricted"),
        Type.Literal("failed"),
      ]),
    ),
    /** 获取限制说明（受限原因/截断位置等）；拿不到正文时必须保留原因。 */
    fetchNote: Type.Optional(Type.String()),
    // 用户主动提交的原始材料（intake 链接）：与核查检索来源区分，
    // 只表示「这是用户给的」，不代表支持或反驳任何命题。
    material: Type.Optional(Type.Literal("user-intake")),
  },
  closed,
);
export type InvestigationSource = Static<typeof InvestigationSourceSchema>;

const InvestigationEvidenceLinkSchema = Type.Object(
  {
    sourceId: Type.String(),
    /** 这条证据实际使用的材料版本，不能由来源目录后续更新替换。 */
    materialId: Type.Optional(Type.String({ minLength: 1 })),
    /** quote 在材料原文中的 UTF-16 半开区间 [start,end)。 */
    quoteRange: Type.Optional(Type.Object({
      start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 1 }),
    }, closed)),
    /** unassessed 只是检索返回后的暂态，不得计入支持/反驳，也不得残留在完成态。 */
    role: InvestigationEvidenceRoleSchema,
    finding: Type.Optional(Type.String()),
    limitation: Type.Optional(Type.String()),
    /** 命中的是合集/长文中的哪一小节。网页真实 title 仍保留在 Source 上。 */
    sectionTitle: Type.Optional(Type.String()),
    /** 与当前 claim 最相关的 canonical 检索上下文；不是模型重写的 finding。 */
    passage: Type.Optional(Type.String()),
    /** 支持/反驳行引用的那一句：逐字核对实际取得的材料；摘要不代表原文。 */
    quote: Type.Optional(Type.String()),
    /** 此证据实际核对的材料类型，不随来源目录升级而改变。 */
    excerptKind: Type.Optional(Type.Union([Type.Literal("search-snippet"), Type.Literal("page-excerpt")])),
    /** SourceValidator 对 claimAtom + URL 的方向核验理由。 */
    relationReason: Type.Optional(Type.String()),
    /** 来源审核认为这份材料是「有条件成立」；role 仍是 support，它证实了内核。 */
    conditional: Type.Optional(Type.Boolean()),
    /** 同上：复用的证据条目。字段与来源条目同名。 */
    provenance: Type.Optional(Type.Union([Type.Literal("knowledge"), Type.Literal("prior-round")])),
    originDate: Type.Optional(Type.String()),
  },
  closed,
);

const InvestigationGapSchema = Type.Object(
  {
    id: Type.String(),
    claimId: Type.String(),
    description: Type.String(),
    /** 为什么缺这个会阻止更强判断；有材料才写，不能编。 */
    consequence: Type.Optional(Type.String()),
    status: Type.Union([Type.Literal("open"), Type.Literal("resolved")]),
    resolvedBySourceIds: Type.Optional(Type.Array(Type.String())),
  },
  closed,
);

const InvestigationSpanSchema = Type.Object(
  {
    start: Type.Integer({ minimum: 0 }),
    end: Type.Integer({ minimum: 0 }),
  },
  closed,
);

const InvestigationClaimSchema = Type.Object(
  {
    id: Type.String(),
    text: Type.String(),
    order: Type.Integer({ minimum: 0 }),
    /** 只有原子文本逐字出现在原句时才给真实字符下标（UTF-16 code unit）；不得伪造 span。 */
    originalSpan: Type.Optional(InvestigationSpanSchema),
    checkability: InvestigationCheckabilitySchema,
    progress: InvestigationProgressSchema,
    judgment: Type.Union([InvestigationJudgmentSchema, Type.Null()]),
    /** 这一截的标签与一句理由；有判断才有。 */
    label: Type.Optional(InvestigationLabelSchema),
    reason: Type.Optional(Type.String()),
    /** 这一点不属实，而且照做会直接伤身体或丢钱。 */
    harm: Type.Optional(Type.Union([Type.Literal("body"), Type.Literal("money")])),
    /** 判断透明补充（审计新增）：该命题「仍不能推出什么」，来自生产 boundary 字段。 */
    boundary: Type.Optional(Type.String()),
    evidence: Type.Array(InvestigationEvidenceLinkSchema),
    gaps: Type.Array(InvestigationGapSchema),
  },
  closed,
);
export type InvestigationClaim = Static<typeof InvestigationClaimSchema>;

const InvestigationConflictSideSchema = Type.Object(
  {
    position: Type.Union([
      Type.Literal("support"),
      Type.Literal("contradict"),
      Type.Literal("other"),
    ]),
    sourceIds: Type.Array(Type.String()),
    summary: Type.Optional(Type.String()),
  },
  closed,
);
const InvestigationConflictSchema = Type.Object(
  {
    id: Type.String(),
    claimId: Type.String(),
    summary: Type.String(),
    sides: Type.Array(InvestigationConflictSideSchema),
    /** 只有证据能支持时才填；不知道就 reasonStatus=unknown 且不给 reason。 */
    reason: Type.Optional(Type.String()),
    reasonStatus: Type.Union([Type.Literal("known"), Type.Literal("unknown")]),
    unresolved: Type.Boolean(),
  },
  closed,
);

const InvestigationConclusionSchema = Type.Object(
  {
    /** 对原问题的直接回答（生产 conclusion 文本），不是内部 verdict 标签。 */
    directAnswer: Type.String(),
    /** 结论第一句判断句（含结尾标点）；缺失时前端回退，只渲染 directAnswer。 */
    verdictLead: Type.Optional(Type.String()),
    judgment: InvestigationJudgmentSchema,
    /** 整句标签（规则表推出）与一句理由（模型写）：结论第一句。 */
    label: Type.Optional(InvestigationLabelSchema),
    reason: Type.Optional(Type.String()),
    /** 判断句之后的解释文本；为空则不输出该字段（前端不渲染解释层）。 */
    rationale: Type.Optional(Type.String()),
    /** 这段话在哪一步把人带偏；属实或查不清时没有。 */
    twist: Type.Optional(Type.String()),
    /** 看完能做的一步；材料里有依据才有。 */
    advice: Type.Optional(Type.String()),
    boundaries: Type.Array(Type.String()),
    claimIds: Type.Array(Type.String()),
    sourceIds: Type.Array(Type.String()),
  },
  closed,
);
/**
 * 命题尚未出现时，思考区跟的是哪一段真实工作。
 * 缺省（received 且不写本字段）= 正在拆原句；checking = 拆完、正在核对这些说法站不站得住。
 * 命题出现后不写。不是前端按秒解锁的假阶段。
 */
const InvestigationPreClaimWorkSchema = Type.Union([
  Type.Literal("splitting"),
  Type.Literal("checking"),
]);
const InvestigationSnapshotSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    originalClaim: Type.String(),
    /** 核查方法的版本；换了判断规则就加一，旧方法的结果不再拿来直接作答。 */
    method: Type.Optional(Type.Integer({ minimum: 1 })),
    phase: InvestigationPhaseSchema,
    /** 没查完的原因；老快照只有 cancelled 或不写。 */
    interruptionReason: Type.Optional(Type.Union([
      Type.Literal("cancelled"),
      Type.Literal("timed-out"),
      Type.Literal("search-unavailable"),
      Type.Literal("model-unavailable"),
      Type.Literal("material-unreadable"),
      Type.Literal("restarted"),
    ])),
    /** 用户给的材料有一部分没读出来，核查照常继续。 */
    notice: Type.Optional(Type.String()),
    claims: Type.Array(InvestigationClaimSchema),
    sources: Type.Array(InvestigationSourceSchema),
    conflicts: Type.Array(InvestigationConflictSchema),
    conclusion: Type.Optional(InvestigationConclusionSchema),
    checkedAt: Type.Optional(Type.String()),
    reusedFrom: Type.Optional(Type.Object({ checkedAt: Type.String() }, closed)),
    preClaimWork: Type.Optional(InvestigationPreClaimWorkSchema),
    scope: Type.Optional(Type.Object({
      includedClaimIds: Type.Array(Type.String()),
      deferredClaimIds: Type.Array(Type.String()),
      /** 完成或中断后，原句里本次没核查的部分（空壳命题和没被命题盖住的分句）。老快照没有，显示时现算。 */
      notCoveredTexts: Type.Optional(Type.Array(Type.String())),
    }, closed)),
  },
  closed,
);
export type InvestigationSnapshot = Static<typeof InvestigationSnapshotSchema>;
export type InvestigationSnapshotV1 = InvestigationSnapshot;
export type InterruptionReason = NonNullable<InvestigationSnapshot["interruptionReason"]>;

function errorLines(input: unknown): string {
  return (
    Value.Errors(InvestigationSnapshotSchema, input)
      .map((err) => `${err.instancePath || "/"}: ${err.message}`)
      .join("\n") || "invalid"
  );
}

/** 校验并返回 InvestigationSnapshotV1；不合法抛错（信息含全部违规路径）。 */
export function validateInvestigationSnapshot(input: unknown): InvestigationSnapshotV1 {
  if (Value.Check(InvestigationSnapshotSchema, input)) {
    return input as InvestigationSnapshotV1;
  }
  throw new Error(errorLines(input));
}
