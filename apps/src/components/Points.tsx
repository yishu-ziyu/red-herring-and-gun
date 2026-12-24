/** 每一点：判断、一句理由、网页里的原句。原句逐字来自打开过的网页，点开能跳到那一句。 */
import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { labelText } from "@shared/domain/labels";
import { dayOf, siteOf, TONE_TEXT, toneOf, type PointView, type Quote } from "@/lib/present";
import { cx } from "./ui";

const ROLE = { support: "支持", contradict: "反驳", background: "背景" } as const;
const RULE = { support: "border-yes", contradict: "border-no", background: "border-line" } as const;
const ROLE_TEXT = { support: "text-yes", contradict: "text-no", background: "text-soft" } as const;
const SHOWN = 2;

function Around({ quote }: { quote: Quote }) {
  const at = quote.around.indexOf(quote.text);
  if (at < 0) return <>{quote.text}</>;
  return (
    <>
      <span className="text-soft">…{quote.around.slice(0, at)}</span>
      {quote.text}
      <span className="text-soft">{quote.around.slice(at + quote.text.length)}…</span>
    </>
  );
}

/** 同一篇网页里、同一个方向的几句合成一组，来源只写一遍。 */
function grouped(quotes: Quote[]): Quote[][] {
  const groups = new Map<string, Quote[]>();
  for (const quote of quotes) {
    const key = `${quote.source.id}|${quote.role}`;
    groups.set(key, [...(groups.get(key) ?? []), quote]);
  }
  return [...groups.values()];
}

function FromPage({ quotes, sayRole }: { quotes: Quote[]; sayRole: boolean }) {
  const [wide, setWide] = useState(false);
  const { role, source, href } = quotes[0]!;
  const day = dayOf(source.publishedAt);
  return (
    <li className={cx("border-l-2 pl-4", RULE[role])}>
      <p className={sayRole ? cx("text-sm font-semibold", ROLE_TEXT[role]) : "sr-only"}>{ROLE[role]}</p>
      {quotes.map((quote) => (
        <div key={quote.text} data-quote data-role={role} className="not-first:mt-2">
          <blockquote className="text-base whitespace-pre-line">{wide ? <Around quote={quote} /> : `“${quote.text}”`}</blockquote>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-x-4 text-sm text-soft">
        <a href={href} target="_blank" rel="noreferrer" className="inline-flex min-h-11 min-w-11 items-center gap-1 font-medium text-ink underline decoration-edge underline-offset-4 hover:decoration-ink">
          {siteOf(source)}
          <ArrowUpRight className="size-4" aria-hidden />
        </a>
        <span className="flex flex-wrap items-center gap-x-4 whitespace-nowrap">
          {day}
          {quotes.some((quote) => quote.around.length > quote.text.length + 10) ? (
            <button type="button" aria-expanded={wide} className="min-h-11 min-w-11 text-ink underline decoration-edge underline-offset-4 hover:decoration-ink" onClick={() => setWide(!wide)}>{wide ? "只看这句" : "看前后文"}</button>
          ) : null}
        </span>
      </div>
    </li>
  );
}

export function Point({ point, alone }: { point: PointView; alone: boolean }) {
  const [all, setAll] = useState(false);
  const groups = grouped(all ? point.quotes : point.quotes.slice(0, SHOWN));
  return (
    <li id={`point-${point.id}`} className="group/point scroll-mt-6 border-t border-line pt-5" data-point>
      {alone ? null : (
        <>
          <h3 className="flex flex-wrap gap-x-3 text-base font-semibold">
            <span className="text-soft tabular-nums group-target/point:text-ink group-target/point:underline group-target/point:decoration-2 group-target/point:underline-offset-4">{point.n}</span>
            <span className="flex-[1_1_9rem]">{point.claim}</span>
            {point.label ? <span data-point-label className={cx("shrink-0", TONE_TEXT[toneOf(point.label)])}>{labelText(point.label)}</span> : null}
          </h3>
        </>
      )}
      <div className={alone ? "" : "pl-[1.35rem]"}>
        {point.reason ? <p className={cx("text-base", !alone && "mt-1")}>{point.reason}</p> : null}
        {groups.length ? <ul className="mt-3 flex flex-col gap-3">{groups.map((group, i) => <FromPage key={`${group[0]!.source.id}${group[0]!.role}`} quotes={group} sayRole={group[0]!.role !== groups[i - 1]?.[0]!.role} />)}</ul> : null}
        {point.quotes.length > SHOWN && !all ? (
          <button type="button" className="min-h-11 text-sm text-ink underline decoration-edge underline-offset-4 hover:decoration-ink" onClick={() => setAll(true)}>再看 {point.quotes.length - SHOWN} 句原文</button>
        ) : null}
        {point.missing && point.label !== "true" ? <p className="mt-2 text-sm text-soft">还差：{point.missing}</p> : null}
      </div>
    </li>
  );
}
