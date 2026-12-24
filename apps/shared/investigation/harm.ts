/** 有错、照做又会伤到人的话：先说别照做，再说真假。只看一眼的人，看到的得是这一句。 */
import type { InvestigationSnapshot } from "./schema.js";

export type Harm = "body" | "money";

const HURTS: Record<Harm, string> = { body: "伤身体", money: "丢钱" };

export type DoNotFollow = { headline: string; why: string };

/** harm 只会写在不属实的点上（check/verify.ts）。 */
export function doNotFollow(snapshot: Pick<InvestigationSnapshot, "claims" | "conclusion">): DoNotFollow | null {
  if (!snapshot.conclusion) return null;
  const bad = snapshot.claims.flatMap((claim, i) => (claim.harm ? [{ n: i + 1, harm: claim.harm }] : []));
  if (!bad.length) return null;
  const hurts = [...new Set(bad.map((b) => HURTS[b.harm]))].join("、");
  const which = snapshot.claims.length > 1 ? `第 ${bad.map((b) => b.n).join("、")} 点` : "";
  return { headline: "别照做", why: `${which}照做可能${hurts}` };
}
