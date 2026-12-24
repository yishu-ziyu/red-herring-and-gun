/** 你收到的那段话，要查的几处标上号；号和下面的核对结果一一对应。 */
import { useMemo, useState } from "react";
import { type PointView, TONE_MARK, toneOf } from "@/lib/present";
import { cx } from "./ui";

const LONG = 180;

type Piece = { text: string; point?: PointView };

function cut(text: string, points: PointView[]): Piece[] {
  const spans = points.flatMap((point) => (point.span ? [{ ...point.span, point }] : [])).sort((a, b) => a.start - b.start);
  const pieces: Piece[] = [];
  let at = 0;
  for (const { start, end, point } of spans) {
    if (start < at || end > text.length) continue;
    if (start > at) pieces.push({ text: text.slice(at, start) });
    pieces.push({ text: text.slice(start, end), point });
    at = end;
  }
  if (at < text.length) pieces.push({ text: text.slice(at) });
  return pieces;
}

export function Message({ text, points }: { text: string; points: PointView[] }) {
  const [open, setOpen] = useState(false);
  const pieces = useMemo(() => cut(text, points), [text, points]);
  const numbered = points.length > 1;
  const long = text.length > LONG;
  return (
    <figure data-message>
      <figcaption className="text-sm text-soft">你收到的</figcaption>
      <blockquote className="mt-2 rounded-2xl rounded-tl-sm border border-line bg-card px-4 py-3 text-base whitespace-pre-wrap sm:px-5">
        <div className={cx(long && !open && "line-clamp-5")}>
          {pieces.map((piece, i) =>
            piece.point ? (
              <a key={i} href={`#point-${piece.point.id}`} className={cx("rounded-sm underline decoration-2 underline-offset-4 transition-colors duration-500", TONE_MARK[toneOf(piece.point.label)])}>
                {numbered ? piece.text.slice(0, -1) : piece.text}
                {/* 号跟着最后一个字，不单独掉到下一行。 */}
                {numbered ? <span className="whitespace-nowrap">{piece.text.slice(-1)}<sup className="ml-0.5 inline-block text-sm leading-none font-semibold">{piece.point.n}</sup></span> : null}
              </a>
            ) : (
              <span key={i}>{piece.text}</span>
            )
          )}
        </div>
      </blockquote>
      {long ? (
        <button type="button" aria-expanded={open} className="min-h-11 text-sm text-ink underline decoration-edge underline-offset-4 hover:decoration-ink" onClick={() => setOpen(!open)}>
          {open ? "收起" : "看全文"}
        </button>
      ) : null}
    </figure>
  );
}
