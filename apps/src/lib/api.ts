/** 和后端说话的唯一地方。靠访客 cookie 认人。 */
import type { InvestigationSnapshot as Snapshot } from "@shared/investigation/schema";
import { isOver, type HistoryRow, type RunStatus, type RunView } from "@shared/run";

export type { Snapshot };
export type Run = RunView;
export type { HistoryRow };
export type Quota = { remaining: number; total: number; enforced: boolean };
export type Sample = { id: string; snapshot: Snapshot };

export { isOver };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: "include", ...init });
  } catch {
    throw new Error("连不上服务器，检查一下网络再试");
  }
  const body = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.message || "服务这会儿不可用，请稍后再试");
  return body;
}
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const runPath = (id: string) => `/api/investigations/${encodeURIComponent(id)}`;

const start = (what: { claim: string; images: string[]; fresh: boolean } | { again: string }) =>
  call<{ runId: string }>("/api/investigations", post({ ...what, clientRequestId: crypto.randomUUID() }));
export const startCheck = async (message: string, images: string[], fresh = false) => {
  // 初次访问时额度查询也会建立访客身份。若与提交同时返回，较晚的响应可能导致刚建好的记录打不开。
  await pendingQuota?.catch(() => undefined);
  return start({ claim: message, images, fresh });
};
/** 用那一次贴的原文和原图重新查。 */
export const checkAgain = (runId: string) => start({ again: runId });
export const loadRun = (id: string, signal?: AbortSignal) => call<Run>(runPath(id), { signal });
export const stopCheck = (id: string) => call(`${runPath(id)}/cancel`, { method: "POST" });
export const deleteRun = (id: string) => call(runPath(id), { method: "DELETE" });
export const loadHistory = () => call<{ investigations: HistoryRow[] }>("/api/investigations").then((r) => r.investigations);
let pendingQuota: Promise<Quota> | undefined;
export const loadQuota = () => pendingQuota ??= call<Quota>("/api/checks/quota", { signal: AbortSignal.timeout(5_000) })
  .finally(() => { pendingQuota = undefined; });
export const createShare = (id: string) => call<{ url: string }>(`${runPath(id)}/shares`, { method: "POST" }).then((r) => new URL(r.url, window.location.origin).href);
export const loadShare = (id: string) => call<{ snapshot: Snapshot }>(`/api/shares/${encodeURIComponent(id)}`).then((r) => r.snapshot);

let samples: Promise<Sample[]> | undefined;
export const loadSamples = () => (samples ??= call<Sample[]>("/samples.json").catch(() => { samples = undefined; return []; }));

/** 跟着看一次核查：先接上已有的进度，再收新的。断线后由调用方重读快照和游标。 */
export function follow(run: Run, onChange: (change: Partial<Run>) => void, onLost: () => void, onOpen: () => void): () => void {
  const source = new EventSource(`${runPath(run.runId)}/events?afterEvent=${run.lastEventSeq}`, { withCredentials: true });
  source.onopen = onOpen;
  source.onmessage = (message) => {
    const event = JSON.parse(message.data) as { type: string; status?: RunStatus; terminal?: boolean; investigation?: Snapshot };
    if (event.type === "investigation_snapshot") onChange({ snapshot: event.investigation });
    if (event.type === "run_state") {
      onChange({ status: event.status });
      if (event.terminal) source.close();
    }
  };
  source.onerror = () => { source.close(); onLost(); };
  return () => { source.onerror = source.onmessage = source.onopen = null; source.close(); };
}
