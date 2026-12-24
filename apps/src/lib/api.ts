/** 和后端说话的唯一地方。靠访客 cookie 认人。 */
import type { InvestigationSnapshotV1 as Snapshot } from "@shared/investigation/schema";
import type { LabelKey } from "@shared/domain/labels";

export type { Snapshot };
export type Status = "accepted" | "extracting" | "investigating" | "judging" | "cancelling" | "completed" | "cancelled" | "interrupted";
export type Run = { runId: string; status: Status; createdAt: number; lastEventSeq: number; snapshot: Snapshot };
export type HistoryRow = { runId: string; status: Status; createdAt: number; claim: string; label: LabelKey | null; harmful: boolean };
export type Quota = { remaining: number; total: number; enforced: boolean };
export type Sample = { id: string; snapshot: Snapshot };

export const isOver = (status: Status) => status === "completed" || status === "cancelled" || status === "interrupted";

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

export const startCheck = (claim: string, images: string[] = [], fresh = false) =>
  call<{ runId: string }>("/api/investigations", post({ claim, images, fresh, clientRequestId: crypto.randomUUID() }));
export const loadRun = (id: string) => call<Run>(runPath(id));
export const stopCheck = (id: string) => call(`${runPath(id)}/cancel`, { method: "POST" });
export const deleteRun = (id: string) => call(runPath(id), { method: "DELETE" });
export const loadHistory = () => call<{ investigations: HistoryRow[] }>("/api/investigations").then((r) => r.investigations);
export const loadQuota = () => call<Quota>("/api/checks/quota");
export const createShare = (id: string) => call<{ url: string }>(`${runPath(id)}/shares`, { method: "POST" }).then((r) => new URL(r.url, window.location.origin).href);
export const loadShare = (id: string) => call<{ snapshot: Snapshot }>(`/api/shares/${encodeURIComponent(id)}`).then((r) => r.snapshot);

let samples: Promise<Sample[]> | undefined;
export const loadSamples = () => (samples ??= call<Sample[]>("/samples.json").catch(() => { samples = undefined; return []; }));

/** 跟着看一次核查：先接上已有的进度，再收新的。断线由浏览器自动重连，从断的地方接着来。 */
export function follow(run: Run, onChange: (change: Partial<Run>) => void, onLost: () => void): () => void {
  const source = new EventSource(`${runPath(run.runId)}/events?afterEvent=${run.lastEventSeq}`, { withCredentials: true });
  source.onmessage = (message) => {
    const event = JSON.parse(message.data) as { type: string; status?: Status; terminal?: boolean; investigation?: Snapshot };
    if (event.type === "investigation_snapshot") onChange({ snapshot: event.investigation });
    if (event.type === "run_state") {
      onChange({ status: event.status });
      if (event.terminal) source.close();
    }
  };
  source.onerror = () => { if (source.readyState === EventSource.CLOSED) onLost(); };
  return () => source.close();
}
