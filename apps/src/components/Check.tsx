/** 核查页：正在查、查完了、没查成、别人分享来的，都是这一页。原话先出现，结论长在它旁边。 */
import { useEffect, useState, type ReactNode } from "react";
import { Check as Tick, ChevronDown, Copy, Link2, LoaderCircle, RotateCcw } from "lucide-react";
import { createShare, isOver, startCheck, stopCheck, type Run, type Snapshot } from "@/lib/api";
import { dayOf, messageOf, openedPages, pointsOf, replyText, siteOf, TONE_TEXT, verdictOf, WHY_STOPPED, type PointView } from "@/lib/present";
import { navigate } from "@/lib/route";
import { Message } from "./Message";
import { PageList } from "./Pages";
import { Point } from "./Points";
import { Button, cx, Problem } from "./ui";

/** 电脑上左边一直是原话，右边是结论和依据，点原话里标的号就跳到那一点；手机上从上到下排。 */
export function CheckPage({ snapshot, run }: { snapshot: Snapshot; run?: Run }) {
  const points = pointsOf(snapshot);
  const verdict = verdictOf(snapshot);
  const over = !run || isOver(run.status);
  const text = messageOf(snapshot.originalClaim);
  const now = !over ? STEPS[stepOf(snapshot)] : verdict ? verdict.headline : WHY_STOPPED[snapshot.interruptionReason ?? "restarted"].title;
  useEffect(() => {
    document.title = `${now} · 红鲱鱼与枪`;
    return () => { document.title = "红鲱鱼与枪"; };
  }, [now]);
  return (
    <main
      className="mx-auto grid w-full max-w-[720px] gap-8 px-4 pt-4 pb-20 lg:max-w-[1120px] lg:grid-cols-[22rem_minmax(0,1fr)] lg:gap-x-14 lg:pt-8"
      data-phase={over ? (verdict ? "complete" : "interrupted") : snapshot.phase}
    >
      <p role="status" className="sr-only">{now}</p>
      <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:self-start lg:overflow-y-auto">
        <Message text={text} points={points} />
        {snapshot.notice ? <p className="text-sm text-half">{snapshot.notice}</p> : null}
      </div>
      <div className="flex max-w-[680px] min-w-0 flex-col gap-8">
        {verdict && over ? <Result snapshot={snapshot} points={points} run={run} /> : over ? <Stopped snapshot={snapshot} text={text} /> : <Progress snapshot={snapshot} points={points} run={run} />}
      </div>
    </main>
  );
}

const STEPS = ["读懂这段话，看要查哪几点", "打开网页找依据", "对着网页原文逐点判断"] as const;
const stepOf = (snapshot: Snapshot): 0 | 1 | 2 => (snapshot.phase === "judging" ? 2 : snapshot.claims.length ? 1 : 0);

/** 几点是一起查的，不是查完一点再查下一点，所以进度只有一条，不给每一点编一个。 */
function Progress({ snapshot, points, run }: { snapshot: Snapshot; points: PointView[]; run: Run }) {
  const [error, setError] = useState("");
  const read = openedPages(snapshot);
  const seconds = useSeconds(run.createdAt);
  const step = stepOf(snapshot);
  const sites = [...new Set(read.map(siteOf))];
  const found = [points.length ? `要查 ${points.length} 点` : "", read.length ? `读到 ${read.length} 个：${sites.slice(-3).join("、")}${sites.length > 3 ? "等" : ""}` : "", ""];
  return (
    <>
      <section>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-[1_1_14rem]">
            <h1 className="font-serif text-lg font-semibold">{run.status === "cancelling" ? "正在停" : `正在查，第 ${step + 1} 步，共 3 步`}</h1>
            <p className="text-sm text-soft tabular-nums">已经查了 {seconds} 秒。离开这一页也会接着查，结果在“查过的”里。</p>
          </div>
          <Button disabled={run.status === "cancelling"} onClick={() => stopCheck(run.runId).catch((e: Error) => setError(e.message))}>停止</Button>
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
      {points.length ? (
        <section>
          <h2 className="pb-3 text-base font-semibold">要查的 {points.length} 点</h2>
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

function useSeconds(since: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return Math.max(0, Math.round((now - since) / 1000));
}

function Result({ snapshot, points, run }: { snapshot: Snapshot; points: PointView[]; run?: Run }) {
  const { label, headline, danger, whole, tone, answer, twist, advice } = verdictOf(snapshot)!;
  const alone = points.length === 1;
  const read = openedPages(snapshot);
  const used = new Set(points.flatMap((point) => point.quotes.filter((quote) => quote.role !== "background").map((quote) => quote.source.id)));
  const day = dayOf(snapshot.reusedFrom?.checkedAt ?? snapshot.checkedAt ?? run?.createdAt);
  return (
    <>
      <section className="animate-arrive" data-verdict>
        <h1 data-headline data-label={label} className={cx("font-serif text-2xl font-bold", TONE_TEXT[tone])}>{headline}</h1>
        {danger ? <p className="mt-2 text-lg font-semibold">{danger}</p> : null}
        <p data-answer className={cx("text-lg", danger ? "mt-1" : "mt-3 font-medium")}>{answer}</p>
        {twist || advice || whole ? (
          <dl className="mt-5 grid gap-x-5 gap-y-3 text-base sm:grid-cols-[auto_1fr]">
            {advice ? <Row name="现在怎么做" strong>{advice}</Row> : null}
            {twist ? <Row name="哪里误导人">{twist}</Row> : null}
            {whole ? <Row name="整段来看">{whole}</Row> : null}
          </dl>
        ) : null}
        <Actions snapshot={snapshot} run={run} />
      </section>
      <section>
        <h2 className="pb-3 font-serif text-lg font-semibold">{used.size ? "凭什么这么说" : "为什么这么说"}</h2>
        <ul className="flex flex-col gap-6">{points.map((point) => <Point key={point.id} point={point} alone={alone} />)}</ul>
      </section>
      <footer className="text-sm text-soft">
        {read.length ? <div className="text-ink"><Opened title={`一共打开了 ${read.length} 个网页，用上 ${used.size} 个`} pages={read} used={used} /></div> : null}
        <p className="pt-4">
          {day ? `${day}${snapshot.reusedFrom ? "查过这段话，这是那次的结果。" : "查的。"}` : ""}判断由 AI 对着网页写出，可能出错；原句由程序逐字核对过。要紧的事，点开原文自己看一眼。
        </p>
        {snapshot.reusedFrom && run ? <Again text={messageOf(snapshot.originalClaim)} label="重新查一次" /> : null}
      </footer>
    </>
  );
}

function Row({ name, strong, children }: { name: string; strong?: boolean; children: ReactNode }) {
  return (
    <>
      <dt className="text-soft">{name}</dt>
      <dd className={cx("-mt-3 sm:mt-0", strong && "font-semibold")}>{children}</dd>
    </>
  );
}

function Actions({ snapshot, run }: { snapshot: Snapshot; run?: Run }) {
  const [done, setDone] = useState<"" | "reply" | "link">("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const copy = async (what: "reply" | "link", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(what);
      window.setTimeout(() => setDone(""), 2500);
    } catch {
      setError(what === "link" ? `这个浏览器不让复制，手动选中链接：${text}` : "这个浏览器不让复制，手动选中上面的文字吧");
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
      <div className="flex flex-col gap-3 sm:flex-row">
        <Button look="dark" onClick={() => copy("reply", replyText(snapshot, url))} data-copy-reply>
          {done === "reply" ? <Tick className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
          {done === "reply" ? "复制好了，去粘贴吧" : "复制一段话，回给转发的人"}
        </Button>
        {run ? (
          <Button onClick={share} disabled={busy} data-share>
            {done === "link" ? <Tick className="size-4" aria-hidden /> : <Link2 className="size-4" aria-hidden />}
            {done === "link" ? "链接复制好了" : "分享这个结果"}
          </Button>
        ) : null}
      </div>
      {url ? <p className="text-sm text-soft">谁有这条链接都能看，30 天后失效：<a data-share-url href={url} className="underline underline-offset-4">{url}</a></p> : null}
      {error ? <Problem>{error}</Problem> : null}
    </div>
  );
}

function Stopped({ snapshot, text }: { snapshot: Snapshot; text: string }) {
  const why = WHY_STOPPED[snapshot.interruptionReason ?? "restarted"];
  const read = openedPages(snapshot);
  return (
    <>
      <section data-stopped>
        <h1 className="font-serif text-2xl font-bold text-open">{why.title}</h1>
        <p className="mt-3 text-lg">{why.detail}</p>
        <Again text={text} label="再查一次" look="dark" />
      </section>
      {read.length ? <Opened title={`停下之前打开过 ${read.length} 个网页`} pages={read} /> : null}
    </>
  );
}

function Again({ text, label, look }: { text: string; label: string; look?: "dark" }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      navigate({ view: "check", id: (await startCheck(text, [], true)).runId });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="mt-5 flex flex-col items-start gap-3">
      <Button look={look} onClick={go} disabled={busy} data-again><RotateCcw className="size-4" aria-hidden />{label}</Button>
      {error ? <Problem>{error}</Problem> : null}
    </div>
  );
}
