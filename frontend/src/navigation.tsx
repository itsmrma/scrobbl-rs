import { useEffect, useState } from "react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { Icon } from "./ui";
import { applySharedPeriod } from "./shared-period";
import { parseHashRoute, routeHref } from "./hash-routing";
import type { HashRoute } from "./hash-routing";

// Compile-time demo seam (ticket #335). The self-hosted production build
// defines __DEMO_MODE__ as false in vite.config.mts, so esbuild folds every
// gated branch away and location.pathname stays the single route source.
// The demo build enables hash routing so the SPA runs under a sub-path base
// URL (for example /demo/#/dashboard?period=year), where every deep link and
// refresh is served as the same static document.
const HASH_ROUTING = __DEMO_MODE__;

let lastHashRoute: HashRoute = { path: "/", search: "" };
function currentRoute(): HashRoute {
  if (!HASH_ROUTING)
    return { path: location.pathname, search: location.search };
  const route = parseHashRoute(location.hash);
  // A fragment that is not a route (for example the "#main" skip-link
  // target) must never replace the active route.
  if (!route) return lastHashRoute;
  lastHashRoute = route;
  return route;
}
function routeUrl(target: string): string {
  return HASH_ROUTING ? routeHref(target) : target;
}

type NavigationState = {
  index: number;
  back?: { index: number; url: string };
};
function navigationState(): NavigationState {
  return history.state?.scrobblNavigation || { index: 0 };
}
// Keep the entry index through reloads so page-back can skip filter changes.
if (!history.state?.scrobblNavigation)
  history.replaceState(
    { ...history.state, scrobblNavigation: { index: 0 } },
    "",
  );

const selections = new Map<string, string>();
const isConsultation = (path: string) =>
  path === "/" ||
  path === "/dashboard" ||
  path === "/search" ||
  path === "/history" ||
  path.startsWith("/rankings/") ||
  path.startsWith("/music/");
function rememberSelection() {
  const route = currentRoute();
  if (isConsultation(route.path))
    selections.set(
      route.path === "/" ? "/dashboard" : route.path,
      (route.path === "/" ? "/dashboard" : route.path) + route.search,
    );
}
function destination(path: string) {
  if (!path.includes("?") && isConsultation(path)) {
    const selected = selections.get(path);
    if (selected && selected.startsWith("/") && !selected.startsWith("//")) {
      // Restore the screen's own filters, but with the period chosen since.
      const url = new URL(selected, location.origin);
      if (
        url.searchParams.has("period") &&
        applySharedPeriod(url.searchParams)
      ) {
        const qs = url.searchParams.toString();
        return qs ? `${url.pathname}?${qs}` : url.pathname;
      }
      return selected;
    }
  }
  return path;
}
rememberSelection();
window.addEventListener("popstate", rememberSelection);
window.addEventListener("selected-period-changed", () => {
  for (const [key, value] of selections.entries()) {
    const url = new URL(value, location.origin);
    for (const param of [
      "page",
      "history_page",
      "artists_page",
      "albums_page",
      "tracks_page",
      "bucket",
      "bucket_start",
      "period",
      "from",
      "to",
    ]) {
      url.searchParams.delete(param);
    }
    const qs = url.searchParams.toString();
    selections.set(key, qs ? `${url.pathname}?${qs}` : url.pathname);
  }
});
export function navigate(path: string, restore = true) {
  rememberSelection();
  const target = restore ? destination(path) : path;
  const current = navigationState();
  const route = currentRoute();
  const back =
    new URL(target, location.href).pathname === route.path
      ? current.back
      : { index: current.index, url: route.path + route.search };
  history.pushState(
    { scrobblNavigation: { index: current.index + 1, back } },
    "",
    routeUrl(target),
  );
  window.dispatchEvent(new PopStateEvent("popstate"));
}
export function returnTo(path: string) {
  const current = navigationState();
  if (
    current.back &&
    new URL(current.back.url, location.href).pathname ===
      new URL(path, location.href).pathname
  ) {
    history.go(current.back.index - current.index);
  } else {
    history.replaceState(
      { scrobblNavigation: current },
      "",
      routeUrl(destination(path)),
    );
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
}
export function hasBackNavigation(): boolean {
  const current = navigationState();
  return Boolean(current.back && current.back.index < current.index);
}
export function BackButton({ fallback }: { fallback: string }) {
  const current = navigationState();
  return (
    <button
      type="button"
      className="btn btn-ghost music-back"
      aria-label="Back"
      onClick={() => {
        if (current.back && current.back.index < current.index)
          history.go(current.back.index - current.index);
        else navigate(fallback);
      }}
    >
      <Icon>arrow_back</Icon>
      <span className="music-back-label">Back</span>
    </button>
  );
}
export function Link({
  to,
  children,
  back = false,
  ...props
}: {
  to: string;
  back?: boolean;
  children: ReactNode;
  className?: string;
  title?: string;
  style?: CSSProperties;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-current"?: "page";
  onClick?: () => void;
  onMouseEnter?: () => void;
  onFocus?: () => void;
}) {
  return (
    <a
      href={routeUrl(destination(to))}
      {...props}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        props.onClick?.();
        if (
          event.button ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        if (back) returnTo(to);
        else navigate(to);
      }}
    >
      {children}
    </a>
  );
}
export function useLocation() {
  const [path, setPath] = useState(currentRoute().path);
  useEffect(() => {
    if (!HASH_ROUTING) {
      const legacy = location.hash.slice(1);
      if (["dashboard", "history", "import", "settings"].includes(legacy)) {
        history.replaceState(
          history.state,
          "",
          legacy === "settings" ? "/settings/connections" : `/${legacy}`,
        );
        setPath(location.pathname);
      }
    }
    const update = () => setPath(currentRoute().path);
    window.addEventListener("popstate", update);
    // Hash-mode routes also change when the fragment is edited directly.
    if (HASH_ROUTING) window.addEventListener("hashchange", update);
    return () => {
      window.removeEventListener("popstate", update);
      if (HASH_ROUTING) window.removeEventListener("hashchange", update);
    };
  }, []);
  return path;
}

export function useSearch() {
  const [search, setSearch] = useState(currentRoute().search);
  useEffect(() => {
    const update = () => setSearch(currentRoute().search);
    window.addEventListener("popstate", update);
    if (HASH_ROUTING) window.addEventListener("hashchange", update);
    return () => {
      window.removeEventListener("popstate", update);
      if (HASH_ROUTING) window.removeEventListener("hashchange", update);
    };
  }, []);
  return search;
}
