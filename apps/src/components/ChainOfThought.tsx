/**
 * AI 核查步骤时间线与流光标题（借鉴 Vercel AI Elements ChainOfThought 与 Prompt Kit Steps / TextShimmer）。
 * 零新增运行时依赖，复用现有 Radix Collapsible、Lucide 图标与纸墨红语义色。
 */
import type { ReactNode } from "react";
import { Check, Globe2, type LucideIcon } from "lucide-react";
import { cx } from "./ui";

export type StepStatus = "complete" | "active" | "pending";

/** 进行中标题流光扫字（Prompt Kit TextShimmer 模式），减弱动效时回退为静止深墨字。 */
export function TextShimmer({
  active = true,
  className,
  children,
}: {
  active?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={cx(active ? "text-shimmer" : "text-ink", className)}>
      {children}
    </span>
  );
}

/** 纵向步骤轨道容器。 */
export function ChainOfThought({ children, className }: { children: ReactNode; className?: string }) {
  return <ol className={cx("flex flex-col", className)}>{children}</ol>;
}

/** 单条核查阶段节点：带状态徽点、竖向连线、副说明及可选展开区。 */
export function ChainOfThoughtStep({
  icon: Icon,
  label,
  description,
  status,
  last = false,
  children,
}: {
  icon: LucideIcon;
  label: ReactNode;
  description?: ReactNode;
  status: StepStatus;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className={cx("relative flex gap-3", !last && "pb-4")}>
      <div className="relative flex w-6 shrink-0 flex-col items-center">
        <span
          aria-hidden="true"
          className={cx(
            "relative z-10 mt-0.5 flex size-6 items-center justify-center rounded-full border transition-colors duration-200",
            status === "complete" && "border-yes/25 bg-yes/10 text-yes",
            status === "active" && "border-brand/30 bg-brand/8 text-brand",
            status === "pending" && "border-line bg-paper text-soft/60",
          )}
        >
          {status === "active" ? <span className="pulse-beacon absolute inset-0 rounded-full" /> : null}
          {status === "complete" ? <Check className="size-3.5" strokeWidth={2.4} /> : <Icon className="size-3.5" strokeWidth={1.9} />}
        </span>
        {!last ? (
          <span
            aria-hidden="true"
            className={cx(
              "mt-1.5 w-px flex-1 rounded-full transition-colors duration-200",
              status === "complete" ? "bg-yes/25" : "bg-line",
            )}
          />
        ) : null}
      </div>
      <div className="min-w-0 flex-1 pt-0.5">
        <div
          className={cx(
            "text-sm font-semibold leading-6 transition-colors duration-180",
            status === "active" && "text-ink",
            status === "complete" && "text-ink",
            status === "pending" && "text-soft/70",
          )}
        >
          {status === "active" ? <TextShimmer>{label}</TextShimmer> : label}
        </div>
        {description ? (
          <p className={cx("mt-0.5 text-sm leading-relaxed", status === "pending" ? "text-soft/65" : "text-soft")}>
            {description}
          </p>
        ) : null}
        {children ? <div className="mt-2.5">{children}</div> : null}
      </div>
    </li>
  );
}

/** 实时涌入的已读网站域名胶囊条（非链接展示，避免折叠态暴露链接干扰键盘展开测试）。 */
export function SourceChipStrip({ domains, limit = 5 }: { domains: string[]; limit?: number }) {
  if (!domains.length) return null;
  const counts = new Map<string, number>();
  for (const d of domains) {
    if (!d) continue;
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  const entries = [...counts.entries()];
  const shown = entries.slice(0, limit);
  const moreSites = entries.length - shown.length;
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-hidden="true">
      {shown.map(([domain, count]) => (
        <span key={domain} className="source-chip animate-arrive">
          <Globe2 className="size-3 shrink-0 text-soft" strokeWidth={1.8} />
          <span className="max-w-[11rem] truncate">{domain}</span>
          {count > 1 ? <span className="text-soft">×{count}</span> : null}
        </span>
      ))}
      {moreSites > 0 ? (
        <span className="source-chip text-soft">+{moreSites} 站</span>
      ) : null}
    </div>
  );
}
