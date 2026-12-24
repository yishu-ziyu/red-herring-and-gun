import { useEffect, useState } from "react";
import { History as Clock } from "lucide-react";
import { CheckPage } from "@/components/Check";
import { History } from "@/components/History";
import { Home } from "@/components/Home";
import { Button, Problem } from "@/components/ui";
import { follow, isOver, loadRun, loadSamples, loadShare, type Run, type Snapshot } from "@/lib/api";
import { navigate, useRoute, type Route } from "@/lib/route";

type Loaded = { snapshot: Snapshot; run?: Run } | { error: string } | null;

/** 打开一页要的数据；自己发起、还没查完的，接着跟。 */
function useCheck(route: Route): Loaded {
  const [loaded, setLoaded] = useState<Loaded>(null);
  const key = route.view === "home" ? "" : `${route.view}/${route.id}`;
  useEffect(() => {
    setLoaded(null);
    if (route.view === "home") return;
    let alive = true;
    let stop = () => {};
    const show = (next: Loaded) => { if (alive) setLoaded(next); };
    const open = async () => {
      if (route.view === "share") return show({ snapshot: await loadShare(route.id) });
      if (route.view === "sample") {
        const sample = (await loadSamples()).find((item) => item.id === route.id);
        return show(sample ? { snapshot: sample.snapshot } : { error: "没有这个例子" });
      }
      let run = await loadRun(route.id);
      show({ run, snapshot: run.snapshot });
      if (!alive || isOver(run.status)) return;
      stop = follow(run, (change) => {
        run = { ...run, ...change };
        show({ run, snapshot: run.snapshot });
      }, () => { if (alive) window.setTimeout(() => { if (alive) void open().catch(() => {}); }, 2000); });
    };
    open().catch((error: Error) => show({ error: error.message }));
    return () => { alive = false; stop(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return loaded;
}

export default function App() {
  const route = useRoute();
  const loaded = useCheck(route);
  const [history, setHistory] = useState(false);
  return (
    <>
      <header className="mx-auto flex min-h-16 w-full max-w-[1120px] flex-wrap items-center justify-between gap-x-2 px-4">
        <a href="/" onClick={(event) => { event.preventDefault(); navigate({ view: "home" }); }} className="flex min-h-11 shrink-0 items-center gap-2 text-base font-semibold whitespace-nowrap">
          <img src="/mark.png" alt="" width={32} height={32} />红鲱鱼与枪
        </a>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {route.view === "home" ? null : <Button look="quiet" onClick={() => navigate({ view: "home" })}>查另一段</Button>}
          {route.view === "share" ? null : <Button look="quiet" onClick={() => setHistory(true)}><Clock className="size-4" aria-hidden />查过的</Button>}
        </div>
      </header>
      {route.view === "home" ? <Home /> : null}
      {loaded && "error" in loaded ? (
        <main className="mx-auto flex max-w-[720px] flex-col items-start gap-4 px-4 pt-10">
          <Problem>{loaded.error}</Problem>
          <Button look="primary" onClick={() => navigate({ view: "home" })}>去查一段话</Button>
        </main>
      ) : null}
      {loaded && "snapshot" in loaded ? <CheckPage key={"run" in loaded ? loaded.run?.runId : route.view} {...loaded} /> : null}
      <History open={history} onClose={() => setHistory(false)} />
    </>
  );
}
