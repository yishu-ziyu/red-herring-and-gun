// Runs every claim in claims.json through the local API and compares the verdict with the checked one.
// Manual measurement, not a test:  npm run dev   then   node scripts/eval/run.mjs [--only id1,id2] [--concurrency 4]
import { readFileSync } from "node:fs";

const API = process.env.EVAL_API || "http://127.0.0.1:3000";
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg("--only")?.split(",");
const items = JSON.parse(readFileSync(new URL("claims.json", import.meta.url), "utf8")).filter((c) => !only || only.includes(c.id));

async function check({ id, claim, expect }) {
  const started = Date.now();
  const res = await fetch(`${API}/api/investigations`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ claim, images: [], fresh: true, clientRequestId: crypto.randomUUID() }),
  });
  const { runId, message } = await res.json();
  if (!runId) return { id, ok: false, label: message };
  const headers = { cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") };
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const run = await (await fetch(`${API}/api/investigations/${runId}`, { headers })).json();
    if (!["completed", "cancelled", "interrupted"].includes(run.status)) continue;
    const label = run.snapshot.conclusion?.label ?? run.snapshot.interruptionReason ?? run.status;
    return { id, ok: expect.includes(label), label, seconds: Math.round((Date.now() - started) / 1000), answer: run.snapshot.conclusion?.directAnswer ?? "" };
  }
}

const rows = [];
const queue = [...items];
await Promise.all(Array.from({ length: Number(arg("--concurrency") || 4) }, async () => {
  for (let item = queue.shift(); item; item = queue.shift()) {
    const row = await check(item);
    rows.push(row);
    console.log(row.ok ? "对" : "错", row.id, row.label, `${row.seconds}s`, row.answer);
  }
}));
console.log(`${rows.filter((r) => r.ok).length}/${rows.length}`);
