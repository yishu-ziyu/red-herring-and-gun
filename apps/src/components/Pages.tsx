/** 打开读过的网页，用上没用上都列出来。 */
import type { InvestigationSource } from "@shared/investigation/schema";
import { dayOf, siteOf, titleOf } from "@/lib/present";

export function PageList({ pages, used }: { pages: InvestigationSource[]; used?: ReadonlySet<string> }) {
  return (
    <ol className="flex flex-col">
      {pages.map((page) => (
        <li key={page.id} className="animate-arrive border-t border-line first:border-t-0">
          <a href={page.url} target="_blank" rel="noreferrer" className="group flex min-h-11 flex-wrap items-baseline gap-x-3 py-2 text-base">
            <span className="min-w-0 flex-1 truncate group-hover:underline">{titleOf(page)}</span>
            <span className="text-sm text-soft">
              {[used?.has(page.id) ? "用上了" : "", siteOf(page), dayOf(page.publishedAt)].filter(Boolean).join(" · ")}
            </span>
          </a>
        </li>
      ))}
    </ol>
  );
}
