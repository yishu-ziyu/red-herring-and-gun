/** 查过的：只存着这个浏览器自己发起的。 */
import { useEffect, useRef, useState } from "react";
import { History as Clock, Trash2, X } from "lucide-react";
import { labelText } from "@shared/domain/labels";
import { deleteRun, isOver, loadHistory, type HistoryRow } from "@/lib/api";
import { dayOf, messageOf, TONE_TEXT, toneOf } from "@/lib/present";
import { forgetRun } from "@/lib/draft";
import { currentRoute, hrefOf, navigate } from "@/lib/route";
import { cx, Problem } from "./ui";

const STATE = (row: HistoryRow) => (row.status === "completed" ? "" : row.status === "clarify" ? "待补充" : isOver(row.status) ? "没查完" : "正在查");

export function History({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState("");
  const [asking, setAsking] = useState("");

  const [removing, setRemoving] = useState("");
  useEffect(() => {
    setRows(null);
    if (!open) { dialog.current?.close(); return; }
    dialog.current?.showModal();
    setError("");
    setAsking("");
  }, [open]);

  useEffect(() => {
    if (!open || removing) return;
    let active = true;
    loadHistory().then((list) => { if (active) setRows(list); }, (e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [open, removing]);

  const remove = async (row: HistoryRow) => {
    if (removing) return;
    setRemoving(row.runId);
    setError("");
    try {
      await deleteRun(row.runId);
      forgetRun(row.runId);
      const route = currentRoute();
      if (route.view === "check" && route.id === row.runId) {
        onClose();
        navigate({ view: "home" }, true);
      }
      setRows((list) => list?.filter((item) => item.runId !== row.runId) ?? null);
    } catch (e) {
      if (dialog.current?.open) setError((e as Error).message);
    } finally {
      setAsking("");
      setRemoving("");
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-label="查过的"
      onClose={() => { if (!dialog.current?.open) onClose(); }}
      onClick={(event) => { if (event.target === dialog.current) onClose(); }}
      className="drawer-panel m-0 ml-auto h-dvh max-h-none w-full max-w-[420px] bg-paper text-ink"
    >
      <div className="flex min-h-full flex-col px-4 pb-8 sm:px-6">
        <div className="sticky top-0 flex h-16 items-center justify-between border-b border-line/70 bg-paper/95 backdrop-blur-xs">
          <h2 className="text-lg font-semibold">查过的</h2>
          <button type="button" aria-label="关闭" onClick={onClose} className="btn-tactile btn-quiet corner-smooth -mr-2 grid size-11 place-items-center rounded-[10px]"><X className="size-5" aria-hidden /></button>
        </div>
        {error ? <Problem>{error}</Problem> : null}
        {!rows && !error ? <p role="status" className="text-sm text-soft">正在读取记录…</p> : null}
        {rows && !rows.length ? <div className="mt-20 text-center"><Clock className="mx-auto mb-4 size-7 text-soft" aria-hidden /><p className="font-medium">还没有核查记录</p><p className="mt-1 text-sm text-soft">查过的内容仅在这个浏览器可见。</p></div> : null}
        <ul>
          {rows?.map((row) => (
            <li key={row.runId} className="flex items-start gap-2 border-t border-line">
              <a
                href={hrefOf({ view: "check", id: row.runId })}
                onClick={(event) => { event.preventDefault(); onClose(); navigate({ view: "check", id: row.runId }); }}
                className="min-w-0 flex-1 py-5 hover:text-brand"
              >
                <span className="mb-1 line-clamp-2 text-base font-medium">{messageOf(row.claim)}</span>
                <span className="text-sm text-soft tabular-nums">
                  {row.label && row.status === "completed" ? <b className={cx("mr-2", TONE_TEXT[row.warning ? "no" : toneOf(row.label)])}>{row.warning || labelText(row.label)}</b> : null}
                  {[STATE(row), dayOf(row.createdAt)].filter(Boolean).join(" · ")}
                </span>
              </a>
              {removing === row.runId ? <span role="status" className="mt-4 text-sm text-soft">正在删除</span> : asking === row.runId ? (
                <button type="button" autoFocus onBlur={() => setAsking("")} onClick={() => void remove(row)} className="mt-2 min-h-11 shrink-0 px-3 text-sm font-semibold text-no underline underline-offset-4">确认删除</button>
              ) : isOver(row.status) ? (
                <button type="button" disabled={Boolean(removing)} aria-label={`删除：${Array.from(messageOf(row.claim)).slice(0, 20).join("")}`} onClick={() => setAsking(row.runId)} className="btn-tactile btn-quiet corner-smooth mt-2 grid size-11 shrink-0 place-items-center rounded-[10px] hover:text-no!">
                  <Trash2 className="size-4" aria-hidden />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
