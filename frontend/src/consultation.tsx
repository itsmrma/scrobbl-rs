import { Select } from "./select";
import { SpotifyNotice } from "./spotify-status";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import type {
  Dashboard,
  DashboardLayout,
  HeaderSize,
  History,
  OnThisDay,
  Preferences,
  Ranking,
  SpotifyStatus,
  TopRated,
  TopRatedItem,
  Totals,
  WidgetConfig,
  MusicPage as MusicPageData,
  PeriodComparison,
  PeriodComparisonDelta,
} from "./generated";
import { api } from "./api";
import {
  useCoordinatedRefresh,
  useLoad,
  useReportRefreshing,
  WidgetRefreshingProvider,
} from "./load";
import { ListenList } from "./listens";
import { Collage } from "./collage";
import { ArtworkCredits } from "./image-credit";
import { ImagePickerModal } from "./image-picker";
import { compactBuckets } from "./chart-buckets";
import { MusicActions } from "./music-edit";
import {
  ListeningPatterns,
  ListeningPatternsWidget,
} from "./listening-patterns";
import { NowPlayingWidget } from "./library";
import {
  BackButton,
  Link,
  hasBackNavigation,
  navigate,
  useSearch,
} from "./navigation";
import {
  Cover,
  date,
  duration,
  ErrorText,
  Heading,
  Icon,
  number,
  SegmentedControl,
  useDialogLightDismiss,
  useTopbarCustomize,
} from "./ui";
import type { Style } from "./ui";
import {
  ChartSkeleton,
  ListenListSkeleton,
  MusicPageSkeleton,
  RankingsSkeleton,
  SkeletonBlock,
  SkeletonList,
} from "./skeleton";
import {
  periods,
  periodBadgeLabel,
  isBool,
  useBrowserPreference,
} from "./preferences";
import {
  context,
  entityScopeKey,
  hasIncompleteCustomPeriod,
  kinds,
  musicLink,
  scoped,
  useListPreferences,
  useSelection,
} from "./selection";
import type { Kind } from "./selection";
type Selection = ReturnType<typeof useSelection>;

function InfoTip({
  label,
  className = "",
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<Style>();
  const [pinned, setPinned] = useState(false),
    [hover, setHover] = useState(false),
    [focus, setFocus] = useState(false);
  const open = pinned || hover || focus;
  useEffect(() => {
    if (!open) return;
    function closeAll() {
      setPinned(false);
      setHover(false);
      setFocus(false);
    }
    function dismiss(event: PointerEvent) {
      if (
        root.current &&
        event.target instanceof Node &&
        !root.current.contains(event.target)
      ) {
        closeAll();
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") closeAll();
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      if (!button.current) return;
      const rect = button.current.getBoundingClientRect();
      const margin = 16,
        gap = 8;
      const width = Math.min(360, window.innerWidth - margin * 2);
      const above = Math.max(
        0,
        Math.min(rect.top, window.innerHeight) - margin,
      );
      const below = Math.max(
        0,
        window.innerHeight - Math.max(0, rect.bottom) - margin,
      );
      // Keep the panel beside its trigger, so it cannot intercept a closing tap.
      setPosition({
        left: Math.max(
          margin,
          Math.min(rect.left, window.innerWidth - width - margin),
        ),
        width,
        maxHeight: Math.max(0, Math.max(above, below) - gap),
        ...(below >= above
          ? { top: Math.max(0, rect.bottom) + gap }
          : {
              bottom:
                window.innerHeight -
                Math.min(rect.top, window.innerHeight) +
                gap,
            }),
      });
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  return (
    <span
      ref={root}
      className={`time-help ${className}`.trim()}
      onPointerOver={(event) => setHover(event.pointerType === "mouse")}
      onPointerLeave={() => setHover(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setPinned(false);
          setHover(false);
          setFocus(false);
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className="info-button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        onClick={() => {
          setPinned(!pinned);
          setFocus(false);
          setHover(false);
        }}
      >
        <span aria-hidden="true">i</span>
      </button>
      {open && (
        <span
          id={id}
          role="region"
          aria-label={label}
          className="time-explanation"
          style={position}
        >
          <strong>{label}</strong>
          {children}
        </span>
      )}
    </span>
  );
}

function TimeHelp({
  totals,
}: {
  totals?: {
    actual_ms: number;
    estimated_ms: number;
    unknown_durations: number;
  };
}) {
  return (
    <InfoTip label="How we calculate listening time">
      {totals && (
        <dl className="time-explanation-breakdown tabular-nums">
          <div>
            <dt>Actual</dt>
            <dd>{duration(totals.actual_ms, true)}</dd>
          </div>
          <div>
            <dt>Estimated</dt>
            <dd>{duration(totals.estimated_ms, true)}</dd>
          </div>
          {totals.unknown_durations > 0 && (
            <div>
              <dt>Unknown duration</dt>
              <dd>{number.format(totals.unknown_durations)} listens</dd>
            </div>
          )}
        </dl>
      )}
      <span>
        Actual time is playback time reported by the source, rather than the
        full track length.
      </span>
      <span>
        Spotify recent history supplies track length as an estimate. A
        four-minute track can add four estimated minutes without proving a
        complete listen. Skips and partial playback can make this estimate too
        high.
      </span>
      <span>
        Now-playing progress is a current position, not an accumulated
        measurement of listening time.
      </span>
      <span>
        A valid reconciliation with an extended export can replace the estimate
        with actual time. Source matching still needs verification.
      </span>
      <span>
        ListenBrainz playback time is actual when provided; full track length is
        only an estimate. Missing information remains unknown, with no invented
        duration.
      </span>
    </InfoTip>
  );
}
function timeValue(value: {
  actual_ms: number;
  estimated_ms: number;
  unknown_durations: number;
}) {
  return value.actual_ms + value.estimated_ms === 0 &&
    value.unknown_durations > 0
    ? "Time unavailable"
    : duration(value.actual_ms + value.estimated_ms, true);
}
function Composition({
  value,
}: {
  value: { actual_ms: number; estimated_ms: number; unknown_durations: number };
}) {
  // Only worth a line when part of the total is not plain measured time.
  const parts = [
    value.estimated_ms > 0 &&
      `${duration(value.actual_ms, true)} actual · ${duration(value.estimated_ms, true)} estimated`,
    value.unknown_durations > 0 &&
      `${number.format(value.unknown_durations)} with unknown duration`,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <small className="time-composition">{parts.join(" · ")}</small>;
}
function Stats({
  totals,
  ids = false,
  periodOverride,
  loading = false,
  embedded = false,
  showTracks = true,
}: {
  totals: Totals;
  loading?: boolean;
  embedded?: boolean;
  ids?: boolean;
  periodOverride?: string | null;
  showTracks?: boolean;
}) {
  return (
    <>
      <div className={showTracks ? "stats-grid" : "stats-grid is-pair"}>
        <article className={embedded ? "stat" : "panel stat"}>
          <span>
            Total listens
            {periodOverride && (
              <span
                className="pill widget-period-badge"
                data-period={periodOverride}
              >
                {periodBadgeLabel(periodOverride)}
              </span>
            )}
          </span>
          <strong id={ids ? "total-listens" : undefined}>
            {loading ? (
              <SkeletonBlock width="60%" height={45} />
            ) : (
              number.format(totals.listens)
            )}
          </strong>
        </article>
        <article className={embedded ? "stat" : "panel stat"}>
          <span>
            Listening time <TimeHelp totals={loading ? undefined : totals} />
          </span>
          <strong id={ids ? "total-time" : undefined}>
            {loading ? (
              <SkeletonBlock width="60%" height={45} />
            ) : (
              timeValue(totals)
            )}
          </strong>
        </article>
        {showTracks && (
          <article className={embedded ? "stat" : "panel stat"}>
            <span>Different tracks</span>
            <strong id={ids ? "total-tracks" : undefined}>
              {loading ? (
                <SkeletonBlock width="60%" height={45} />
              ) : (
                number.format(totals.tracks)
              )}
            </strong>
          </article>
        )}
      </div>{" "}
      {(embedded || totals.unknown_durations > 0) && (
        <p className={embedded ? "warning widget-totals-note" : "warning"}>
          {totals.unknown_durations > 0 && (
            <>
              Missing durations limit the completeness of listening-time totals
              and rankings.
            </>
          )}
        </p>
      )}
    </>
  );
}
function PeriodFilters({
  selection,
  sort = true,
}: {
  selection: Selection;
  sort?: boolean;
}) {
  const { params, update } = selection;
  const running = ["today", "week", "month", "year"].includes(
    params.get("period") || "",
  );
  return (
    <div className="filters">
      <div className="filter-field">
        <span className="filter-field-label">
          Period
          {running && (
            <InfoTip label="Current period, still running">
              <span>
                This period has not ended yet: totals, rankings and charts
                include listens up to now and will keep growing until it closes.
              </span>
            </InfoTip>
          )}
        </span>
        <Select
          aria-label="Period"
          value={params.get("period") || "all"}
          onChange={(value) =>
            update({
              period: value,
              from: "",
              to: "",
              bucket: "",
              bucket_start: "",
            })
          }
        >
          {periods.map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
          <option value="custom">Custom dates</option>
        </Select>
      </div>
      {params.get("period") === "custom" && (
        <>
          <label>
            From
            <input
              type="date"
              value={params.get("from") || ""}
              onChange={(e) =>
                update({ from: e.target.value, bucket: "", bucket_start: "" })
              }
            />
          </label>
          <label>
            Through
            <input
              type="date"
              value={params.get("to") || ""}
              onChange={(e) =>
                update({ to: e.target.value, bucket: "", bucket_start: "" })
              }
            />
          </label>
        </>
      )}
      {sort && (
        <label className="period-rank-filter">
          Rank by
          <Select
            aria-label="Rank by"
            value={params.get("sort") || "plays"}
            onChange={(value) => update({ sort: value })}
          >
            <option value="plays">Listens</option>
            <option value="time">Listening time</option>
          </Select>
        </label>
      )}
    </div>
  );
}
function Pager({
  total,
  page,
  pageSize,
  change,
  list,
  resize,
}: {
  total: number;
  page: number;
  pageSize: number;
  change: (page: number) => void;
  list: ReturnType<typeof useListPreferences>;
  resize: () => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="list-footer">
      <PageSize list={list} changed={resize} />
      {pages === 1 && page === 1 ? (
        <span className="pagination-summary">
          {number.format(total)} {total === 1 ? "result" : "results"}
        </span>
      ) : (
        <div className="pagination">
          <button
            type="button"
            className="secondary"
            disabled={page <= 1}
            onClick={() => change(page - 1)}
          >
            Previous
          </button>
          <span>
            Page {page} of {pages} · {number.format(total)}{" "}
            {total === 1 ? "result" : "results"}
          </span>
          <button
            type="button"
            className="secondary"
            disabled={page * pageSize >= total}
            onClick={() => change(page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
function PageSize({
  list,
  changed,
}: {
  list: ReturnType<typeof useListPreferences>;
  changed: () => void;
}) {
  return (
    <label className="page-size">
      Results per page
      <Select
        aria-label="Results per page"
        value={list.size}
        onChange={(value) => {
          list.setSize(Number(value));
          changed();
        }}
      >
        {[10, 25, 50, 100].map((n) => (
          <option value={n} key={n}>
            {n}
          </option>
        ))}
      </Select>
    </label>
  );
}
function RankingRows({
  items,
  kind,
  params,
  grid = false,
  cardSize = 140,
  bars = false,
  linkAlbum = true,
}: {
  items: Ranking[];
  kind: Kind;
  params: URLSearchParams;
  grid?: boolean;
  cardSize?: number;
  bars?: boolean;
  linkAlbum?: boolean;
}) {
  const byTime = params.get("sort") === "time";
  const Plays = byTime ? "span" : "strong";
  const Time = byTime ? "strong" : "span";
  const metric = (row: Ranking) => (byTime ? row.listened_ms : row.plays);
  const maximum = Math.max(1, ...items.map(metric));
  return items.length ? (
    <ol
      className={`${grid ? "music-grid" : "ranking-list"} category-${kind}`}
      style={{ "--music-card-size": `${cardSize}px` } as Style}
      data-ranking-kind={kind}
    >
      {items.map((item) => (
        <li
          className={grid ? "music-card" : "ranking-row"}
          key={item.id}
          value={item.position}
        >
          <span
            className="rank-number"
            aria-label={`Position ${item.position}`}
          >
            {item.position}
          </span>
          <Cover url={item.cover_url} large={grid} />
          <div className="rank-name">
            <Link
              className="music-item-link"
              to={musicLink(kind, item.id, params)}
            >
              {item.name}
            </Link>
            <small>
              {kind === "artists" ? (
                item.subtitle?.endsWith(" tracks") ? (
                  `${item.subtitle.replace(" tracks", "")} different tracks listened`
                ) : item.subtitle ? (
                  `1 track listened (${item.subtitle})`
                ) : (
                  "Artist"
                )
              ) : kind === "tracks" &&
                linkAlbum &&
                item.album_id &&
                item.subtitle ? (
                <Link
                  className="rank-subtitle-link"
                  to={musicLink("albums", item.album_id, params)}
                >
                  {item.subtitle}
                </Link>
              ) : (
                item.subtitle || (kind === "albums" ? "Album" : "Track")
              )}
            </small>
          </div>
          {bars && (
            <span className="ranking-meter" aria-hidden="true">
              <span
                style={{
                  width: (100 * metric(item)) / maximum + "%",
                }}
              />
            </span>
          )}
          <div className="rank-value">
            <span className="rank-metrics">
              <Plays className="rank-plays">
                {number.format(item.plays)} <small>listens</small>
              </Plays>
              <span className="rank-separator" aria-hidden="true">
                ·
              </span>
              <Time className="rank-time">{timeValue(item)}</Time>
            </span>
          </div>
        </li>
      ))}
    </ol>
  ) : (
    <p className="empty">No {kind} with counted listens in this selection.</p>
  );
}
function RankingsPanel({
  kind,
  params,
  visible = true,
  showView = true,
  title,
  version = 0,
  standalone = false,
  scrolling = false,
  bars = false,
  linkAlbum = true,
}: {
  kind: Kind;
  params: URLSearchParams;
  visible?: boolean;
  showView?: boolean;
  title?: string;
  version?: number;
  standalone?: boolean;
  scrolling?: boolean;
  bars?: boolean;
  linkAlbum?: boolean;
}) {
  const list = useListPreferences(kind === "albums" ? "grid" : "list", kind);
  const cardSizes = [100, 140, 220];
  const [savedCardSize, setCardSize] = useBrowserPreference(
    `card-size-${kind}`,
    140,
    (value): value is number =>
      typeof value === "number" && [100, 140, 180, 220].includes(value),
  );
  const cardSize = savedCardSize === 180 ? 220 : savedCardSize;
  useEffect(() => {
    if (savedCardSize === 180) setCardSize(220);
  }, [savedCardSize, setCardSize]);
  const [collage, setCollage] = useState(false);
  const search = useSearch();
  const [draft, setDraft] = useState(params.get("q") || "");
  useEffect(() => setDraft(params.get("q") || ""), [search]);
  const pageKey = `${kind}_page`;
  // Each panel keeps its own order, so albums and tracks on one page can differ.
  const orderKey = `${kind}_order`;
  const ascending = params.get(orderKey) === "asc";
  const query = new URLSearchParams(params);
  // A collage always shows the most listened items, whatever the list order.
  if (ascending && !collage) query.set("order", "asc");
  else query.delete("order");
  query.set(
    "page",
    scrolling ? "1" : params.get(pageKey) || params.get("page") || "1",
  );
  query.set("page_size", scrolling ? "100" : String(list.size));
  const entityScope = `${kind}:${entityScopeKey(params)}`;
  const result = useLoad(
    async (signal) => {
      const first = await api.rankings(kind, query, signal);
      if (!scrolling) return first;
      const items = [...first.items];
      for (let page = 2; items.length < first.total; page++) {
        const next = new URLSearchParams(query);
        next.set("page", String(page));
        const batch = await api.rankings(kind, next, signal);
        if (!batch.items.length) break;
        items.push(...batch.items);
      }
      return { ...first, items };
    },
    `rankings:${scrolling ? "scroll" : "page"}:${query}:${kind}:${version}`,
    visible && !hasIncompleteCustomPeriod(query),
    undefined,
    true,
    `rankings:${scrolling ? "scroll" : "page"}:${entityScope}`,
  );
  useReportRefreshing(result.loading && result.data !== null);
  const update = (patch: Record<string, string>, resetPages = true) => {
    const next = new URLSearchParams(location.search);
    if (resetPages)
      for (const key of [
        "page",
        "history_page",
        "artists_page",
        "albums_page",
        "tracks_page",
      ])
        next.delete(key);
    for (const [key, value] of Object.entries(patch)) {
      if (
        !value ||
        ([
          "page",
          "history_page",
          "artists_page",
          "albums_page",
          "tracks_page",
        ].includes(key) &&
          value === "1")
      ) {
        next.delete(key);
      } else {
        next.set(key, value);
      }
    }
    const qs = next.toString();
    // Preserve the URL and browser history for return navigation.
    navigate(qs ? `${location.pathname}?${qs}` : location.pathname);
  };
  const reset = () =>
    update({
      page: "",
      artists_page: "",
      albums_page: "",
      tracks_page: "",
    });
  return (
    <article
      className={`panel padded ranking-panel ${standalone ? "rankings-panel" : ""}`}
      aria-label={`${kind} rankings`}
    >
      <div className="ranking-panel-heading">
        <h2>{standalone ? `Your ${kind}` : title || `Top ${kind}`}</h2>
        {result.data && (
          <span className="result-count">
            {number.format(result.data.total)}{" "}
            {result.data.total === 1 ? kind.slice(0, -1) : kind}
          </span>
        )}
      </div>
      {showView && (
        <div className="ranking-toolbar">
          <form
            className="search-inline"
            onSubmit={(event) => {
              event.preventDefault();
              update({ q: draft, page: "1", [pageKey]: "1" });
            }}
          >
            <input
              type="search"
              aria-label="Search rankings"
              placeholder="Search rankings"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                if (!event.target.value && params.get("q"))
                  update({ q: "", page: "1", [pageKey]: "1" });
              }}
              maxLength={500}
            />
            <button
              type="submit"
              className="secondary icon-button"
              aria-label="Search"
            >
              <Icon>search</Icon>
            </button>
          </form>
          <SegmentedControl
            className="view-toggle"
            ariaLabel="Ranking view"
            value={collage ? "collage" : list.view}
            onChange={(val) => {
              if (val === "collage") {
                setCollage(true);
              } else {
                setCollage(false);
                list.setView(val as "list" | "grid");
              }
            }}
            options={[
              { value: "list", label: "List", icon: "view_list" },
              { value: "grid", label: "Grid", icon: "grid_view" },
              ...(kind !== "tracks"
                ? [
                    {
                      value: "collage",
                      label: "Collage",
                      icon: "dashboard",
                      className: "collage-toggle",
                    },
                  ]
                : []),
            ]}
          />
          {!collage && (
            <div className="ranking-order">
              <Select
                aria-label={`Order ${kind}`}
                value={ascending ? "asc" : "desc"}
                onChange={(value) =>
                  update({ [orderKey]: value === "asc" ? value : "" })
                }
              >
                <option value="desc">Most first</option>
                <option value="asc">Least first</option>
              </Select>
            </div>
          )}
          {!collage && list.view === "grid" && (
            <div
              className="card-size-control"
              role="group"
              aria-label="Card size"
            >
              <button
                type="button"
                className="icon-button"
                aria-label="Smaller cards"
                disabled={cardSize === 100}
                onClick={() =>
                  setCardSize(
                    cardSizes[Math.max(0, cardSizes.indexOf(cardSize) - 1)],
                  )
                }
              >
                <Icon>remove</Icon>
              </button>
              <output aria-label="Card size">
                {cardSize === 100
                  ? "Small"
                  : cardSize === 140
                    ? "Medium"
                    : "Large"}
              </output>
              <button
                type="button"
                className="icon-button"
                aria-label="Larger cards"
                disabled={cardSize === 220}
                onClick={() =>
                  setCardSize(
                    cardSizes[
                      Math.min(
                        cardSizes.length - 1,
                        cardSizes.indexOf(cardSize) + 1,
                      )
                    ],
                  )
                }
              >
                <Icon>add</Icon>
              </button>
            </div>
          )}
        </div>
      )}
      <ErrorText>{result.error}</ErrorText>
      {result.data ? (
        <>
          {collage && kind !== "tracks" ? (
            <Collage items={result.data.items} kind={kind} params={params} />
          ) : (
            <div className="ranking-results">
              <RankingRows
                cardSize={cardSize}
                items={result.data.items}
                kind={kind}
                params={params}
                grid={(!showView && kind === "albums") || list.view === "grid"}
                bars={bars}
                linkAlbum={linkAlbum}
              />
            </div>
          )}
          {!scrolling && (
            <Pager
              list={list}
              resize={reset}
              total={result.data.total}
              page={result.data.page}
              pageSize={result.data.page_size}
              change={(n) => update({ [pageKey]: String(n) }, false)}
            />
          )}
        </>
      ) : (
        !result.error && (
          <RankingsSkeleton
            grid={
              collage ||
              (!showView && kind === "albums") ||
              list.view === "grid"
            }
          />
        )
      )}
      {kind === "artists" && (
        <p className="subtle">
          Each structured artist receives the whole listen and its full time.
          Artist totals can exceed the archive total.
        </p>
      )}
    </article>
  );
}
const periodFormatters = new Map<string, Intl.DateTimeFormat>();
function periodLabel(start: string, grain: string, full = false) {
  const date = new Date(`${start}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return start;
  if (grain === "year") return String(date.getUTCFullYear());
  const key = grain === "month" ? "month" : full ? "day:full" : "day";
  let formatter = periodFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      ...(grain === "month"
        ? { month: "short", year: "numeric" }
        : {
            day: "numeric",
            month: "short",
            ...(full ? { year: "numeric" } : {}),
          }),
    });
    periodFormatters.set(key, formatter);
  }
  const label = formatter.format(date);
  return grain === "week" ? `Week of ${label}` : label;
}
const compactNumber = new Intl.NumberFormat("en-GB", {
  notation: "compact",
  maximumFractionDigits: 1,
});
function Chart({
  params,
  visible = true,
  version = 0,
  periodOverride,
}: {
  params: URLSearchParams;
  visible?: boolean;
  version?: number;
  periodOverride?: string | null;
}) {
  const chart = useRef<HTMLElement>(null);
  const [barLimit, setBarLimit] = useState(18);
  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width || 0;
      if (!width) return;
      setBarLimit(Math.max(3, Math.min(18, Math.floor(width / 76))));
    });
    if (chart.current) observer.observe(chart.current);
    return () => observer.disconnect();
  }, []);
  const chartParams = new URLSearchParams(params);
  chartParams.delete("grain");
  const entityScope = entityScopeKey(chartParams);
  const result = useLoad(
    (signal) => api.chart(chartParams, signal),
    `chart:${chartParams}:${version}`,
    visible && !hasIncompleteCustomPeriod(chartParams),
    undefined,
    true,
    `chart:${entityScope}`,
  );
  useReportRefreshing(result.loading && result.data !== null);
  const [inspected, setInspected] = useState<string | null>(null);
  const byTime = params.get("sort") === "time";
  const buckets = useMemo(
    () =>
      result.data &&
      (result.data.grain === "month" || result.data.buckets.length > barLimit)
        ? compactBuckets(result.data.buckets, barLimit)
        : (result.data?.buckets || []).map((b) => ({ ...b, periods: 1 })),
    [result.data, barLimit],
  );
  const grouped = buckets.some((b) => b.periods > 1);
  const spansYears =
    !!buckets.length &&
    buckets[0].start.slice(0, 4) !==
      buckets[buckets.length - 1].through.slice(0, 4);
  const bucketLabel = (b: (typeof buckets)[number], full = spansYears) =>
    b.periods > 1
      ? `${periodLabel(b.start, result.data!.grain === "week" ? "day" : result.data!.grain, full)} – ${periodLabel(b.through, result.data!.grain === "week" ? "day" : result.data!.grain, full)}`
      : periodLabel(b.start, result.data!.grain, full);
  const max = Math.max(
    1,
    ...buckets.map((b) => (byTime ? b.actual_ms + b.estimated_ms : b.listens)),
  );
  const inspectedBucket =
    buckets.find((b) => b.start === inspected) ||
    buckets.reduce<(typeof buckets)[number] | undefined>(
      (best, b) =>
        !best ||
        (byTime
          ? b.actual_ms + b.estimated_ms > best.actual_ms + best.estimated_ms
          : b.listens > best.listens)
          ? b
          : best,
      undefined,
    );
  return (
    <article className="panel padded activity-chart chart-compact" ref={chart}>
      <div className="panel-title">
        <h2>
          Listening activity
          {periodOverride && (
            <span
              className="pill widget-period-badge"
              data-period={periodOverride}
            >
              {periodBadgeLabel(periodOverride)}
            </span>
          )}
        </h2>
      </div>
      <p className="subtle">
        Select a bar to explore that period.
        {grouped && " Quieter periods are combined; each bar shows its range."}
      </p>
      <div className="widget-chart-content">
        {inspectedBucket && (
          <div className="chart-readout" aria-live="polite" aria-atomic="true">
            <div>
              <small>
                {inspected ? "Period details" : "Most active period"}
              </small>
              <strong>
                {bucketLabel(inspectedBucket, true)}
                {inspectedBucket.partial && (
                  <span className="partial-label">Partial period</span>
                )}
              </strong>
              <span>
                {inspectedBucket.start} – {inspectedBucket.through}
              </span>
            </div>
            <div>
              <strong>
                {byTime
                  ? timeValue(inspectedBucket)
                  : number.format(inspectedBucket.listens)}
              </strong>
              <span>{byTime ? "listening time" : "listens"}</span>
              {byTime && <Composition value={inspectedBucket} />}
            </div>
          </div>
        )}
        {byTime && (
          <p className="chart-legend">
            <span className="actual-key" />
            Actual <span className="estimated-key" />
            Estimated · Missing time is unavailable
          </p>
        )}
        {result.data?.mixed_week_starts && (
          <p className="warning">
            This selection contains different assigned week starts. Weekly
            segments can overlap in calendar dates; each listen belongs to
            exactly one segment.
          </p>
        )}
        <ErrorText>{result.error}</ErrorText>
        {!!buckets.length && (
          <div
            className="chart-scroll"
            tabIndex={0}
            aria-label="Listening activity segments"
          >
            <div className="chart-bars">
              {buckets.map((b) => {
                const next = new URLSearchParams(params);
                next.set("bucket", result.data!.grain);
                next.set("bucket_start", b.start);
                if (b.periods > 1) {
                  next.delete("bucket");
                  next.delete("bucket_start");
                  next.set("period", "custom");
                  next.set("from", b.start);
                  next.set("to", b.through);
                }
                next.delete("page");
                const value = byTime
                  ? timeValue(b)
                  : `${number.format(b.listens)} listens`;
                const label = `${b.start}${b.start === b.through ? "" : ` – ${b.through}`}: ${value}${b.partial ? " · partial segment" : ""}`;
                const height = byTime
                  ? ((b.actual_ms + b.estimated_ms) / max) * 100
                  : (b.listens / max) * 100;
                return (
                  <Link
                    key={b.start}
                    to={`/history?${next}`}
                    className="chart-segment"
                    aria-label={label}
                    onMouseEnter={() => setInspected(b.start)}
                    onFocus={() => setInspected(b.start)}
                  >
                    <span className="bar-space">
                      <span
                        className={`bar ${b.partial ? "partial" : ""} ${byTime && b.unknown_durations > 0 && !b.actual_ms && !b.estimated_ms ? "unavailable" : ""}`}
                        style={{ height: `${Math.max(2, height)}%` } as Style}
                      >
                        {byTime ? (
                          <>
                            <span
                              className="actual-bar"
                              style={{ flex: b.actual_ms } as Style}
                            />
                            <span
                              className="estimated-bar"
                              style={{ flex: b.estimated_ms } as Style}
                            />
                          </>
                        ) : (
                          <span
                            className="actual-bar"
                            style={{ flex: 1 } as Style}
                          />
                        )}
                      </span>
                    </span>
                    <small>
                      {bucketLabel(b)}
                      {b.partial ? " *" : ""}
                    </small>
                    <small className="chart-bar-value">
                      {byTime ? timeValue(b) : compactNumber.format(b.listens)}
                    </small>
                  </Link>
                );
              })}
            </div>
          </div>
        )}
        {result.data && !buckets.length && (
          <p className="empty">No activity in this selection.</p>
        )}
        {!result.data && !result.error && <ChartSkeleton embedded />}
      </div>
      <p className="subtle">
        * Partial period. Each listen belongs to its assigned date.
      </p>
    </article>
  );
}
export const DEFAULT_V1_LAYOUT: DashboardLayout = {
  version: 0,
  widgets: [
    { id: "totals", type: "totals", colSpan: 6 },
    { id: "top_artists", type: "top_artists", colSpan: 2 },
    { id: "top_albums", type: "top_albums", colSpan: 2 },
    { id: "top_tracks", type: "top_tracks", colSpan: 2 },
    { id: "activity_chart", type: "activity_chart", colSpan: 6 },
    { id: "listening_patterns", type: "listening_patterns", colSpan: 3 },
    { id: "recent_listens", type: "recent_listens", colSpan: 3 },
  ],
};

const CATALOG_ITEMS = [
  {
    type: "totals",
    name: "Totals summary",
    description: "Total listens, distinct tracks and listening time.",
    defaultSpan: 6 as const,
  },
  {
    type: "unified_rankings",
    name: "Combined rankings",
    description: "Top tracks, artists and albums for the period in one panel.",
    defaultSpan: 6 as const,
  },
  {
    type: "top_artists",
    name: "Top artists",
    description: "Most listened artists in the period.",
    defaultSpan: 2 as const,
  },
  {
    type: "top_albums",
    name: "Top albums",
    description: "Most listened albums in the period.",
    defaultSpan: 2 as const,
  },
  {
    type: "top_tracks",
    name: "Top tracks",
    description: "Most played tracks in the period.",
    defaultSpan: 2 as const,
  },
  {
    type: "activity_chart",
    name: "Activity chart",
    description: "Listens over time as a bar chart.",
    defaultSpan: 6 as const,
  },
  {
    type: "recent_listens",
    name: "Recent listens",
    description: "Latest listens recorded in the archive.",
    defaultSpan: 6 as const,
  },
  {
    type: "listening_patterns",
    name: "Listening patterns",
    description: "Listens by time of day and day of the week.",
    defaultSpan: 3 as const,
  },
  {
    type: "now_playing",
    name: "Now playing",
    description: "Live track and playback progress",
    defaultSpan: 3 as const,
  },
  {
    type: "discovery_ratio",
    name: "Discovery ratio",
    description: "First-time tracks compared with repeat listens",
    defaultSpan: 3 as const,
  },
  {
    type: "history",
    name: "Listening history",
    description: "Detailed chronological list with filters and search.",
    defaultSpan: 6 as const,
  },
  {
    type: "listening_calendar",
    name: "Listening calendar",
    description: "Daily heatmap of listening volume.",
    defaultSpan: 6 as const,
  },
  {
    type: "listening_milestones",
    name: "Listening milestones",
    description: "First and last listen, thresholds reached and streaks.",
    defaultSpan: 6 as const,
  },
  {
    type: "on_this_day",
    name: "On this day",
    description: "Listens from today's calendar date in previous years.",
    defaultSpan: 3 as const,
  },
  {
    type: "top_rated",
    name: "Top rated",
    description: "Your highest-rated artists, albums, and tracks.",
    defaultSpan: 3 as const,
  },
  {
    type: "period_comparison",
    name: "Period comparison",
    description:
      "Compare the selected period against the preceding equivalent window.",
    defaultSpan: 4 as const,
  },
];

export function TotalsWidget({
  totals,
  ids = true,
  periodOverride,
  loading = false,
  showTracks = true,
}: {
  totals?: Totals;
  ids?: boolean;
  periodOverride?: string | null;
  loading?: boolean;
  showTracks?: boolean;
}) {
  return (
    <article className="panel padded widget-totals" aria-busy={loading}>
      <Stats
        totals={
          totals || {
            records: 0,
            listens: 0,
            tracks: 0,
            actual_ms: 0,
            estimated_ms: 0,
            unknown_durations: 0,
          }
        }
        ids={ids && !loading}
        periodOverride={periodOverride}
        loading={loading}
        showTracks={showTracks}
        embedded
      />
    </article>
  );
}

export function UnifiedRankingsWidget({
  rankings,
  params,
  periodOverride,
  loading = false,
}: {
  rankings?: Dashboard["rankings"];
  params: URLSearchParams;
  periodOverride?: string | null;
  loading?: boolean;
}) {
  return (
    <div className="widget-unified-rankings">
      <TopArtistsWidget
        items={rankings?.artists}
        params={params}
        periodOverride={periodOverride}
        loading={loading}
      />
      <TopAlbumsWidget
        items={rankings?.albums}
        params={params}
        periodOverride={periodOverride}
        loading={loading}
      />
      <TopTracksWidget
        items={rankings?.tracks}
        params={params}
        periodOverride={periodOverride}
        loading={loading}
      />
    </div>
  );
}

export function TopArtistsWidget({
  items,
  params,
  loading = false,
  periodOverride,
}: {
  items?: Ranking[];
  params: URLSearchParams;
  loading?: boolean;
  periodOverride?: string | null;
}) {
  return (
    <div className="rankings-grid overview-rankings">
      <article className="panel padded widget-top-artists overview-ranking-panel">
        <div className="panel-title">
          <h2>
            Top artists
            {periodOverride && (
              <span
                className="pill widget-period-badge"
                data-period={periodOverride}
              >
                {periodBadgeLabel(periodOverride)}
              </span>
            )}
          </h2>
          <Link to={`/rankings/artists?${context(params)}`}>
            View all artists
          </Link>
        </div>
        <div className="widget-ranking-content">
          {loading ? (
            <RankingsSkeleton count={5} label="Loading top artists…" />
          ) : items && items.length > 0 ? (
            <RankingRows
              bars
              items={items.slice(0, 5)}
              kind="artists"
              params={params}
            />
          ) : (
            <p className="empty">No listens recorded in this period.</p>
          )}
        </div>
      </article>
    </div>
  );
}

export function TopAlbumsWidget({
  items,
  params,
  loading = false,
  periodOverride,
}: {
  items?: Ranking[];
  params: URLSearchParams;
  loading?: boolean;
  periodOverride?: string | null;
}) {
  return (
    <div className="overview-rankings">
      <article className="panel padded widget-top-albums overview-ranking-panel">
        <div className="panel-title">
          <h2>
            Top albums
            {periodOverride && (
              <span
                className="pill widget-period-badge"
                data-period={periodOverride}
              >
                {periodBadgeLabel(periodOverride)}
              </span>
            )}
          </h2>
          <Link to={`/rankings/albums?${context(params)}`}>
            View all albums
          </Link>
        </div>
        <div className="widget-ranking-content">
          {loading ? (
            <RankingsSkeleton count={5} label="Loading top albums…" />
          ) : items && items.length > 0 ? (
            <RankingRows
              bars
              items={items.slice(0, 5)}
              kind="albums"
              params={params}
            />
          ) : (
            <p className="empty">No listens recorded in this period.</p>
          )}
        </div>
      </article>
    </div>
  );
}

export function TopTracksWidget({
  items,
  params,
  loading = false,
  periodOverride,
}: {
  items?: Ranking[];
  params: URLSearchParams;
  loading?: boolean;
  periodOverride?: string | null;
}) {
  return (
    <div className="overview-rankings">
      <article className="panel padded widget-top-tracks overview-ranking-panel">
        <div className="panel-title">
          <h2>
            Top tracks
            {periodOverride && (
              <span
                className="pill widget-period-badge"
                data-period={periodOverride}
              >
                {periodBadgeLabel(periodOverride)}
              </span>
            )}
          </h2>
          <Link to={`/rankings/tracks?${context(params)}`}>
            View all tracks
          </Link>
        </div>
        <div className="widget-ranking-content">
          {loading ? (
            <RankingsSkeleton count={5} label="Loading top tracks…" />
          ) : items && items.length > 0 ? (
            <RankingRows
              bars
              items={items.slice(0, 5)}
              kind="tracks"
              params={params}
            />
          ) : (
            <p className="empty">No listens recorded in this period.</p>
          )}
        </div>
      </article>
    </div>
  );
}

export function ActivityChartWidget({
  params,
  visible,
  version,
  periodOverride,
}: {
  params: URLSearchParams;
  visible: boolean;
  version: number;
  periodOverride?: string | null;
}) {
  return (
    <Chart
      params={params}
      visible={visible}
      version={version}
      periodOverride={periodOverride}
    />
  );
}

export function RecentListensWidget({
  recent,
  preferences,
  params,
  periodOverride,
  loading = false,
}: {
  recent?: Dashboard["recent"];
  loading?: boolean;
  preferences: Preferences;
  params: URLSearchParams;
  periodOverride?: string | null;
}) {
  const needsFetch = recent === undefined;
  const historyParams = useMemo(() => {
    if (!needsFetch) return null;
    const hp = new URLSearchParams(params);
    hp.set("page", "1");
    hp.set("page_size", "10");
    return hp;
  }, [needsFetch, params]);
  const isPreview =
    params.get("track") === "preview" || params.get("artist") === "preview";
  const fetched = useLoad(
    (signal) => api.history(historyParams!, signal),
    `recent-widget:${historyParams?.toString()}:${preferences.version}`,
    needsFetch && !isPreview,
    undefined,
    true,
    `recent-widget:${entityScopeKey(params)}`,
  );
  useReportRefreshing(needsFetch && fetched.loading && fetched.data !== null);
  const items = (
    recent !== undefined ? recent : fetched.data?.items || []
  ).slice(0, 5);
  const isLoading = loading || (needsFetch && fetched.loading && !fetched.data);

  return (
    <article className="panel padded widget-recent-listens">
      <div className="panel-title">
        <h2>
          Recent listening
          {periodOverride && (
            <span
              className="pill widget-period-badge"
              data-period={periodOverride}
            >
              {periodBadgeLabel(periodOverride)}
            </span>
          )}
        </h2>
        <Link to={`/history?${context(params)}`}>View history</Link>
      </div>
      <div className="widget-recent-content">
        {isLoading ? (
          <ListenListSkeleton count={5} />
        ) : (
          <ListenList items={items} preferences={preferences} />
        )}
      </div>
    </article>
  );
}

function isGlobalScope(params: URLSearchParams): boolean {
  return (
    !params.get("artist_id") &&
    !params.get("album_id") &&
    !params.get("track_id")
  );
}

export function ListeningCalendarWidget({
  params,
  version,
  periodOverride,
}: {
  params: URLSearchParams;
  version: number;
  periodOverride?: string | null;
}) {
  const [selectedYear, setSelectedYear] = useState<number | null>(null);

  const queryParams = useMemo(() => {
    const p = new URLSearchParams(params);
    if (selectedYear) {
      p.set("year", String(selectedYear));
    }
    return p;
  }, [params, selectedYear]);

  const entityScope = entityScopeKey(queryParams);
  const isGlobal = isGlobalScope(queryParams);
  const result = useLoad(
    (signal) => api.calendar(queryParams, signal),
    `calendar:${queryParams.toString()}:${version}`,
    !hasIncompleteCustomPeriod(queryParams),
    undefined,
    true,
    `calendar:${entityScope}`,
  );
  useReportRefreshing(result.loading && result.data !== null);

  const days = result.data?.days || [];
  const maxCount = useMemo(() => {
    let max = 0;
    for (const d of days) {
      if (d.count > max) max = d.count;
    }
    return max;
  }, [days]);

  const getLevel = (count: number) => {
    if (count <= 0) return 0;
    if (maxCount <= 4) return Math.min(count, 4);
    const ratio = count / maxCount;
    if (ratio <= 0.25) return 1;
    if (ratio <= 0.5) return 2;
    if (ratio <= 0.75) return 3;
    return 4;
  };

  return (
    <article
      className="panel padded widget-listening-calendar"
      aria-label="Listening calendar"
      aria-busy={result.loading && !!result.data ? true : undefined}
    >
      <div className="panel-title">
        <h2>
          Listening calendar
          {periodOverride && (
            <span
              className="pill widget-period-badge"
              data-period={periodOverride}
            >
              {periodBadgeLabel(periodOverride)}
            </span>
          )}
        </h2>
        {result.data && result.data.years.length > 1 && (
          <div
            className="calendar-year-nav"
            role="group"
            aria-label="Year navigation"
          >
            {result.data.years.map((y) => (
              <button
                key={y}
                type="button"
                className={`button secondary-button${(selectedYear ?? result.data?.years[0]) === y ? " active" : ""}`}
                onClick={() => setSelectedYear(y)}
                aria-pressed={(selectedYear ?? result.data?.years[0]) === y}
              >
                {y}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="subtle">
        {isGlobal ? "Listens per day across your archive." : "Listens per day."}
      </p>
      <div className="widget-calendar-content">
        {result.error && <ErrorText>{result.error}</ErrorText>}
        {!result.data && !result.error && (
          <div className="skeleton-container" role="status" aria-busy="true">
            <span className="visually-hidden">Loading calendar…</span>
            <div className="calendar-skeleton">
              <SkeletonBlock width="100%" height={120} borderRadius={6} />
            </div>
          </div>
        )}
        {result.data && result.data.total_listens === 0 && (
          <div className="empty" role="status">
            <p>No listening data in this period.</p>
          </div>
        )}
        {result.data && result.data.total_listens > 0 && (
          <div className="calendar-heatmap-wrapper">
            <div
              className="calendar-heatmap-container"
              tabIndex={0}
              role="region"
              aria-label="Listening heatmap"
            >
              <div className="calendar-heatmap">
                {days.map((day) => {
                  const level = getLevel(day.count);
                  return (
                    <div
                      key={day.date}
                      className={`calendar-cell level-${level}`}
                      title={`${day.date}: ${day.count} ${day.count === 1 ? "listen" : "listens"}`}
                      aria-label={`${day.date}: ${day.count} listens`}
                    />
                  );
                })}
              </div>
            </div>
            <div className="calendar-legend" aria-hidden="true">
              <span className="subtle">Less</span>
              <div className="calendar-cell level-0" />
              <div className="calendar-cell level-1" />
              <div className="calendar-cell level-2" />
              <div className="calendar-cell level-3" />
              <div className="calendar-cell level-4" />
              <span className="subtle">More</span>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

export function ListeningMilestonesWidget({
  params,
  preferences,
  version,
}: {
  params: URLSearchParams;
  preferences: Preferences;
  version: number;
}) {
  const entityScope = entityScopeKey(params);
  const milestoneParams = useMemo(() => {
    const p = new URLSearchParams();
    for (const key of [
      "artist",
      "album",
      "track",
      "kind",
      "id",
      "entity_type",
      "entity_id",
    ]) {
      const val = params.get(key);
      if (val) p.set(key, val);
    }
    return p;
  }, [
    params.get("artist"),
    params.get("album"),
    params.get("track"),
    params.get("kind"),
    params.get("id"),
    params.get("entity_type"),
    params.get("entity_id"),
  ]);
  const isGlobal = isGlobalScope(milestoneParams);
  const result = useLoad(
    (signal) => api.milestones(milestoneParams, signal),
    `milestones:${milestoneParams.toString()}:${version}`,
    true,
    undefined,
    true,
    `milestones:${entityScope}`,
  );
  useReportRefreshing(result.loading && result.data !== null);

  return (
    <article
      className="panel padded widget-listening-milestones"
      aria-label="Listening milestones"
      aria-busy={result.loading && !!result.data ? true : undefined}
    >
      <div className="panel-title">
        <h2>
          Listening milestones
          <span className="pill widget-period-badge all-time">All time</span>
        </h2>
      </div>
      <p className="subtle">
        {isGlobal
          ? "Archive-wide first and last listen, streaks, and thresholds reached."
          : "First and last listen, streaks and thresholds reached."}
      </p>
      <div className="widget-milestones-content">
        {result.error && <ErrorText>{result.error}</ErrorText>}
        {!result.data && !result.error && (
          <div className="skeleton-container" role="status" aria-busy="true">
            <span className="visually-hidden">Loading milestones…</span>
            <div className="milestones-skeleton">
              <SkeletonBlock width="100%" height={80} borderRadius={6} />
              <SkeletonBlock width="100%" height={80} borderRadius={6} />
            </div>
          </div>
        )}
        {result.data && result.data.total_listens === 0 && (
          <div className="empty" role="status">
            <p>No milestones reached yet.</p>
          </div>
        )}
        {result.data && result.data.total_listens > 0 && (
          <div className="milestones-grid">
            <div className="milestones-section">
              <div className="milestones-row">
                {result.data.first_listen && (
                  <div className="milestone-card">
                    <span className="milestone-label">First listen</span>
                    <strong className="milestone-value">
                      {result.data.first_listen.track_title}
                    </strong>
                    <span className="milestone-time subtle">
                      {date(result.data.first_listen.played_at_ms, preferences)}
                    </span>
                  </div>
                )}
                {result.data.last_listen && (
                  <div className="milestone-card">
                    <span className="milestone-label">Last listen</span>
                    <strong className="milestone-value">
                      {result.data.last_listen.track_title}
                    </strong>
                    <span className="milestone-time subtle">
                      {date(result.data.last_listen.played_at_ms, preferences)}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="milestones-section">
              <div className="milestones-row">
                <div className="milestone-card">
                  <span className="milestone-label">Longest streak</span>
                  <strong className="milestone-value tabular-nums">
                    {result.data.longest_streak.days}{" "}
                    {result.data.longest_streak.days === 1 ? "day" : "days"}
                  </strong>
                  {result.data.longest_streak.start_date &&
                    result.data.longest_streak.end_date && (
                      <span className="milestone-time subtle">
                        {result.data.longest_streak.start_date} →{" "}
                        {result.data.longest_streak.end_date}
                      </span>
                    )}
                </div>
                <div className="milestone-card">
                  <span className="milestone-label">Current streak</span>
                  <strong className="milestone-value tabular-nums">
                    {result.data.current_streak.days}{" "}
                    {result.data.current_streak.days === 1 ? "day" : "days"}
                  </strong>
                  {result.data.current_streak.days > 0 ? (
                    <span className="pill streak-active">Active</span>
                  ) : (
                    <span className="milestone-time subtle">
                      No active streak
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="milestones-section thresholds-section">
              <span className="milestone-label">Thresholds reached</span>
              {result.data.thresholds.length === 0 ? (
                <p className="subtle">
                  No thresholds reached yet (first threshold: 10 listens).
                </p>
              ) : (
                <div className="thresholds-chips">
                  {result.data.thresholds.map((t) => (
                    <div key={t.count} className="threshold-chip">
                      <span className="threshold-count tabular-nums">
                        {number.format(t.count)} listens
                      </span>
                      <span className="threshold-date subtle">
                        {date(t.reached_at_ms, preferences)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

export function DiscoveryRatioWidget({
  params,
  version,
  periodOverride,
}: {
  params: URLSearchParams;
  version: number;
  periodOverride?: string | null;
}) {
  const entityScope = entityScopeKey(params);
  const result = useLoad(
    (signal) => api.discoveryRatio(params, signal),
    `discovery-ratio:${params}:${version}`,
    !hasIncompleteCustomPeriod(params),
    undefined,
    true,
    `discovery-ratio:${entityScope}`,
  );
  useReportRefreshing(result.loading && result.data !== null);

  return (
    <article
      className="panel padded widget-discovery-ratio"
      aria-label="New vs repeat listens"
    >
      <div className="panel-title">
        <h2>
          New vs repeat listens
          {periodOverride && (
            <span
              className="pill widget-period-badge"
              data-period={periodOverride}
            >
              {periodBadgeLabel(periodOverride)}
            </span>
          )}
        </h2>
      </div>
      <p className="subtle">
        Tracks heard for the first time compared with repeat listens.
      </p>
      <div className="widget-discovery-content">
        {result.error && <ErrorText>{result.error}</ErrorText>}
        {!result.data && !result.error && (
          <div className="skeleton-container" role="status" aria-busy="true">
            <span className="visually-hidden">Loading discovery ratio…</span>
            <div className="discovery-ratio-skeleton">
              <div className="skeleton-metrics">
                <SkeletonBlock width="40%" height={38} borderRadius={4} />
                <SkeletonBlock width="25%" height={14} borderRadius={4} />
              </div>
              <SkeletonBlock
                width="100%"
                height={12}
                borderRadius={6}
                style={{ margin: "14px 0 16px" }}
              />
              <div className="skeleton-legend">
                <SkeletonBlock width="35%" height={14} borderRadius={4} />
                <SkeletonBlock width="35%" height={14} borderRadius={4} />
              </div>
            </div>
          </div>
        )}
        {result.data && result.data.total === 0 && (
          <div className="empty" role="status">
            <p>No listening data in this period.</p>
          </div>
        )}
        {result.data && result.data.total > 0 && (
          <div className="discovery-ratio-content">
            <div className="discovery-ratio-metrics">
              <div className="stat">
                <span className="stat-number tabular-nums">
                  {Math.round(result.data.discovery_percent)}%
                </span>
                <span className="stat-label">new discoveries</span>
              </div>
              <div className="stat-secondary">
                <span className="tabular-nums">
                  {100 - Math.round(result.data.discovery_percent)}%
                </span>{" "}
                <span className="subtle">repeats</span>
              </div>
            </div>

            <div
              className="discovery-ratio-bar"
              role="progressbar"
              aria-valuenow={Math.round(result.data.discovery_percent)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Discovery ratio: ${Math.round(result.data.discovery_percent)}% new discoveries, ${100 - Math.round(result.data.discovery_percent)}% repeats`}
            >
              <div
                className="discovery-ratio-segment discoveries"
                style={{ width: `${result.data.discovery_percent}%` }}
                title={`New discoveries: ${result.data.discoveries} (${result.data.discovery_percent.toFixed(1)}%)`}
              />
              <div
                className="discovery-ratio-segment repeats"
                style={{ width: `${100 - result.data.discovery_percent}%` }}
                title={`Repeats: ${result.data.repeats} (${(100 - result.data.discovery_percent).toFixed(1)}%)`}
              />
            </div>

            <div className="discovery-ratio-legend">
              <div className="discovery-legend-item">
                <span
                  className="legend-indicator discoveries"
                  aria-hidden="true"
                />
                <span className="legend-label">New discoveries:</span>
                <span className="legend-count tabular-nums">
                  {number.format(result.data.discoveries)}
                </span>
                <span className="legend-percent tabular-nums">
                  ({result.data.discovery_percent.toFixed(1)}%)
                </span>
              </div>
              <div className="discovery-legend-item">
                <span className="legend-indicator repeats" aria-hidden="true" />
                <span className="legend-label">Repeats:</span>
                <span className="legend-count tabular-nums">
                  {number.format(result.data.repeats)}
                </span>
                <span className="legend-percent tabular-nums">
                  ({(100 - result.data.discovery_percent).toFixed(1)}%)
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

const MONTH_DAY_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

function formatMonthDay(monthDay: string): string {
  const parts = monthDay.split("-");
  if (parts.length !== 2) return monthDay;
  const month = Number(parts[0]);
  const day = Number(parts[1]);
  if (!Number.isFinite(month) || !Number.isFinite(day)) return monthDay;
  return MONTH_DAY_FORMATTER.format(new Date(Date.UTC(2000, month - 1, day)));
}

export function OnThisDayWidget({ version }: { version: number }) {
  const result = useLoad<OnThisDay>(
    (signal) => api.onThisDay(signal),
    `on-this-day:${version}`,
    true,
    120_000,
    false,
    "on-this-day",
  );
  useReportRefreshing(result.loading && result.data !== null);
  const loading = result.loading && !result.data;
  const label = result.data ? formatMonthDay(result.data.month_day) : null;

  return (
    <article className="panel padded widget-on-this-day" aria-busy={loading}>
      <div className="panel-title">
        <h2>On this day</h2>
        {label && <span className="subtle">{label}</span>}
      </div>
      <div className="widget-body">
        {result.error && !result.data && <ErrorText>{result.error}</ErrorText>}
        {loading && (
          <div className="on-this-day-loading" role="status">
            <span className="subtle">Loading memories…</span>
          </div>
        )}
        {result.data && result.data.years.length === 0 && (
          <div className="empty-state">
            <p>
              No listens recorded on {label || "today's date"} in previous years
              yet.
            </p>
          </div>
        )}
        {result.data && result.data.years.length > 0 && (
          <ul className="on-this-day-years">
            {result.data.years.map((entry) => {
              const totalMs = entry.actual_ms + entry.estimated_ms;
              const historyUrl = `/history?period=custom&from=${encodeURIComponent(entry.date)}&to=${encodeURIComponent(entry.date)}`;
              return (
                <li key={entry.year} className="on-this-day-year">
                  <div className="on-this-day-year-head">
                    <Link to={historyUrl} className="on-this-day-year-link">
                      <span className="on-this-day-year-num tabular-nums">
                        {entry.year}
                      </span>
                      <span className="on-this-day-year-stats subtle tabular-nums">
                        {number.format(entry.listens)}{" "}
                        {entry.listens === 1 ? "listen" : "listens"}
                        {totalMs > 0 ? ` · ${duration(totalMs, true)}` : ""}
                      </span>
                      <Icon>arrow_forward</Icon>
                    </Link>
                  </div>
                  {(entry.top_artists.length > 0 ||
                    entry.top_tracks.length > 0) && (
                    <div className="on-this-day-highlights">
                      {entry.top_artists.length > 0 && (
                        <div className="on-this-day-group">
                          <span className="on-this-day-group-label subtle">
                            Top artists
                          </span>
                          <div className="on-this-day-chips">
                            {entry.top_artists.map((artist) => (
                              <Link
                                key={artist.id}
                                to={`/music/artists/${artist.id}`}
                                className="on-this-day-chip"
                              >
                                <span className="on-this-day-chip-name">
                                  {artist.name}
                                </span>
                                <span className="on-this-day-chip-plays subtle tabular-nums">
                                  {number.format(artist.plays)}
                                </span>
                              </Link>
                            ))}
                          </div>
                        </div>
                      )}
                      {entry.top_tracks.length > 0 && (
                        <div className="on-this-day-group">
                          <span className="on-this-day-group-label subtle">
                            Top tracks
                          </span>
                          <div className="on-this-day-chips">
                            {entry.top_tracks.map((track) => (
                              <Link
                                key={track.id}
                                to={`/music/tracks/${track.id}`}
                                className="on-this-day-chip"
                              >
                                <span className="on-this-day-chip-name">
                                  {track.title}
                                </span>
                                <span className="on-this-day-chip-plays subtle tabular-nums">
                                  {number.format(track.plays)}
                                </span>
                              </Link>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </article>
  );
}

function formatRatingValue(rating: number): string {
  return Number.isInteger(rating) ? rating.toFixed(0) : rating.toFixed(1);
}

function RatingBadge({ rating }: { rating: number }) {
  const full = Math.floor(rating);
  const half = rating - full >= 0.5;
  return (
    <span
      className="top-rated-stars"
      aria-label={`${formatRatingValue(rating)} out of 5 stars`}
    >
      <span className="top-rated-star-icons" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((n) => (
          <Icon key={n}>
            {n <= full
              ? "star"
              : n === full + 1 && half
                ? "star_half"
                : "star_border"}
          </Icon>
        ))}
      </span>
      <span className="top-rated-rating-num tabular-nums">
        {formatRatingValue(rating)}
      </span>
    </span>
  );
}

const comparisonDateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function formatComparisonRange(from: string | null, to: string | null): string {
  if (!from || !to) return "";
  const f = comparisonDateFormatter.format(new Date(`${from}T00:00:00Z`));
  if (from === to) return f;
  const t = comparisonDateFormatter.format(new Date(`${to}T00:00:00Z`));
  return `${f} – ${t}`;
}

function ComparisonDeltaBadge({
  delta,
  formatDelta,
}: {
  delta: PeriodComparisonDelta;
  formatDelta: (value: number) => string;
}) {
  const direction =
    delta.delta > 0 ? "up" : delta.delta < 0 ? "down" : "neutral";
  const sign = delta.delta > 0 ? "+" : delta.delta < 0 ? "−" : "";
  const arrow = delta.delta > 0 ? "↑" : delta.delta < 0 ? "↓" : "→";
  const absFormatted = formatDelta(Math.abs(delta.delta));
  const pctText =
    delta.percent === null
      ? delta.delta > 0
        ? "New"
        : "0%"
      : `${delta.percent > 0 ? "+" : delta.percent < 0 ? "−" : ""}${Math.abs(delta.percent).toFixed(1)}%`;

  return (
    <span
      className={`period-delta-badge is-${direction} tabular-nums`}
      aria-label={`${sign}${absFormatted} (${pctText})`}
    >
      <span className="period-delta-arrow" aria-hidden="true">
        {arrow}
      </span>
      <span>{pctText}</span>
    </span>
  );
}

export function TopRatedWidget({ version }: { version: number }) {
  const [kind, setKind] = useState<Kind>("artists");
  const result = useLoad<TopRated>(
    (signal) => api.topRated(signal),
    `top-rated:${version}`,
    true,
    120_000,
    false,
    "top-rated",
  );
  useReportRefreshing(result.loading && result.data !== null);
  const loading = result.loading && !result.data;
  const items: TopRatedItem[] = !result.data
    ? []
    : kind === "artists"
      ? result.data.artists
      : kind === "albums"
        ? result.data.albums
        : result.data.tracks;
  const anyRated = Boolean(
    result.data &&
    (result.data.artists.length > 0 ||
      result.data.albums.length > 0 ||
      result.data.tracks.length > 0),
  );

  return (
    <article className="panel padded widget-top-rated" aria-busy={loading}>
      <div className="panel-title top-rated-header">
        <h2>Top rated</h2>
        <SegmentedControl
          ariaLabel="Top rated category"
          value={kind}
          onChange={setKind}
          options={[
            { value: "artists", label: "Artists" },
            { value: "albums", label: "Albums" },
            { value: "tracks", label: "Tracks" },
          ]}
        />
      </div>
      <div className="widget-body">
        {result.error && !result.data && <ErrorText>{result.error}</ErrorText>}
        {loading && (
          <div className="top-rated-loading" role="status">
            <span className="subtle">Loading ratings…</span>
          </div>
        )}
        {result.data && !anyRated && (
          <div className="empty-state">
            <p>
              No personal ratings yet. Rate artists, albums, or tracks on their
              music pages to see them here.
            </p>
          </div>
        )}
        {result.data && anyRated && items.length === 0 && (
          <div className="empty-state">
            <p>No rated {kind} yet.</p>
          </div>
        )}
        {result.data && items.length > 0 && (
          <ul className="top-rated-list">
            {items.map((item) => (
              <li key={item.id} className="top-rated-item">
                <Link
                  to={`/music/${kind}/${item.id}`}
                  className="top-rated-row"
                >
                  <Cover url={item.cover_url || undefined} />
                  <span className="top-rated-meta">
                    <span className="top-rated-name">{item.name}</span>
                    {item.subtitle && (
                      <span className="top-rated-subtitle subtle">
                        {item.subtitle}
                      </span>
                    )}
                  </span>
                  <span className="top-rated-scores">
                    <RatingBadge rating={item.rating} />
                    <span className="top-rated-plays subtle tabular-nums">
                      {number.format(item.plays)}{" "}
                      {item.plays === 1 ? "play" : "plays"}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}

export function PeriodComparisonWidget({
  params,
  version,
  periodOverride,
}: {
  params: URLSearchParams;
  version: number;
  periodOverride?: string | null;
}) {
  const entityScope = entityScopeKey(params);
  const result = useLoad<PeriodComparison>(
    (signal) => api.periodComparison(params, signal),
    `period-comparison:${params}:${version}`,
    !hasIncompleteCustomPeriod(params),
    undefined,
    true,
    `period-comparison:${entityScope}`,
  );
  useReportRefreshing(result.loading && result.data !== null);

  return (
    <article
      className="panel padded widget-period-comparison"
      aria-label="Period comparison"
      aria-busy={result.loading || undefined}
    >
      <div className="panel-title">
        <h2>
          Period comparison
          {periodOverride && (
            <span
              className="pill widget-period-badge"
              data-period={periodOverride}
            >
              {periodBadgeLabel(periodOverride)}
            </span>
          )}
        </h2>
      </div>
      {result.error && <ErrorText>{result.error}</ErrorText>}
      {!result.data && !result.error && (
        <div className="skeleton-container" role="status" aria-busy="true">
          <span className="visually-hidden">Loading period comparison…</span>
          <div className="period-comparison-grid">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="period-comparison-card">
                <SkeletonBlock width="45%" height={14} borderRadius={4} />
                <SkeletonBlock width="60%" height={28} borderRadius={4} />
                <SkeletonBlock width="70%" height={14} borderRadius={4} />
              </div>
            ))}
          </div>
        </div>
      )}
      {result.data && !result.data.comparable && (
        <div className="empty period-comparison-unbounded" role="status">
          <p>
            {result.data.reason ||
              "Select a bounded period or custom date range to compare against the preceding period."}
          </p>
        </div>
      )}
      {result.data &&
        result.data.comparable &&
        result.data.current &&
        result.data.previous &&
        result.data.deltas && (
          <>
            <p className="subtle period-comparison-ranges">
              <span>
                <strong>Current:</strong>{" "}
                {formatComparisonRange(
                  result.data.current_from,
                  result.data.current_to,
                )}
              </span>
              <span className="period-comparison-vs">vs</span>
              <span>
                <strong>Previous:</strong>{" "}
                {formatComparisonRange(
                  result.data.previous_from,
                  result.data.previous_to,
                )}
              </span>
            </p>
            <div className="period-comparison-grid">
              <div className="period-comparison-card">
                <div className="period-comparison-card-head">
                  <span className="period-comparison-label">Listens</span>
                  <ComparisonDeltaBadge
                    delta={result.data.deltas.listens}
                    formatDelta={(v) => number.format(v)}
                  />
                </div>
                <strong className="period-comparison-value tabular-nums">
                  {number.format(result.data.current.listens)}
                </strong>
                <span className="period-comparison-prev tabular-nums">
                  Previous: {number.format(result.data.previous.listens)}
                </span>
              </div>

              <div className="period-comparison-card">
                <div className="period-comparison-card-head">
                  <span className="period-comparison-label">
                    Listening time{" "}
                    <TimeHelp
                      totals={{
                        actual_ms: result.data.current.actual_ms,
                        estimated_ms: result.data.current.estimated_ms,
                        unknown_durations:
                          result.data.current.unknown_durations,
                      }}
                    />
                  </span>
                  <ComparisonDeltaBadge
                    delta={result.data.deltas.listened_ms}
                    formatDelta={(v) => duration(v, true)}
                  />
                </div>
                <strong className="period-comparison-value tabular-nums">
                  {duration(result.data.current.listened_ms, true)}
                </strong>
                <span className="period-comparison-prev tabular-nums">
                  Previous: {duration(result.data.previous.listened_ms, true)}
                  {result.data.current.unknown_durations > 0 && (
                    <>
                      {" · "}
                      {number.format(
                        result.data.current.unknown_durations,
                      )}{" "}
                      unknown
                    </>
                  )}
                </span>
              </div>

              <div className="period-comparison-card">
                <div className="period-comparison-card-head">
                  <span className="period-comparison-label">Artists</span>
                  <ComparisonDeltaBadge
                    delta={result.data.deltas.artists}
                    formatDelta={(v) => number.format(v)}
                  />
                </div>
                <strong className="period-comparison-value tabular-nums">
                  {number.format(result.data.current.artists)}
                </strong>
                <span className="period-comparison-prev tabular-nums">
                  Previous: {number.format(result.data.previous.artists)}
                </span>
              </div>

              <div className="period-comparison-card">
                <div className="period-comparison-card-head">
                  <span className="period-comparison-label">Tracks</span>
                  <ComparisonDeltaBadge
                    delta={result.data.deltas.tracks}
                    formatDelta={(v) => number.format(v)}
                  />
                </div>
                <strong className="period-comparison-value tabular-nums">
                  {number.format(result.data.current.tracks)}
                </strong>
                <span className="period-comparison-prev tabular-nums">
                  Previous: {number.format(result.data.previous.tracks)}
                </span>
              </div>
            </div>
          </>
        )}
    </article>
  );
}

function TotalsSkeleton() {
  return <TotalsWidget loading ids={false} />;
}

function OverriddenDashboardWidget({
  widget,
  widgetParams,
  preferences,
  visible,
  status,
}: {
  widget: WidgetConfig;
  widgetParams: URLSearchParams;
  preferences: Preferences;
  visible: boolean;
  status: SpotifyStatus | null;
}) {
  const queryParams = useMemo(() => {
    const p = new URLSearchParams(widgetParams);
    p.set("widgets", widget.type);
    return p;
  }, [widgetParams.toString(), widget.type]);

  const result = useLoad<Dashboard>(
    (signal) => api.dashboard(queryParams, signal),
    `dashboard-override:${widget.id}:${queryParams.toString()}:${preferences.version}`,
    visible && !hasIncompleteCustomPeriod(queryParams),
    (status?.sync_seconds || 120) * 1000,
    false,
    `dashboard-override:${widget.id}`,
  );
  useReportRefreshing(result.loading && result.data !== null);

  const loading = !result.data && !result.error;

  if (result.error && !result.data)
    return (
      <article className="panel padded widget-read-error">
        <ErrorText>{result.error}</ErrorText>
      </article>
    );

  switch (widget.type) {
    case "totals":
      return result.data?.totals ? (
        <TotalsWidget
          totals={result.data.totals}
          ids
          periodOverride={widget.periodOverride}
        />
      ) : (
        <TotalsSkeleton />
      );
    case "unified_rankings":
      return (
        <UnifiedRankingsWidget
          rankings={result.data?.rankings}
          params={widgetParams}
          periodOverride={widget.periodOverride}
          loading={loading}
        />
      );
    case "top_artists":
      return (
        <TopArtistsWidget
          items={result.data?.rankings?.artists}
          params={widgetParams}
          loading={loading}
          periodOverride={widget.periodOverride}
        />
      );
    case "top_albums":
      return (
        <TopAlbumsWidget
          items={result.data?.rankings?.albums}
          params={widgetParams}
          loading={loading}
          periodOverride={widget.periodOverride}
        />
      );
    case "top_tracks":
      return (
        <TopTracksWidget
          items={result.data?.rankings?.tracks}
          params={widgetParams}
          loading={loading}
          periodOverride={widget.periodOverride}
        />
      );
    case "recent_listens":
      return (
        <RecentListensWidget
          recent={result.data?.recent}
          loading={loading}
          preferences={preferences}
          params={widgetParams}
          periodOverride={widget.periodOverride}
        />
      );
    default:
      return null;
  }
}

const OVERRIDE_PERIOD_OPTIONS: [string, string][] = [
  ["", "Eredita globale"],
  ...(periods as [string, string][]),
];

function isTimeSensitiveWidget(type: string): boolean {
  return (
    type !== "now_playing" &&
    type !== "listening_milestones" &&
    type !== "on_this_day" &&
    type !== "top_rated"
  );
}

function getWidgetParams(
  params: URLSearchParams,
  periodOverride?: string | null,
): URLSearchParams {
  const wp = new URLSearchParams(params);
  if (periodOverride) {
    wp.set("period", periodOverride);
    wp.delete("from");
    wp.delete("to");
    wp.delete("bucket");
    wp.delete("bucket_start");
  }
  return wp;
}

function reorderWidgets(widgets: WidgetConfig[], from: number, to: number) {
  if (to < 0 || to >= widgets.length || from === to) return widgets;
  const copy = [...widgets];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

export type TemplateKind = "home" | "artist" | "album" | "track";

function headerGeometry(size: HeaderSize): { scale: number; maxShare: number } {
  switch (size) {
    case "small":
      // The CSS compacts the whole introduction; the cover just matches the
      // resulting height, so no gap is left under the photo.
      return { scale: 1, maxShare: 0.34 };
    case "large":
      return { scale: 1.3, maxShare: 0.48 };
    case "xlarge":
      return { scale: 1.6, maxShare: 0.55 };
    default:
      return { scale: 1, maxShare: 0.42 };
  }
}

const HEADER_SIZE_OPTIONS: {
  value: HeaderSize;
  label: string;
  shortLabel: string;
}[] = [
  { value: "small", label: "Small", shortLabel: "S" },
  { value: "medium", label: "Medium", shortLabel: "M" },
  { value: "large", label: "Large", shortLabel: "L" },
  { value: "xlarge", label: "Extra large", shortLabel: "XL" },
];

export const DEFAULT_ARTIST_LAYOUT: DashboardLayout = {
  version: 0,
  widgets: [
    { id: "totals", type: "totals", colSpan: 6 },
    { id: "activity_chart", type: "activity_chart", colSpan: 6 },
    { id: "listening_patterns", type: "listening_patterns", colSpan: 6 },
    { id: "top_albums", type: "top_albums", colSpan: 3 },
    { id: "top_tracks", type: "top_tracks", colSpan: 3 },
    { id: "history", type: "history", colSpan: 6 },
  ],
};

export const DEFAULT_ALBUM_LAYOUT: DashboardLayout = {
  version: 0,
  widgets: [
    { id: "totals", type: "totals", colSpan: 6 },
    { id: "activity_chart", type: "activity_chart", colSpan: 6 },
    { id: "listening_patterns", type: "listening_patterns", colSpan: 6 },
    { id: "top_tracks", type: "top_tracks", colSpan: 6 },
    { id: "history", type: "history", colSpan: 6 },
  ],
};

export const DEFAULT_TRACK_LAYOUT: DashboardLayout = {
  version: 0,
  widgets: [
    { id: "totals", type: "totals", colSpan: 6 },
    { id: "activity_chart", type: "activity_chart", colSpan: 6 },
    { id: "listening_patterns", type: "listening_patterns", colSpan: 6 },
    { id: "history", type: "history", colSpan: 6 },
  ],
};

export function isWidgetAllowedForTemplate(
  type: string,
  template: TemplateKind,
): boolean {
  switch (template) {
    case "home":
      return [
        "totals",
        "unified_rankings",
        "top_artists",
        "top_albums",
        "top_tracks",
        "activity_chart",
        "recent_listens",
        "listening_patterns",
        "now_playing",
        "discovery_ratio",
        "listening_calendar",
        "listening_milestones",
        "on_this_day",
        "top_rated",
        "period_comparison",
      ].includes(type);
    case "artist":
      return [
        "totals",
        "activity_chart",
        "listening_patterns",
        "top_albums",
        "top_tracks",
        "history",
        "recent_listens",
        "discovery_ratio",
        "listening_calendar",
        "listening_milestones",
      ].includes(type);
    case "album":
      return [
        "totals",
        "activity_chart",
        "listening_patterns",
        "top_tracks",
        "history",
        "recent_listens",
        "discovery_ratio",
        "listening_calendar",
        "listening_milestones",
      ].includes(type);
    case "track":
      return [
        "totals",
        "activity_chart",
        "listening_patterns",
        "history",
        "recent_listens",
        "listening_calendar",
        "listening_milestones",
      ].includes(type);
  }
}

export function useLayoutEditor({
  template,
  defaultLayout,
  initialEditing = false,
  visible = true,
  onSaved,
  onCancel,
}: {
  template: TemplateKind;
  defaultLayout: DashboardLayout;
  initialEditing?: boolean;
  visible?: boolean;
  onSaved?: (saved: DashboardLayout) => void;
  onCancel?: () => void;
}) {
  const layoutResult = useLoad<DashboardLayout>(
    () => api.dashboardLayout(template === "home" ? undefined : template),
    `dashboard-layout:${template}`,
    visible,
    undefined,
    true,
  );

  const [editing, setEditing] = useState(initialEditing);
  const [layout, setLayout] = useState<DashboardLayout>(defaultLayout);
  const [savedLayout, setSavedLayout] = useState<DashboardLayout | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);

  const isDirty = useMemo(() => {
    if (!savedLayout) return false;
    return JSON.stringify(layout) !== JSON.stringify(savedLayout);
  }, [layout, savedLayout]);

  const hasLoadedInitialRef = useRef(false);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  useEffect(() => {
    if (!layoutResult.data) return;
    const remote = layoutResult.data;
    setSavedLayout((prev) => {
      if (!prev || remote.version > prev.version) {
        if (!hasLoadedInitialRef.current) {
          hasLoadedInitialRef.current = true;
          if (!isDirtyRef.current) {
            setLayout(remote);
          }
        } else if (!isDirtyRef.current && !editingRef.current) {
          setLayout(remote);
        }
        return remote;
      }
      return prev;
    });
  }, [layoutResult.data]);

  useEffect(() => {
    if (!editing || !isDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [editing, isDirty]);

  const handleStartEditing = () => {
    setEditing(true);
    setSaveError(null);
  };

  const handleCancel = () => {
    if (isDirty) {
      if (
        !window.confirm(
          "You have unsaved changes to this layout. Discard them?",
        )
      ) {
        return;
      }
    }
    setEditing(false);
    setLayout(savedLayout || defaultLayout);
    setSaveError(null);
    onCancel?.();
  };

  const handleReset = () => {
    setLayout({
      version: layout.version,
      widgets: structuredClone(defaultLayout.widgets),
    });
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await api.saveDashboardLayout(
        layout,
        template === "home" ? undefined : template,
      );
      setLayout(saved);
      setSavedLayout(saved);
      setEditing(false);
      onSaved?.(saved);
    } catch (e: any) {
      setSaveError(e.message || "Failed to save dashboard layout.");
    } finally {
      setSaving(false);
    }
  };

  const cycleSpan = (id: string) => {
    setLayout((prev) => {
      const spans: (2 | 3 | 4 | 6)[] = [2, 3, 4, 6];
      return {
        ...prev,
        widgets: prev.widgets.map((w) => {
          if (w.id !== id) return w;
          const next = spans[(spans.indexOf(w.colSpan) + 1) % spans.length];
          return { ...w, colSpan: next };
        }),
      };
    });
  };

  const removeWidget = (id: string) => {
    setLayout((prev) => ({
      ...prev,
      widgets: prev.widgets.filter((w) => w.id !== id),
    }));
  };

  const moveWidget = (index: number, delta: number) => {
    setLayout((prev) => ({
      ...prev,
      widgets: reorderWidgets(prev.widgets, index, index + delta),
    }));
  };

  const addWidget = (item: (typeof CATALOG_ITEMS)[number]) => {
    let span: 2 | 3 | 4 | 6 = item.defaultSpan;
    if (
      template === "artist" &&
      (item.type === "top_albums" || item.type === "top_tracks")
    ) {
      span = 3;
    } else if (template === "album" && item.type === "top_tracks") {
      span = 6;
    }
    setLayout((prev) => ({
      ...prev,
      widgets: [
        ...prev.widgets,
        {
          id: item.type,
          type: item.type,
          colSpan: span,
        },
      ],
    }));
    setCatalogOpen(false);
  };

  const setHeaderSize = (size: HeaderSize) => {
    setLayout((prev) => ({
      version: prev.version,
      widgets: prev.widgets,
      ...(size === "medium" ? {} : { headerSize: size }),
    }));
  };

  return {
    editing,
    setEditing,
    layout,
    setLayout,
    savedLayout,
    saving,
    saveError,
    catalogOpen,
    setCatalogOpen,
    isDirty,
    handleStartEditing,
    handleCancel,
    handleReset,
    handleSave,
    cycleSpan,
    removeWidget,
    moveWidget,
    addWidget,
    setHeaderSize,
    layoutResult,
  };
}

export function DashboardEditToolbar({
  template,
  saving,
  saveError,
  headerSize,
  onHeaderSizeChange,
  onAddWidget,
  onReset,
  onCancel,
  onSave,
}: {
  template: TemplateKind;
  saving: boolean;
  saveError: string | null;
  headerSize?: HeaderSize;
  onHeaderSizeChange?: (size: HeaderSize) => void;
  onAddWidget: () => void;
  onReset: () => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const ariaLabel =
    template === "home"
      ? "Customize dashboard"
      : template === "artist"
        ? "Customize artist template"
        : template === "album"
          ? "Customize album template"
          : "Customize track template";
  return (
    <div
      className="dashboard-edit-toolbar panel padded"
      role="toolbar"
      aria-label={ariaLabel}
    >
      <div className="dashboard-edit-actions">
        <button
          type="button"
          className="button secondary customize-template-button"
          disabled={saving}
          onClick={onAddWidget}
        >
          <Icon>add</Icon> Add widget
        </button>
        <button
          type="button"
          className="button secondary"
          disabled={saving}
          onClick={onReset}
        >
          <Icon>restart_alt</Icon> Reset to default
        </button>
        <button
          type="button"
          className="button secondary"
          disabled={saving}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="button primary"
          onClick={onSave}
          disabled={saving}
        >
          <Icon>check</Icon> Save layout
        </button>
        {template !== "home" && onHeaderSizeChange && (
          <div className="dashboard-header-size">
            <span className="dashboard-header-size-label" aria-hidden="true">
              Header size
            </span>
            <SegmentedControl
              ariaLabel="Header size"
              value={headerSize ?? "medium"}
              onChange={onHeaderSizeChange}
              options={HEADER_SIZE_OPTIONS}
              disabled={saving}
            />
          </div>
        )}
      </div>
      {template === "artist" && (
        <p className="dashboard-edit-notice">
          <Icon>info</Icon> Editing the artist template. Widget changes apply to
          every artist page; header size applies to all music pages.
        </p>
      )}
      {template === "album" && (
        <p className="dashboard-edit-notice">
          <Icon>info</Icon> Editing the album template. Widget changes apply to
          every album page; header size applies to all music pages.
        </p>
      )}
      {template === "track" && (
        <p className="dashboard-edit-notice">
          <Icon>info</Icon> Editing the track template. Widget changes apply to
          every track page; header size applies to all music pages.
        </p>
      )}
      {saving && (
        <span className="visually-hidden" role="status">
          Saving…
        </span>
      )}
      {saveError && <ErrorText>{saveError}</ErrorText>}
    </div>
  );
}

export function WidgetCatalogDialog({
  open,
  onClose,
  template,
  widgets,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  template: TemplateKind;
  widgets: WidgetConfig[];
  onAdd: (item: (typeof CATALOG_ITEMS)[number]) => void;
}) {
  const catalogDialogRef = useRef<HTMLDialogElement>(null);
  const catalogTitleId = useId();
  const catalogDismiss = useDialogLightDismiss(catalogDialogRef, onClose);

  useEffect(() => {
    const dialog = catalogDialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else {
      if (dialog.open) {
        dialog.close();
      }
    }
  }, [open]);

  const availableItems = CATALOG_ITEMS.filter(
    (item) =>
      isWidgetAllowedForTemplate(item.type, template) &&
      !widgets.some((w) => w.type === item.type),
  );
  const catalogName = (item: (typeof CATALOG_ITEMS)[number]) =>
    template === "album" && item.type === "top_tracks"
      ? "Album tracks"
      : item.name;

  return (
    <dialog
      ref={catalogDialogRef}
      className="modal widget-catalog-dialog"
      aria-labelledby={catalogTitleId}
      {...catalogDismiss}
      onClose={onClose}
    >
      <div className="dialog-header">
        <h2 id={catalogTitleId}>Add widget</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close catalog"
          onClick={onClose}
        >
          <Icon>close</Icon>
        </button>
      </div>
      {availableItems.length === 0 ? (
        <p>Every available widget is already on this page.</p>
      ) : (
        <div className="catalog-items-grid">
          {availableItems.map((item) => (
            <div key={item.type} className="panel padded catalog-item-card">
              <div className="catalog-item-info">
                <h3>{catalogName(item)}</h3>
                <p>{item.description}</p>
                <small>
                  Width:{" "}
                  {template === "artist" &&
                  (item.type === "top_albums" || item.type === "top_tracks")
                    ? 3
                    : template === "album" && item.type === "top_tracks"
                      ? 6
                      : item.defaultSpan}{" "}
                  of 6 columns
                </small>
              </div>
              <button
                type="button"
                className="button secondary"
                aria-label={`Add ${catalogName(item)}`}
                onClick={() => onAdd(item)}
              >
                <Icon>add</Icon> Add
              </button>
            </div>
          ))}
        </div>
      )}
    </dialog>
  );
}

export function WidgetEditControls({
  widget,
  index,
  totalWidgets,
  saving,
  onMove,
  onCycleSpan,
  onRemove,
  onChangePeriod,
}: {
  widget: WidgetConfig;
  index: number;
  totalWidgets: number;
  saving: boolean;
  onMove: (index: number, delta: number) => void;
  onCycleSpan: (id: string) => void;
  onRemove: (id: string) => void;
  onChangePeriod?: (period: string | undefined) => void;
}) {
  return (
    <div className="widget-edit-controls">
      <button
        type="button"
        className="widget-control widget-drag-handle"
        disabled={saving}
        title="Drag to reorder"
        aria-label="Move widget"
        draggable={!saving}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", String(index));
          e.dataTransfer.effectAllowed = "move";
        }}
      >
        <Icon>drag_indicator</Icon>
      </button>
      <button
        type="button"
        className="widget-control widget-move-up"
        title="Move earlier"
        aria-label="Move widget earlier"
        disabled={saving || index === 0}
        onClick={() => onMove(index, -1)}
      >
        <Icon>arrow_upward</Icon>
      </button>
      <button
        type="button"
        className="widget-control widget-move-down"
        title="Move later"
        aria-label="Move widget later"
        disabled={saving || index === totalWidgets - 1}
        onClick={() => onMove(index, 1)}
      >
        <Icon>arrow_downward</Icon>
      </button>
      <button
        type="button"
        className="widget-control widget-span-button"
        title={`Width: ${widget.colSpan} of 6 columns. Click to change.`}
        aria-label={`Width: ${widget.colSpan} of 6 columns`}
        disabled={saving}
        onClick={() => onCycleSpan(widget.id)}
      >
        <Icon>view_column</Icon>
        <span>{widget.colSpan}/6</span>
      </button>
      {isTimeSensitiveWidget(widget.type) && onChangePeriod && (
        <div className="widget-period-override-control">
          <Select
            aria-label="Widget period"
            disabled={saving}
            value={widget.periodOverride || ""}
            onChange={(val) => onChangePeriod(val || undefined)}
          >
            {OVERRIDE_PERIOD_OPTIONS.map(([val, label]) => (
              <option key={val} value={val}>
                {label}
              </option>
            ))}
          </Select>
        </div>
      )}
      <button
        type="button"
        className="widget-control widget-remove-button"
        title="Remove widget"
        aria-label="Remove widget"
        disabled={saving}
        onClick={() => onRemove(widget.id)}
      >
        <Icon>close</Icon>
      </button>
    </div>
  );
}

function OverriddenArtistTotalsWidget({
  kind,
  id,
  widgetParams,
  periodOverride,
}: {
  kind: Kind;
  id: string;
  widgetParams: URLSearchParams;
  periodOverride?: string;
}) {
  const isPreview = id === "preview";
  const result = useLoad(
    (signal) => api.music(kind, id, widgetParams, signal),
    `music-totals-override:${kind}:${id}:${widgetParams.toString()}`,
    !isPreview && !hasIncompleteCustomPeriod(widgetParams),
    undefined,
    false,
    `music-totals-override:${kind}:${id}`,
  );
  useReportRefreshing(result.loading && result.data !== null);
  if (isPreview) {
    return (
      <TotalsWidget
        totals={{
          records: 0,
          listens: 0,
          tracks: 0,
          actual_ms: 0,
          estimated_ms: 0,
          unknown_durations: 0,
        }}
        ids
        periodOverride={periodOverride}
        showTracks={kind !== "tracks"}
      />
    );
  }
  if (result.error && !result.data) {
    return (
      <article className="panel padded widget-read-error">
        <ErrorText>{result.error}</ErrorText>
      </article>
    );
  }
  if (!result.data) return <TotalsSkeleton />;
  return (
    <TotalsWidget
      totals={result.data.totals}
      ids
      periodOverride={periodOverride}
      showTracks={kind !== "tracks"}
    />
  );
}

export function Overview({
  preferences,
  visible,
  status,
}: {
  preferences: Preferences;
  visible: boolean;
  status: SpotifyStatus | null;
}) {
  const selection = useSelection(visible, preferences.initial_period),
    { params } = selection;
  const topbarEditButtonRef = useRef<HTMLButtonElement>(null);
  const setTopbarCustomize = useTopbarCustomize();

  const focusEditButton = () => {
    topbarEditButtonRef.current?.focus();
    requestAnimationFrame(() => topbarEditButtonRef.current?.focus());
  };

  const layoutEditor = useLayoutEditor({
    template: "home",
    defaultLayout: DEFAULT_V1_LAYOUT,
    visible,
    onCancel: focusEditButton,
    onSaved: focusEditButton,
  });

  const startOverviewEdit = useRef(layoutEditor.handleStartEditing);
  startOverviewEdit.current = layoutEditor.handleStartEditing;

  useEffect(() => {
    if (!visible) return;
    setTopbarCustomize({
      ariaLabel: "Customize",
      controls: "dashboard-grid",
      pressed: layoutEditor.editing,
      disabled: layoutEditor.saving,
      buttonRef: topbarEditButtonRef,
      onClick: () => startOverviewEdit.current(),
    });
  }, [visible, layoutEditor.editing, layoutEditor.saving, setTopbarCustomize]);

  useEffect(
    () => () => setTopbarCustomize(null),
    [visible, setTopbarCustomize],
  );

  const requestedWidgets = useMemo(() => {
    return Array.from(
      new Set(
        layoutEditor.layout.widgets
          .filter((w) => !w.periodOverride)
          .map((w) => w.type),
      ),
    ).join(",");
  }, [layoutEditor.layout.widgets]);

  const dashboardParams = useMemo(() => {
    const p = new URLSearchParams(params);
    if (requestedWidgets) {
      p.set("widgets", requestedWidgets);
    }
    return p;
  }, [params, requestedWidgets]);

  const result = useLoad<Dashboard>(
    (signal) => api.dashboard(dashboardParams, signal),
    `${dashboardParams}:${preferences.version}`,
    visible &&
      requestedWidgets.length > 0 &&
      !hasIncompleteCustomPeriod(dashboardParams),
    (status?.sync_seconds || 120) * 1000,
    false,
    "overview",
  );
  const [refreshingIds, setRefreshingIds] = useState<Record<string, boolean>>(
    {},
  );
  const setWidgetRefreshing = useCallback((id: string, busy: boolean) => {
    setRefreshingIds((prev) =>
      Boolean(prev[id]) === busy ? prev : { ...prev, [id]: busy },
    );
  }, []);

  const selfRefreshingById: Record<string, boolean> = {};
  for (const w of layoutEditor.layout.widgets) {
    const isSharedWidget =
      !w.periodOverride &&
      [
        "totals",
        "unified_rankings",
        "top_artists",
        "top_albums",
        "top_tracks",
        "recent_listens",
      ].includes(w.type);
    selfRefreshingById[w.id] =
      (isSharedWidget && result.loading && result.data !== null) ||
      Boolean(refreshingIds[w.id]);
  }
  const coordinatedRefreshing = useCoordinatedRefresh(selfRefreshingById);

  const renderWidgetContent = (widget: WidgetConfig) => {
    const widgetParams = getWidgetParams(params, widget.periodOverride);
    if (widget.periodOverride) {
      switch (widget.type) {
        case "activity_chart":
          return (
            <ActivityChartWidget
              params={widgetParams}
              visible={visible}
              version={preferences.version}
              periodOverride={widget.periodOverride}
            />
          );
        case "listening_patterns":
          return (
            <ListeningPatternsWidget
              params={widgetParams}
              version={preferences.version}
              periodOverride={widget.periodOverride}
            />
          );
        case "discovery_ratio":
          return (
            <DiscoveryRatioWidget
              params={widgetParams}
              version={preferences.version}
              periodOverride={widget.periodOverride}
            />
          );
        case "listening_calendar":
          return (
            <ListeningCalendarWidget
              params={widgetParams}
              version={preferences.version}
              periodOverride={widget.periodOverride}
            />
          );
        case "period_comparison":
          return (
            <PeriodComparisonWidget
              params={widgetParams}
              version={preferences.version}
              periodOverride={widget.periodOverride}
            />
          );
        case "now_playing":
          return <NowPlayingWidget status={status} />;
        case "on_this_day":
          return <OnThisDayWidget version={preferences.version} />;
        case "top_rated":
          return <TopRatedWidget version={preferences.version} />;
        default:
          return (
            <OverriddenDashboardWidget
              widget={widget}
              widgetParams={widgetParams}
              preferences={preferences}
              visible={visible}
              status={status}
            />
          );
      }
    }

    if (
      result.error &&
      !result.data &&
      [
        "totals",
        "unified_rankings",
        "top_artists",
        "top_albums",
        "top_tracks",
        "recent_listens",
      ].includes(widget.type)
    )
      return (
        <article className="panel padded widget-read-error">
          <ErrorText>{result.error}</ErrorText>
        </article>
      );
    const loading = !result.data && !result.error;
    switch (widget.type) {
      case "totals":
        return result.data?.totals ? (
          <TotalsWidget totals={result.data.totals} ids />
        ) : (
          <TotalsSkeleton />
        );
      case "unified_rankings":
        return (
          <UnifiedRankingsWidget
            rankings={result.data?.rankings}
            params={params}
            loading={loading}
          />
        );
      case "top_artists":
        return (
          <TopArtistsWidget
            items={result.data?.rankings?.artists}
            params={params}
            loading={loading}
          />
        );
      case "top_albums":
        return (
          <TopAlbumsWidget
            items={result.data?.rankings?.albums}
            params={params}
            loading={loading}
          />
        );
      case "top_tracks":
        return (
          <TopTracksWidget
            items={result.data?.rankings?.tracks}
            params={params}
            loading={loading}
          />
        );
      case "activity_chart":
        return (
          <ActivityChartWidget
            params={params}
            visible={visible}
            version={preferences.version}
          />
        );
      case "recent_listens":
        return (
          <RecentListensWidget
            recent={result.data?.recent}
            loading={loading}
            preferences={preferences}
            params={params}
          />
        );
      case "listening_patterns":
        return (
          <ListeningPatternsWidget
            params={params}
            version={preferences.version}
          />
        );
      case "now_playing":
        return <NowPlayingWidget status={status} />;
      case "discovery_ratio":
        return (
          <DiscoveryRatioWidget params={params} version={preferences.version} />
        );
      case "listening_calendar":
        return (
          <ListeningCalendarWidget
            params={params}
            version={preferences.version}
          />
        );
      case "listening_milestones":
        return (
          <ListeningMilestonesWidget
            params={params}
            preferences={preferences}
            version={preferences.version}
          />
        );
      case "on_this_day":
        return <OnThisDayWidget version={preferences.version} />;
      case "top_rated":
        return <TopRatedWidget version={preferences.version} />;
      case "period_comparison":
        return (
          <PeriodComparisonWidget
            params={params}
            version={preferences.version}
          />
        );
      default:
        return null;
    }
  };

  if (!visible) return null;

  return (
    <>
      <div className="overview-heading">
        <Heading title="Your listening, at a glance">
          The songs, the repeats, the moments. All yours.
        </Heading>
        <div className="overview-heading-actions">
          <PeriodFilters selection={selection} />
        </div>
      </div>

      {layoutEditor.editing && (
        <DashboardEditToolbar
          template="home"
          saving={layoutEditor.saving}
          saveError={layoutEditor.saveError}
          onAddWidget={() => layoutEditor.setCatalogOpen(true)}
          onReset={layoutEditor.handleReset}
          onCancel={layoutEditor.handleCancel}
          onSave={layoutEditor.handleSave}
        />
      )}

      <WidgetCatalogDialog
        open={layoutEditor.catalogOpen}
        onClose={() => layoutEditor.setCatalogOpen(false)}
        template="home"
        widgets={layoutEditor.layout.widgets}
        onAdd={layoutEditor.addWidget}
      />

      <ErrorText>{result.error || layoutEditor.layoutResult.error}</ErrorText>
      <div
        id="dashboard-grid"
        className={`dashboard-grid${layoutEditor.editing ? " editing" : ""}${result.loading && !result.data ? " skeleton-container" : ""}`}
        aria-busy={result.loading}
      >
        {result.loading && !result.data && (
          <span className="visually-hidden" role="status">
            Loading your archive…
          </span>
        )}
        {layoutEditor.layout.widgets.map((w, index) => {
          const isRefreshing = Boolean(coordinatedRefreshing[w.id]);
          return (
            <div
              key={w.id}
              className={`dashboard-widget span-${w.colSpan}${layoutEditor.editing ? " editing" : ""}${isRefreshing ? " is-refreshing" : ""}`}
              data-widget-id={w.id}
              data-widget-type={w.type}
              data-refreshing={isRefreshing ? "true" : undefined}
              aria-busy={isRefreshing ? "true" : undefined}
              draggable={layoutEditor.editing && !layoutEditor.saving}
              onDragStart={(e) => {
                if (!layoutEditor.editing || layoutEditor.saving) return;
                e.dataTransfer.setData("text/plain", String(index));
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (!layoutEditor.editing || layoutEditor.saving) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
              }}
              onDrop={(e) => {
                if (!layoutEditor.editing || layoutEditor.saving) return;
                e.preventDefault();
                const sourceIndex = parseInt(
                  e.dataTransfer.getData("text/plain"),
                  10,
                );
                if (!isNaN(sourceIndex) && sourceIndex !== index) {
                  layoutEditor.setLayout((prev) => ({
                    ...prev,
                    widgets: reorderWidgets(prev.widgets, sourceIndex, index),
                  }));
                }
              }}
            >
              {layoutEditor.editing && (
                <WidgetEditControls
                  widget={w}
                  index={index}
                  totalWidgets={layoutEditor.layout.widgets.length}
                  saving={layoutEditor.saving}
                  onMove={layoutEditor.moveWidget}
                  onCycleSpan={layoutEditor.cycleSpan}
                  onRemove={layoutEditor.removeWidget}
                  onChangePeriod={(val) => {
                    layoutEditor.setLayout((prev) => ({
                      ...prev,
                      widgets: prev.widgets.map((item) =>
                        item.id === w.id
                          ? { ...item, periodOverride: val }
                          : item,
                      ),
                    }));
                  }}
                />
              )}
              <WidgetRefreshingProvider
                onChange={(busy) => setWidgetRefreshing(w.id, busy)}
              >
                {renderWidgetContent(w)}
              </WidgetRefreshingProvider>
            </div>
          );
        })}
      </div>
    </>
  );
}
export function RankingsPage({
  kind,
  preferences,
  status,
}: {
  kind: Kind;
  preferences: Preferences;
  status: SpotifyStatus | null;
}) {
  const selection = useSelection(true, preferences.initial_period);
  return (
    <>
      <Heading title="Rankings">
        {kind === "artists"
          ? "Your most played artists, combining listens across all their tracks."
          : kind === "albums"
            ? "Your most played albums, combining listens across their tracks."
            : "Your most played tracks, each ranked by its own listens."}
      </Heading>
      <nav className="ranking-categories" aria-label="Ranking categories">
        {kinds.map((k) => (
          <Link
            to={`/rankings/${k}?${context(selection.params)}`}
            key={k}
            aria-current={kind === k ? "page" : undefined}
          >
            <Icon>
              {{ artists: "person", albums: "album", tracks: "music_note" }[k]}
            </Icon>
            <span>
              <strong>{k[0].toUpperCase() + k.slice(1)}</strong>
              <small>
                {
                  {
                    artists: "All tracks per artist",
                    albums: "All tracks per album",
                    tracks: "Individual songs",
                  }[k]
                }
              </small>
            </span>
          </Link>
        ))}
      </nav>
      <SpotifyNotice status={status} preferences={preferences} />
      <div className="ranking-period">
        <PeriodFilters selection={selection} />
        <span className="ranking-help">
          About listening time <TimeHelp />
        </span>
      </div>
      <RankingsPanel
        kind={kind}
        params={selection.params}
        version={preferences.version}
        standalone
      />
    </>
  );
}
function EntityFilter({
  kind,
  id,
  change,
}: {
  kind: "artists" | "albums";
  id: string;
  change: (id: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const optionsId = useId();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 150);
    return () => clearTimeout(timer);
  }, [search]);
  const options = useLoad(
    () => api.choices(kind, query),
    `${kind}:${query}`,
    !!query && !id,
  );
  const chosen = useLoad(
    () => api.music(kind, id, new URLSearchParams()),
    `${kind}:${id}`,
    !!id,
  );
  const [selectedName, setSelectedName] = useState("");
  const showOptions = focused && !id && !!query && query === search.trim();
  return (
    <div
      className="entity-filter"
      ref={container}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setFocused(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          input.current?.focus();
          setFocused(false);
        }
        if (["ArrowDown", "ArrowUp"].includes(event.key)) {
          event.preventDefault();
          setFocused(true);
          const buttons = Array.from(
            container.current?.querySelectorAll<HTMLButtonElement>(
              ".entity-options button",
            ) || [],
          );
          const current = buttons.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          const next =
            current < 0
              ? event.key === "ArrowDown"
                ? 0
                : buttons.length - 1
              : (current +
                  (event.key === "ArrowDown" ? 1 : -1) +
                  buttons.length) %
                buttons.length;
          buttons[next]?.focus();
        }
      }}
    >
      <label>
        {kind === "artists" ? "Artist" : "Album"}
        <span className="entity-field">
          <input
            ref={input}
            type="search"
            aria-label={kind === "artists" ? "Find artist" : "Find album"}
            placeholder={`Find ${kind}`}
            autoComplete="off"
            maxLength={500}
            aria-expanded={showOptions}
            aria-controls={optionsId}
            aria-autocomplete="list"
            readOnly={!!id}
            value={
              id
                ? chosen.data?.name || selectedName || "Selected identity"
                : search
            }
            onFocus={() => setFocused(true)}
            onChange={(event) => setSearch(event.target.value)}
          />
          {id && (
            <button
              type="button"
              className="icon-button"
              aria-label={`Clear ${kind}`}
              onClick={() => {
                change("");
                setSearch("");
                setQuery("");
                setSelectedName("");
                input.current?.focus();
              }}
            >
              <Icon>close</Icon>
            </button>
          )}
        </span>
      </label>
      <ErrorText>{options.error || (id ? chosen.error : "")}</ErrorText>
      {showOptions && (
        <ul
          id={optionsId}
          className="entity-options"
          aria-label={`${kind} matches`}
        >
          {options.data ? (
            <>
              {options.data.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`${item.name}${item.subtitle ? ` · ${item.subtitle}` : ""}`}
                    // Safari does not focus buttons on pointer down. Keep the
                    // input focused until the selection click has been handled.
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setSelectedName(item.name);
                      change(item.id);
                      setSearch("");
                      setQuery("");
                      input.current?.focus();
                      setFocused(false);
                    }}
                  >
                    <strong>{item.name}</strong>
                    {item.subtitle && <small>{item.subtitle}</small>}
                  </button>
                </li>
              ))}
              {!options.data.length && <li>No matches</li>}
              {options.data.length === 50 && (
                <li>
                  Showing 50 matches. Refine your search to narrow the choices.
                </li>
              )}
            </>
          ) : (
            !options.error && (
              <li>
                <SkeletonList count={3} label="Finding matches…" />
              </li>
            )
          )}
        </ul>
      )}
    </div>
  );
}
function TrackScope({ id, clear }: { id: string; clear: () => void }) {
  const result = useLoad(
    () => api.music("tracks", id, new URLSearchParams()),
    id,
  );
  return (
    <div className="track-scope-chip">
      <span className="track-scope-label">Track:</span>
      <Link to={musicLink("tracks", id)}>
        {result.data?.name || "Selected track"}
      </Link>
      <button
        type="button"
        className="track-scope-clear"
        aria-label="Clear track filter"
        title="Clear track filter"
        onClick={clear}
      >
        <Icon>close</Icon>
      </button>
    </div>
  );
}
function historyPeriodSummary(params: URLSearchParams): string {
  const period = params.get("period") || "";
  const from = params.get("from") || "";
  const to = params.get("to") || "";
  const year = params.get("year") || "";
  const month = params.get("month") || "";
  const weekday = params.get("weekday") || "";

  const parts: string[] = [];
  if (period === "custom" || from || to) {
    const fullYear = from.match(/^(\d{4})-01-01$/);
    if (fullYear && to === `${fullYear[1]}-12-31`) {
      parts.push(fullYear[1]);
    } else if (from && to) {
      parts.push(`${from} – ${to}`);
    } else if (from) {
      parts.push(`From ${from}`);
    } else if (to) {
      parts.push(`Through ${to}`);
    } else {
      parts.push("Custom dates");
    }
  } else if (year || month) {
    const monthNum = Number(month);
    const monthLabel =
      month && Number.isInteger(monthNum) && monthNum >= 1 && monthNum <= 12
        ? new Intl.DateTimeFormat("en-GB", {
            month: "long",
            timeZone: "UTC",
          }).format(new Date(Date.UTC(2000, monthNum - 1, 1)))
        : "";
    if (monthLabel && year) parts.push(`${monthLabel} ${year}`);
    else if (year) parts.push(year);
    else if (monthLabel) parts.push(monthLabel);
  } else if (period && period !== "all") {
    parts.push(periodBadgeLabel(period));
  } else if (!weekday) {
    parts.push("All time");
  }
  if (weekday) {
    parts.push(weekday.charAt(0).toUpperCase() + weekday.slice(1));
  }
  return parts.join(" · ");
}
export function HistoryPage({
  preferences,
  visible,
  params: override,
  embedded = false,
  musicKind,
}: {
  preferences: Preferences;
  visible: boolean;
  params?: URLSearchParams;
  embedded?: boolean;
  musicKind?: Kind;
}) {
  const selection = useSelection(visible, preferences.initial_period),
    list = useListPreferences();
  const params = new URLSearchParams(override || selection.params);
  const [filtersOpen, setFiltersOpen] = useBrowserPreference(
    "history-filters-open",
    false,
    isBool,
  );
  const filterAnimation = useRef<Animation | null>(null);
  const filterDetails = useRef<HTMLDetailsElement | null>(null);
  const filtersId = useId();
  useEffect(() => () => filterAnimation.current?.cancel(), []);
  const [draft, setDraft] = useState(params.get("q") || "");
  const search = useSearch();
  useLayoutEffect(() => {
    if (visible) setDraft(params.get("q") || "");
  }, [search, visible]);
  params.set("page_size", String(list.size));
  if (embedded) params.set("page", params.get("history_page") || "1");
  const historyScope = embedded
    ? `embedded:${musicKind || ""}:${params.get("artist") || ""}:${params.get("album") || ""}:${params.get("track") || ""}`
    : "history-page";
  const result = useLoad<History>(
    (signal) => api.history(params, signal),
    `history:${params}:${preferences.version}`,
    visible && !hasIncompleteCustomPeriod(params),
    undefined,
    true,
    historyScope,
  );
  useReportRefreshing(result.loading && result.data !== null);
  const change = (patch: Record<string, string>) =>
    selection.update({
      ...patch,
      history_page: "",
      artists_page: "",
      albums_page: "",
      tracks_page: "",
    });
  function toggleFilters() {
    const details = filterDetails.current;
    if (!details) return;
    const form = details.querySelector("form")!;
    const opening = !filtersOpen;
    const from = details.open ? form.getBoundingClientRect().height : 0;
    filterAnimation.current?.cancel();
    details.open = true;
    const to = opening ? form.scrollHeight : 0;
    setFiltersOpen(opening);
    details.open = true;
    form.style.overflow = "hidden";
    const animation = form.animate(
      [
        { height: `${from}px`, opacity: opening ? 0 : 1 },
        { height: `${to}px`, opacity: opening ? 1 : 0 },
      ],
      {
        duration: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? 0
          : 160,
        easing: "ease-out",
      },
    );
    filterAnimation.current = animation;
    animation.finished
      .then(() => {
        details.open = opening;
        form.style.overflow = "";
        filterAnimation.current = null;
      })
      .catch(() => {});
  }
  if (!visible) return null;
  const trackId = params.get("track");
  const albumId = params.get("album");
  const artistId = params.get("artist");
  const hasDrillDown = Boolean(
    trackId ||
    artistId ||
    albumId ||
    params.get("bucket") ||
    params.get("bucket_start"),
  );
  const showBack = !embedded && (hasDrillDown || hasBackNavigation());
  const backFallback = trackId
    ? musicLink("tracks", trackId, params)
    : albumId
      ? musicLink("albums", albumId, params)
      : artistId
        ? musicLink("artists", artistId, params)
        : "/dashboard";
  const hasActiveChips = Boolean(
    (!embedded && trackId) || params.get("bucket"),
  );
  return (
    <div className={`history-section ${embedded ? "embedded-history" : ""}`}>
      {!embedded && (
        <div className="history-heading">
          <Heading title="Listening history">
            Search and combine period, artist, album and source filters.
          </Heading>
          <div className="history-actions">
            {showBack && <BackButton fallback={backFallback} />}
            <Link className="button secondary" to="/review">
              <Icon>rule</Icon>Review possible duplicates
            </Link>
          </div>
        </div>
      )}
      {hasActiveChips && (
        <div className="history-active-chips">
          {!embedded && trackId && (
            <TrackScope id={trackId} clear={() => change({ track: "" })} />
          )}
          {params.get("bucket") && (
            <div className="segment-filter">
              <Icon>date_range</Icon>
              <span>
                <small>Chart segment:</small>
                <strong>
                  {periodLabel(
                    params.get("bucket_start") || "",
                    params.get("bucket") || "",
                    true,
                  )}
                </strong>
              </span>
              <button
                type="button"
                className="track-scope-clear"
                aria-label="Clear segment"
                title="Clear segment"
                onClick={() => change({ bucket: "", bucket_start: "" })}
              >
                <Icon>close</Icon>
              </button>
            </div>
          )}
        </div>
      )}
      <details
        id={filtersId}
        className="history-filter-disclosure panel"
        ref={(node) => {
          filterDetails.current = node;
          if (node && !filterAnimation.current) node.open = filtersOpen;
        }}
      >
        <summary
          onClick={(event) => {
            event.preventDefault();
            toggleFilters();
          }}
        >
          <Icon>tune</Icon>
          <span>
            <strong>Filters</strong>
            <small>
              {[
                historyPeriodSummary(params),
                params.get("q"),
                params.get("source")?.replaceAll("_", " "),
                params.get("artist") ? "Artist selected" : "",
                params.get("album") ? "Album selected" : "",
                params.get("status") && params.get("status") !== "counted"
                  ? params.get("status")
                  : "Counted listens",
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </span>
          <span className="filter-toggle-label">
            {filtersOpen ? "Hide filters" : "Show filters"}
          </span>
          <Icon>expand_more</Icon>
        </summary>
        <form
          className="history-filters padded"
          aria-label="Listening history filters"
          onSubmit={(e) => {
            e.preventDefault();
            change({ q: draft });
          }}
        >
          {!embedded && <PeriodFilters selection={selection} sort={false} />}
          <div className="history-filter-grid">
            <label className="history-search">
              Search
              <input
                id="history-q"
                type="search"
                value={draft}
                placeholder="Artist, album or track"
                maxLength={500}
                onChange={(e) => {
                  setDraft(e.target.value);
                  // Clearing the field (or its ✕) drops the search at once.
                  if (!e.target.value && params.get("q")) change({ q: "" });
                }}
              />
            </label>
            {!embedded && (
              <>
                <EntityFilter
                  kind="artists"
                  id={params.get("artist") || ""}
                  change={(id) => change({ artist: id })}
                />
                <EntityFilter
                  kind="albums"
                  id={params.get("album") || ""}
                  change={(id) => change({ album: id })}
                />
              </>
            )}
            <label>
              Source
              <Select
                aria-label="Source"
                value={params.get("source") || ""}
                onChange={(value) => change({ source: value })}
              >
                <option value="">All sources</option>
                <option value="spotify_import">Spotify import</option>
                <option value="spotify_api">Spotify collection</option>
                <option value="listenbrainz">ListenBrainz</option>
              </Select>
            </label>
            <label>
              Include
              <Select
                aria-label="Include"
                id={embedded ? undefined : "history-status"}
                value={params.get("status") || "counted"}
                onChange={(value) => change({ status: value })}
              >
                {[
                  ["counted", "Counted listens"],
                  ["all", "All records"],
                  ["short", "Below threshold"],
                  ["actual", "Actual time"],
                  ["estimated", "Estimated / unknown time"],
                  ["review", "Possible duplicates"],
                ].map(([v, t]) => (
                  <option key={v} value={v}>
                    {t}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Order
              <Select
                aria-label="History order"
                value={params.get("order") === "asc" ? "asc" : "desc"}
                onChange={(value) =>
                  change({ order: value === "asc" ? value : "" })
                }
              >
                <option value="desc">Newest first</option>
                <option value="asc">Oldest first</option>
              </Select>
            </label>
            <label className="switch-field">
              <input
                type="checkbox"
                role="switch"
                {...({ switch: "" } as Record<string, string>)}
                className="switch"
                checked={params.get("status") === "all"}
                onChange={(e) =>
                  change({ status: e.target.checked ? "all" : "counted" })
                }
              />
              <span>
                Include short listens
                <small>
                  Plays under 30 seconds stay hidden unless enabled.
                </small>
              </span>
            </label>
          </div>
          <div className="history-filter-actions">
            <button type="submit" className="primary">
              <Icon>search</Icon>Search
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setDraft("");
                change({
                  q: "",
                  source: "",
                  status: "",
                  artist: "",
                  album: "",
                  track: "",
                  bucket: "",
                  bucket_start: "",
                  from: "",
                  to: "",
                  period: "all",
                });
              }}
            >
              Reset
            </button>
          </div>
          <p className="subtle">
            Listens below 30 seconds of actual playback remain archived and are
            excluded from valid-listen statistics. Estimated or unknown time
            alone does not exclude a listen.
          </p>
        </form>
      </details>
      <ErrorText>{result.error}</ErrorText>
      {result.data ? (
        <article className="panel">
          <div className="panel-title history-result-heading">
            <h2 id={embedded ? undefined : "history-total"}>
              {number.format(result.data.total)}{" "}
              {result.data.total === 1 ? "record" : "records"}
            </h2>
          </div>
          <ListenList
            id={embedded ? undefined : "history-list"}
            items={result.data.items}
            preferences={preferences}
            context={musicKind}
          />
          <Pager
            list={list}
            resize={() => change({})}
            total={result.data.total}
            page={result.data.page}
            pageSize={result.data.page_size}
            change={(page) =>
              selection.update(
                { [embedded ? "history_page" : "page"]: String(page) },
                false,
              )
            }
          />
        </article>
      ) : (
        !result.error && <ListenListSkeleton count={5} />
      )}
    </div>
  );
}
export function MusicPage({
  preferences,
  kind,
  id,
}: {
  preferences: Preferences;
  kind: Kind;
  id: string;
}) {
  const isPreview = id === "preview";
  const searchParams = new URLSearchParams(location.search);
  const isInitialEdit =
    searchParams.get("edit") === "template" || searchParams.get("edit") === "1";

  const selection = useSelection(true, preferences.initial_period),
    params = scoped(selection.params, kind, id);

  const isMusicTemplate =
    kind === "artists" || kind === "albums" || kind === "tracks";
  const templateKind: TemplateKind =
    kind === "tracks" ? "track" : kind === "albums" ? "album" : "artist";
  const defaultLayout =
    kind === "tracks"
      ? DEFAULT_TRACK_LAYOUT
      : kind === "albums"
        ? DEFAULT_ALBUM_LAYOUT
        : DEFAULT_ARTIST_LAYOUT;

  const layoutEditor = useLayoutEditor({
    template: templateKind,
    defaultLayout,
    initialEditing: isInitialEdit && isMusicTemplate,
  });

  const dummyTotals: Totals = {
    records: 0,
    listens: 0,
    tracks: 0,
    actual_ms: 0,
    estimated_ms: 0,
    unknown_durations: 0,
  };
  const dummyPreviewPage: MusicPageData = {
    id: "preview",
    name:
      kind === "tracks"
        ? "Preview track"
        : kind === "albums"
          ? "Preview album"
          : "Preview artist",
    kind,
    cover_url: null,
    album_id: null,
    album: null,
    artists:
      kind === "albums"
        ? [{ id: "preview-artist", name: "Preview artist" }]
        : [],
    totals: dummyTotals,
    rank: null,
  };

  const needsTotals = useMemo(() => {
    if (!isMusicTemplate) return true;
    return layoutEditor.layout.widgets.some(
      (w) => w.type === "totals" && !w.periodOverride,
    );
  }, [isMusicTemplate, layoutEditor.layout.widgets]);

  const musicParams = useMemo(() => {
    const p = new URLSearchParams(params);
    if (!needsTotals) {
      p.set("include_totals", "false");
    }
    return p;
  }, [params, needsTotals]);

  const [artVersion, setArtVersion] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    const bump = () => setArtVersion((v) => v + 1);
    window.addEventListener("artwork-updated", bump);
    return () => {
      window.removeEventListener("artwork-updated", bump);
    };
  }, []);

  const apiResult = useLoad(
    (signal) => api.music(kind, id, musicParams, signal),
    `music:${kind}:${id}:${musicParams}:${preferences.version}:${artVersion}`,
    !isPreview && !hasIncompleteCustomPeriod(musicParams),
    undefined,
    true,
    `music:${kind}:${id}`,
  );

  const entityDetails = useLoad(
    () => api.libraryDetails(kind, id),
    `music-details:${kind}:${id}:${artVersion}`,
    !isPreview,
    undefined,
    true,
    `music-details:${kind}:${id}`,
  );

  const result = isPreview
    ? { data: dummyPreviewPage, error: null, loading: false }
    : apiResult;
  const [refreshingIds, setRefreshingIds] = useState<Record<string, boolean>>(
    {},
  );
  const setWidgetRefreshing = useCallback((widgetId: string, busy: boolean) => {
    setRefreshingIds((prev) =>
      Boolean(prev[widgetId]) === busy ? prev : { ...prev, [widgetId]: busy },
    );
  }, []);

  const selfRefreshingById: Record<string, boolean> = {
    __music_rank__: !isPreview && result.loading && result.data !== null,
  };
  for (const w of layoutEditor.layout.widgets) {
    const isSharedWidget =
      !w.periodOverride && w.type === "totals" && !isPreview;
    selfRefreshingById[w.id] =
      (isSharedWidget && result.loading && result.data !== null) ||
      Boolean(refreshingIds[w.id]);
  }
  const coordinatedRefreshing = useCoordinatedRefresh(selfRefreshingById);
  const rankRefreshing = Boolean(coordinatedRefreshing.__music_rank__);

  const headerSize: HeaderSize = layoutEditor.layout.headerSize ?? "medium";
  const introduction = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = introduction.current;
    const header = content?.parentElement;
    if (!content || !header) return;
    const resize = () => {
      // On phones the content box is `display: contents` and the cover size is
      // fixed in CSS, so there is nothing to measure.
      if (getComputedStyle(content).display === "contents") return;
      // Measure the natural height of the introduction children rather than
      // `content` itself, whose `min-height` tracks `--music-artwork-size`.
      // Medium and small keep the cover as tall as the (size-scaled)
      // introduction; large sizes stretch it, and the toolbar still closes
      // the header at the cover's bottom edge when the cover is taller.
      const children = Array.from(content.children);
      const rowGap = parseFloat(getComputedStyle(content).rowGap) || 0;
      const natural =
        children.reduce((sum, child) => {
          const marginTop = parseFloat(getComputedStyle(child).marginTop) || 0;
          return sum + child.getBoundingClientRect().height + marginTop;
        }, 0) +
        rowGap * Math.max(0, children.length - 1);
      const { scale, maxShare } = headerGeometry(headerSize);
      const size = Math.min(natural * scale, header.clientWidth * maxShare);
      const value = Math.round(size) + "px";
      if (header.style.getPropertyValue("--music-artwork-size") !== value)
        header.style.setProperty("--music-artwork-size", value);
    };
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    observer.observe(content);
    observer.observe(header);
    resize();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [result.data?.id, headerSize]);

  // --- Music Page Consultation with Shared Grid Engine ---
  const renderMusicWidgetContent = (widget: WidgetConfig) => {
    const widgetParams = getWidgetParams(params, widget.periodOverride);
    switch (widget.type) {
      case "totals":
        if (widget.periodOverride) {
          if (isPreview) {
            return (
              <TotalsWidget
                totals={dummyTotals}
                ids
                periodOverride={widget.periodOverride}
                showTracks={kind !== "tracks"}
              />
            );
          }
          return (
            <OverriddenArtistTotalsWidget
              kind={kind}
              id={id}
              widgetParams={widgetParams}
              periodOverride={widget.periodOverride}
            />
          );
        }
        return result.data?.totals ? (
          <TotalsWidget
            totals={result.data.totals}
            ids
            showTracks={kind !== "tracks"}
          />
        ) : (
          <TotalsSkeleton />
        );
      case "activity_chart":
        return <Chart params={widgetParams} version={preferences.version} />;
      case "listening_patterns":
        return (
          <ListeningPatterns
            params={widgetParams}
            version={preferences.version}
          />
        );
      case "top_albums":
        return (
          <RankingsPanel
            kind="albums"
            params={widgetParams}
            version={preferences.version}
            title="Albums in this period"
          />
        );
      case "top_tracks":
        if (kind === "albums") {
          return (
            <RankingsPanel
              kind="tracks"
              params={widgetParams}
              title="Album tracks"
              version={preferences.version}
              scrolling
              bars
              linkAlbum={false}
            />
          );
        }
        return (
          <RankingsPanel
            kind="tracks"
            params={widgetParams}
            title="Tracks in this period"
            version={preferences.version}
          />
        );
      case "history":
        return (
          <article
            className="panel padded widget-history"
            aria-label="Listening history"
          >
            <div className="panel-title">
              <h2>Listening history</h2>
            </div>
            <HistoryPage
              preferences={preferences}
              visible
              params={widgetParams}
              embedded
              musicKind={kind}
            />
          </article>
        );
      case "recent_listens":
        return (
          <RecentListensWidget
            recent={undefined}
            loading={false}
            preferences={preferences}
            params={widgetParams}
            periodOverride={widget.periodOverride}
          />
        );
      case "discovery_ratio":
        return (
          <DiscoveryRatioWidget
            params={widgetParams}
            version={preferences.version}
            periodOverride={widget.periodOverride}
          />
        );
      case "listening_calendar":
        return (
          <ListeningCalendarWidget
            params={widgetParams}
            version={preferences.version}
            periodOverride={widget.periodOverride}
          />
        );
      case "listening_milestones":
        return (
          <ListeningMilestonesWidget
            params={widgetParams}
            preferences={preferences}
            version={preferences.version}
          />
        );
      default:
        return null;
    }
  };

  const setTopbarCustomize = useTopbarCustomize();
  const topbarMusicCustomizeRef = useRef<HTMLButtonElement>(null);

  const customizeAriaLabel =
    kind === "tracks"
      ? "Customize track template"
      : kind === "albums"
        ? "Customize album template"
        : "Customize artist template";

  const startMusicEdit = useRef(layoutEditor.handleStartEditing);
  startMusicEdit.current = layoutEditor.handleStartEditing;
  const cancelMusicEdit = useRef(layoutEditor.handleCancel);
  cancelMusicEdit.current = layoutEditor.handleCancel;

  useEffect(() => {
    if (!result.data) {
      setTopbarCustomize(null);
      return;
    }
    setTopbarCustomize({
      ariaLabel: customizeAriaLabel,
      buttonRef: topbarMusicCustomizeRef,
      pressed: layoutEditor.editing,
      disabled: layoutEditor.saving,
      onClick: () =>
        layoutEditor.editing
          ? cancelMusicEdit.current()
          : startMusicEdit.current(),
    });
  }, [
    result.data,
    layoutEditor.editing,
    layoutEditor.saving,
    customizeAriaLabel,
    setTopbarCustomize,
  ]);

  useEffect(() => () => setTopbarCustomize(null), [setTopbarCustomize]);

  return (
    <>
      <ErrorText>{result.error}</ErrorText>
      {result.data ? (
        <div className="music-heading" data-header-size={headerSize}>
          <Cover url={result.data.cover_url} large hero>
            <ArtworkCredits url={result.data.cover_url} />
          </Cover>
          <div className="music-header-content" ref={introduction}>
            <div className="music-title-row">
              <div className="music-title-main">
                <Heading title={result.data.name}>
                  {kind === "albums" && "Album by "}
                  {kind === "tracks" && "Track by "}
                  {result.data.artists.map(
                    (a: { id: string; name: string }, i: number) => (
                      <span key={a.id}>
                        {i > 0 && ", "}
                        <Link to={musicLink("artists", a.id, params)}>
                          {a.name}
                        </Link>
                      </span>
                    ),
                  )}
                  {result.data.album_id && (
                    <>
                      {" "}
                      ·{" "}
                      <Link
                        to={musicLink("albums", result.data.album_id, params)}
                      >
                        {result.data.album}
                      </Link>
                    </>
                  )}
                </Heading>
                <p
                  className={`music-rank${rankRefreshing ? " is-refreshing" : ""}`}
                  data-refreshing={rankRefreshing ? "true" : undefined}
                  aria-busy={rankRefreshing ? "true" : undefined}
                  title={
                    result.data.rank !== null
                      ? `Position ${result.data.rank} by plays in this period`
                      : "No counted plays in this period"
                  }
                >
                  {result.data.rank !== null ? (
                    <>
                      <span className="visually-hidden">Position </span>
                      <span className="music-rank-hash" aria-hidden="true">
                        #
                      </span>
                      {number.format(result.data.rank)}
                      <span className="visually-hidden">
                        {" "}
                        in the ranking by plays for this period
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="visually-hidden">
                        Not ranked: no counted plays in this period
                      </span>
                      <span aria-hidden="true">
                        <span className="music-rank-hash">#</span>-
                      </span>
                    </>
                  )}
                </p>
              </div>
              <BackButton
                fallback={`/rankings/${kind}?${context(selection.params)}`}
              />
            </div>
            {isPreview ? (
              <div className="music-toolbar">
                <div className="music-period">
                  <PeriodFilters selection={selection} />
                </div>
              </div>
            ) : (
              <MusicActions
                kind={kind}
                id={id}
                aside={
                  <div className="music-period">
                    <PeriodFilters selection={selection} />
                  </div>
                }
              >
                <button
                  type="button"
                  className="btn btn-secondary button secondary change-artwork-button"
                  onClick={() => setPickerOpen(true)}
                  aria-label={
                    kind === "tracks"
                      ? "Change release artwork"
                      : "Change artwork"
                  }
                >
                  <Icon>photo_library</Icon>
                  <span className="label-long">
                    {kind === "tracks"
                      ? "Change release artwork"
                      : "Change artwork"}
                  </span>
                  <span className="label-short">Artwork</span>
                </button>
              </MusicActions>
            )}
          </div>
        </div>
      ) : (
        !result.error && <MusicPageSkeleton stats={kind === "tracks" ? 2 : 3} />
      )}

      {pickerOpen && result.data && !isPreview && (
        <ImagePickerModal
          kind={kind}
          id={id}
          entityName={result.data.name}
          customImage={Boolean(entityDetails.data?.custom_image)}
          onClose={() => setPickerOpen(false)}
          onSaved={() => setArtVersion((v) => v + 1)}
        />
      )}

      {layoutEditor.editing && (
        <DashboardEditToolbar
          template={templateKind}
          saving={layoutEditor.saving}
          saveError={layoutEditor.saveError}
          headerSize={headerSize}
          onHeaderSizeChange={layoutEditor.setHeaderSize}
          onAddWidget={() => layoutEditor.setCatalogOpen(true)}
          onReset={layoutEditor.handleReset}
          onCancel={layoutEditor.handleCancel}
          onSave={layoutEditor.handleSave}
        />
      )}

      <WidgetCatalogDialog
        open={layoutEditor.catalogOpen}
        onClose={() => layoutEditor.setCatalogOpen(false)}
        template={templateKind}
        widgets={layoutEditor.layout.widgets}
        onAdd={layoutEditor.addWidget}
      />

      <div
        id="dashboard-grid"
        className={`dashboard-grid${layoutEditor.editing ? " editing" : ""}`}
      >
        {layoutEditor.layout.widgets.length === 0 ? (
          <div className="dashboard-empty-notice panel padded">
            <p>
              No widgets are configured for this template. Select &quot;Add
              widget&quot; to customize the page.
            </p>
          </div>
        ) : (
          layoutEditor.layout.widgets.map((w, index) => {
            const isRefreshing = Boolean(coordinatedRefreshing[w.id]);
            return (
              <div
                key={w.id}
                className={`dashboard-widget span-${w.colSpan}${layoutEditor.editing ? " editing" : ""}${isRefreshing ? " is-refreshing" : ""}`}
                data-widget-id={w.id}
                data-widget-type={w.type}
                data-refreshing={isRefreshing ? "true" : undefined}
                aria-busy={isRefreshing ? "true" : undefined}
                draggable={layoutEditor.editing && !layoutEditor.saving}
                onDragStart={(e) => {
                  if (!layoutEditor.editing || layoutEditor.saving) return;
                  e.dataTransfer.setData("text/plain", String(index));
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => {
                  if (!layoutEditor.editing || layoutEditor.saving) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                }}
                onDrop={(e) => {
                  if (!layoutEditor.editing || layoutEditor.saving) return;
                  e.preventDefault();
                  const sourceIndex = parseInt(
                    e.dataTransfer.getData("text/plain"),
                    10,
                  );
                  if (!isNaN(sourceIndex) && sourceIndex !== index) {
                    layoutEditor.setLayout((prev) => ({
                      ...prev,
                      widgets: reorderWidgets(prev.widgets, sourceIndex, index),
                    }));
                  }
                }}
              >
                {layoutEditor.editing && (
                  <WidgetEditControls
                    widget={w}
                    index={index}
                    totalWidgets={layoutEditor.layout.widgets.length}
                    saving={layoutEditor.saving}
                    onMove={layoutEditor.moveWidget}
                    onCycleSpan={layoutEditor.cycleSpan}
                    onRemove={layoutEditor.removeWidget}
                    onChangePeriod={(val) => {
                      layoutEditor.setLayout((prev) => ({
                        ...prev,
                        widgets: prev.widgets.map((item) =>
                          item.id === w.id
                            ? { ...item, periodOverride: val }
                            : item,
                        ),
                      }));
                    }}
                  />
                )}
                <WidgetRefreshingProvider
                  onChange={(busy) => setWidgetRefreshing(w.id, busy)}
                >
                  {renderMusicWidgetContent(w)}
                </WidgetRefreshingProvider>
              </div>
            );
          })
        )}
      </div>
    </>
  );
}
