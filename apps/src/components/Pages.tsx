/** 打开读过的网页，用上没用上都列出来。 */
import { ArrowUpRight } from "lucide-react";
import type { InvestigationSource } from "@shared/investigation/schema";
import { dayOf, siteOf, titleOf } from "@/lib/present";

export function PageList({ pages, used }: { pages: InvestigationSource[]; used?: ReadonlySet<string> }) {
  return (
    <ol className="flex flex-col">
      {pages.map((page) => (
        <li key={page.id} className="animate-arrive border-t border-line first:border-t-0">
          <a href={page.url} target="_blank" rel="noreferrer" className="group grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-3 text-base">
            <span className="min-w-0 font-medium group-hover:text-brand">{titleOf(page)}</span>
            <ArrowUpRight className="size-4 text-soft" aria-hidden />
            <span className="col-span-full text-sm text-soft">
              {[used?.has(page.id) ? "已引用" : "", siteOf(page), dayOf(page.publishedAt)].filter(Boolean).join(" · ")}
            </span>
          </a>
        </li>
      ))}
    </ol>
  );
}
