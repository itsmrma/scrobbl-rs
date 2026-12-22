/**
 * Pure helpers for the compile-time-gated hash-routing seam (ticket #335).
 *
 * The self-hosted production build compiles with __DEMO_MODE__ false, so
 * navigation.tsx never consults these helpers and the bundler drops them.
 * The demo build enables hash mode so the SPA runs under a sub-path base
 * URL (for example /demo/#/dashboard?period=year), where every deep link
 * and refresh is served as the same static document with HTTP 200.
 */

export type HashRoute = { path: string; search: string };

/**
 * Parse a location.hash fragment into its route. An empty fragment means
 * the initial load and routes to "/"; a fragment that does not start with
 * "/" (for example the "#main" skip-link target) is not a route and returns
 * null so callers keep the previous route.
 */
export function parseHashRoute(hash: string): HashRoute | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw === "") return { path: "/", search: "" };
  if (!raw.startsWith("/")) return null;
  const queryAt = raw.indexOf("?");
  if (queryAt === -1) return { path: raw, search: "" };
  return { path: raw.slice(0, queryAt) || "/", search: raw.slice(queryAt) };
}

/** Build the history/anchor URL for an app route under hash routing. */
export function routeHref(target: string): string {
  return `#${target.startsWith("/") ? target : `/${target}`}`;
}
