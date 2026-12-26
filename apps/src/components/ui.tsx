import type { ComponentProps } from "react";

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

const LOOK = {
  primary: "btn-primary",
  /* 深色用于需要明确推进的操作。 */
  dark: "btn-dark",
  plain: "btn-plain",
  quiet: "btn-quiet",
};
/** 所有能点的东西至少 44px 高，手指点得准；前导图标侧内边距减 4px 以光学居中。 */
const buttonClass = (look: keyof typeof LOOK = "plain", extra = "") =>
  cx(
    "btn-tactile corner-smooth inline-flex min-h-11 min-w-11 max-w-full shrink-0 items-center justify-center gap-1.5 rounded-[10px] px-4 text-[0.9375rem] font-medium whitespace-nowrap break-keep [&:has(>svg:first-child)]:ps-3 [&_svg]:shrink-0 disabled:cursor-not-allowed",
    LOOK[look],
    extra,
  );

export function Button({ look, className, ...props }: ComponentProps<"button"> & { look?: keyof typeof LOOK }) {
  return <button type="button" className={buttonClass(look, className)} {...props} />;
}

export function Problem({ children }: { children: string }) {
  return <p role="alert" className="corner-smooth rounded-[10px] border border-no/15 bg-no/7 px-4 py-3 text-base text-no">{children}</p>;
}
