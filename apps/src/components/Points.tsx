/** 每一点：判断、一句理由、网页里的原句。原句逐字来自打开过的网页，点开能跳到那一句。 */
import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { labelText } from "@shared/domain/labels";
import { dayOf, siteOf, TONE_TEXT, toneOf, type PointView, type Quote } from "@/lib/present";
import { cx } from "./ui";

const ROLE = { support: "支持", contradict: "反驳", background: "背景" } as const;
const RULE = { support: "border-yes", contradict: "border-no", background: "border-line" } as const;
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

function QuoteRow({ quote }: { quote: Quote }) {
  const [wide, setWide] = useState(false);
  const day = dayOf(quote.source.publishedAt);
  return (
    <li className={cx("border-l-2 pl-4", RULE[quote.role])} data-quote data-role={quote.role}>
      <blockquote className="text-base whitespace-pre-line">{wide ? <Around quote={quote} /> : `“${quote.text}”`}</blockquote>
      <div className="flex flex-wrap items-center gap-x-4 text-sm text-soft">
        <a href={quote.href} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1 font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-ink">
          {siteOf(quote.source)}
          <ArrowUpRight className="size-4" aria-hidden />
        </a>
        <span>{[ROLE[quote.role], day].filter(Boolean).join(" · ")}</span>
        {quote.around.length > quote.text.length + 10 ? (
          <button type="button" className="min-h-11 hover:text-ink" onClick={() => setWide(!wide)}>{wide ? "只看这句" : "看前后文"}</button>
        ) : null}
      </div>
    </li>
  );
}

export function Point({ point, alone }: { point: PointView; alone: boolean }) {
  const [all, setAll] = useState(false);
  const quotes = all ? point.quotes : point.quotes.slice(0, SHOWN);
  return (
    <li id={`point-${point.id}`} className="scroll-mt-20 border-t border-line pt-5" data-point>
      {alone ? null : (
        <>
          <h3 className="flex gap-3 text-base font-semibold">
            <span className="text-soft tabular-nums">{point.n}</span>
            <span className="flex-1">{point.claim}</span>
            {point.label ? <span data-point-label className={cx("shrink-0", TONE_TEXT[toneOf(point.label)])}>{labelText(point.label)}</span> : <span className="shrink-0 animate-pulse-slow font-normal text-soft">在查</span>}
          </h3>
        </>
      )}
      <div className={alone ? "" : "pl-[1.35rem]"}>
        {point.reason ? <p className={cx("text-base", !alone && "mt-1")}>{point.reason}</p> : null}
        {quotes.length ? <ul className="mt-3 flex flex-col gap-3">{quotes.map((quote, i) => <QuoteRow key={i} quote={quote} />)}</ul> : null}
        {point.quotes.length > SHOWN && !all ? (
          <button type="button" className="min-h-11 text-sm text-soft hover:text-ink" onClick={() => setAll(true)}>再看 {point.quotes.length - SHOWN} 句原文</button>
        ) : null}
        {point.missing && point.label !== "true" ? <p className="mt-2 text-sm text-soft">还差：{point.missing}</p> : null}
      </div>
    </li>
  );
}
