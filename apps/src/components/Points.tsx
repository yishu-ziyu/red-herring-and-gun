import { useState } from "react";
import { ArrowUpRight, ChevronDown, Globe2 } from "lucide-react";
import { labelText } from "@shared/domain/labels";
import { dayOf, siteOf, TONE_TEXT, toneOf, type PointView, type Quote } from "@/lib/present";
import { cx } from "./ui";

const ROLE = { support: "支持", contradict: "反驳", background: "背景" } as const;
const ROLE_BADGE = {
  support: "role-badge role-badge-support",
  contradict: "role-badge role-badge-contradict",
  background: "role-badge role-badge-background",
} as const;
const ROLE_DOT = { support: "bg-yes", contradict: "bg-no", background: "bg-soft/60" } as const;
const ROLE_LINE = { support: "border-yes/35", contradict: "border-no/35", background: "border-line" } as const;
const SHOWN = 2;

/** 同一篇网页里、同一个方向的几句合成一组，来源只写一遍。 */
function grouped(quotes: Quote[]): Quote[][] {
  const groups = new Map<string, Quote[]>();
  for (const quote of quotes) {
    const key = `${quote.source.id}|${quote.role}`;
    groups.set(key, [...(groups.get(key) ?? []), quote]);
  }
  return [...groups.values()];
}

function Excerpt({ quote }: { quote: Quote }) {
  const [wide, setWide] = useState(false);
  const { around, text, role } = quote;
  const at = around.indexOf(text);
  const canExpand = at >= 0 && around.length > text.length;
  return (
    <div className={cx("mt-3 border-l-2 pl-4", ROLE_LINE[role])}>
      <blockquote data-quote data-role={role} className="text-base whitespace-pre-line text-soft">
        {wide ? around.slice(0, at) : "“"}
        {wide ? <mark className="rounded-[4px] bg-brand/10 px-0.5 font-medium text-ink">{text}</mark> : <span className="text-ink">{text}</span>}
        {wide ? around.slice(at + text.length) : "”"}
      </blockquote>
      {canExpand ? (
        <button type="button" aria-expanded={wide} className="inline-flex min-h-11 items-center gap-1 text-sm text-soft transition-colors duration-150 hover:text-brand" onClick={() => setWide(!wide)}>
          {wide ? "只看这句" : "看前后文"}<ChevronDown className={cx("size-4 transition-transform duration-180", wide && "rotate-180")} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

function FromPage({ quotes }: { quotes: Quote[] }) {
  const { role, source, href } = quotes[0]!;
  const publisher = source.publisher?.trim() || siteOf(source);
  const title = source.title.trim() || publisher;
  const date = source.publishedAt?.trim();
  const day = date && /^\d{4}-\d{2}-\d{2}T/.test(date) ? dayOf(date) : date;
  return (
    <li className="border-t border-line pt-5">
      <div className="flex items-start gap-3">
        <Globe2 className="mt-1 size-5 shrink-0 text-soft" strokeWidth={1.6} aria-hidden />
        <div className="min-w-0 flex-1">
          <a href={href} target="_blank" rel="noreferrer" className="group block min-h-11 transition-colors duration-150 hover:text-brand">
            <span className="font-semibold">{title}<ArrowUpRight className="arrow-nudge ml-1 inline size-4 align-text-top" aria-hidden /></span>
            <span className="mt-1 block text-sm text-soft tabular-nums">{[publisher !== title ? publisher : "", day].filter(Boolean).join(" · ")}</span>
          </a>
        </div>
        <span className={cx("mt-0.5 shrink-0", ROLE_BADGE[role])}>
          <span aria-hidden className={cx("size-1.5 rounded-full", ROLE_DOT[role])} />
          {ROLE[role]}
        </span>
      </div>
      {quotes.map((quote, i) => <Excerpt key={`${i}-${quote.text}`} quote={quote} />)}
    </li>
  );
}

export function Point({ point, alone }: { point: PointView; alone: boolean }) {
  const [all, setAll] = useState(false);
  const groups = grouped(all ? point.quotes : point.quotes.slice(0, SHOWN));
  return (
    <li id={`point-${point.id}`} tabIndex={-1} className="report-point scroll-mt-20 border-t border-line pt-5" data-point>
      {alone && (point.reason || groups.length) ? null : (
        <h3 className="flex flex-wrap items-start gap-x-3 gap-y-1 text-base font-semibold">
          <span className="report-index">{point.n}</span>
          <span className="min-w-0 flex-[1_1_9rem]">{point.claim}</span>
          {point.label ? <span data-point-label className={cx("mt-0.5 shrink-0 text-sm", TONE_TEXT[toneOf(point.label)])}>{labelText(point.label)}</span> : null}
        </h3>
      )}
      {point.calculation ? (
        <div data-calculation className="mt-2 space-y-1">
          <p className="font-semibold tabular-nums">{point.calculation.equation}</p>
          {point.calculation.basis !== point.calculation.equation ? <p className="text-sm text-soft">{point.calculation.basis}</p> : null}
        </div>
      ) : null}
      {!point.calculation && point.reason && (!alone || !groups.length) ? <p className={cx("text-base", !alone && "mt-2 text-soft")}>{point.reason}</p> : null}
      {groups.length ? (
        <ul className={cx("flex flex-col gap-4", alone ? "[&>li:first-child]:border-0 [&>li:first-child]:pt-0" : "mt-4")}>
          {groups.map((group) => <FromPage key={`${group[0]!.source.id}-${group[0]!.role}`} quotes={group} />)}
        </ul>
      ) : null}
      {point.quotes.length > SHOWN && !all ? (
        <button type="button" className="min-h-11 text-sm text-ink underline decoration-edge underline-offset-4 hover:decoration-ink" onClick={() => setAll(true)}>再看 {point.quotes.length - SHOWN} 句原文</button>
      ) : null}
      {alone && groups.length > 0 && point.reason ? (
        <details className="group mt-2 text-sm text-soft">
          <summary className="flex min-h-11 items-center gap-1 hover:text-brand">判断理由<ChevronDown className="size-4 group-open:rotate-180" aria-hidden /></summary>
          <p className="pb-2 text-base text-ink">{point.reason}</p>
        </details>
      ) : null}
      {point.missing && point.label !== "true" && (!alone || point.missing.length > 62) ? <p className="mt-2 text-sm text-soft">{point.missing}</p> : null}
    </li>
  );
}
