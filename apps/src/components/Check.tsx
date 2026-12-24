/** 核查页：正在查、查完了、没查成、别人分享来的，都是这一页。原话一直在最上面，结论长在它下面。 */
import { useEffect, useState, type ReactNode } from "react";
import { Check as Tick, Copy, Link2, RotateCcw } from "lucide-react";
import { createShare, isOver, startCheck, stopCheck, type Run, type Snapshot } from "@/lib/api";
import { dayOf, messageOf, pointsOf, replyText, TONE_TEXT, verdictOf, WHY_STOPPED, type PointView } from "@/lib/present";
import { navigate } from "@/lib/route";
import { Message } from "./Message";
import { PageList } from "./Pages";
import { Point } from "./Points";
import { Button, cx, Problem } from "./ui";

/** own：自己发起的；其他人分享的、样例，只能看和复制。 */
export function CheckPage({ snapshot, run }: { snapshot: Snapshot; run?: Run }) {
  const points = pointsOf(snapshot);
  const verdict = verdictOf(snapshot);
  const over = !run || isOver(run.status);
  const text = messageOf(snapshot.originalClaim);
  return (
    <main className="mx-auto flex w-full max-w-[720px] flex-col gap-8 px-4 pt-6 pb-20 sm:pt-10" data-phase={over ? (verdict ? "complete" : "interrupted") : snapshot.phase}>
      <Message text={text} points={points} />
      {snapshot.notice ? <p className="-mt-4 text-sm text-half">{snapshot.notice}</p> : null}
      {verdict && over ? <Result snapshot={snapshot} points={points} run={run} /> : over ? <Stopped snapshot={snapshot} text={text} /> : <Progress snapshot={snapshot} points={points} run={run} />}
    </main>
  );
}

function Progress({ snapshot, points, run }: { snapshot: Snapshot; points: PointView[]; run: Run }) {
  const [error, setError] = useState("");
  const read = snapshot.sources.filter((source) => source.material !== "user-intake");
  const seconds = useSeconds(run.createdAt);
  const now =
    run.status === "cancelling" ? "正在停"
    : snapshot.phase === "judging" ? `读完 ${read.length} 个网页，正在对着原文判断`
    : read.length ? `读到 ${read.length} 个网页，还在找`
    : points.length ? "正在找能拍板的原文"
    : "正在读这段话，看要查哪几点";
  return (
    <section aria-live="polite" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-lg font-semibold">{now}</h1>
          <p className="text-sm text-soft tabular-nums">已经查了 {seconds} 秒。离开这一页也会接着查，结果在“查过的”里。</p>
        </div>
        <Button look="quiet" className="border border-line" disabled={run.status === "cancelling"} onClick={() => stopCheck(run.runId).catch((e: Error) => setError(e.message))}>停止</Button>
      </div>
      {error ? <Problem>{error}</Problem> : null}
      {points.length ? <ul className="flex flex-col gap-5">{points.map((point) => <Point key={point.id} point={point} alone={false} />)}</ul> : null}
      {read.length ? (
        <div className="mt-2">
          <h2 className="text-sm text-soft">打开的网页</h2>
          <PageList pages={read} />
        </div>
      ) : null}
    </section>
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
  const { label, headline, under, tone, answer, twist, advice } = verdictOf(snapshot)!;
  const alone = points.length === 1;
  const read = snapshot.sources.filter((source) => source.material !== "user-intake");
  const used = new Set(points.flatMap((point) => point.quotes.filter((quote) => quote.role !== "background").map((quote) => quote.source.id)));
  const day = dayOf(snapshot.reusedFrom?.checkedAt ?? snapshot.checkedAt ?? run?.createdAt);
  return (
    <>
      <section className="animate-arrive" data-verdict>
        <h1 data-headline data-label={label} className={cx("font-serif text-2xl font-bold", TONE_TEXT[tone])}>{headline}</h1>
        {under ? <p className={cx("mt-1 text-base font-semibold", TONE_TEXT[tone])}>{under}</p> : null}
        <p data-answer className="mt-3 text-lg font-medium">{answer}</p>
        {twist || advice ? (
          <dl className="mt-5 grid gap-x-4 gap-y-2 text-base sm:grid-cols-[auto_1fr]">
            {twist ? <Row name="带偏在哪">{twist}</Row> : null}
            {advice ? <Row name="现在可以">{advice}</Row> : null}
          </dl>
        ) : null}
        <Actions snapshot={snapshot} run={run} />
      </section>
      <section>
        <h2 className="pb-3 font-serif text-lg font-semibold">{used.size ? "凭什么这么说" : "为什么这么说"}</h2>
        <ul className="flex flex-col gap-6">{points.map((point) => <Point key={point.id} point={point} alone={alone} />)}</ul>
      </section>
      <footer className="border-t border-line text-sm text-soft">
        {read.length ? (
          <details className="group border-b border-line">
            <summary className="flex min-h-12 items-center justify-between text-base text-ink">
              一共打开了 {read.length} 个网页，用上 {used.size} 个
              <span className="text-sm text-soft group-open:hidden">展开</span>
              <span className="hidden text-sm text-soft group-open:inline">收起</span>
            </summary>
            <PageList pages={read} used={used} />
          </details>
        ) : null}
        <p className="pt-4">
          {day ? `${day}${snapshot.reusedFrom ? "查过这段话，这是那次的结果。" : "查的。"}` : ""}判断由 AI 对着网页写出，可能出错；原句由程序逐字核对过。要紧的事，点开原文自己看一眼。
        </p>
        {snapshot.reusedFrom && run ? <Again text={messageOf(snapshot.originalClaim)} label="重新查一次" /> : null}
      </footer>
    </>
  );
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-soft">{name}</dt>
      <dd className="-mt-2 sm:mt-0">{children}</dd>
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
        <Button look="primary" onClick={() => copy("reply", replyText(snapshot, url))} data-copy-reply>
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
  const read = snapshot.sources.filter((source) => source.material !== "user-intake");
  return (
    <section data-stopped>
      <h1 className="font-serif text-lg font-semibold">{why.title}</h1>
      <p className="mt-1 text-base">{why.detail}</p>
      <Again text={text} label="再查一次" />
      {read.length ? (
        <div className="mt-8">
          <h2 className="text-sm text-soft">停下之前打开过的网页</h2>
          <PageList pages={read} />
        </div>
      ) : null}
    </section>
  );
}

function Again({ text, label }: { text: string; label: string }) {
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
    <div className="mt-4 flex flex-col items-start gap-3">
      <Button onClick={go} disabled={busy} data-again><RotateCcw className="size-4" aria-hidden />{label}</Button>
      {error ? <Problem>{error}</Problem> : null}
    </div>
  );
}
