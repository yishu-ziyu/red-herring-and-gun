/** 核查页：正在查、查完了、没查成、别人分享来的，都是这一页。原话先出现，结论长在它旁边。 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check as Tick, ChevronDown, CircleAlert, CircleCheck, CircleHelp, CircleStop, CircleX, Copy, Link2, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { checkAgain, createShare, isOver, stopCheck, type Run, type Snapshot } from "@/lib/api";
import { dayOf, messageOf, openedPages, pointsOf, replyText, siteOf, TONE_TEXT, verdictOf, WHY_STOPPED, type PointView } from "@/lib/present";
import { editRun, rememberAgain, useDraft } from "@/lib/draft";
import { navigate } from "@/lib/route";
import { LONG_MESSAGE, Message } from "./Message";
import "./report.css";
import { PageList } from "./Pages";
import { Point } from "./Points";
import { Button, cx, Problem } from "./ui";

const STATUS_ICON = { yes: CircleCheck, half: CircleAlert, no: CircleX, open: CircleHelp };

function interruption(snapshot: Snapshot, run?: Run) {
  if (snapshot.interruptionReason) return WHY_STOPPED[snapshot.interruptionReason];
  if (run?.status === "cancelled") return WHY_STOPPED.cancelled;
  return { title: "没查完", detail: "这次核查中断了，还没有结论。" };
}
export function CheckPage({ snapshot, run, reconnecting }: { snapshot: Snapshot; run?: Run; reconnecting?: boolean }) {
  const points = pointsOf(snapshot);
  const verdict = verdictOf(snapshot);
  const over = !run || isOver(run.status);
  const text = messageOf(snapshot.originalClaim);
  const compare = text.length > LONG_MESSAGE || (points.length > 1 && text.length >= 64);
  const now = over ? verdict?.headline ?? interruption(snapshot, run).title
    : run.status === "cancelling" ? "正在停止" : STEPS[stepOf(snapshot)];
  useEffect(() => {
    document.title = `${now} · 红鲱鱼与枪`;
    return () => { document.title = "红鲱鱼与枪"; };
  }, [now]);
  return (
    <main
      className={cx("report mx-auto grid w-full max-w-[752px] grid-cols-1 gap-8 px-4 pt-4 pb-20 lg:pt-8",
        compare && "lg:max-w-[1120px] lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-x-14")}
      data-phase={over ? (verdict ? "complete" : "interrupted") : snapshot.phase}
    >
      <p role="status" className="sr-only">{now}</p>
      <div className={cx("flex min-w-0 flex-col gap-4", compare && "lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:self-start lg:overflow-y-auto lg:pr-3")}>
        <Message text={text} points={points} />
        {run && over ? <EditMessage run={run} /> : null}
        {snapshot.notice ? <p className="text-sm text-half">{snapshot.notice}</p> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-8">
        {reconnecting && !over ? <p role="status" className="text-sm text-half">进度连接中断，正在重试。这里显示的是上次收到的进度。</p> : null}
        {verdict && over ? <Result snapshot={snapshot} points={points} run={run} /> : over ? <Stopped snapshot={snapshot} points={points} run={run} /> : <Progress snapshot={snapshot} points={points} run={run} />}
      </div>
    </main>
  );
}

function EditMessage({ run }: { run: Run }) {
  const { busy } = useDraft();
  return <Button look="quiet" className="self-start" disabled={busy} onClick={() => {
    if (editRun(run)) navigate({ view: "home" });
  }}>编辑后再查</Button>;
}

const STEPS = ["读懂这段话，看要查哪几点", "打开网页找依据", "对着网页原文逐点判断"] as const;
const stepOf = (snapshot: Snapshot): 0 | 1 | 2 => (snapshot.phase === "judging" ? 2 : snapshot.claims.length ? 1 : 0);

/** 几点是一起查的，不是查完一点再查下一点，所以进度只有一条，不给每一点编一个。 */
function Progress({ snapshot, points, run }: { snapshot: Snapshot; points: PointView[]; run: Run }) {
  const [error, setError] = useState("");
  const read = openedPages(snapshot);
  const step = stepOf(snapshot);
  const sites = [...new Set(read.map(siteOf))];
  const found = [points.length ? `要查 ${points.length} 点` : "", read.length ? `已打开 ${read.length} 个网页，来自${sites.slice(-3).join("、")}${sites.length > 3 ? "等" : ""}` : ""];
  const [requested, setRequested] = useState(false);
  const stopping = requested || run.status === "cancelling";
  const stop = async () => {
    setError("");
    setRequested(true);
    try {
      await stopCheck(run.runId);
    } catch (e) {
      setError((e as Error).message);
      setRequested(false);
    }
  };
  return (
    <>
      <section>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-[1_1_14rem]">
            <h1 className="text-lg font-semibold">{stopping ? "正在停止" : `正在查，第 ${step + 1} 步，共 3 步`}</h1>
            <p className="mt-1 text-sm text-soft tabular-nums">已用 <Seconds since={run.createdAt} /> 秒。{stopping ? "" : "离开这一页也会接着查，结果在“查过的”里。"}</p>
          </div>
          <Button disabled={stopping} onClick={stop}>停止</Button>
        </div>
        <ol className="mt-5 flex flex-col gap-4">
          {STEPS.map((name, i) => (
            <li key={name} aria-current={i === step ? "step" : undefined} className="flex gap-3 text-base">
              <span className="grid h-[1.7em] w-6 shrink-0 place-items-center" aria-hidden>
                {i < step ? <Tick className="size-5 text-yes" /> : i === step ? <LoaderCircle className="size-5 animate-spin text-brand" /> : <span className="size-2 rounded-full bg-edge" />}
              </span>
              <span className="min-w-0">
                <span className={i === step ? "font-semibold" : i > step ? "text-soft" : ""}>{name}</span>
                {i <= step && found[i] ? <span className="block text-sm text-soft">{found[i]}</span> : null}
              </span>
            </li>
          ))}
        </ol>
        {error ? <div className="mt-4"><Problem>{error}</Problem></div> : null}
      </section>
      <WorkSoFar points={points} read={read} />
    </>
  );
}

function WorkSoFar({ points, read }: { points: PointView[]; read: ReturnType<typeof openedPages> }) {
  return (
    <>
      {points.length ? (
        <section>
          <h2 className="pb-3 text-base font-semibold">已整理出 {points.length} 个核查点</h2>
          <ul className="flex flex-col gap-5">{points.map((point) => <Point key={point.id} point={point} alone={false} />)}</ul>
        </section>
      ) : null}
      {read.length ? <Opened title={`看看打开了哪 ${read.length} 个网页`} pages={read} /> : null}
    </>
  );
}

function Opened({ title, pages, used }: { title: string; pages: ReturnType<typeof openedPages>; used?: ReadonlySet<string> }) {
  return (
    <details className="group border-y border-line">
      <summary className="flex min-h-12 items-center justify-between gap-3 text-base">
        {title}
        <ChevronDown className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <PageList pages={pages} used={used} />
    </details>
  );
}

function Seconds({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return Math.max(0, Math.round((now - since) / 1000));
}

function Result({ snapshot, points, run }: { snapshot: Snapshot; points: PointView[]; run?: Run }) {
  const { label, headline, danger, whole, tone, answer, twist, advice } = verdictOf(snapshot)!;
  const Icon = danger ? TriangleAlert : STATUS_ICON[tone];
  const alone = points.length === 1;
  const read = openedPages(snapshot);
  const used = new Set(points.flatMap((point) => point.quotes.filter((quote) => quote.role !== "background").map((quote) => quote.source.id)));
  const day = dayOf(snapshot.reusedFrom?.checkedAt ?? snapshot.checkedAt ?? run?.createdAt);
  return (
    <>
      <section className="animate-arrive" data-verdict>
        <div className={cx("flex flex-wrap items-center gap-x-3 gap-y-1 font-semibold", danger ? "text-lg text-no" : cx("text-sm", TONE_TEXT[tone]))}>
          <span data-headline data-label={label} className="inline-flex items-center gap-1.5">
            <Icon className={danger ? "size-6" : "size-4"} aria-hidden />{headline}
          </span>
          {danger ? <span>{danger}</span> : null}
        </div>
        <h1 data-answer className="report-answer mt-3 font-sans font-bold text-ink">{answer || snapshot.conclusion?.directAnswer || headline}</h1>
        {twist || advice || whole ? (
          <dl className="mt-6 grid gap-x-6 gap-y-4 text-base sm:grid-cols-[auto_minmax(0,1fr)]">
            {advice ? <Row name="现在怎么做" strong>{advice}</Row> : null}
            {twist ? <Row name="哪里误导人">{twist}</Row> : null}
            {whole ? <Row name="整段来看">{whole}</Row> : null}
          </dl>
        ) : null}
        <Actions snapshot={snapshot} run={run} />
      </section>
      {points.length ? (
        <section>
          <h2 className="pb-3 text-lg font-semibold">{used.size ? "核查依据" : "判断理由"}</h2>
          <ul className="flex flex-col gap-6">{points.map((point) => <Point key={point.id} point={point} alone={alone} />)}</ul>
        </section>
      ) : null}
      <footer className="text-sm text-soft">
        {read.length ? <div className="text-ink"><Opened title={`一共打开了 ${read.length} 个网页，用上 ${used.size} 个`} pages={read} used={used} /></div> : null}
        <p className="pt-4">
          {day ? `${snapshot.reusedFrom ? "本次沿用" : ""}${day}的核查结果。` : ""}AI 的判断可能出错。{used.size ? "引文已经逐字核对，重要信息请打开来源确认。" : ""}
        </p>
        {run ? <Again run={run} label="重新查一次" /> : null}
      </footer>
    </>
  );
}

function Row({ name, strong, children }: { name: string; strong?: boolean; children: ReactNode }) {
  return (
    <>
      <dt className={cx("pt-0.5 text-sm", strong ? "font-semibold text-ink" : "text-soft")}>{name}</dt>
      <dd className={cx("-mt-3 sm:mt-0", strong && "font-semibold")}>{children}</dd>
    </>
  );
}

function Actions({ snapshot, run }: { snapshot: Snapshot; run?: Run }) {
  const [done, setDone] = useState<"" | "reply" | "link">("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const preview = useRef<HTMLDetailsElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const reply = replyText(snapshot, url);
  const copy = async (what: "reply" | "link", text: string) => {
    setError("");
    try {
      await navigator.clipboard.writeText(text);
      setDone(what);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setDone(""), 2500);
    } catch {
      setDone("");
      if (what === "reply" && preview.current) {
        preview.current.open = true;
        field.current?.focus();
        field.current?.select();
      }
      setError(what === "link" ? `这个浏览器不让复制，手动选中链接：${text}` : "无法自动复制，请在回复框里手动复制全文。");
    }
  };
  const share = async () => {
    setError("");
    setBusy(true);
    try {
      const link = url || (await createShare(run!.runId));
      setUrl(link);
      await copy("link", link);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-6 flex flex-col gap-3">
      <div className="report-actions flex flex-wrap gap-2" aria-live="polite">
        <Button look="plain" onClick={() => copy("reply", reply)} data-copy-reply>
          {done === "reply" ? <Tick className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
          {done === "reply" ? "已复制回复" : "复制回复"}
        </Button>
        {run ? (
          <Button onClick={share} disabled={busy} data-share>
            {done === "link" ? <Tick className="size-4" aria-hidden /> : <Link2 className="size-4" aria-hidden />}
            {done === "link" ? "已复制链接" : busy ? "生成链接中" : "分享结果"}
          </Button>
        ) : null}
      </div>
      <details ref={preview} className="text-sm">
        <summary className="min-h-11 cursor-pointer py-2.5 text-soft hover:text-ink">预览完整回复</summary>
        <textarea ref={field} readOnly aria-label="完整回复" rows={7} value={reply}
          className="block w-full resize-y rounded-[10px] border border-line bg-card p-3 text-base" />
        <Button look="quiet" onClick={() => { field.current?.focus(); field.current?.select(); }}>全选回复</Button>
      </details>
      {url ? <p className="text-sm text-soft">谁有这条链接都能看，30 天后失效：<a data-share-url href={url} className="underline underline-offset-4">{url}</a></p> : null}
      {error ? <Problem>{error}</Problem> : null}
    </div>
  );
}

function Stopped({ snapshot, points, run }: { snapshot: Snapshot; points: PointView[]; run?: Run }) {
  const why = interruption(snapshot, run);
  const Icon = why === WHY_STOPPED.cancelled ? CircleStop : CircleAlert;
  const read = openedPages(snapshot);
  return (
    <>
      <section data-stopped>
        <h1 className="flex items-center gap-2 text-lg font-semibold"><Icon className="size-5 text-brand" aria-hidden />{why.title}</h1>
        <p className="mt-2 text-base">{why.detail}</p>
        {run ? <Again run={run} label="再查一次" look="dark" /> : null}
      </section>
      <WorkSoFar points={points} read={read} />
    </>
  );
}

function Again({ run, label, look }: { run: Run; label: string; look?: "dark" }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (button: HTMLButtonElement) => {
    setBusy(true);
    try {
      const { runId } = await checkAgain(run.runId);
      rememberAgain(run.runId, runId);
      if (button.isConnected) navigate({ view: "check", id: runId });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="mt-5 flex flex-col items-start gap-3">
      <Button look={look} onClick={(event) => void go(event.currentTarget)} disabled={busy} data-again><RotateCcw className="size-4" aria-hidden />{label}</Button>
      {error ? <Problem>{error}</Problem> : null}
    </div>
  );
}
