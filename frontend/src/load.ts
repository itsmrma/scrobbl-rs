import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
// Short-lived, bounded memory for revisiting consultation pages in this session.
// Every mount still refreshes; writes and session changes discard saved reads.
const remembered = new Map<string, { data: unknown; at: number }>();
let cacheGeneration = 0;
function clearRemembered() {
  cacheGeneration++;
  remembered.clear();
}
window.addEventListener("read-data-changed", clearRemembered);
window.addEventListener("session-expired", clearRemembered);
window.addEventListener("read-cache-cleared", clearRemembered);
function previous<T>(key: string): T | null {
  const entry = remembered.get(key);
  if (!entry || Date.now() - entry.at > 60_000) return null;
  return entry.data as T;
}
export function useLoad<T>(
  load: (signal: AbortSignal) => Promise<T>,
  key: string,
  enabled = true,
  interval?: number,
  remember = false,
  keepPrevious: boolean | string = false,
) {
  const keepScope = keepPrevious === true ? "__keep__" : keepPrevious || null;
  const [data, setData] = useState<T | null>(() =>
    remember ? previous<T>(key) : null,
  );
  const [error, setError] = useState("");
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [fetching, setFetching] = useState<boolean>(enabled);
  const dataKey = useRef<string | null>(key);
  const scopeKey = useRef<string | null>(keepScope);
  const loadRef = useRef(load);
  loadRef.current = load;
  const requestSeq = useRef(0);
  const refreshRef = useRef<(showLoading: boolean) => Promise<void>>(
    async () => {},
  );

  useEffect(() => {
    if (!enabled) {
      setFetching(true);
      refreshRef.current = async () => {};
      return;
    }
    setFetching(true);
    const sameScope = keepScope !== null && scopeKey.current === keepScope;
    if (dataKey.current !== key) {
      const cached = remember ? previous<T>(key) : null;
      if (cached !== null) {
        if (!sameScope) {
          setData(cached);
        }
        setLoadedKey(null);
      } else if (!sameScope) {
        setData(null);
        setLoadedKey(null);
      }
      dataKey.current = key;
    }
    scopeKey.current = keepScope;
    setError("");
    let active = true,
      busy = false,
      refreshAgain = false,
      revision = 0;
    const controller = new AbortController();
    const refresh = async (showLoading: boolean) => {
      if (showLoading && active) {
        setFetching(true);
      }
      if (busy) {
        if (showLoading) refreshAgain = true;
        return;
      }
      busy = true;
      const startedAtRevision = revision;
      const startedAtGeneration = cacheGeneration;
      const seq = ++requestSeq.current;
      let chained = false;
      try {
        const result = await loadRef.current(controller.signal);
        if (
          active &&
          !controller.signal.aborted &&
          seq === requestSeq.current &&
          startedAtRevision === revision
        ) {
          if (remember && startedAtGeneration === cacheGeneration) {
            remembered.delete(key);
            remembered.set(key, { data: result, at: Date.now() });
            if (remembered.size > 64)
              remembered.delete(remembered.keys().next().value!);
          }
          setData(result);
          setLoadedKey(key);
          setError("");
        }
      } catch (e) {
        if (
          controller.signal.aborted ||
          (e instanceof DOMException && e.name === "AbortError")
        ) {
          return;
        }
        if (
          active &&
          seq === requestSeq.current &&
          startedAtRevision === revision
        ) {
          setError(String(e instanceof Error ? e.message : e));
          setLoadedKey(key);
        }
      } finally {
        busy = false;
        if (active && !controller.signal.aborted && refreshAgain) {
          refreshAgain = false;
          chained = true;
          void refresh(true);
        } else if (
          active &&
          !controller.signal.aborted &&
          seq === requestSeq.current &&
          !chained
        ) {
          setFetching(false);
        }
      }
    };
    refreshRef.current = refresh;
    void refresh(true);
    const wake = () => {
      if (!document.hidden) void refresh(true);
    };
    const invalidate = () => {
      revision++;
      if (active) setFetching(true);
      if (busy) refreshAgain = true;
      else void refresh(true);
    };
    document.addEventListener("visibilitychange", wake);
    if (remember) window.addEventListener("read-data-changed", invalidate);
    return () => {
      active = false;
      controller.abort();
      refreshRef.current = async () => {};
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("read-data-changed", invalidate);
    };
  }, [key, enabled, remember, keepScope]);

  useEffect(() => {
    if (!enabled || !interval) return;
    const timer = setInterval(() => {
      if (!document.hidden) void refreshRef.current(false);
    }, interval);
    return () => clearInterval(timer);
  }, [enabled, interval]);

  const sameScope = keepScope !== null && scopeKey.current === keepScope;
  const cached = remember ? previous<T>(key) : null;
  return {
    data:
      dataKey.current === key
        ? data
        : sameScope
          ? data
          : cached !== null
            ? cached
            : null,
    error,
    loading: enabled && (fetching || loadedKey !== key),
  };
}

/**
 * Coordinates a refresh wave across participating widgets so every element
 * that joins the wave stays dimmed until all participants finish, then all
 * return to full visibility in the same render frame. Participants that never
 * entered the wave (such as pinned periodOverride or All-time widgets) stay
 * bright throughout.
 */
export function useCoordinatedRefresh(
  selfRefreshingById: Record<string, boolean>,
): Record<string, boolean> {
  const heldRef = useRef<Set<string>>(new Set());
  const keys = Object.keys(selfRefreshingById);
  const keySet = new Set(keys);
  for (const id of Array.from(heldRef.current)) {
    if (!keySet.has(id)) heldRef.current.delete(id);
  }
  const anyActive = keys.some((id) => Boolean(selfRefreshingById[id]));
  const result: Record<string, boolean> = {};
  if (anyActive) {
    for (const id of keys) {
      if (selfRefreshingById[id]) heldRef.current.add(id);
      result[id] = Boolean(selfRefreshingById[id] || heldRef.current.has(id));
    }
  } else {
    heldRef.current.clear();
    for (const id of keys) {
      result[id] = false;
    }
  }
  return result;
}

const WidgetRefreshingContext = createContext<((busy: boolean) => void) | null>(
  null,
);

export function WidgetRefreshingProvider({
  onChange,
  children,
}: {
  onChange: (busy: boolean) => void;
  children: ReactNode;
}) {
  return createElement(
    WidgetRefreshingContext.Provider,
    { value: onChange },
    children,
  );
}

export function useReportRefreshing(refreshing: boolean) {
  const report = useContext(WidgetRefreshingContext);
  const reportRef = useRef(report);
  reportRef.current = report;
  useLayoutEffect(() => {
    reportRef.current?.(refreshing);
  }, [refreshing]);
  useLayoutEffect(() => () => reportRef.current?.(false), []);
}
