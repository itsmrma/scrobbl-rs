// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Paginated rankings for the demo (ticket #340).
 *
 * Mirrors the production consultation boundary (`src/browse.rs`
 * `ranking_page`, `src/ranking-aggregates.sql`, and the shared selection
 * predicate in `src/consultation/selection.rs` + `src/calendar.rs`) over the
 * deterministic synthetic archive (ticket #337):
 *
 * - one pass aggregates the selection per track (counted plays, actual /
 *   estimated milliseconds, unknown-duration counts — unknown `null`
 *   durations never contribute milliseconds and are never coerced to zero);
 * - track aggregates roll up into artists, albums, or tracks (entities with
 *   only below-threshold skips drop out, mirroring `WHERE plays > 0`);
 * - positions use standard competition ranking (`RANK() OVER(ORDER BY
 *   primary DESC)`: 1, 1, 3, ...) over the entire selection before the page
 *   boundary, whatever the display order;
 * - display order is primary, secondary, name (case-insensitive), id — the
 *   same deterministic tie-breaking as the SQL `COLLATE NOCASE` query;
 * - periods filter the assigned calendar exactly like the Rust `Period`
 *   enum: calendar windows bound `local_date` (today / yesterday / week /
 *   last_week / month / last_month / year / last_year, computed from the
 *   archive anchor in the archive timezone), rolling windows bound
 *   `played_at_ms`, and custom `from`/`to` dates are inclusive.
 *
 * Cover URLs keep the production shapes (`/api/v1/artwork/artists/{id}`,
 * `/api/v1/artwork/albums/{albumId}`) so the demo artwork seam resolves
 * them to 512×512 SVG data URLs — data: URLs never taint the canvas, which
 * is what keeps the Collage PNG export clean on every engine.
 *
 * The module is pure: no storage, no network, no clock reads. Every boundary
 * error is an `Error` carrying the exact production `BadRequest` message, so
 * the API stub can reject like the HTTP layer does.
 */
import type {
  Listen,
  Ranking,
  RankingPage,
} from "../../frontend/src/generated";
import type { DemoArchive } from "./archive.ts";

const DAY_MS = 86_400_000;
/** Production clamps the page into 1..1_000_000 (`browse::paging`). */
const MAX_PAGE = 1_000_000;
const PAGE_SIZES = new Set([10, 25, 50, 100]);
/** `db::search_pattern` caps the query at 500 bytes. */
const MAX_QUERY_CHARS = 500;

type Metric = "plays" | "listenedMs";
type RankingKind = "artists" | "albums" | "tracks";

type SelectionWindow =
  | { kind: "all" }
  | { kind: "dates"; from: string | null; through: string | null }
  | { kind: "rolling"; fromMs: number; throughMs: number };

interface RankingFilters {
  primary: Metric;
  secondary: Metric;
  order: "desc" | "asc";
  page: number;
  pageSize: number;
  window: SelectionWindow;
  /** Raw query (the production pattern uses the untrimmed string). */
  query: string | null;
  artistId: string | null;
  albumId: string | null;
  trackId: string | null;
}

/** Per-track aggregate of one selection (`by_track` in the SQL engine). */
interface TrackAggregate {
  title: string;
  albumId: string | null;
  albumName: string | null;
  coverUrl: string | null;
  artists: { id: string; name: string }[];
  plays: number;
  actualMs: number;
  estimatedMs: number;
  unknownDurations: number;
}

/** One ranking row before pagination; `position` is assigned after sorting. */
interface RankingRow {
  id: string;
  name: string;
  subtitle: string | null;
  albumId: string | null;
  coverUrl: string | null;
  plays: number;
  listenedMs: number;
  actualMs: number;
  estimatedMs: number;
  unknownDurations: number;
  position: number;
  trackCount: number;
  singleTrackTitle: string | null;
}

// ---------------------------------------------------------------------------
// Calendar helpers: pure UTC arithmetic over YYYY-MM-DD strings, plus the
// archive's local-date derivation (same Intl logic as ./archive.ts, which is
// intentionally not modified by this ticket).
// ---------------------------------------------------------------------------

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function utcDateStr(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(
    date.getUTCDate(),
  )}`;
}

/** Strict YYYY-MM-DD validation (rejects 2026-02-30 like NaiveDate does). */
function parseCalendarDate(dateStr: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const ms = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return utcDateStr(ms) === dateStr ? dateStr : null;
}

function addDays(dateStr: string, days: number): string {
  return utcDateStr(Date.parse(`${dateStr}T00:00:00Z`) + days * DAY_MS);
}

function firstDayOfMonth(dateStr: string): string {
  return `${dateStr.slice(0, 7)}-01`;
}

/** Week-start date of the week containing dateStr (0 = Monday start). */
function weekStartOf(dateStr: string, weekStart: number): string {
  const utcMid = Date.parse(`${dateStr}T00:00:00Z`);
  const sundayBased = new Date(utcMid).getUTCDay();
  const mondayBased = (sundayBased + 6) % 7;
  const offset = (((mondayBased - weekStart) % 7) + 7) % 7;
  return utcDateStr(utcMid - offset * DAY_MS);
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function datePartsFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = dateFormatters.get(timeZone);
  if (cached) return cached;
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  };
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
  } catch {
    // Unknown zone from a stale overlay: degrade to UTC deterministically.
    formatter = new Intl.DateTimeFormat("en-US", {
      ...options,
      timeZone: "UTC",
    });
  }
  dateFormatters.set(timeZone, formatter);
  return formatter;
}

/** The local calendar date of an instant in the archive timezone. */
function localDateStr(timeZone: string, ms: number): string {
  let year = 1970;
  let month = 1;
  let day = 1;
  for (const part of datePartsFormatter(timeZone).formatToParts(ms)) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

// ---------------------------------------------------------------------------
// Filter parsing: the same validation order and messages as the HTTP
// boundary (kind -> paging -> sort -> order -> selection -> query).
// ---------------------------------------------------------------------------

function isRankingKind(kind: string): kind is RankingKind {
  return kind === "artists" || kind === "albums" || kind === "tracks";
}

function nonEmpty(value: string | null): string | null {
  return value !== null && value.length > 0 ? value : null;
}

function parseSelectionWindow(
  params: URLSearchParams,
  archive: DemoArchive,
): SelectionWindow {
  const period = params.get("period") ?? "all";
  const fromRaw = nonEmpty(params.get("from"));
  const toRaw = nonEmpty(params.get("to"));
  const from = fromRaw === null ? null : parseCalendarDate(fromRaw);
  const to = toRaw === null ? null : parseCalendarDate(toRaw);
  if (fromRaw !== null && from === null)
    throw new Error("Use dates in YYYY-MM-DD format.");
  if (toRaw !== null && to === null)
    throw new Error("Use dates in YYYY-MM-DD format.");
  if (from !== null || to !== null || period === "custom") {
    if (from !== null && to !== null && from > to)
      throw new Error("The end date must be on or after the start date.");
    return { kind: "dates", from, through: to };
  }
  // Calendar windows: the demo "today" is the archive anchor's local date,
  // so relative periods stay stable per visitor until Reset demo.
  const today = localDateStr(archive.timezone, archive.anchorMs);
  switch (period) {
    case "all":
      return { kind: "all" };
    case "today":
      return { kind: "dates", from: today, through: today };
    case "yesterday": {
      const day = addDays(today, -1);
      return { kind: "dates", from: day, through: day };
    }
    case "week":
      return {
        kind: "dates",
        from: weekStartOf(today, archive.weekStart),
        through: today,
      };
    case "last_week": {
      const start = weekStartOf(today, archive.weekStart);
      return {
        kind: "dates",
        from: addDays(start, -7),
        through: addDays(start, -1),
      };
    }
    case "month":
      return { kind: "dates", from: firstDayOfMonth(today), through: today };
    case "last_month": {
      const first = firstDayOfMonth(today);
      return {
        kind: "dates",
        from: firstDayOfMonth(addDays(first, -1)),
        through: addDays(first, -1),
      };
    }
    case "year":
      return {
        kind: "dates",
        from: `${today.slice(0, 4)}-01-01`,
        through: today,
      };
    case "last_year": {
      const year = Number(today.slice(0, 4)) - 1;
      return {
        kind: "dates",
        from: `${year}-01-01`,
        through: `${year}-12-31`,
      };
    }
    case "7d":
    case "30d":
    case "90d":
    case "180d":
    case "365d": {
      // Rolling windows bound played_at_ms, like calendar::filter.
      const days = Number(period.slice(0, -1));
      return {
        kind: "rolling",
        fromMs: archive.anchorMs - days * DAY_MS,
        throughMs: archive.anchorMs,
      };
    }
    default:
      throw new Error("Unknown period.");
  }
}

function parseRankingFilters(
  params: URLSearchParams,
  archive: DemoArchive,
): RankingFilters {
  const pageSize =
    params.get("page_size") === null ? 50 : Number(params.get("page_size"));
  if (!PAGE_SIZES.has(pageSize))
    throw new Error("Choose 10, 25, 50 or 100 results per page.");
  const page = params.get("page") === null ? 1 : Number(params.get("page"));
  if (!Number.isInteger(page)) throw new Error("Choose a valid page number.");

  const sort = params.get("sort") ?? "plays";
  let primary: Metric;
  let secondary: Metric;
  if (sort === "plays") {
    primary = "plays";
    secondary = "listenedMs";
  } else if (sort === "time") {
    primary = "listenedMs";
    secondary = "plays";
  } else {
    throw new Error("Unknown ranking order.");
  }

  const order = params.get("order") ?? "desc";
  if (order !== "desc" && order !== "asc")
    throw new Error("Choose ascending or descending order.");

  const queryRaw = params.get("q");
  let query: string | null = null;
  if (queryRaw !== null && queryRaw.trim().length > 0) {
    if (queryRaw.length > MAX_QUERY_CHARS)
      throw new Error("Search is limited to 500 bytes.");
    query = queryRaw;
  }

  return {
    primary,
    secondary,
    order,
    page: Math.min(MAX_PAGE, Math.max(1, page)),
    pageSize,
    window: parseSelectionWindow(params, archive),
    query,
    artistId: nonEmpty(params.get("artist")),
    albumId: nonEmpty(params.get("album")),
    trackId: nonEmpty(params.get("track")),
  };
}

// ---------------------------------------------------------------------------
// Selection and aggregation
// ---------------------------------------------------------------------------

function inWindow(
  listen: Listen,
  window: SelectionWindow,
  anchorMs: number,
): boolean {
  // The archive never posts a listen after its anchor; the guard mirrors the
  // production "played_at_ms <= now" clause for honesty.
  if (listen.played_at_ms > anchorMs) return false;
  if (window.kind === "all") return true;
  if (window.kind === "rolling")
    return (
      listen.played_at_ms >= window.fromMs &&
      listen.played_at_ms <= window.throughMs
    );
  if (window.from !== null && listen.local_date < window.from) return false;
  if (window.through !== null && listen.local_date > window.through)
    return false;
  return true;
}

/** SQLite LIKE '%q%' semantics: case-insensitive substring over name fields. */
function matchesQuery(listen: Listen, query: string): boolean {
  const needle = query.toLowerCase();
  if (listen.title.toLowerCase().includes(needle)) return true;
  if (listen.album !== null && listen.album.toLowerCase().includes(needle))
    return true;
  return listen.artists.some((artist) =>
    artist.name.toLowerCase().includes(needle),
  );
}

function aggregateSelection(
  archive: DemoArchive,
  filters: RankingFilters,
): Map<string, TrackAggregate> {
  const byTrack = new Map<string, TrackAggregate>();
  for (const listen of archive.listens) {
    if (!inWindow(listen, filters.window, archive.anchorMs)) continue;
    if (
      filters.artistId !== null &&
      !listen.artists.some((artist) => artist.id === filters.artistId)
    )
      continue;
    if (filters.albumId !== null && listen.album_id !== filters.albumId)
      continue;
    if (filters.trackId !== null && listen.track_id !== filters.trackId)
      continue;
    if (filters.query !== null && !matchesQuery(listen, filters.query))
      continue;
    let aggregate = byTrack.get(listen.track_id);
    if (aggregate === undefined) {
      aggregate = {
        title: listen.title,
        albumId: listen.album_id,
        albumName: listen.album,
        coverUrl: listen.cover_url,
        artists: listen.artists,
        plays: 0,
        actualMs: 0,
        estimatedMs: 0,
        unknownDurations: 0,
      };
      byTrack.set(listen.track_id, aggregate);
    }
    if (!listen.counted) continue;
    aggregate.plays += 1;
    if (listen.duration_kind === "actual")
      aggregate.actualMs += listen.listened_ms ?? 0;
    else if (listen.duration_kind === "estimated")
      aggregate.estimatedMs += listen.listened_ms ?? 0;
    else aggregate.unknownDurations += 1;
  }
  return byTrack;
}

function emptyRow(
  id: string,
  name: string,
  coverUrl: string | null,
): RankingRow {
  return {
    id,
    name,
    subtitle: null,
    albumId: null,
    coverUrl,
    plays: 0,
    listenedMs: 0,
    actualMs: 0,
    estimatedMs: 0,
    unknownDurations: 0,
    position: 0,
    trackCount: 0,
    singleTrackTitle: null,
  };
}

function accumulate(
  row: RankingRow,
  aggregate: TrackAggregate,
  listenedMs: number,
): void {
  row.plays += aggregate.plays;
  row.listenedMs += listenedMs;
  row.actualMs += aggregate.actualMs;
  row.estimatedMs += aggregate.estimatedMs;
  row.unknownDurations += aggregate.unknownDurations;
  row.trackCount += 1;
  if (row.singleTrackTitle === null) row.singleTrackTitle = aggregate.title;
}

/**
 * Roll the played tracks (plays > 0) up into ranking rows for one kind.
 * Every artist credited on a track receives the whole listen and its full
 * time, exactly like the `track_artists` join does in production.
 */
function buildRows(
  kind: RankingKind,
  byTrack: Map<string, TrackAggregate>,
): RankingRow[] {
  const rows = new Map<string, RankingRow>();
  for (const [trackId, aggregate] of byTrack) {
    if (aggregate.plays === 0) continue;
    const listenedMs = aggregate.actualMs + aggregate.estimatedMs;
    if (kind === "artists") {
      for (const artist of aggregate.artists) {
        let row = rows.get(artist.id);
        if (row === undefined) {
          row = emptyRow(
            artist.id,
            artist.name,
            `/api/v1/artwork/artists/${artist.id}`,
          );
          rows.set(artist.id, row);
        }
        accumulate(row, aggregate, listenedMs);
      }
    } else if (kind === "albums") {
      if (aggregate.albumId === null) continue;
      let row = rows.get(aggregate.albumId);
      if (row === undefined) {
        row = emptyRow(
          aggregate.albumId,
          aggregate.albumName ?? "",
          aggregate.coverUrl,
        );
        rows.set(aggregate.albumId, row);
      }
      accumulate(row, aggregate, listenedMs);
    } else {
      const row = emptyRow(trackId, aggregate.title, aggregate.coverUrl);
      row.subtitle = aggregate.albumName;
      row.albumId = aggregate.albumId;
      accumulate(row, aggregate, listenedMs);
      rows.set(trackId, row);
    }
  }
  const result = [...rows.values()];
  if (kind === "artists") {
    for (const row of result) {
      // Single-track artists name the track; everyone else counts tracks.
      row.subtitle =
        row.trackCount === 1
          ? row.singleTrackTitle
          : `${row.trackCount} tracks`;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Ranking, ordering, pagination
// ---------------------------------------------------------------------------

function metricOf(row: RankingRow, metric: Metric): number {
  return metric === "plays" ? row.plays : row.listenedMs;
}

/** Standard competition ranking: equal values share, next rank skips. */
function assignPositions(rows: RankingRow[], primary: Metric): void {
  const ranked = rows.toSorted(
    (a, b) => metricOf(b, primary) - metricOf(a, primary),
  );
  let position = 0;
  for (let index = 0; index < ranked.length; index += 1) {
    if (
      index === 0 ||
      metricOf(ranked[index], primary) !== metricOf(ranked[index - 1], primary)
    )
      position = index + 1;
    ranked[index].position = position;
  }
}

function sortForDisplay(rows: RankingRow[], filters: RankingFilters): void {
  const direction = filters.order === "asc" ? 1 : -1;
  rows.sort((a, b) => {
    const primaryDiff =
      direction * (metricOf(a, filters.primary) - metricOf(b, filters.primary));
    if (primaryDiff !== 0) return primaryDiff;
    const secondaryDiff =
      direction *
      (metricOf(a, filters.secondary) - metricOf(b, filters.secondary));
    if (secondaryDiff !== 0) return secondaryDiff;
    // COLLATE NOCASE, then the id as the final deterministic tie-break.
    const nameA = a.name.toLowerCase();
    const nameB = b.name.toLowerCase();
    if (nameA !== nameB) return nameA < nameB ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function toRankingDto(row: RankingRow): Ranking {
  return {
    id: row.id,
    name: row.name,
    subtitle: row.subtitle,
    album_id: row.albumId,
    cover_url: row.coverUrl,
    plays: row.plays,
    listened_ms: row.listenedMs,
    position: row.position,
    actual_ms: row.actualMs,
    estimated_ms: row.estimatedMs,
    unknown_durations: row.unknownDurations,
  };
}

/**
 * One paginated ranking page over the demo archive. Throws `Error` with the
 * production `BadRequest` messages for invalid kind, paging, sort, order,
 * period, dates, or query parameters.
 */
export function rankingPage(
  archive: DemoArchive,
  kind: string,
  params: URLSearchParams,
): RankingPage {
  if (!isRankingKind(kind))
    throw new Error("Choose artists, albums or tracks.");
  const filters = parseRankingFilters(params, archive);
  const rows = buildRows(kind, aggregateSelection(archive, filters));
  assignPositions(rows, filters.primary);
  sortForDisplay(rows, filters);
  const start = (filters.page - 1) * filters.pageSize;
  return {
    items: rows.slice(start, start + filters.pageSize).map(toRankingDto),
    total: rows.length,
    page: filters.page,
    page_size: filters.pageSize,
  };
}
