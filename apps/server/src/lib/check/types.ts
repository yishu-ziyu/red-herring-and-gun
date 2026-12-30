import type { LabelKey } from "../../../../shared/domain/labels.js";
import type { Harm } from "../../../../shared/investigation/harm.js";

export type PointKind = "fact" | "question" | "forecast" | "opinion" | "private";

/** 一段话里读者会单独相信或不信的一点。quote 是原话里连续的一段字。 */
export type Point = { id: string; quote: string; claim: string; scopeClaim?: string; kind: PointKind; main: boolean; timeSensitive?: boolean; caution?: Harm };

type Points = { points: [Point, ...Point[]]; notice?: string };
export type Understanding =
  | { kind: "clarify"; question: string }
  | (Points & { kind: "local" })
  | (Points & { kind: "search"; queries: [string, ...string[]]; plan: import("../search/publicSearch.js").PublicPlan });

/** 打开读过的一页。text 是正文全文，passage 是给模型看的相关段落。 */
export type Page = {
  url: string;
  title: string;
  site: string;
  date: string;
  text: string;
  passage: string;
  truncated: boolean;
  retrievedAt: string;
  materialId?: string;
  foundBy?: string;
};

export type Stance = "supports" | "refutes" | "background";
export type Evidence = { page: Page; quote: string; stance: Stance; facts?: number[] };

export type PointVerdict = { point: Point; label: LabelKey; reason: string; evidence: Evidence[]; missing: string; calculation?: { equation: string; basis: string }; harm?: Harm };

export type Verdict = {
  label: LabelKey;
  /** 事实是什么，一句话。 */
  answer: string;
  /** 这段话把人带偏的地方；属实时为空。 */
  twist: string;
  /** 看完能做的一步；没有依据时为空。 */
  advice: string;
  points: PointVerdict[];
  nextQueries: string[];
  topics?: string[];
  /** 模型下了判断，但抄来的原句在网页里找不到，被退回查不清。 */
  quotesFailed: boolean;
  /** 找不到的那几句，重抄时告诉模型。 */
  lostQuotes: string[];
};
