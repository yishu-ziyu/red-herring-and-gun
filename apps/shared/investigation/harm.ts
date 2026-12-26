/** 先提示可能直接伤身或损失钱财的操作。真假仍按每条证据分别展示。 */
import type { InvestigationSnapshot } from "./schema.js";

export type Harm = "body" | "money";

const HURTS: Record<Harm, string> = { body: "伤身体", money: "丢钱" };

export type DoNotFollow = { headline: string; why: string };

/** 未能证实安全的操作也可有预警，不能因此把未核实的说法判成不属实。 */
export function doNotFollow(snapshot: Pick<InvestigationSnapshot, "claims" | "conclusion">): DoNotFollow | null {
  if (!snapshot.conclusion) return null;
  const bad = snapshot.claims.flatMap((claim, i) => (claim.harm ? [{ n: i + 1, harm: claim.harm, pending: claim.label === "unresolved" || claim.label === "disputed" }] : []));
  if (!bad.length) return null;
  const hurts = [...new Set(bad.map((b) => HURTS[b.harm]))].join("、");
  const which = snapshot.claims.length > 1 ? `第 ${bad.map((b) => b.n).join("、")} 点` : "";
  const pending = bad.filter(b => b.pending);
  const caution = pending.length ? (pending.length === bad.length ? "，安全性还没核实" : `，第 ${pending.map(b => b.n).join("、")} 点还没核实`) : "";
  return { headline: "别照做", why: `${which}照做可能${hurts}${caution}` };
}
