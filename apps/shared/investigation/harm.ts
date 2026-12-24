/** 有错、照做又会伤到人的话：先说别照做，再说真假。只看一眼的人，看到的得是这一句。 */
import type { InvestigationSnapshotV1 } from "./schema.js";

export type Harm = "body" | "money";

const HURTS: Record<Harm, string> = { body: "伤身体", money: "丢钱" };

export type DoNotFollow = { headline: string; why: string };

export function doNotFollow(snapshot: Pick<InvestigationSnapshotV1, "claims" | "conclusion">): DoNotFollow | null {
  if (!snapshot.conclusion) return null;
  const bad = snapshot.claims.flatMap((claim, i) => (claim.label === "false" && claim.harm ? [{ n: i + 1, harm: claim.harm }] : []));
  if (!bad.length) return null;
  const hurts = [...new Set(bad.map((b) => HURTS[b.harm]))].join("、");
  const which = snapshot.claims.length > 1 ? `第 ${bad.map((b) => b.n).join("、")} 点` : "";
  return { headline: "别照做", why: `${which}照做可能${hurts}` };
}
