// Runs every claim in claims.json through the local API and compares the verdict with the checked one.
// Manual measurement, not a test:  npm run dev   then   node scripts/eval/run.mjs [--only id1,id2] [--concurrency 4]
import { readFileSync } from "node:fs";

const API = process.env.EVAL_API || "http://127.0.0.1:3000";
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg("--only")?.split(",");
const items = JSON.parse(readFileSync(new URL("claims.json", import.meta.url), "utf8")).filter((c) => !only || only.includes(c.id));

async function check({ id, claim, expect }) {
  const started = Date.now();
  const signal = AbortSignal.timeout(300_000);
  const res = await fetch(`${API}/api/investigations`, {
    signal, method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ claim, images: [], fresh: true, clientRequestId: crypto.randomUUID() }),
  });
  const { runId, message } = await res.json();
  if (!res.ok || !runId) throw new Error(message || `提交失败 (${res.status})`);
  const headers = { cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") };
  const path = `${API}/api/investigations/${encodeURIComponent(runId)}`;
  // 服务端在终态关闭事件流。只等结束，断流后回读存档，避免每秒重复下载完整快照。
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const stream = await fetch(`${path}/events`, { headers, signal });
      if (!stream.ok) throw new Error(`进度请求失败 (${stream.status})`);
      await stream.body.pipeTo(new WritableStream());
    } catch (error) {
      if (signal.aborted || attempt) throw error;
    }
    const result = await fetch(path, { headers, signal });
    if (!result.ok) throw new Error(`读取结果失败 (${result.status})`);
    const run = await result.json();
    if (!["completed", "cancelled", "interrupted"].includes(run.status)) continue;
    const label = run.snapshot.conclusion?.label ?? run.snapshot.interruptionReason ?? run.status;
    return { id, ok: run.status === "completed" && expect.includes(label), label, seconds: Math.round((Date.now() - started) / 1000), answer: run.snapshot.conclusion?.directAnswer ?? "" };
  }
  throw new Error("进度流提前结束，核查尚未完成");
}

const rows = [];
const queue = [...items];
await Promise.all(Array.from({ length: Number(arg("--concurrency") || 4) }, async () => {
  for (let item = queue.shift(); item; item = queue.shift()) {
    const row = await check(item).catch((error) => ({ id: item.id, ok: false, label: error.message, seconds: "—" }));
    rows.push(row);
    console.log(row.ok ? "对" : "错", row.id, row.label, `${row.seconds}s`, row.answer);
  }
}));
console.log(`${rows.filter((r) => r.ok).length}/${rows.length}`);
