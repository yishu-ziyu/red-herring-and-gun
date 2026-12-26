import { useEffect, useState } from "react";
import { History as Clock } from "lucide-react";
import { CheckPage } from "@/components/Check";
import { History } from "@/components/History";
import { Home } from "@/components/Home";
import { Button, Problem } from "@/components/ui";
import { follow, isOver, loadRun, loadSamples, loadShare, type Run, type Snapshot } from "@/lib/api";
import { navigate, useRoute, type Route } from "@/lib/route";

type Loaded = { snapshot: Snapshot; run?: Run; reconnecting?: boolean } | { error: string } | null;

/** 打开一页要的数据；自己发起、还没查完的，接着跟。 */
function useCheck(route: Route): Loaded {
  const [loaded, setLoaded] = useState<Loaded>(null);
  const key = route.view === "home" ? "" : `${route.view}/${route.id}`;
  useEffect(() => {
    setLoaded(null);
    if (route.view === "home") return;
    let alive = true;
    let stop = () => {};
    let timer: number | undefined;
    let delay = 2000;
    const controller = new AbortController();
    const show = (next: Loaded) => { if (alive) setLoaded(next); };
    const open = async () => {
      if (route.view === "share") return show({ snapshot: await loadShare(route.id) });
      if (route.view === "sample") {
        const sample = (await loadSamples()).find((item) => item.id === route.id);
        return show(sample ? { snapshot: sample.snapshot } : { error: "没有这个例子" });
      }
      const retry = () => {
        if (!alive) return;
        setLoaded((last) => last && "run" in last ? { ...last, reconnecting: true } : last);
        timer = window.setTimeout(() => void open().catch(retry), delay);
        delay = Math.min(delay * 2, 15000);
      };
      let run = await loadRun(route.id, controller.signal);
      show({ run, snapshot: run.snapshot });
      if (!alive || isOver(run.status)) return;
      stop = follow(run, (change) => {
        run = { ...run, ...change };
        show({ run, snapshot: run.snapshot });
      }, retry, () => { delay = 2000; });
    };
    open().catch((error: Error) => show({ error: error.message }));
    return () => { alive = false; window.clearTimeout(timer); controller.abort(); stop(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return loaded;
}

export default function App() {
  const route = useRoute();
  const [history, setHistory] = useState(false);
  useEffect(() => { if (route.view === "share") setHistory(false); }, [route.view]);
  return (
    <>
      <header className="mx-auto flex min-h-16 w-[calc(100%-2rem)] max-w-[1088px] flex-wrap items-center justify-between gap-x-1 border-b border-line sm:min-h-19">
        <a href="/" onClick={(event) => { event.preventDefault(); navigate({ view: "home" }); }} className="flex min-h-11 shrink-0 items-center gap-2 text-base font-bold tracking-[.045em] whitespace-nowrap sm:text-[18px]">
          <img src="/mark.png" alt="" width={34} height={34} />红鲱鱼与枪<span className="ml-2 hidden border-l border-line pl-4 text-sm font-normal tracking-[.12em] text-soft sm:inline">事实核查</span>
        </a>
        <div className="ml-auto flex flex-wrap items-center gap-1 [&_button]:px-2 sm:[&_button]:px-3">
          {route.view === "home" ? null : <Button look="quiet" onClick={() => navigate({ view: "home" })}>新核查</Button>}
          {route.view === "share" ? null : <Button look="quiet" onClick={() => setHistory(true)}><Clock className="size-4" aria-hidden />查过的</Button>}
        </div>
      </header>
      {route.view === "home" ? <Home /> : null}
      {route.view !== "home" ? <RecordPage key={route.view + "/" + route.id} route={route} /> : null}
      {route.view !== "share" ? <History open={history} onClose={() => setHistory(false)} /> : null}
    </>
  );
}

function RecordPage({ route }: { route: Route }) {
  const loaded = useCheck(route);
  return (
    <>
      {!loaded ? <p role="status" className="mx-auto max-w-[752px] px-4 py-12 text-sm text-soft">正在读取核查记录…</p> : null}
      {loaded && "error" in loaded ? (
        <main className="mx-auto flex max-w-[720px] flex-col items-start gap-4 px-4 pt-10">
          <Problem>{loaded.error}</Problem>
          <Button look="primary" onClick={() => navigate({ view: "home" })}>去查一段话</Button>
        </main>
      ) : null}
      {loaded && "snapshot" in loaded ? <CheckPage key={"run" in loaded ? loaded.run?.runId : route.view} {...loaded} /> : null}
    </>
  );
}
