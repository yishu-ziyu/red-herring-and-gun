import { useSyncExternalStore } from "react";
import type { Run } from "./api";
import { messageOf } from "./present";

type Input = { text: string; images: File[] };
type Draft = Input & { editing?: string; snapshotOnly?: boolean; question?: string; busy?: boolean; error?: string };

// 仅保存在当前文档内。分享、示例和浏览器历史都不携带输入。
const originals = new Map<string, Input>();
const empty: Draft = { text: "", images: [] };
let saved = empty;
let draft = empty;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const useDraft = () => useSyncExternalStore(subscribe, () => draft);

function publish(next: Draft) {
  draft = next;
  listeners.forEach((notify) => notify());
}

export function updateDraft(change: Partial<Input> & { error?: string }) {
  if (!draft.busy) publish({ ...draft, error: "", ...change });
}

export function editRun(run: Run) {
  if (draft.busy) return false;
  if (draft.editing === run.runId) return true;
  if (draft.editing && !window.confirm("放弃正在编辑的内容，改为编辑这条记录？")) return false;
  if (!draft.editing) saved = draft;
  const input = originals.get(run.runId);
  const text = messageOf(run.snapshot.originalClaim);
  publish({ ...input ?? { text: text === "（图片）" ? "" : text, images: [] }, editing: run.runId, question: run.snapshot.question, snapshotOnly: !input });
  return true;
}

export function cancelEdit() {
  if (!draft.busy && draft.editing) {
    publish(saved);
    saved = empty;
  }
}

export function forgetRun(id: string) {
  originals.delete(id);
  if (draft.editing === id) cancelEdit();
}

function remember(id: string, input: Input) {
  originals.set(id, input);
  if (originals.size > 10) originals.delete(originals.keys().next().value!);
}

export function rememberAgain(from: string, id: string) {
  const input = originals.get(from);
  if (input) remember(id, input);
}

export async function submitDraft(send: (input: Input, fresh: boolean) => Promise<{ runId: string }>) {
  if (draft.busy) return;
  const { text, images, editing } = draft;
  publish({ ...draft, busy: true, error: "" });
  try {
    const { runId } = await send({ text, images }, Boolean(editing));
    remember(runId, { text, images });
    publish(editing ? saved : empty);
    saved = empty;
    return runId;
  } catch (error) {
    publish({ ...draft, busy: false, error: (error as Error).message });
  }
}
