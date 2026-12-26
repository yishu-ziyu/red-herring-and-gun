/** 地址即状态。/run 和 /result 是旧版发出去的地址，照样能打开。 */
import { useEffect, useState } from "react";

export type Route =
  | { view: "home" }
  | { view: "check"; id: string }
  | { view: "sample"; id: string }
  | { view: "share"; id: string };

const VIEWS: Record<string, Exclude<Route["view"], "home">> = { check: "check", run: "check", result: "check", sample: "sample", s: "share" };

export function currentRoute(): Route {
  const [, first = "", id = ""] = window.location.pathname.split("/");
  const view = VIEWS[first];
  return view && id ? { view, id: decodeURIComponent(id) } : { view: "home" };
}

export function hrefOf(route: Route): string {
  if (route.view === "home") return "/";
  return `/${route.view === "share" ? "s" : route.view}/${encodeURIComponent(route.id)}`;
}

const CHANGED = "rhg:navigate";

export function navigate(route: Route, replace = false) {
  if (replace) window.history.replaceState(null, "", hrefOf(route));
  else window.history.pushState(null, "", hrefOf(route));
  window.dispatchEvent(new Event(CHANGED));
  window.scrollTo({ top: 0 });
}

export function useRoute(): Route {
  const [route, setRoute] = useState(currentRoute);
  useEffect(() => {
    const update = () => setRoute(currentRoute());
    window.addEventListener("popstate", update);
    window.addEventListener(CHANGED, update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(CHANGED, update);
    };
  }, []);
  return route;
}
