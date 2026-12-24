import type { ComponentProps } from "react";

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

const LOOK = {
  primary: "bg-brand text-white hover:bg-brand-deep",
  /* 结果页的主要按钮用墨黑：那一页上红色只表示有错、有危险。 */
  dark: "bg-ink text-white hover:bg-ink/85",
  plain: "border border-line bg-card hover:border-ink/30",
  quiet: "text-soft hover:bg-ink/5 hover:text-ink",
};
/** 所有能点的东西至少 44px 高，手指点得准。 */
export const buttonClass = (look: keyof typeof LOOK = "plain", extra = "") =>
  cx("inline-flex min-h-11 min-w-11 max-w-full shrink-0 items-center justify-center gap-2 rounded-[10px] px-4 text-base font-medium break-keep transition-colors [&_svg]:shrink-0 disabled:cursor-not-allowed disabled:bg-line disabled:text-soft", LOOK[look], extra);

export function Button({ look, className, ...props }: ComponentProps<"button"> & { look?: keyof typeof LOOK }) {
  return <button type="button" className={buttonClass(look, className)} {...props} />;
}

export function Problem({ children }: { children: string }) {
  return <p role="alert" className="rounded-[10px] bg-no/8 px-4 py-3 text-base text-no">{children}</p>;
}
