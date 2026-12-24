import type { ComponentProps } from "react";

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

const LOOK = {
  primary: "bg-brand text-white hover:bg-brand-deep disabled:bg-brand/40",
  plain: "border border-line bg-card hover:border-ink/30",
  quiet: "text-soft hover:bg-ink/5 hover:text-ink",
};
/** 所有能点的东西至少 44px 高，手指点得准。 */
export const buttonClass = (look: keyof typeof LOOK = "plain", extra = "") =>
  cx("inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] px-4 text-base font-medium transition-colors disabled:cursor-not-allowed", LOOK[look], extra);

export function Button({ look, className, ...props }: ComponentProps<"button"> & { look?: keyof typeof LOOK }) {
  return <button type="button" className={buttonClass(look, className)} {...props} />;
}

export function Problem({ children }: { children: string }) {
  return <p role="alert" className="rounded-[10px] bg-no/8 px-4 py-3 text-base text-no">{children}</p>;
}
