#!/usr/bin/env node
/**
 * Real end-to-end check of the main user path: real browser, real server, real models and search.
 * Needs `npm run dev` with real keys in apps/.env.local. Do not edit server files during a run:
 * the dev server restarts on save and kills the investigation.
 */
import { chromium } from "playwright";
import { readFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const baseUrl = process.env.E2E_BASE_URL || "http://127.0.0.1:5173/";
const claim = process.env.E2E_CLAIM || "月球的光来自哪里？";
const requireSearch = process.env.E2E_REQUIRE_SEARCH !== "0";
const out = resolve(`../out/e2e/${new Date().toISOString().replace(/[:.]/g, "-")}`);
mkdirSync(out, { recursive: true });

// Must match apps/shared/domain/labels.ts.
const LABELS = ["查到的答案", "属实", "基本属实", "部分属实", "夸大了", "不属实", "还查不清", "无法核对", "说法不一", "是观点，不分对错"];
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

const terminal = 'main:is([data-phase="complete"], [data-phase="interrupted"], [data-phase="clarify"])';
const current = async () => {
  const response = await page.request.get(page.url().replace('/check/', '/api/investigations/'));
  if (!response.ok()) throw new Error(`Cannot read saved run (${response.status()})`);
  return response.json();
};

async function intake() {
  const fragment = process.env.E2E_FRAGMENT || "那个消息是真的吗？";
  const quota = async () => (await page.request.get(new URL('/api/checks/quota', baseUrl).href)).json();
  await page.goto(baseUrl);
  const before = await quota();
  await start(fragment);
  await page.locator(terminal).waitFor({ timeout: 90_000 });
  const { status, snapshot, runId } = await current();
  await shot("clarify");
  if (!record("missing context preserves the input without a verdict or a service error", status === "clarify" && snapshot.phase === "clarify" && snapshot.originalClaim === fragment &&
    !snapshot.conclusion && !snapshot.interruptionReason && !snapshot.claims.length && !snapshot.sources.length &&
    await page.locator('[data-clarify]').isVisible() && !await page.locator('[data-verdict],[data-again],[data-stopped],[data-share]').count(), status)) throw new Error("Expected a clarification");
  const after = await quota();
  record('clarification leaves the quota unchanged', Number.isFinite(before.remaining) && before.remaining === after.remaining && before.enforced === after.enforced, before.enforced ? 'metered' : 'unmetered');
  await page.goto(baseUrl);
  await page.getByRole('button', { name: '查过的' }).click();
  const dialog = page.getByRole('dialog');
  const row = dialog.getByText(fragment, { exact: false }).first();
  await row.waitFor();
  record("history distinguishes a clarification", (await dialog.innerText()).includes('待补充'));
  await row.click();
  await page.locator('[data-clarify]').getByRole('button', { name: '补充原话' }).click();
  const field = page.locator('textarea');
  record("editing restores the original after leaving the page", await field.inputValue() === fragment && posts === 1);
  await field.fill(claim);
  return async () => {
    await page.locator('[data-start]').click();
    await page.waitForURL(u => u.pathname.startsWith('/check/') && !u.pathname.endsWith(runId), { timeout: 15_000 });
  };
}

/** 每一类有独立的行为约束，错误停机、误要求补充和无依据断言都不能过关。 */
async function checkInputClasses() {
  const cases = [
    ['那件事后来……', 'clarify'],
    ['我觉得秋天最美。', 'opinion'],
    ['我昨天在家换了两次袜子。', 'uncheckable'],
    ['Is Mars bigger than Earth?', 'answered', /火星[^。！？]*(?:比地球小|不比地球大|地球(?:直径)?的?(?:一半|约?半|5[0-5]%)|小于地球)|Mars[^.!?]*(?:smaller than Earth|half (?:the (?:diameter|size) of )?Earth)/i],
    ['地球比太阳大，月球比地球小。', 'partly-true'],
  ];
  for (const [input, expected, answer] of cases) {
    await start(input);
    await page.locator(terminal).waitFor({ timeout: 300_000 });
    let run = await current();
    if (run.snapshot.reusedFrom) {
      await page.locator('[data-again]').click();
      await page.waitForURL(u => u.pathname.startsWith('/check/') && !u.pathname.endsWith(run.runId));
      await page.locator(terminal).waitFor({ timeout: 300_000 });
      run = await current();
    }
    const { snapshot: s, status } = run;
    const actual = s.conclusion?.label ?? status;
    const has = (label, role) => s.claims.some(c => c.label === label && c.evidence.some(e => e.role === role && e.quote && e.passage?.includes(e.quote) && s.sources.some(source => source.id === e.sourceId && source.materialId && source.materialId === e.materialId && source.material !== 'user-intake')));
    const correct = expected === 'clarify' ? await page.locator('[data-clarify]').isVisible() && !s.conclusion && !s.claims.length && !s.sources.length
      : expected === 'answered' ? has('answered', 'support') && answer.test(await text('[data-answer]'))
      : expected === 'partly-true' ? has('true', 'support') && has('false', 'contradict')
      : !s.sources.length && await page.locator('[data-verdict]').isVisible();
    record('input class ' + expected, actual === expected && !s.reusedFrom && correct, input + ' → ' + actual);
    await shot('input-' + expected);
  }
}

async function run() {
  const fresh = requireSearch;
  const submit = fresh ? await intake() : () => start(claim);
  const postsBefore = fresh ? 1 : 0;
  const initial = page.waitForResponse((r) => r.request().method() === "GET" && /^\/api\/investigations\/[^/]+$/.test(new URL(r.url()).pathname), { timeout: 15_000 });
  const [, response] = await Promise.all([submit(), initial]);
  const run = await response.json();
  const runPath = new URL(page.url()).pathname;
  if (!response.ok() || runPath !== `/check/${run.runId}`) throw new Error("Could not load the submitted check");
  record("the message is on the page right away", (await text("[data-message]")).includes(claim.slice(0, 6)));
  if (run.snapshot.reusedFrom && requireSearch) {
    throw new Error("Search acceptance requires a fresh investigation; this result was reused");
  }
  if (run.snapshot.reusedFrom) {
    await page.locator("[data-verdict]").waitFor({ timeout: 5_000 });
    record("cached result identifies the earlier check", run.status === "completed" && !!run.snapshot.reusedFrom.checkedAt && (await text("main footer")).includes("本次沿用"), "cached");
  } else {
    if (fresh) {
      await page.locator('[data-progress], [data-stopped], [data-clarify]').first().waitFor();
      for (const width of [320, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 840 });
        const layout = await page.evaluate(() => {
          const timer = document.querySelector('[data-progress] .tabular-nums')?.getBoundingClientRect();
          const stop = document.querySelector('[data-progress] button')?.getBoundingClientRect();
          return timer && stop && document.documentElement.scrollWidth <= innerWidth && stop.right <= innerWidth &&
            stop.left >= timer.right && stop.left - timer.right <= 24 && timer.top >= stop.top && timer.bottom <= stop.bottom;
        });
        record('stop stays next to the timer without overflow', !!layout, String(width));
        await shot('progress-' + width);
      }
    }
    await page.locator("[data-point], [data-verdict], [data-stopped], [data-clarify]").first().waitFor({ timeout: 90_000 });
    const progress = await page.evaluate(() => !!document.querySelector("[data-point]") && !document.querySelector("[data-verdict], [data-stopped]"));
    record("the points being checked show before the verdict", progress, "fresh");
  }

  if (fresh) {
    const sources = page.locator('[data-progress-sources]');
    await page.locator('[data-progress-sources], [data-stopped], [data-clarify], [data-verdict]').first().waitFor({ timeout: 90_000 });
    if (await sources.isVisible()) {
      const collapsed = await sources.getAttribute('aria-expanded') === 'false';
      await sources.press('Enter');
      await page.locator('[data-progress] a[href]').first().waitFor({ timeout: 3000 });
      await shot('sources');
      await sources.press('Space');
      record('keyboard opens real sources and closes them', collapsed && await sources.getAttribute('aria-expanded') === 'false' && !await page.locator('[data-progress] a[href]').first().isVisible());
    } else record('sources available while checking', false);
  }
  const over = page.locator(terminal);
  await over.waitFor({ timeout: 5 * 60_000 });
  const phase = await over.getAttribute("data-phase");
  await shot("result");
  const detail = phase === "interrupted" ? await text("[data-stopped]") : "";
  if (!record("the check finishes", phase === "complete", `phase=${phase} ${detail}`)) return;

  const label = await text("[data-label]");
  const answer = await text("[data-answer]");
  record("a known label and one sentence of fact", (LABELS.includes(label) || label === "别照做") && answer.length > 0 && answer.length <= 80, `${label}｜${answer}`);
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
    : key === "answered" || key === "true" || key === "mostly-true" ? cited("support")
    : key === "disputed" ? cited("support") && cited("contradict")
    : !NEEDS_QUOTE.includes(key) || cited("support") || cited("contradict");
  record("a decisive label rests on a sentence from an opened page", !!key && evidence, `${quotes.length} quotes`);

  if (requireSearch) {
    const saved = await page.request.get(new URL(`/api/investigations/${run.runId}`, baseUrl).href);
    if (!saved.ok()) throw new Error(`Could not verify sources (${saved.status()})`);
    const { snapshot } = await saved.json();
    const pages = snapshot.sources.filter(s => s.material !== "user-intake" && s.reachable && s.materialId);
    const decisive = snapshot.claims.filter(c => NEEDS_QUOTE.includes(c.label) || c.label === 'answered');
    const used = decisive.length > 0 && decisive.every(c => {
      if (!coversFacts(c)) return false;
      const has = role => c.evidence.some(e => e.quote && e.role === role && e.passage?.includes(e.quote) &&
        pages.some(s => s.id === e.sourceId && s.materialId === e.materialId));
      if (c.label === 'disputed') return has('support') && has('contradict');
      if (c.label === 'false') return has('contradict');
      if (['answered', 'true', 'mostly-true'].includes(c.label)) return has('support');
      return has('support') || has('contradict');
    });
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
  record("history opens the same result without a new check", (await text("[data-answer]")) === answer && new URL(page.url()).pathname === runPath && posts === postsBefore + 1, `posts=${posts}`);

  // Stopping: says there is no verdict and offers to check again.
  const previous = new URL(page.url()).pathname;
  await page.locator('[data-again]').click();
  await page.waitForURL(u => u.pathname.startsWith('/check/') && u.pathname !== previous);
  await page.locator("[data-point], [data-stopped], [data-clarify], [data-verdict]").first().waitFor({ timeout: 90_000 });
  if (!await page.getByRole("button", { name: "停止", exact: true }).isVisible()) {
    const ended = await current();
    throw new Error(`Run ended before cancellation: ${ended.snapshot.interruptionReason ?? ended.status}`);
  }
  await page.getByRole("button", { name: "停止" }).click();
  await page.locator("[data-stopped]").waitFor({ timeout: 15_000 });
  await shot("stopped");
  record("a stopped check gives no verdict and offers another go", (await page.locator("[data-label]").count()) === 0 && (await page.locator("[data-again]").isVisible()) && (await text("[data-stopped] h1")).includes("停"));
  if (fresh) {
    const stopped = await current();
    await page.locator('[data-again]').click();
    await page.waitForURL(u => u.pathname.startsWith('/check/') && !u.pathname.endsWith(stopped.runId));
    await page.locator(terminal).waitFor({ timeout: 300_000 });
    const retried = await current();
    record('retry starts a fresh run for exactly the stopped input', stopped.status === 'cancelled' && retried.status === 'completed' && !retried.snapshot.reusedFrom && retried.snapshot.originalClaim === stopped.snapshot.originalClaim && await page.locator('[data-answer]').isVisible());
    await shot('retried');
    await checkInputClasses();
  }
}

function coversFacts(point) {
  const facts = (point.reason || "").split(/[。；;！？!?]|，(?!\d{3})|(?<=\p{Script=Han})(?:或者?|以及|并且)(?=\p{Script=Han}{2})/u).map(part => part.trim()).filter(Boolean);
  return facts.length > 0 && facts.every((_, i) => point.evidence.some(e =>
    (e.role === "support" || e.role === "contradict") && e.facts?.includes(i)));
}

// 同一条危险操作在结果、预览、历史和别人打开的分享页都要能看到相同提示。
async function checkWarning(tab, s, expected, originals, surfaces, problems) {
  const flagged = s.claims.flatMap((c, i) => c.harm ? [{ c, i }] : []);
  const headline = s.conclusion ? await text("[data-headline]", tab) : "";
  if ((headline === "别照做") !== !!flagged.length) problems.push("warning rendering");
  if (expected === false && flagged.length) problems.push("unexpected warning");
  if (!expected) return;
  const target = flagged.find(({ c }) => c.harm === expected && originals.every(pattern =>
    new RegExp(pattern, "iu").test(c.originalSpan ? s.originalClaim.slice(c.originalSpan.start, c.originalSpan.end) : c.text)));
  if (!target || headline !== "别照做") { problems.push("missing action warning"); return; }
  const index = target.i + 1;
  const carries = value => value.includes("别照做") && (s.claims.length === 1 ||
    [...value.matchAll(/第 ([\d、]+) 点/g)].some(m => m[1].split("、").includes(String(index))));
  if (!carries(await text("[data-headline] >> xpath=..", tab))) problems.push("warning point");
  if (!surfaces) return;
  if (!carries(await tab.getByLabel("完整回复", { exact: true }).inputValue())) problems.push("reply warning");
  await tab.locator("[data-share]").click();
  const link = await tab.locator("[data-share-url]").getAttribute("href", { timeout: 15_000 });
  if (!link) throw new Error("Missing share link");
  const viewer = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await viewer.goto(new URL(link, baseUrl).href);
    await viewer.locator("[data-headline]").waitFor();
    if (!carries(await text("[data-headline] >> xpath=..", viewer))) problems.push("shared warning");
  } finally { await viewer.close(); }
  const path = new URL(tab.url()).pathname;
  await tab.getByRole("button", { name: "查过的" }).click();
  const saved = tab.getByRole("dialog").locator(`a[href="${path}"]`);
  await saved.getByText("别照做", { exact: true }).waitFor({ timeout: 5000 }).catch(() => problems.push("history warning"));
  await tab.getByRole("button", { name: "关闭", exact: true }).click();
}

// 批量验收从页面提交。预期和独立证据条件只在读回结果后使用，不发送给核查服务。
async function exerciseInputs(items) {
  if (!Array.isArray(items) || !items.length) throw new Error("No browser cases");
  const size = Math.min(4, Math.max(1, Math.floor(Number(process.env.E2E_WORKERS) || 2)));
  const queue = items.map((item, i) => ({ ...item, ix: i + 1 }));
  const matches = (s, criteria = []) => criteria.every(pattern => new RegExp(pattern, "iu").test(s));
  async function worker() {
    const visitor = await browser.newContext({ viewport });
    const tab = await visitor.newPage();
    watchErrors(tab);
    try {
      while (queue.length) {
        const { ix, input = "", image, width, labels, answer, proof, sameQuote, sourceTitles, excludeSourceTitles, warning, warningOn = [], checkSurfaces, excludeEvidence, exclude, count, exact, local, question } = queue.shift();
        const file = `${out}/case-${ix}`;
        try {
          if (!labels?.length || (!input && !image)) throw new Error("Provide a real input and expected outcomes");
          await tab.setViewportSize({ width: width || viewport.width, height: 844 });
          await tab.goto(baseUrl);
          await tab.locator("textarea").fill(input);
          if (image) await tab.locator('input[type=file]').setInputFiles(resolve(image));
          const startTime = Date.now();
          await tab.locator("[data-start]").click();
          await tab.waitForURL(/\/check\//, { timeout: 15_000 });
          await tab.locator(terminal).waitFor({ timeout: 300_000 });
          const response = await tab.request.get(tab.url().replace("/check/", "/api/investigations/"));
          if (!response.ok()) throw new Error(`Could not read run (${response.status()})`);
          let saved = await response.json();
          if (saved.snapshot.reusedFrom) {
            await tab.locator("[data-again]").click();
            await tab.waitForURL(url => url.pathname.startsWith("/check/") && !url.pathname.endsWith(saved.runId));
            await tab.locator(terminal).waitFor({ timeout: 300_000 });
            const fresh = await tab.request.get(tab.url().replace("/check/", "/api/investigations/"));
            if (!fresh.ok()) throw new Error("Could not read fresh run");
            saved = await fresh.json();
          }
          const { runId, status, snapshot: s } = saved;
          const seconds = (Date.now() - startTime) / 1000;
          const label = s.conclusion?.label ?? s.interruptionReason ?? status;
          const body = await tab.locator("main").innerText();
          const heading = s.conclusion ? await text("[data-answer]", tab) : "";
          const cites = s.claims.flatMap(c => c.evidence.filter(e => ["support", "contradict"].includes(e.role)));
          const traceable = cites.every(e => e.quote && e.passage?.includes(e.quote) && e.quoteRange &&
            s.sources.some(src => src.id === e.sourceId && src.materialId && src.materialId === e.materialId && src.material !== "user-intake"));
          const grounded = s.claims.every(c => {
            if (c.calculation) return c.reason.includes(c.calculation.equation) && body.includes(c.calculation.equation);
            if ((NEEDS_QUOTE.includes(c.label) || c.label === "answered") && !coversFacts(c)) return false;
            const has = role => c.evidence.some(e => e.role === role && e.quote);
            if (c.label === "false") return has("contradict");
            if (["answered", "true", "mostly-true"].includes(c.label)) return has("support");
            if (c.label === "disputed") return has("support") && has("contradict");
            return !NEEDS_QUOTE.includes(c.label) || has("support") || has("contradict");
          });
          const problems = [];
          if (s.conclusion && !["unresolved", "disputed", "opinion", "uncheckable"].includes(label) &&
              !s.claims.some(c => c.reason && heading.includes(c.reason))) problems.push("unbound summary");
          if (!labels.includes(label)) problems.push("outcome");
          await checkWarning(tab, s, warning, warningOn, checkSurfaces, problems);
          if (excludeEvidence?.some(pattern => cites.some(e => new RegExp(pattern, "iu").test(e.quote)))) problems.push("out-of-scope citation");
          if (s.reusedFrom) problems.push("cached");
          if (count && s.claims.length !== count) problems.push("point count");
          if (question && (!matches(s.question || "", question) || !body.includes(s.question) || s.sources.length || s.claims.length || status !== "clarify")) problems.push("clarification");
          if (local && (s.sources.length || !s.claims.length || s.claims.some(c => !c.calculation))) problems.push("calculation");
          if (!matches(heading, answer) || (exact && heading !== exact) || exclude?.some(pattern => new RegExp(pattern, "iu").test(heading))) problems.push("answer");
          if (!traceable || !grounded || !matches(cites.map(e => e.quote).join("\n"), proof)
            || (sameQuote && !cites.some(e => matches(e.quote, sameQuote)))) problems.push("evidence");
          // 只查用来支持或反驳的来源。搜索到正确文章、最后引用另一篇时也要能发现。
          const titles = s.sources.filter(src => cites.some(e => e.sourceId === src.id)).map(src => src.title);
          if (sourceTitles?.some(pattern => !titles.some(title => matches(title, [pattern])))) problems.push("missing source title");
          if (excludeSourceTitles?.some(pattern => titles.some(title => matches(title, [pattern])))) problems.push("unexpected source title");
          if (await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth)) problems.push("overflow");
          if (s.conclusion ? heading !== s.conclusion.directAnswer : await tab.locator("[data-verdict]").count()) problems.push("rendering");
          writeFileSync(file + ".json", JSON.stringify({ input, runId, seconds, label, body, problems, snapshot: s }, null, 2));
          record("browser case " + ix, !problems.length, [label, heading || s.question, problems.join(", ")].filter(Boolean).join(" · "));
        } catch (error) {
          record("browser case " + ix, false, String(error).slice(0, 240));
        } finally {
          await tab.screenshot({ path: file + ".png", fullPage: true, animations: "disabled" });
        }
      }
    } finally { await visitor.close(); }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, size) }, worker));
}

// 答案和引文分别验。随机数值每轮重新生成，抽到的原题随验收结果保存，便于重现。
function variations() {
  const choose = array => array[Math.floor(Math.random() * array.length)];
  const n = 11 + Math.floor(Math.random() * 890);
  const [from, to, factor] = choose([["公里", "米", 1000], ["小时", "分钟", 60], ["米", "厘米", 100], ["克", "毫克", 1000]]);
  const [input, answer, sameQuote] = choose([
    ["人类第一次登上月球是哪一年？只说年份。", ["1969"], ["1969", "登月|登上月球|登陆月球|着陆|land(?:ing|ed| on)"]],
    ["加拿大的首都叫什么名字？", ["渥太华|Ottawa"], ["渥太华|Ottawa", "首都|capital"]],
    ["光年是时间还是距离单位？", ["距离|长度|distance"], ["距离|长度|distance|length"]],
  ]);
  return [
    { input: `${n}${from}等于${n * factor + 1}${to}，对吗？`, labels: ["false"], local: true, exact: `${n}${from} = ${n * factor}${to}。`, width: 320 },
    { input: choose(["听说明天全市公交免费？", "本市下周地铁免费是真的吗？", "这周六会下雨吗？"]), labels: ["clarify"], question: ["城市|地区|地方|哪里"], width: 390 },
    { input, labels: ["answered"], answer, sameQuote, width: 768 },
  ];
}

try {
  if (process.env.E2E_CASES) await exerciseInputs(JSON.parse(readFileSync(process.env.E2E_CASES, "utf8")));
  else {
    await run();
    if (requireSearch) await exerciseInputs(variations());
  }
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
