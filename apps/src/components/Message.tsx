import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { PointView } from "@/lib/present";
import { cx } from "./ui";

export const LONG_MESSAGE = 180;

function Reference({ point }: { point: PointView }) {
  return (
    <a href={`#point-${point.id}`} aria-label={`查看第 ${point.n} 点：${point.claim}`} className="report-ref">
      {point.n}
    </a>
  );
}

export function Message({ text, points }: { text: string; points: PointView[] }) {
  const [open, setOpen] = useState(() => window.matchMedia("(min-width: 64rem)").matches);
  const preview = text.length > LONG_MESSAGE ? Array.from(text).slice(0, LONG_MESSAGE).join("") : text;
  const long = preview.length < text.length;
  const folded = long && !open;
  const visible = folded ? preview : text;
  // 只在原句末尾插入编号，重叠的原句也能各自跳转。未定位的编号单列。
  const markers = points.flatMap((point) => {
    const span = point.span;
    return span && span.start >= 0 && span.start < span.end && span.end <= visible.length ? [{ end: span.end, point }] : [];
  }).sort((a, b) => a.end - b.end);
  const other = points.filter((point) => !markers.some((marker) => marker.point === point));
  return (
    <figure data-message>
      <figcaption className="mb-2 text-sm text-soft">收到的原文</figcaption>
      <blockquote className="border-l-2 border-line pl-4 text-base whitespace-pre-wrap text-soft">
        {markers.map(({ end, point }, i) => {
          const piece = visible.slice(markers[i - 1]?.end ?? 0, end);
          const tail = Array.from(piece).slice(-2).join("");
          return <span key={point.id}>{piece.slice(0, piece.length - tail.length)}<span className="whitespace-nowrap">{tail}<Reference point={point} /></span></span>;
        })}
        {visible.slice(markers.at(-1)?.end ?? 0)}{folded ? "…" : null}
      </blockquote>
      {long || other.length ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {long ? (
            <button type="button" aria-expanded={open} className="inline-flex min-h-11 items-center gap-1 hover:text-brand" onClick={() => setOpen(!open)}>
              {open ? "收起" : "看全文"}<ChevronDown className={cx("size-4", open && "rotate-180")} aria-hidden />
            </button>
          ) : null}
          {other.length ? <span className="text-soft">跳至核查点</span> : null}
          {other.map((point) => <Reference key={point.id} point={point} />)}
        </div>
      ) : null}
    </figure>
  );
}
