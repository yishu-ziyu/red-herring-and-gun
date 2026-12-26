#!/usr/bin/env node
/**
 * Real end-to-end check of the main user path: real browser, real server, real models and search.
 * Needs `npm run dev` with real keys in apps/.env.local. Do not edit server files during a run:
 * the dev server restarts on save and kills the investigation.
 */
import { chromium } from "playwright";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const baseUrl = process.env.E2E_BASE_URL || "http://127.0.0.1:5173/";
const claim = process.env.E2E_CLAIM || "隔夜菜会致癌，等于吃毒药";
const out = resolve(`../out/e2e/${new Date().toISOString().replace(/[:.]/g, "-")}`);
mkdirSync(out, { recursive: true });

// Must match apps/shared/domain/labels.ts.
const LABELS = ["属实", "基本属实", "部分属实", "夸大了", "不属实", "还查不清", "无法核对", "说法不一", "是观点，不分对错"];
const NEEDS_QUOTE = ["true", "mostly-true", "partly-true", "exaggerated", "false", "disputed"];

const started = Date.now();
const checks = [];
const record = (name, pass, detail = "") => {
  checks.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  return pass;
};

const viewport = { width: 1280, height: 800 };
const browser = await chromium.launch(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM, args: ["--no-sandbox"] } : {});
const context = await browser.newContext({
  viewport,
  recordVideo: process.env.E2E_VIDEO === "1" ? { dir: out, size: viewport } : undefined,
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
let posts = 0;
const pageErrors = [];
page.on("request", (req) => { if (req.method() === "POST" && new URL(req.url()).pathname === "/api/investigations") posts += 1; });
const watchErrors = (target) => target.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 200)));
watchErrors(page);
const shot = (name) => page.screenshot({ path: `${out}/${name}.png`, fullPage: true, animations: "disabled" });
const text = (selector, root = page) => root.locator(selector).first().innerText({ timeout: 5000 }).then((t) => t.trim());
const start = async (message) => {
  await page.goto(baseUrl);
  await page.locator("textarea").fill(message);
  await page.locator("[data-start]").click();
  await page.waitForURL(/\/check\//, { timeout: 15_000 });
};

async function run() {
  const initial = page.waitForResponse((r) => r.request().method() === "GET" && /^\/api\/investigations\/[^/]+$/.test(new URL(r.url()).pathname), { timeout: 15_000 });
  const [, response] = await Promise.all([start(claim), initial]);
  const run = await response.json();
  const runPath = new URL(page.url()).pathname;
  if (!response.ok() || runPath !== `/check/${run.runId}`) throw new Error("Could not load the submitted check");
  record("the message is on the page right away", (await text("[data-message]")).includes(claim.slice(0, 6)));
  if (run.snapshot.reusedFrom && process.env.E2E_REQUIRE_SEARCH === "1") {
    throw new Error("Search acceptance requires a fresh investigation; this result was reused");
  }
  if (run.snapshot.reusedFrom) {
    await page.locator("[data-verdict]").waitFor({ timeout: 5_000 });
    record("cached result identifies the earlier check", run.status === "completed" && !!run.snapshot.reusedFrom.checkedAt && (await text("main footer")).includes("本次沿用"), "cached");
  } else {
    await page.locator("[data-point], [data-verdict], [data-stopped]").first().waitFor({ timeout: 90_000 });
    const progress = await page.evaluate(() => !!document.querySelector("[data-point]") && !document.querySelector("[data-verdict], [data-stopped]"));
    record("the points being checked show before the verdict", progress, "fresh");
  }

  const over = page.locator('main[data-phase="complete"], main[data-phase="interrupted"]');
  await over.waitFor({ timeout: 5 * 60_000 });
  const phase = await over.getAttribute("data-phase");
  await shot("result");
  const detail = phase === "interrupted" ? await text("[data-stopped]") : "";
  if (!record("the check finishes", phase === "complete", `phase=${phase} ${detail}`)) return;

  const label = await text("[data-label]");
  const answer = await text("[data-answer]");
  record("one of the 9 labels and one sentence of fact", (LABELS.includes(label) || label === "别照做") && answer.length > 0 && answer.length <= 80, `${label}｜${answer}`);
  for (const point of await page.locator("[data-point]").all()) {
    const more = point.getByRole("button", { name: /^再看\s*\d+\s*句原文$/ });
    if (await more.isVisible()) {
      await more.click();
      await more.waitFor({ state: "hidden", timeout: 3000 });
    }
  }
  const quotes = await page.locator("[data-quote]").evaluateAll((rows) => rows.map((row) => ({ role: row.dataset.role, text: row.textContent ?? "", href: row.closest("li")?.querySelector("a[href]")?.href ?? "" })));
  const key = await page.locator("[data-label]").getAttribute("data-label");
  const cited = (role) => quotes.some((q) => q.role === role && q.text.length > 6 && /^https?:/.test(q.href));
  const evidence = key === "false" || label === "别照做" ? cited("contradict")
    : key === "true" || key === "mostly-true" ? cited("support")
    : key === "disputed" ? cited("support") && cited("contradict")
    : !NEEDS_QUOTE.includes(key) || cited("support") || cited("contradict");
  record("a decisive label rests on a sentence from an opened page", !!key && evidence, `${quotes.length} quotes`);

  if (process.env.E2E_REQUIRE_SEARCH === "1") {
    const saved = await page.request.get(new URL(`/api/investigations/${run.runId}`, baseUrl).href);
    if (!saved.ok()) throw new Error(`Could not verify sources (${saved.status()})`);
    const { snapshot } = await saved.json();
    const pages = snapshot.sources.filter(s => s.material !== "user-intake" && s.reachable && s.materialId);
    const used = snapshot.claims.some(c => c.evidence.some(e => e.quote && ["support", "contradict"].includes(e.role) &&
      pages.some(s => s.id === e.sourceId && s.materialId === e.materialId)));
    record("fresh search produced stored, cited evidence", !snapshot.reusedFrom && used && (cited("support") || cited("contradict")), `${pages.length} pages`);
  }

  await page.locator("[data-copy-reply]").click();
  await page.waitForFunction(() => document.querySelector("[data-copy-reply]")?.textContent.includes("已复制"), undefined, { timeout: 5000 });
  const reply = await page.evaluate(() => navigator.clipboard.readText());
  record("the copied reply carries the answer", answer.length > 0 && reply.includes(answer), reply.slice(0, 60));

  await page.locator("[data-share]").click();
  const url = await page.locator("[data-share-url]").getAttribute("href", { timeout: 15_000 });
  if (!url) throw new Error("Missing share link");
  const stranger = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const viewer = await stranger.newPage();
  watchErrors(viewer);
  await viewer.goto(url);
  await viewer.locator("[data-answer]").waitFor({ timeout: 15_000 });
  record("a stranger with the link sees the same verdict", (await text("[data-label]", viewer)) === label && (await text("[data-answer]", viewer)) === answer, url ?? "");
  await stranger.close();

  await page.goto(baseUrl);
  await page.getByRole("button", { name: "查过的" }).click();
  await page.getByRole("dialog").getByText(claim, { exact: false }).first().click({ timeout: 10_000 });
  await page.locator("[data-answer]").waitFor({ timeout: 15_000 });
  record("history opens the same result without a new check", (await text("[data-answer]")) === answer && new URL(page.url()).pathname === runPath && posts === 1, `posts=${posts}`);

  // Stopping: says there is no verdict and offers to check again.
  await start(`${claim}（第二次，查到一半停下）`);
  await page.locator("[data-point]").first().waitFor({ timeout: 90_000 });
  await page.getByRole("button", { name: "停止" }).click();
  await page.locator("[data-stopped]").waitFor({ timeout: 15_000 });
  await shot("stopped");
  record("a stopped check gives no verdict and offers another go", (await page.locator("[data-label]").count()) === 0 && (await page.locator("[data-again]").isVisible()) && (await text("[data-stopped] h1")).includes("停"));
}

try {
  await run();
} catch (error) {
  record("script ran without crashing", false, String(error?.message || error).slice(0, 300));
  await shot("crash").catch(() => {});
} finally {
  record("no script errors on the page", pageErrors.length === 0, pageErrors.join(" | "));
  const video = page.video();
  await context.close(); // flushes the video file
  await browser.close();
  if (video) renameSync(await video.path(), `${out}/run.webm`);
}

const pass = checks.length > 0 && checks.every((c) => c.pass);
const seconds = Math.round((Date.now() - started) / 1000);
writeFileSync(`${out}/result.json`, JSON.stringify({ pass, claim, baseUrl, seconds, checks }, null, 2));
console.log(`${pass ? "E2E PASSED" : "E2E FAILED"} in ${seconds}s — evidence: ${out}`);
process.exit(pass ? 0 : 1);
