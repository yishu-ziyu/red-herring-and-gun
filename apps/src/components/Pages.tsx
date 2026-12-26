/** 打开读过的网页，用上没用上都列出来。 */
import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import type { InvestigationSource } from "@shared/investigation/schema";
import { dayOf, siteOf, titleOf } from "@/lib/present";

export function PageList({ pages, used, preview }: { pages: InvestigationSource[]; used?: ReadonlySet<string>; preview?: number }) {
  const [all, setAll] = useState(false);
  const shown = !all && preview && pages.length > preview + 1 ? pages.slice(0, preview) : pages;
  const hidden = pages.length - shown.length;
  return (
    <>
      <ol className="flex flex-col">
        {shown.map((page) => (
          <li key={page.id} className="animate-arrive border-t border-line first:border-t-0">
            <a href={page.url} target="_blank" rel="noreferrer" className="group grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-3 text-base">
              <span className="min-w-0 font-medium group-hover:text-brand">{titleOf(page)}</span>
              <ArrowUpRight className="arrow-nudge size-4 text-soft group-hover:text-brand" aria-hidden />
              <span className="col-span-full text-sm text-soft tabular-nums">
                {[used?.has(page.id) ? "已引用" : "", siteOf(page), dayOf(page.publishedAt)].filter(Boolean).join(" · ")}
              </span>
            </a>
          </li>
        ))}
      </ol>
      {hidden > 0 ? (
        <button type="button" className="min-h-11 text-sm text-ink underline decoration-edge underline-offset-4 hover:decoration-ink" onClick={() => setAll(true)}>
          再看其余 {hidden} 个网页
        </button>
      ) : null}
    </>
  );
}
