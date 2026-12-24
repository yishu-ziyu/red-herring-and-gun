/**
 * 发给浏览器的事件只有两种：核查进行到哪（快照）、这次运行的状态。
 * 按白名单放行：库里旧记录还存着模型思考、搜索服务名和报错原文，一律不出去。
 */
export function toPublicStreamEvent(event: Record<string, unknown>): Record<string, unknown> | null {
  const { type, runId, eventSeq, timestamp } = event;
  const base = { type, runId, eventSeq, timestamp };
  if (type === "investigation_snapshot") return { ...base, investigation: event.investigation };
  if (type === "run_state") return { ...base, status: event.status, terminal: event.terminal === true };
  return null;
}
