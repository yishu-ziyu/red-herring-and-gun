/** 核查页：正在查、查完了、没查成、别人分享来的，都是这一页。原话先出现，结论长在它旁边。 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { Check as Tick, ChevronDown, CircleAlert, CircleCheck, CircleHelp, CircleStop, CircleX, Copy, Link2, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { checkAgain, createShare, isOver, stopCheck, type Run, type Snapshot } from "@/lib/api";
import { dayOf, messageOf, openedPages, pointsOf, replyText, TONE_TEXT, verdictOf, WHY_STOPPED, type PointView } from "@/lib/present";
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
  const clarify = run?.status === "clarify";
  const now = clarify ? "待补充原话" : over ? verdict?.headline ?? interruption(snapshot, run).title
    : run.status === "cancelling" ? "正在停止" : stageName(snapshot);
  useEffect(() => {
    document.title = `${now} · 红鲱鱼与枪`;
    return () => { document.title = "红鲱鱼与枪"; };
  }, [now]);
  return (
    <main
      className={cx("report mx-auto grid w-full max-w-[752px] grid-cols-1 gap-8 px-4 pt-4 pb-20 lg:pt-8",
        compare && "lg:max-w-[1120px] lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-x-14")}
      data-phase={clarify ? "clarify" : over ? (verdict ? "complete" : "interrupted") : snapshot.phase}
    >
      <p role="status" className="sr-only">{now}</p>
      <div className={cx("flex min-w-0 flex-col gap-4", compare && "lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:self-start lg:overflow-y-auto lg:pr-3")}>
        <Message text={text} points={points} />
        {run && over && !clarify ? <EditMessage run={run} /> : null}
        {snapshot.sources.filter(source => source.material === "user-intake").map(source => (
          <details key={source.id} className="group/intake text-sm text-soft">
            <summary className="flex min-h-11 items-center gap-2">你贴的原文<ChevronDown className="size-4 transition-transform duration-180 group-open/intake:rotate-180" aria-hidden /></summary>
            <a href={source.url} target="_blank" rel="noreferrer" className="block py-2 text-ink underline underline-offset-4">{source.title}</a>
            {source.excerpt ? <p className="mb-2 whitespace-pre-line">{source.excerpt}</p> : null}
            <p>这篇文章是核查对象，判断依据另列在下方。</p>
          </details>
        ))}
        {snapshot.notice && !clarify ? <p className="text-sm text-half">{snapshot.notice}</p> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-8">
        {reconnecting && !over ? <p role="status" className="text-sm text-half">进度连接中断，正在重试。这里显示的是上次收到的进度。</p> : null}
        {clarify ? (
          <section data-clarify>
            <h1 className="text-lg font-semibold">{snapshot.question || "想核查的是哪句话？"}</h1>
            <p className="mt-2 mb-4 text-base">
              原话已保留，补上缺少的信息就能继续。
              {snapshot.quotaCharged ? "今天同一网络待补充或取消的免费退回已用完，这次计入 1 次额度。" : "这次不扣次数。"}
            </p>
            <EditMessage run={run} />
          </section>
        ) : verdict && over ? <Result snapshot={snapshot} points={points} run={run} /> : over ? <Stopped snapshot={snapshot} points={points} run={run} /> : <Progress key={run.runId} snapshot={snapshot} points={points} run={run} />}
      </div>
    </main>
  );
}

function EditMessage({ run }: { run: Run }) {
  const { busy } = useDraft();
  const clarify = run.status === "clarify";
  return <Button look={clarify ? "dark" : "quiet"} className={cx("self-start", !clarify && "-ms-3 px-3")} disabled={busy} onClick={() => {
    if (editRun(run)) navigate({ view: "home" });
  }}>{clarify ? "补充原话" : "编辑后再查"}</Button>;
}

function stageName(snapshot: Snapshot) {
  switch (snapshot.activity) {
    case "supplement": return "正在补查缺少的依据";
    case "recheck": return "正在比对补查结果";
    case "review": return "正在复核引文";
    default: return snapshot.phase === "judging" ? "正在逐点判断" : snapshot.claims.length ? "正在查找依据" : "正在梳理说法";
  }
}

/** 几点是一起查的，不是查完一点再查下一点，所以进度只有一条，不给每一点编一个。 */
function Progress({ snapshot, points, run }: { snapshot: Snapshot; points: PointView[]; run: Run }) {
  const [error, setError] = useState("");
  const read = openedPages(snapshot);
  const step = stageName(snapshot);
  const [requested, setRequested] = useState(false);
  const stopping = requested || run.status === "cancelling";
  const stop = async () => {
    setError("");
    setRequested(true);
    try {
      await stopCheck(run.runId);
    } catch {
      setError("没能停止核查，可以再次点击“停止”。");
      setRequested(false);
    }
  };
  return (
    <>
      <section data-progress data-activity={snapshot.activity ?? snapshot.phase}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 aria-current="step" className="flex min-w-0 items-center gap-2 text-base font-semibold">
            <LoaderCircle className="size-4 shrink-0 text-brand motion-safe:animate-spin" aria-hidden />
            {stopping ? "正在停止" : step}
          </h1>
          <div className="flex items-center gap-3">
            <span className="text-sm whitespace-nowrap text-soft tabular-nums">已用 <Seconds since={run.createdAt} /> 秒</span>
            <Button disabled={stopping} onClick={stop}>停止</Button>
          </div>
        </div>
        {!stopping ? <p className="mt-1 text-sm text-soft">{snapshot.activity === "review" ? "逐句检查原文能否证明答案。" : snapshot.activity === "supplement" ? "已保留找到的资料，正在换个角度查。" : ""}离开后会继续查，稍后可在“查过的”里查看。</p> : null}
        {error ? <div className="mt-3"><Problem>{error}</Problem></div> : null}
        {read.length ? (
          <Collapsible.Root className="mt-2">
            <Collapsible.Trigger data-progress-sources className="group flex min-h-11 items-center gap-2 text-sm text-soft hover:text-ink">
              已打开 {read.length} 个网页
              <ChevronDown className="size-4 shrink-0 transition-transform duration-180 group-data-[state=open]:rotate-180" aria-hidden />
            </Collapsible.Trigger>
            <Collapsible.Content><PageList pages={read} /></Collapsible.Content>
          </Collapsible.Root>
        ) : null}
      </section>
      <WorkSoFar points={points} />
    </>
  );
}

function WorkSoFar({ points, read }: { points: PointView[]; read?: ReturnType<typeof openedPages> }) {
  return (
    <>
      {points.length ? (
        <section>
          <h2 className="pb-3 text-base font-semibold">已整理出 {points.length} 个核查点</h2>
          <ul className="flex flex-col gap-5">{points.map((point) => <Point key={point.id} point={point} alone={false} />)}</ul>
        </section>
      ) : null}
      {read?.length ? <Opened title={`看看打开了哪 ${read.length} 个网页`} pages={read} /> : null}
    </>
  );
}

function Opened({ title, pages, used, defaultOpen, quiet, preview }: {
  title: string;
  pages: ReturnType<typeof openedPages>;
  used?: ReadonlySet<string>;
  defaultOpen?: boolean;
  quiet?: boolean;
  preview?: number;
}) {
  return (
    <details open={defaultOpen} className={cx("group/opened", quiet ? "mt-2" : "border-y border-line")}>
      <summary className={cx(
        "flex items-center gap-2",
        quiet ? "min-h-11 text-sm text-soft hover:text-ink" : "min-h-12 justify-between gap-3 text-base",
      )}>
        {title}
        <ChevronDown className={cx(quiet ? "size-4" : "size-5", "shrink-0 text-soft transition-transform duration-180 group-open/opened:rotate-180")} aria-hidden />
      </summary>
      <div className={quiet ? "mt-1 text-ink" : undefined}>
        <PageList pages={pages} used={used} preview={preview} />
      </div>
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
  const computed = points.length > 0 && points.every(p => p.calculation);
  const pending = label === "unresolved" || label === "disputed";
  const read = openedPages(snapshot);
  const used = new Set(points.flatMap((point) => point.quotes.filter((quote) => quote.role !== "background").map((quote) => quote.source.id)));
  const shown = new Set(points.flatMap((point) => point.quotes.map((quote) => quote.source.id)));
  const extra = read.filter((page) => !shown.has(page.id));
  const expandPages = pending && extra.length > 0;
  const pageKey = `${run?.runId ?? snapshot.checkedAt ?? snapshot.originalClaim}`;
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
          <h2 className="pb-3 text-lg font-semibold">{computed ? "计算过程" : used.size ? "核查依据" : read.length ? "查到的线索" : "判断理由"}</h2>
          <ul className="flex flex-col gap-6">{points.map((point) => <Point key={point.id} point={point} alone={alone} />)}</ul>
        </section>
      ) : null}
      {expandPages ? (
        <section data-opened-pages>
          <Opened
            key={`${pageKey}-open`}
            title={shown.size ? `还查过另外 ${extra.length} 个网页` : `查过的 ${extra.length} 个网页`}
            pages={extra}
            defaultOpen
            preview={5}
          />
        </section>
      ) : null}
      <footer className={cx("text-sm text-soft", !expandPages && "border-t border-line pt-4")}>
        <p>
          {day ? `${snapshot.reusedFrom ? "本次沿用" : ""}${day}的核查结果。` : ""}{computed ? "按输入的数值在本地计算，无需查找网页。" : "AI 的判断可能出错。"}{used.size ? "引文已经逐字核对，重要信息请打开来源确认。" : ""}
        </p>
        {snapshot.timeSensitive && read.length ? <p className="mt-2">规定和办理条件可能变化，请以发布机构的最新说明为准。</p> : null}
        {!expandPages && extra.length > 0 ? (
          <Opened key={`${pageKey}-quiet`} title={`另查阅了 ${extra.length} 个网页`} pages={extra} quiet />
        ) : null}
        {run ? <Again run={run} label={pending ? "重新查找依据" : "重新查一次"} /> : null}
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
      <div className="report-actions flex flex-wrap gap-2.5" aria-live="polite">
        <Button look="plain" onClick={() => copy("reply", reply)} data-copy-reply>
          {done === "reply" ? <Tick className="size-4 text-yes" aria-hidden /> : <Copy className="size-4" aria-hidden />}
          <span className="label-stable" data-reserve="复制回复">{done === "reply" ? "已复制" : "复制回复"}</span>
        </Button>
        {run ? (
          <Button look="plain" onClick={share} disabled={busy} data-share>
            {done === "link" ? <Tick className="size-4 text-yes" aria-hidden /> : <Link2 className="size-4" aria-hidden />}
            <span className="label-stable" data-reserve="分享结果">{done === "link" ? "已复制" : busy ? "生成中…" : "分享结果"}</span>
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
        <p className="mt-2 text-base">
          {why.detail}
          {snapshot.quotaCharged ? "今天同一网络待补充或取消的免费退回已用完，这次计入 1 次额度。" : ""}
        </p>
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
