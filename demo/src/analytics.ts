// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Global consultation & analytics engine for the demo (ticket #339).
 *
 * Computes the Overview and analytics endpoints (dashboard totals and top
 * rankings preview, recent listens, activity charts, listening patterns,
 * discovery ratio, listening calendar *calendario degli ascolti*, listening
 * milestones *traguardo di ascolto* with the non-zero current streak
 * *serie di giorni di ascolto*, On This Day, Top Rated, and period
 * comparison) against the in-memory synthetic archive (ticket #337), honoring
 * every built-in relative/calendar period, custom date ranges, the session
 * anchor, and the assigned-calendar timezone.
 *
 * The query semantics mirror the Rust consultation layer (`src/browse.rs`,
 * `src/calendar.rs`, `src/listening_patterns.rs`, `src/consultation/`):
 * counted-only aggregations follow FR-08 (< 30 s plays excluded, unknown
 * durations never coerced to zero), rankings share positions for ties, and
 * rolling windows filter on raw instants while calendar windows filter on
 * local dates. Results are memoized per archive object behind a read cache
 * that mirrors the server's cache keys (including the 60-second bucket for
 * relative periods); regenerating or resetting the archive produces a new
 * `DemoArchive` object, which starts with an empty cache by construction.
 */
import type {
  ActivityBucket,
  ActivityChart,
  CalendarDay,
  Dashboard,
  DiscoveryRatio,
  Listen,
  ListeningCalendar,
  ListeningMilestones,
  MilestoneStreak,
  MilestoneThreshold,
  OnThisDay,
  OnThisDayArtist,
  OnThisDayTrack,
  OnThisDayYear,
  PeriodComparison,
  PeriodComparisonDelta,
  PeriodComparisonDeltas,
  PeriodComparisonSnapshot,
  Ranking,
  Rankings,
  TopRated,
  TopRatedItem,
  Totals,
} from "../../frontend/src/generated";
import type { DemoArchive } from "./archive.ts";
import { CATALOG } from "./catalog.ts";

const DAY_MS = 86_400_000;
const MAX_CALENDAR_DAYS = 4_000;
const MAX_CHART_SEGMENTS = 12_000;
const RANKING_PREVIEW_LIMIT = 5;
const RECENT_LIMIT = 8;
const TOP_RATED_LIMIT = 25;
/** Counted-listen milestones, identical to the server's threshold ladder. */
const MILESTONE_THRESHOLDS = [
  10, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000,
];
const HOUR_LABELS = [
  "00:00",
  "01:00",
  "02:00",
  "03:00",
  "04:00",
  "05:00",
  "06:00",
  "07:00",
  "08:00",
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "13:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
  "18:00",
  "19:00",
  "20:00",
  "21:00",
  "22:00",
  "23:00",
];
const WEEKDAY_LABELS = [
  "1 Monday",
  "2 Tuesday",
  "3 Wednesday",
  "4 Thursday",
  "5 Friday",
  "6 Saturday",
  "7 Sunday",
];
/**
 * Spotify export context metrics. The demo archive retains no observation
 * details, so every context listen reports explicit Unknown coverage; the
 * keys still exist so the UI renders complete-coverage states, not holes.
 */
const CONTEXT_METRICS = [
  "devices",
  "countries",
  "shuffle",
  "skipped",
  "offline",
  "start",
  "end",
];

// ---------------------------------------------------------------------------
// Period model (mirrors src/calendar.rs Period + parse_period)
// ---------------------------------------------------------------------------

export type Period =
  | { kind: "all" }
  | { kind: "today" }
  | { kind: "yesterday" }
  | { kind: "week" }
  | { kind: "last_week" }
  | { kind: "month" }
  | { kind: "last_month" }
  | { kind: "year" }
  | { kind: "last_year" }
  | { kind: "rolling"; days: number }
  | { kind: "dates"; from: string | null; through: string | null };

type NamedPeriodKind =
  | "today"
  | "yesterday"
  | "week"
  | "last_week"
  | "month"
  | "last_month"
  | "year"
  | "last_year";

export interface AnalyticsSelection {
  /** Raw `period` query value (drives cacheability and chart ranges). */
  periodName: string;
  period: Period;
  /** True when the request carries an explicit custom range. */
  customSelection: boolean;
  sort: string | null;
  grain: string | null;
  year: number | null;
  /** Null means "every widget" (the parameter is absent). */
  widgets: Set<string> | null;
  artist: string | null;
  album: string | null;
  track: string | null;
  bucket: string | null;
  bucketStart: string | null;
  /** Absolute selections stay cacheable across the 60-second bucket. */
  cacheable: boolean;
}

// ---------------------------------------------------------------------------
// Calendar helpers (compact local-midnight-free versions of archive.ts)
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

/** Strict YYYY-MM-DD validation; rejects impossible dates like 2026-02-30. */
function parseDateStrict(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return utcDateStr(ms) === value ? value : null;
}

function optionalDateParam(value: string | null): string | null {
  if (value === null || value === "") return null;
  const parsed = parseDateStrict(value);
  if (parsed === null) throw new Error("Use dates in YYYY-MM-DD format.");
  return parsed;
}

function addDaysStr(dateStr: string, days: number): string {
  return utcDateStr(Date.parse(`${dateStr}T00:00:00Z`) + days * DAY_MS);
}

function daysBetween(from: string, through: string): number {
  return Math.round(
    (Date.parse(`${through}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      DAY_MS,
  );
}

/** Monday-based weekday index (0 = Monday), matching the Rust calendar. */
function mondayBasedIndex(dateStr: string): number {
  return (new Date(Date.parse(`${dateStr}T00:00:00Z`)).getUTCDay() + 6) % 7;
}

function weekStartStr(dateStr: string, weekStart: number): string {
  const offset = (((mondayBasedIndex(dateStr) - weekStart) % 7) + 7) % 7;
  return addDaysStr(dateStr, -offset);
}

function monthStartStr(dateStr: string): string {
  return `${dateStr.slice(0, 7)}-01`;
}

/** Last day of the month containing dateStr. */
function monthEndStr(dateStr: string): string {
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  return utcDateStr(Date.UTC(year, month, 0));
}

function previousMonthStartStr(dateStr: string): string {
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  return month === 1 ? `${year - 1}-12-01` : `${year}-${pad2(month - 1)}-01`;
}

const partFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = partFormatters.get(timeZone);
  if (cached) return cached;
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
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
  partFormatters.set(timeZone, formatter);
  return formatter;
}

function localDateStr(timeZone: string, ms: number): string {
  let year = 1970;
  let month = 1;
  let day = 1;
  for (const part of partsFormatter(timeZone).formatToParts(ms)) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function localHourAt(timeZone: string, ms: number): number {
  for (const part of partsFormatter(timeZone).formatToParts(ms)) {
    if (part.type === "hour") return Number(part.value) % 24;
  }
  return 0;
}

/**
 * Inclusive [start, through] bounds of a chart bucket (mirrors
 * `calendar::bucket_bounds`).
 */
function bucketBounds(
  dateStr: string,
  grain: string,
  weekStart: number,
): { start: string; end: string } {
  switch (grain) {
    case "day":
      return { start: dateStr, end: dateStr };
    case "week": {
      const start = weekStartStr(dateStr, weekStart);
      return { start, end: addDaysStr(start, 6) };
    }
    case "month": {
      const start = monthStartStr(dateStr);
      return { start, end: monthEndStr(start) };
    }
    case "year": {
      const start = `${dateStr.slice(0, 4)}-01-01`;
      return { start, end: `${start.slice(0, 4)}-12-31` };
    }
    default:
      throw new Error("Choose day, week, month or year.");
  }
}

/** Local-date bounds of a named calendar period (mirrors calendar_bounds). */
function calendarPeriodBounds(
  kind: NamedPeriodKind,
  timeZone: string,
  weekStart: number,
  nowMs: number,
): { start: string; through: string } {
  const today = localDateStr(timeZone, nowMs);
  switch (kind) {
    case "today":
      return { start: today, through: today };
    case "yesterday":
      return { start: addDaysStr(today, -1), through: addDaysStr(today, -1) };
    case "week": {
      const start = weekStartStr(today, weekStart);
      return { start, through: today };
    }
    case "last_week": {
      const start = weekStartStr(today, weekStart);
      return { start: addDaysStr(start, -7), through: addDaysStr(start, -1) };
    }
    case "month":
      return { start: monthStartStr(today), through: today };
    case "last_month": {
      const start = previousMonthStartStr(today);
      return { start, through: monthEndStr(start) };
    }
    case "year":
      return { start: `${today.slice(0, 4)}-01-01`, through: today };
    case "last_year": {
      const year = Number(today.slice(0, 4)) - 1;
      return { start: `${year}-01-01`, through: `${year}-12-31` };
    }
  }
}

/** The equally long window immediately before [start, through]. */
function precedingDates(
  start: string,
  through: string,
): {
  start: string;
  through: string;
} {
  const length = daysBetween(start, through) + 1;
  return {
    start: addDaysStr(start, -length),
    through: addDaysStr(start, -1),
  };
}

// ---------------------------------------------------------------------------
// Query parameter parsing
// ---------------------------------------------------------------------------

/**
 * Parses consultation query parameters into a selection. Mirrors
 * `consultation::parse_period`: an explicit `year` expands to that calendar
 * year, explicit bounds (or `period=custom`) win over named periods, and
 * unknown periods or malformed dates reject exactly like the HTTP boundary.
 */
export function parseAnalyticsParams(
  search: URLSearchParams,
): AnalyticsSelection {
  const periodName = search.get("period")?.trim() || "all";
  const from = optionalDateParam(search.get("from"));
  const through = optionalDateParam(search.get("to"));
  let year: number | null = null;
  const yearRaw = search.get("year");
  if (yearRaw !== null && yearRaw !== "") {
    year = Number(yearRaw);
    if (!Number.isInteger(year)) throw new Error("Invalid year.");
  }
  const effectiveFrom =
    year !== null ? (from ?? `${String(year).padStart(4, "0")}-01-01`) : from;
  const effectiveThrough =
    year !== null
      ? (through ?? `${String(year).padStart(4, "0")}-12-31`)
      : through;

  let period: Period;
  if (
    effectiveFrom !== null ||
    effectiveThrough !== null ||
    periodName === "custom"
  ) {
    if (
      effectiveFrom !== null &&
      effectiveThrough !== null &&
      effectiveFrom > effectiveThrough
    ) {
      throw new Error("The end date must be on or after the start date.");
    }
    period = { kind: "dates", from: effectiveFrom, through: effectiveThrough };
  } else {
    switch (periodName) {
      case "all":
        period = { kind: "all" };
        break;
      case "today":
        period = { kind: "today" };
        break;
      case "yesterday":
        period = { kind: "yesterday" };
        break;
      case "week":
        period = { kind: "week" };
        break;
      case "last_week":
        period = { kind: "last_week" };
        break;
      case "month":
        period = { kind: "month" };
        break;
      case "last_month":
        period = { kind: "last_month" };
        break;
      case "year":
        period = { kind: "year" };
        break;
      case "last_year":
        period = { kind: "last_year" };
        break;
      case "7d":
        period = { kind: "rolling", days: 7 };
        break;
      case "30d":
        period = { kind: "rolling", days: 30 };
        break;
      case "90d":
        period = { kind: "rolling", days: 90 };
        break;
      case "180d":
        period = { kind: "rolling", days: 180 };
        break;
      case "365d":
        period = { kind: "rolling", days: 365 };
        break;
      default:
        throw new Error("Unknown period.");
    }
  }

  let widgets: Set<string> | null = null;
  const widgetsRaw = search.get("widgets");
  if (widgetsRaw !== null) {
    widgets = new Set(
      widgetsRaw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    );
  }

  const grain = search.get("grain") || null;
  return {
    periodName,
    period,
    customSelection:
      periodName === "custom" ||
      search.get("from") !== null ||
      search.get("to") !== null,
    sort: search.get("sort"),
    grain,
    year,
    widgets,
    artist: search.get("artist") || null,
    album: search.get("album") || null,
    track: search.get("track") || null,
    bucket: search.get("bucket") || null,
    bucketStart: search.get("bucket_start") || null,
    cacheable:
      periodName === "all" ||
      periodName === "custom" ||
      search.get("from") !== null ||
      search.get("to") !== null,
  };
}

// ---------------------------------------------------------------------------
// Selection (mirrors consultation::selection_at)
// ---------------------------------------------------------------------------

interface SelectionWindow {
  from: string | null;
  through: string | null;
  /** Upper instant cap for calendar periods (`played_at_ms <= now`). */
  maxMs: number | null;
  fromMs: number | null;
  toMs: number | null;
  weekDate: string | null;
  localRange: { from: string; through: string } | null;
  artist: string | null;
  album: string | null;
  track: string | null;
}

function buildWindow(
  archive: DemoArchive,
  selection: AnalyticsSelection,
  nowMs: number,
): SelectionWindow {
  const window: SelectionWindow = {
    from: null,
    through: null,
    maxMs: null,
    fromMs: null,
    toMs: null,
    weekDate: null,
    localRange: null,
    artist: selection.artist,
    album: selection.album,
    track: selection.track,
  };
  const { period } = selection;
  if (period.kind === "all") {
    // No temporal bounds at all (the server's early return).
  } else if (period.kind === "rolling") {
    if (period.days <= 0 || period.days > 36_600)
      throw new Error("Invalid rolling period.");
    window.fromMs = nowMs - period.days * DAY_MS;
    window.toMs = nowMs;
  } else if (period.kind === "dates") {
    if (
      period.from !== null &&
      period.through !== null &&
      period.from > period.through
    )
      throw new Error("The end date must be on or after the start date.");
    window.from = period.from;
    window.through = period.through;
  } else {
    const bounds = calendarPeriodBounds(
      period.kind,
      archive.timezone,
      archive.weekStart,
      nowMs,
    );
    window.from = bounds.start;
    window.through = bounds.through;
    window.maxMs = nowMs;
  }

  // Chart-segment drill-down narrows the selection on top of the period.
  if (selection.bucket !== null) {
    if (selection.bucketStart === null)
      throw new Error("A chart segment requires a valid start date.");
    const start = parseDateStrict(selection.bucketStart);
    if (start === null) throw new Error("Use dates in YYYY-MM-DD format.");
    const grain = selection.bucket;
    const bounds = bucketBounds(start, grain, mondayBasedIndex(start));
    if (bounds.start !== start) throw new Error("Invalid segment boundary.");
    if (grain === "week") window.weekDate = start;
    else window.localRange = { from: start, through: bounds.end };
  }
  return window;
}

function inWindow(listen: Listen, window: SelectionWindow): boolean {
  if (window.fromMs !== null) {
    if (listen.played_at_ms < window.fromMs) return false;
    if (window.toMs !== null && listen.played_at_ms > window.toMs) return false;
  } else {
    if (window.from !== null && listen.local_date < window.from) return false;
    if (window.through !== null && listen.local_date > window.through)
      return false;
    if (window.maxMs !== null && listen.played_at_ms > window.maxMs)
      return false;
  }
  if (window.weekDate !== null && listen.week_date !== window.weekDate)
    return false;
  if (
    window.localRange !== null &&
    (listen.local_date < window.localRange.from ||
      listen.local_date > window.localRange.through)
  )
    return false;
  if (window.artist !== null) {
    let matches = false;
    for (const artist of listen.artists) {
      if (artist.id === window.artist) {
        matches = true;
        break;
      }
    }
    if (!matches) return false;
  }
  if (window.album !== null && listen.album_id !== window.album) return false;
  if (window.track !== null && listen.track_id !== window.track) return false;
  return true;
}

/** The listens matching a selection, in archive order (newest first). */
export function selectListens(
  archive: DemoArchive,
  selection: AnalyticsSelection,
  nowMs: number,
): Listen[] {
  const window = buildWindow(archive, selection, nowMs);
  return archive.listens.filter((listen) => inWindow(listen, window));
}

// ---------------------------------------------------------------------------
// Totals and rankings (FR-08 counting rules)
// ---------------------------------------------------------------------------

/**
 * Counted-only Totals DTO: records include below-threshold plays, listens
 * counts only `counted` listens, and unknown durations stay explicit (never
 * coerced into the millisecond sums).
 */
export function computeTotals(listens: Listen[]): Totals {
  let records = 0;
  let counted = 0;
  let actualMs = 0;
  let estimatedMs = 0;
  let unknownDurations = 0;
  const playedTracks = new Set<string>();
  for (const listen of listens) {
    records += 1;
    if (!listen.counted) continue;
    counted += 1;
    playedTracks.add(listen.track_id);
    if (listen.duration_kind === "actual") {
      actualMs += listen.listened_ms ?? 0;
    } else if (listen.duration_kind === "estimated") {
      estimatedMs += listen.listened_ms ?? 0;
    } else {
      unknownDurations += 1;
    }
  }
  return {
    records,
    listens: counted,
    tracks: playedTracks.size,
    actual_ms: actualMs,
    estimated_ms: estimatedMs,
    unknown_durations: unknownDurations,
  };
}

function compareNames(left: string, right: string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

interface RankingAgg {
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
  /** Distinct counted-played track titles (artists only). */
  trackTitles: Map<string, string>;
}

/**
 * Ranked entities for one kind over a selection. Positions are computed with
 * shared ranks for tied primary counts (SQL `RANK()` semantics) before the
 * limit, and the display order falls back to listened time, case-insensitive
 * name, and id — exactly like the ranking queries.
 */
export function computeRankings(
  listens: Listen[],
  kind: "artists" | "albums" | "tracks",
  options: { sort?: string | null; limit?: number } = {},
): Ranking[] {
  const sort = options.sort ?? "plays";
  if (sort !== "plays" && sort !== "time")
    throw new Error("Unknown ranking order.");
  const primaryIsTime = sort === "time";

  const entities = new Map<string, RankingAgg>();
  const aggregate = (id: string, name: string): RankingAgg => {
    let entity = entities.get(id);
    if (!entity) {
      entity = {
        id,
        name,
        subtitle: null,
        albumId: null,
        coverUrl: null,
        plays: 0,
        listenedMs: 0,
        actualMs: 0,
        estimatedMs: 0,
        unknownDurations: 0,
        trackTitles: new Map(),
      };
      entities.set(id, entity);
    }
    return entity;
  };

  for (const listen of listens) {
    if (!listen.counted) continue;
    const listenedMs = listen.listened_ms ?? 0;
    if (kind === "artists") {
      for (const artist of listen.artists) {
        const entity = aggregate(artist.id, artist.name);
        entity.coverUrl = `/api/v1/artwork/artists/${artist.id}`;
        entity.plays += 1;
        entity.listenedMs += listenedMs;
        if (listen.duration_kind === "actual") entity.actualMs += listenedMs;
        else if (listen.duration_kind === "estimated")
          entity.estimatedMs += listenedMs;
        else entity.unknownDurations += 1;
        if (!entity.trackTitles.has(listen.track_id)) {
          entity.trackTitles.set(listen.track_id, listen.title);
        }
      }
      continue;
    }
    if (kind === "albums") {
      const albumId = listen.album_id;
      if (albumId === null) continue;
      const entity = aggregate(albumId, listen.album ?? "");
      entity.coverUrl = listen.cover_url;
      entity.plays += 1;
      entity.listenedMs += listenedMs;
      if (listen.duration_kind === "actual") entity.actualMs += listenedMs;
      else if (listen.duration_kind === "estimated")
        entity.estimatedMs += listenedMs;
      else entity.unknownDurations += 1;
      continue;
    }
    const entity = aggregate(listen.track_id, listen.title);
    entity.albumId = listen.album_id;
    entity.coverUrl = listen.cover_url;
    entity.subtitle = listen.album;
    entity.plays += 1;
    entity.listenedMs += listenedMs;
    if (listen.duration_kind === "actual") entity.actualMs += listenedMs;
    else if (listen.duration_kind === "estimated")
      entity.estimatedMs += listenedMs;
    else entity.unknownDurations += 1;
  }

  const items: (Ranking & { primary: number; secondary: number })[] = [];
  for (const entity of entities.values()) {
    if (entity.plays === 0) continue;
    if (kind === "artists") {
      const trackCount = entity.trackTitles.size;
      entity.subtitle =
        trackCount === 1
          ? (entity.trackTitles.values().next().value ?? null)
          : `${trackCount} tracks`;
    }
    items.push({
      id: entity.id,
      name: entity.name,
      subtitle: entity.subtitle,
      album_id: entity.albumId,
      cover_url: entity.coverUrl,
      plays: entity.plays,
      listened_ms: entity.listenedMs,
      position: 0,
      actual_ms: entity.actualMs,
      estimated_ms: entity.estimatedMs,
      unknown_durations: entity.unknownDurations,
      primary: primaryIsTime ? entity.listenedMs : entity.plays,
      secondary: primaryIsTime ? entity.plays : entity.listenedMs,
    });
  }
  items.sort(
    (a, b) =>
      b.primary - a.primary ||
      b.secondary - a.secondary ||
      compareNames(a.name, b.name) ||
      compareIds(a.id, b.id),
  );
  let position = 0;
  let previousPrimary = Number.NaN;
  for (let index = 0; index < items.length; index += 1) {
    if (items[index].primary !== previousPrimary) position = index + 1;
    items[index].position = position;
    previousPrimary = items[index].primary;
  }
  const limited =
    options.limit !== undefined ? items.slice(0, options.limit) : items;
  return limited.map(
    ({ primary: _primary, secondary: _secondary, ...item }) => item,
  );
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

/**
 * The Overview dashboard: totals, top-5 ranking previews, and the 8 newest
 * counted listens, each computed only when the requested `widgets` parameter
 * asks for it (absent means every widget).
 */
export function computeDashboard(
  archive: DemoArchive,
  selection: AnalyticsSelection,
  nowMs: number,
): Dashboard {
  const widgets = selection.widgets;
  const need = (name: string) => widgets === null || widgets.has(name);
  const needTotals = need("totals");
  const needArtists = need("top_artists") || need("unified_rankings");
  const needAlbums = need("top_albums") || need("unified_rankings");
  const needTracks = need("top_tracks") || need("unified_rankings");
  const needRecent = need("recent_listens");
  const needAggregates = needTotals || needArtists || needAlbums || needTracks;

  const dashboard: Dashboard = { timezone: archive.timezone };
  if (needAggregates) {
    const sort = selection.sort ?? "plays";
    if (sort !== "plays" && sort !== "time")
      throw new Error("Unknown ranking order.");
    const selected = selectListens(archive, selection, nowMs);
    if (needTotals) dashboard.totals = computeTotals(selected);
    if (needArtists || needAlbums || needTracks) {
      const rankings: Rankings = { artists: [], albums: [], tracks: [] };
      if (needArtists)
        rankings.artists = computeRankings(selected, "artists", {
          sort,
          limit: RANKING_PREVIEW_LIMIT,
        });
      if (needAlbums)
        rankings.albums = computeRankings(selected, "albums", {
          sort,
          limit: RANKING_PREVIEW_LIMIT,
        });
      if (needTracks)
        rankings.tracks = computeRankings(selected, "tracks", {
          sort,
          limit: RANKING_PREVIEW_LIMIT,
        });
      dashboard.rankings = rankings;
    }
  }
  if (needRecent) {
    dashboard.recent = selectListens(archive, selection, nowMs)
      .filter((listen) => listen.counted)
      .sort((a, b) => b.played_at_ms - a.played_at_ms || compareIds(b.id, a.id))
      .slice(0, RECENT_LIMIT);
  }
  return dashboard;
}

// ---------------------------------------------------------------------------
// Activity chart
// ---------------------------------------------------------------------------

/**
 * Activity buckets for the selection. Buckets span the whole requested range
 * (empty buckets included), the grain defaults to the span size, and relative
 * periods flag their boundary buckets partial — mirroring `browse::activity`.
 */
export function computeChart(
  archive: DemoArchive,
  selection: AnalyticsSelection,
  nowMs: number,
): ActivityChart {
  const window = buildWindow(archive, selection, nowMs);
  const daily = new Map<
    string,
    {
      listens: number;
      actualMs: number;
      estimatedMs: number;
      unknownDurations: number;
      week: string;
    }
  >();
  for (const listen of archive.listens) {
    if (!inWindow(listen, window)) continue;
    let entry = daily.get(listen.local_date);
    if (!entry) {
      entry = {
        listens: 0,
        actualMs: 0,
        estimatedMs: 0,
        unknownDurations: 0,
        week: listen.week_date,
      };
      daily.set(listen.local_date, entry);
    }
    if (!listen.counted) continue;
    const listenedMs = listen.listened_ms ?? 0;
    entry.listens += 1;
    if (listen.duration_kind === "actual") entry.actualMs += listenedMs;
    else if (listen.duration_kind === "estimated")
      entry.estimatedMs += listenedMs;
    else entry.unknownDurations += 1;
  }

  const dates = [...daily.keys()].sort();
  let min: string | null = null;
  let max: string | null = null;
  for (const dateStr of dates) {
    const entry = daily.get(dateStr);
    if (!entry || entry.listens === 0) continue;
    if (min === null) min = dateStr;
    max = dateStr;
  }

  const today = localDateStr(archive.timezone, nowMs);
  const periodName = selection.periodName;
  const custom = selection.customSelection;
  let from: string | null;
  let through: string | null;
  if (custom) {
    const bounds = selection.period;
    const datesBounds =
      bounds.kind === "dates" ? bounds : { from: null, through: null };
    from = datesBounds.from ?? min;
    through = datesBounds.through ?? max;
  } else {
    switch (periodName) {
      case "all":
        from = min;
        through = max;
        break;
      case "today":
        from = today;
        through = today;
        break;
      case "yesterday":
        from = addDaysStr(today, -1);
        through = addDaysStr(today, -1);
        break;
      case "week": {
        from = weekStartStr(today, archive.weekStart);
        through = today;
        break;
      }
      case "month":
        from = monthStartStr(today);
        through = today;
        break;
      case "year":
        from = `${today.slice(0, 4)}-01-01`;
        through = today;
        break;
      case "7d":
      case "30d":
      case "90d":
      case "180d":
      case "365d": {
        const days = Number(periodName.slice(0, -1));
        from = localDateStr(archive.timezone, nowMs - days * DAY_MS);
        through = today;
        break;
      }
      default:
        throw new Error("Unknown period.");
    }
  }

  const span =
    from !== null && through !== null ? daysBetween(from, through) : 0;
  const grain =
    selection.grain ?? (span <= 90 ? "day" : span <= 9_125 ? "month" : "year");
  if (
    grain !== "day" &&
    grain !== "week" &&
    grain !== "month" &&
    grain !== "year"
  )
    throw new Error("Choose day, week, month or year.");
  const partial =
    !custom &&
    [
      "today",
      "week",
      "month",
      "year",
      "7d",
      "30d",
      "90d",
      "180d",
      "365d",
    ].includes(periodName);

  const buckets = new Map<string, ActivityBucket>();
  if (from !== null && through !== null) {
    let day = bucketBounds(from, grain, archive.weekStart).start;
    while (day <= through) {
      const bounds = bucketBounds(day, grain, archive.weekStart);
      let bucket = buckets.get(bounds.start);
      if (!bucket) {
        bucket = {
          start: bounds.start,
          through: bounds.end,
          listens: 0,
          actual_ms: 0,
          estimated_ms: 0,
          unknown_durations: 0,
          partial:
            bounds.start < from ||
            bounds.end > through ||
            (partial && bounds.end >= through) ||
            (partial && periodName.endsWith("d") && bounds.start <= from),
        };
        buckets.set(bounds.start, bucket);
        if (buckets.size > MAX_CHART_SEGMENTS)
          throw new Error(
            "This chart exceeds 12,000 segments. Choose a coarser grouping or a shorter period.",
          );
      }
      day = addDaysStr(bounds.end, 1);
    }
  }

  for (const [dateStr, entry] of daily) {
    if (entry.listens === 0) continue;
    const start =
      grain === "week" ? entry.week : bucketBounds(dateStr, grain, 0).start;
    const bucket = buckets.get(start);
    if (!bucket) continue;
    bucket.listens += entry.listens;
    bucket.actual_ms += entry.actualMs;
    bucket.estimated_ms += entry.estimatedMs;
    bucket.unknown_durations += entry.unknownDurations;
  }

  return {
    grain,
    buckets: [...buckets.values()],
    // The demo session carries a single assigned calendar.
    mixed_week_starts: false,
    partial,
  };
}

// ---------------------------------------------------------------------------
// Listening patterns
// ---------------------------------------------------------------------------

export interface PatternsResult {
  total: number;
  series: Record<string, { label: string; count: number }[]>;
  coverage: Record<
    string,
    { known: number; unknown: number; conflicting: number }
  >;
}

interface PatternBin {
  label: string;
  count: number;
}

/** Count-desc, label-asc ordering with the server's 30-bin "Other" bound. */
function boundedBins(bins: PatternBin[]): PatternBin[] {
  bins.sort((a, b) => b.count - a.count || compareNames(a.label, b.label));
  if (bins.length <= 30) return bins;
  const kept = bins.slice(0, 29);
  const others = bins.slice(29).reduce((sum, bin) => sum + bin.count, 0);
  kept.push({ label: "Other values", count: others });
  return kept;
}

/**
 * Counted-listen habits for the selection: hour-of-day, weekday, duration
 * evidence, and the Spotify export context metrics. The demo archive retains
 * no export details, so every context metric is explicit Unknown coverage.
 */
export function computePatterns(
  archive: DemoArchive,
  selection: AnalyticsSelection,
  nowMs: number,
): PatternsResult {
  const window = buildWindow(archive, selection, nowMs);
  const hours = new Array<number>(24).fill(0);
  const weekdays = new Array<number>(7).fill(0);
  const evidence = new Map<string, number>();
  let total = 0;
  for (const listen of archive.listens) {
    if (!listen.counted || !inWindow(listen, window)) continue;
    total += 1;
    hours[localHourAt(archive.timezone, listen.played_at_ms)] += 1;
    weekdays[mondayBasedIndex(listen.local_date)] += 1;
    evidence.set(
      listen.duration_kind,
      (evidence.get(listen.duration_kind) ?? 0) + 1,
    );
  }

  const series: Record<string, PatternBin[]> = {};
  const coverage: PatternsResult["coverage"] = {};
  const fullCoverage = { known: total, unknown: 0, conflicting: 0 };
  series.hours = HOUR_LABELS.map((label, index) => ({
    label,
    count: hours[index],
  }));
  coverage.hours = { ...fullCoverage };
  series.weekdays = WEEKDAY_LABELS.map((label, index) => ({
    label,
    count: weekdays[index],
  }));
  coverage.weekdays = { ...fullCoverage };
  series.evidence = boundedBins(
    [...evidence.entries()].map(([label, count]) => ({ label, count })),
  );
  coverage.evidence = { ...fullCoverage };
  for (const metric of CONTEXT_METRICS) {
    series[metric] = [{ label: "Unknown", count: total }];
    coverage[metric] = { known: 0, unknown: total, conflicting: 0 };
  }
  return { total, series, coverage };
}

// ---------------------------------------------------------------------------
// Discovery ratio
// ---------------------------------------------------------------------------

/**
 * Discoveries vs repeats: a track counts as a discovery when its first-ever
 * counted play happened inside the selection. Track-scoped selections reject,
 * like the server.
 */
export function computeDiscoveryRatio(
  archive: DemoArchive,
  selection: AnalyticsSelection,
  nowMs: number,
): DiscoveryRatio {
  if (selection.track !== null)
    throw new Error("Discovery ratio is not supported for tracks.");
  const window = buildWindow(archive, selection, nowMs);
  const firstPlayed = new Map<string, number>();
  for (const listen of archive.listens) {
    if (!listen.counted) continue;
    const current = firstPlayed.get(listen.track_id);
    if (current === undefined || listen.played_at_ms < current)
      firstPlayed.set(listen.track_id, listen.played_at_ms);
  }
  const periodMin = new Map<string, number>();
  for (const listen of archive.listens) {
    if (!listen.counted || !inWindow(listen, window)) continue;
    const current = periodMin.get(listen.track_id);
    if (current === undefined || listen.played_at_ms < current)
      periodMin.set(listen.track_id, listen.played_at_ms);
  }
  let discoveries = 0;
  for (const [trackId, minPlayed] of periodMin) {
    const first = firstPlayed.get(trackId);
    if (first === undefined || first >= minPlayed) discoveries += 1;
  }
  const total = periodMin.size;
  return {
    discoveries,
    repeats: total - discoveries,
    total,
    discovery_percent: total > 0 ? (discoveries / total) * 100 : 0,
  };
}

// ---------------------------------------------------------------------------
// Listening calendar
// ---------------------------------------------------------------------------

/**
 * Day-by-day counted listens. The Overview defaults to the most recent year
 * with activity; explicit years, custom ranges, and relative periods narrow
 * the range exactly like `browse::listening_calendar` (4,000-day bound).
 */
export function computeCalendar(
  archive: DemoArchive,
  selection: AnalyticsSelection,
  nowMs: number,
): ListeningCalendar {
  const counts = new Map<string, number>();
  const yearSet = new Set<number>();
  for (const listen of archive.listens) {
    if (!listen.counted) continue;
    counts.set(listen.local_date, (counts.get(listen.local_date) ?? 0) + 1);
    yearSet.add(Number(listen.local_date.slice(0, 4)));
  }
  const years = [...yearSet].sort((a, b) => b - a);

  const periodName = selection.periodName;
  const custom = selection.customSelection;
  let targetYear: number | null = selection.year;
  if (targetYear === null && periodName === "all" && !custom) {
    targetYear = years.length > 0 ? (years[0] ?? null) : null;
  }

  let from: string | null = null;
  let through: string | null = null;
  if (targetYear !== null) {
    const yearStr = String(targetYear).padStart(4, "0");
    if (!years.includes(targetYear)) {
      years.push(targetYear);
      years.sort((a, b) => b - a);
    }
    const today = localDateStr(archive.timezone, nowMs);
    from = `${yearStr}-01-01`;
    through =
      targetYear < Number(today.slice(0, 4)) ? `${yearStr}-12-31` : today;
  } else if (custom) {
    const bounds = selection.period;
    const datesBounds =
      bounds.kind === "dates" ? bounds : { from: null, through: null };
    const sortedDates = [...counts.keys()].sort();
    from =
      datesBounds.from ??
      (sortedDates.length > 0 ? (sortedDates[0] ?? null) : null);
    through =
      datesBounds.through ??
      (sortedDates.length > 0 ? (sortedDates.at(-1) ?? null) : null);
  } else {
    const today = localDateStr(archive.timezone, nowMs);
    switch (periodName) {
      case "all": {
        const sortedDates = [...counts.keys()].sort();
        from = sortedDates.length > 0 ? (sortedDates[0] ?? null) : null;
        through = sortedDates.length > 0 ? (sortedDates.at(-1) ?? null) : null;
        break;
      }
      case "today":
        from = today;
        through = today;
        break;
      case "yesterday":
        from = addDaysStr(today, -1);
        through = addDaysStr(today, -1);
        break;
      case "week":
        from = weekStartStr(today, archive.weekStart);
        through = today;
        break;
      case "month":
        from = monthStartStr(today);
        through = today;
        break;
      case "year":
        from = `${today.slice(0, 4)}-01-01`;
        through = today;
        break;
      case "7d":
      case "30d":
      case "90d":
      case "180d":
      case "365d": {
        const days = Number(periodName.slice(0, -1));
        from = localDateStr(archive.timezone, nowMs - days * DAY_MS);
        through = today;
        break;
      }
      default:
        throw new Error("Unknown period.");
    }
  }

  let totalListens = 0;
  if (from !== null && through !== null) {
    if (daysBetween(from, through) > MAX_CALENDAR_DAYS)
      throw new Error(
        "Calendar range exceeds 4,000 days. Please choose a shorter period or navigate by year.",
      );
  }
  for (const [dateStr, count] of counts) {
    if (from !== null && dateStr < from) continue;
    if (through !== null && dateStr > through) continue;
    totalListens += count;
  }

  const days: CalendarDay[] = [];
  if (from !== null && through !== null) {
    for (
      let dateStr = from;
      dateStr <= through;
      dateStr = addDaysStr(dateStr, 1)
    ) {
      days.push({ date: dateStr, count: counts.get(dateStr) ?? 0 });
    }
  }
  return {
    days,
    min_date: from,
    max_date: through,
    total_listens: totalListens,
    years,
  };
}

// ---------------------------------------------------------------------------
// Listening milestones and streaks
// ---------------------------------------------------------------------------

function emptyStreak(): MilestoneStreak {
  return { days: 0, start_date: null, end_date: null };
}

/**
 * All-time milestones: totals, first/last counted listen, the threshold
 * ladder, longest streak, and the current streak (non-zero while the archive
 * still has activity today or yesterday). Period filters are ignored, like
 * the server's `all_time_filters` normalization.
 */
export function computeMilestones(
  archive: DemoArchive,
  nowMs: number,
): ListeningMilestones {
  const counted = archive.listens.filter((listen) => listen.counted);
  const totalListens = counted.length;
  if (totalListens === 0) {
    return {
      total_listens: 0,
      first_listen: null,
      last_listen: null,
      thresholds: [],
      longest_streak: emptyStreak(),
      current_streak: emptyStreak(),
    };
  }
  const ordered = counted
    .slice()
    .sort((a, b) => a.played_at_ms - b.played_at_ms || compareIds(a.id, b.id));
  const first = ordered[0];
  const last = ordered[ordered.length - 1];

  const thresholds: MilestoneThreshold[] = [];
  if (totalListens >= 10) {
    for (const count of MILESTONE_THRESHOLDS) {
      if (count > totalListens) break;
      thresholds.push({
        count,
        reached_at_ms: ordered[count - 1].played_at_ms,
      });
    }
  }

  const dateSet = new Set<string>();
  for (const listen of counted) dateSet.add(listen.local_date);
  const dates = [...dateSet].sort();
  let longestDays = 0;
  let longestStart: string | null = null;
  let longestEnd: string | null = null;
  let streakDays = 0;
  let streakStart: string | null = null;
  let previous: string | null = null;
  for (const current of dates) {
    if (previous === null) {
      streakDays = 1;
      streakStart = current;
    } else if (daysBetween(previous, current) === 1) {
      streakDays += 1;
    } else {
      if (streakDays > longestDays) {
        longestDays = streakDays;
        longestStart = streakStart;
        longestEnd = previous;
      }
      streakDays = 1;
      streakStart = current;
    }
    previous = current;
  }
  if (streakDays > longestDays) {
    longestDays = streakDays;
    longestStart = streakStart;
    longestEnd = previous;
  }

  const today = localDateStr(archive.timezone, nowMs);
  const yesterday = addDaysStr(today, -1);
  const lastDate = dates.length > 0 ? (dates[dates.length - 1] ?? null) : null;
  let currentStreak = emptyStreak();
  if (lastDate !== null && (lastDate === today || lastDate === yesterday)) {
    currentStreak = {
      days: streakDays,
      start_date: streakStart,
      end_date: lastDate,
    };
  }

  return {
    total_listens: totalListens,
    first_listen: {
      played_at_ms: first.played_at_ms,
      track_title: first.title,
    },
    last_listen: {
      played_at_ms: last.played_at_ms,
      track_title: last.title,
    },
    thresholds,
    longest_streak: {
      days: longestDays,
      start_date: longestStart,
      end_date: longestEnd,
    },
    current_streak: currentStreak,
  };
}

// ---------------------------------------------------------------------------
// On This Day
// ---------------------------------------------------------------------------

/**
 * Memories from every prior year sharing today's month-day, with per-year
 * totals and the top 3 tracks/artists (plays, listened time, name, id).
 */
export function computeOnThisDay(
  archive: DemoArchive,
  nowMs: number,
): OnThisDay {
  const today = localDateStr(archive.timezone, nowMs);
  const monthDay = today.slice(5);
  const currentYear = Number(today.slice(0, 4));

  interface TrackAgg {
    year: number;
    id: string;
    title: string;
    albumId: string | null;
    coverUrl: string | null;
    plays: number;
    listenedMs: number;
  }
  interface ArtistAgg {
    year: number;
    id: string;
    name: string;
    plays: number;
    listenedMs: number;
  }
  const entries = new Map<
    number,
    OnThisDayYear & { trackAggs: TrackAgg[]; artistAggs: ArtistAgg[] }
  >();
  const trackAggs = new Map<string, TrackAgg>();
  const artistAggs = new Map<string, ArtistAgg>();

  for (const listen of archive.listens) {
    if (!listen.counted || listen.local_date.slice(5) !== monthDay) continue;
    const year = Number(listen.local_date.slice(0, 4));
    if (year >= currentYear) continue;
    let entry = entries.get(year);
    if (!entry) {
      entry = {
        year,
        date: listen.local_date,
        listens: 0,
        actual_ms: 0,
        estimated_ms: 0,
        unknown_durations: 0,
        top_tracks: [],
        top_artists: [],
        trackAggs: [],
        artistAggs: [],
      };
      entries.set(year, entry);
    }
    const listenedMs = listen.listened_ms ?? 0;
    entry.listens += 1;
    if (listen.duration_kind === "actual") entry.actual_ms += listenedMs;
    else if (listen.duration_kind === "estimated")
      entry.estimated_ms += listenedMs;
    else entry.unknown_durations += 1;

    const trackKey = `${year}|${listen.track_id}`;
    let trackAgg = trackAggs.get(trackKey);
    if (!trackAgg) {
      trackAgg = {
        year,
        id: listen.track_id,
        title: listen.title,
        albumId: listen.album_id,
        coverUrl: listen.cover_url,
        plays: 0,
        listenedMs: 0,
      };
      trackAggs.set(trackKey, trackAgg);
      entry.trackAggs.push(trackAgg);
    }
    trackAgg.plays += 1;
    trackAgg.listenedMs += listenedMs;

    for (const artist of listen.artists) {
      const artistKey = `${year}|${artist.id}`;
      let artistAgg = artistAggs.get(artistKey);
      if (!artistAgg) {
        artistAgg = {
          year,
          id: artist.id,
          name: artist.name,
          plays: 0,
          listenedMs: 0,
        };
        artistAggs.set(artistKey, artistAgg);
        entry.artistAggs.push(artistAgg);
      }
      artistAgg.plays += 1;
      artistAgg.listenedMs += listenedMs;
    }
  }

  const years: OnThisDayYear[] = [];
  for (const entry of [...entries.values()].sort((a, b) => b.year - a.year)) {
    years.push({
      year: entry.year,
      date: entry.date,
      listens: entry.listens,
      actual_ms: entry.actual_ms,
      estimated_ms: entry.estimated_ms,
      unknown_durations: entry.unknown_durations,
      top_tracks: entry.trackAggs
        .slice()
        .sort(
          (a, b) =>
            b.plays - a.plays ||
            b.listenedMs - a.listenedMs ||
            compareNames(a.title, b.title) ||
            compareIds(a.id, b.id),
        )
        .slice(0, 3)
        .map<OnThisDayTrack>((track) => ({
          id: track.id,
          title: track.title,
          album_id: track.albumId,
          cover_url: track.coverUrl,
          plays: track.plays,
        })),
      top_artists: entry.artistAggs
        .slice()
        .sort(
          (a, b) =>
            b.plays - a.plays ||
            b.listenedMs - a.listenedMs ||
            compareNames(a.name, b.name) ||
            compareIds(a.id, b.id),
        )
        .slice(0, 3)
        .map<OnThisDayArtist>((artist) => ({
          id: artist.id,
          name: artist.name,
          cover_url: `/api/v1/artwork/artists/${artist.id}`,
          plays: artist.plays,
        })),
    });
  }

  return { month_day: monthDay, today, timezone: archive.timezone, years };
}

// ---------------------------------------------------------------------------
// Top rated
// ---------------------------------------------------------------------------

/**
 * Top Rated items from the personal ratings: the deterministic seed ratings
 * layered with the user's overlay ratings (overlay wins). Plays are the
 * all-time counted listen counts, and each kind is capped at 25 items.
 */
export function computeTopRated(
  archive: DemoArchive,
  overlayRatings: Record<string, number>,
): TopRated {
  const merged: Record<string, number> = { ...archive.ratings };
  for (const [key, value] of Object.entries(overlayRatings)) {
    if (typeof value === "number" && Number.isFinite(value))
      merged[key] = value;
  }

  const playsByTrack = new Map<string, number>();
  const playsByAlbum = new Map<string, number>();
  const playsByArtist = new Map<string, number>();
  for (const listen of archive.listens) {
    if (!listen.counted) continue;
    playsByTrack.set(
      listen.track_id,
      (playsByTrack.get(listen.track_id) ?? 0) + 1,
    );
    if (listen.album_id !== null)
      playsByAlbum.set(
        listen.album_id,
        (playsByAlbum.get(listen.album_id) ?? 0) + 1,
      );
    for (const artist of listen.artists)
      playsByArtist.set(artist.id, (playsByArtist.get(artist.id) ?? 0) + 1);
  }

  const artists: TopRatedItem[] = [];
  const albums: TopRatedItem[] = [];
  const tracks: TopRatedItem[] = [];
  for (const [id, rating] of Object.entries(merged)) {
    // Map lookups stay prototype-safe for foreign rating keys.
    if (CATALOG.artistById.has(id)) {
      const artist = CATALOG.artistById.get(id);
      const catalogTracks = CATALOG.tracksByArtist.get(id) ?? [];
      const subtitle =
        catalogTracks.length === 0
          ? null
          : catalogTracks.length === 1
            ? (catalogTracks[0]?.name ?? null)
            : `${catalogTracks.length} tracks`;
      artists.push({
        id,
        name: artist?.name ?? id,
        subtitle,
        cover_url: `/api/v1/artwork/artists/${id}`,
        rating,
        plays: playsByArtist.get(id) ?? 0,
      });
    } else if (CATALOG.albumById.has(id)) {
      const album = CATALOG.albumById.get(id);
      const artist =
        album !== undefined
          ? CATALOG.artistById.get(album.artistId)
          : undefined;
      albums.push({
        id,
        name: album?.name ?? id,
        subtitle: artist?.name ?? null,
        cover_url: `/api/v1/artwork/albums/${id}`,
        rating,
        plays: playsByAlbum.get(id) ?? 0,
      });
    } else if (CATALOG.trackById.has(id)) {
      const track = CATALOG.trackById.get(id);
      const album =
        track !== undefined ? CATALOG.albumById.get(track.albumId) : undefined;
      const artist =
        track !== undefined
          ? CATALOG.artistById.get(track.artistId)
          : undefined;
      const subtitleParts = [artist?.name, album?.name].filter(
        (part): part is string => typeof part === "string" && part.length > 0,
      );
      tracks.push({
        id,
        name: track?.name ?? id,
        subtitle: subtitleParts.length > 0 ? subtitleParts.join(" · ") : null,
        cover_url:
          album !== undefined ? `/api/v1/artwork/albums/${album.id}` : null,
        rating,
        plays: playsByTrack.get(id) ?? 0,
      });
    }
  }

  const byRank = (a: TopRatedItem, b: TopRatedItem): number =>
    b.rating - a.rating ||
    b.plays - a.plays ||
    compareNames(a.name, b.name) ||
    compareIds(a.id, b.id);
  artists.sort(byRank);
  albums.sort(byRank);
  tracks.sort(byRank);
  return {
    artists: artists.slice(0, TOP_RATED_LIMIT),
    albums: albums.slice(0, TOP_RATED_LIMIT),
    tracks: tracks.slice(0, TOP_RATED_LIMIT),
  };
}

// ---------------------------------------------------------------------------
// Period comparison
// ---------------------------------------------------------------------------

interface ComparisonWindow {
  from?: string;
  through?: string;
  fromMs?: number;
  toMs?: number;
  maxMs?: number;
}

function comparisonSnapshot(
  archive: DemoArchive,
  selection: AnalyticsSelection,
  window: ComparisonWindow,
): PeriodComparisonSnapshot {
  let listens = 0;
  let actualMs = 0;
  let estimatedMs = 0;
  let unknownDurations = 0;
  const artists = new Set<string>();
  const tracks = new Set<string>();
  for (const listen of archive.listens) {
    if (window.fromMs !== undefined) {
      if (listen.played_at_ms < window.fromMs) continue;
      if (window.toMs !== undefined && listen.played_at_ms > window.toMs)
        continue;
    } else {
      if (window.from !== undefined && listen.local_date < window.from)
        continue;
      if (window.through !== undefined && listen.local_date > window.through)
        continue;
      if (window.maxMs !== undefined && listen.played_at_ms > window.maxMs)
        continue;
    }
    if (selection.artist !== null) {
      let matches = false;
      for (const artist of listen.artists) {
        if (artist.id === selection.artist) {
          matches = true;
          break;
        }
      }
      if (!matches) continue;
    }
    if (selection.album !== null && listen.album_id !== selection.album)
      continue;
    if (selection.track !== null && listen.track_id !== selection.track)
      continue;
    if (!listen.counted) continue;
    const listenedMs = listen.listened_ms ?? 0;
    listens += 1;
    if (listen.duration_kind === "actual") actualMs += listenedMs;
    else if (listen.duration_kind === "estimated") estimatedMs += listenedMs;
    else unknownDurations += 1;
    tracks.add(listen.track_id);
    for (const artist of listen.artists) artists.add(artist.id);
  }
  return {
    listens,
    listened_ms: actualMs + estimatedMs,
    actual_ms: actualMs,
    estimated_ms: estimatedMs,
    unknown_durations: unknownDurations,
    artists: artists.size,
    tracks: tracks.size,
  };
}

function comparisonDelta(
  current: number,
  previous: number,
): PeriodComparisonDelta {
  const delta = current - previous;
  const percent =
    previous <= 0 ? null : Math.round((delta / previous) * 1_000) / 10;
  return { delta, percent };
}

function notComparable(reason: string): PeriodComparison {
  return {
    comparable: false,
    reason,
    current_from: null,
    current_to: null,
    previous_from: null,
    previous_to: null,
    current: null,
    previous: null,
    deltas: null,
  };
}

/**
 * Compares the selected period against the equally long preceding window.
 * All time and half-specified custom ranges are explicitly not comparable,
 * with the server's exact reason strings.
 */
export function computePeriodComparison(
  archive: DemoArchive,
  selection: AnalyticsSelection,
  nowMs: number,
): PeriodComparison {
  const { period } = selection;
  if (period.kind === "all") {
    return notComparable(
      "Period comparison is available for bounded periods and custom date ranges.",
    );
  }
  let currentWindow: ComparisonWindow;
  let previousWindow: ComparisonWindow;
  let currentFrom: string;
  let currentThrough: string;
  let previousFrom: string;
  let previousThrough: string;

  if (period.kind === "dates") {
    if (period.from === null || period.through === null) {
      return notComparable(
        "Select both start and end dates to compare against the previous period.",
      );
    }
    if (period.from > period.through)
      throw new Error("The end date must be on or after the start date.");
    const preceding = precedingDates(period.from, period.through);
    currentFrom = period.from;
    currentThrough = period.through;
    previousFrom = preceding.start;
    previousThrough = preceding.through;
    currentWindow = { from: period.from, through: period.through };
    previousWindow = { from: preceding.start, through: preceding.through };
  } else if (period.kind === "rolling") {
    const days = period.days;
    if (days <= 0 || days > 36_600) throw new Error("Invalid rolling period.");
    const currentStartMs = nowMs - days * DAY_MS;
    const previousStartMs = currentStartMs - days * DAY_MS;
    currentFrom = localDateStr(archive.timezone, currentStartMs);
    currentThrough = localDateStr(archive.timezone, nowMs);
    previousFrom = localDateStr(archive.timezone, previousStartMs);
    previousThrough = localDateStr(archive.timezone, currentStartMs - 1);
    currentWindow = { fromMs: currentStartMs, toMs: nowMs };
    previousWindow = { fromMs: previousStartMs, toMs: currentStartMs - 1 };
  } else {
    const bounds = calendarPeriodBounds(
      period.kind,
      archive.timezone,
      archive.weekStart,
      nowMs,
    );
    const preceding = precedingDates(bounds.start, bounds.through);
    currentFrom = bounds.start;
    currentThrough = bounds.through;
    previousFrom = preceding.start;
    previousThrough = preceding.through;
    currentWindow = {
      from: bounds.start,
      through: bounds.through,
      maxMs: nowMs,
    };
    previousWindow = {
      from: preceding.start,
      through: preceding.through,
      maxMs: nowMs,
    };
  }

  const current = comparisonSnapshot(archive, selection, currentWindow);
  const previous = comparisonSnapshot(archive, selection, previousWindow);
  const deltas: PeriodComparisonDeltas = {
    listens: comparisonDelta(current.listens, previous.listens),
    listened_ms: comparisonDelta(current.listened_ms, previous.listened_ms),
    artists: comparisonDelta(current.artists, previous.artists),
    tracks: comparisonDelta(current.tracks, previous.tracks),
  };
  return {
    comparable: true,
    reason: null,
    current_from: currentFrom,
    current_to: currentThrough,
    previous_from: previousFrom,
    previous_to: previousThrough,
    current,
    previous,
    deltas,
  };
}

// ---------------------------------------------------------------------------
// Mutation-invalidated read cache
// ---------------------------------------------------------------------------

/**
 * Per-archive memoization. The cache is keyed by archive object identity:
 * regenerating (calendar change) or resetting the archive produces a new
 * `DemoArchive`, which starts empty, so stale results can never survive a
 * mutation that replaces the archive. `invalidateAnalytics` covers in-place
 * mutations of a live archive.
 */
const analyticsCaches = new WeakMap<DemoArchive, Map<string, unknown>>();

function cacheFor(archive: DemoArchive): Map<string, unknown> {
  let cache = analyticsCaches.get(archive);
  if (!cache) {
    cache = new Map();
    analyticsCaches.set(archive, cache);
  }
  return cache;
}

/** Drops every memoized result for one archive (in-place mutations). */
export function invalidateAnalytics(archive: DemoArchive): void {
  analyticsCaches.delete(archive);
}

function cached<T>(archive: DemoArchive, key: string, compute: () => T): T {
  const cache = cacheFor(archive);
  const hit = cache.get(key);
  if (hit !== undefined) return hit as T;
  const value = compute();
  cache.set(key, value);
  return value;
}

/**
 * The cache key: the full selection plus the server's 60-second time bucket
 * for relative periods (absolute selections stay valid until mutated).
 */
function selectionKey(selection: AnalyticsSelection, nowMs: number): string {
  return JSON.stringify({
    periodName: selection.periodName,
    period: selection.period,
    year: selection.year,
    sort: selection.sort,
    grain: selection.grain,
    widgets: selection.widgets ? [...selection.widgets].sort() : null,
    artist: selection.artist,
    album: selection.album,
    track: selection.track,
    bucket: selection.bucket,
    bucketStart: selection.bucketStart,
    timeBucket: selection.cacheable ? null : Math.floor(nowMs / 60_000),
  });
}

// ---------------------------------------------------------------------------
// Cached entry points (the demo API boundary calls these)
// ---------------------------------------------------------------------------

export function dashboardFor(
  archive: DemoArchive,
  search: URLSearchParams,
  nowMs: number,
): Dashboard {
  const selection = parseAnalyticsParams(search);
  return cached(archive, `dashboard|${selectionKey(selection, nowMs)}`, () =>
    computeDashboard(archive, selection, nowMs),
  );
}

export function chartFor(
  archive: DemoArchive,
  search: URLSearchParams,
  nowMs: number,
): ActivityChart {
  const selection = parseAnalyticsParams(search);
  return cached(archive, `activity|${selectionKey(selection, nowMs)}`, () =>
    computeChart(archive, selection, nowMs),
  );
}

export function patternsFor(
  archive: DemoArchive,
  search: URLSearchParams,
  nowMs: number,
): PatternsResult {
  const selection = parseAnalyticsParams(search);
  return cached(archive, `patterns|${selectionKey(selection, nowMs)}`, () =>
    computePatterns(archive, selection, nowMs),
  );
}

export function discoveryRatioFor(
  archive: DemoArchive,
  search: URLSearchParams,
  nowMs: number,
): DiscoveryRatio {
  const selection = parseAnalyticsParams(search);
  return cached(
    archive,
    `discovery-ratio|${selectionKey(selection, nowMs)}`,
    () => computeDiscoveryRatio(archive, selection, nowMs),
  );
}

export function calendarFor(
  archive: DemoArchive,
  search: URLSearchParams,
  nowMs: number,
): ListeningCalendar {
  const selection = parseAnalyticsParams(search);
  return cached(archive, `calendar|${selectionKey(selection, nowMs)}`, () =>
    computeCalendar(archive, selection, nowMs),
  );
}

export function milestonesFor(
  archive: DemoArchive,
  search: URLSearchParams,
  _nowMs: number,
): ListeningMilestones {
  // The server normalizes milestones to all time; the period still validates.
  parseAnalyticsParams(search);
  return cached(archive, "milestones", () =>
    computeMilestones(archive, _nowMs),
  );
}

export function periodComparisonFor(
  archive: DemoArchive,
  search: URLSearchParams,
  nowMs: number,
): PeriodComparison {
  const selection = parseAnalyticsParams(search);
  return cached(
    archive,
    `period-comparison|${selectionKey(selection, nowMs)}`,
    () => computePeriodComparison(archive, selection, nowMs),
  );
}

export function onThisDayFor(archive: DemoArchive, nowMs: number): OnThisDay {
  return cached(archive, `on-this-day|${Math.floor(nowMs / 60_000)}`, () =>
    computeOnThisDay(archive, nowMs),
  );
}

export function topRatedFor(
  archive: DemoArchive,
  overlayRatings: Record<string, number>,
): TopRated {
  // The ratings fingerprint invalidates the cache when the user rates music.
  const fingerprint: Record<string, number> = { ...archive.ratings };
  for (const [key, value] of Object.entries(overlayRatings)) {
    if (typeof value === "number" && Number.isFinite(value))
      fingerprint[key] = value;
  }
  return cached(archive, `top-rated|${JSON.stringify(fingerprint)}`, () =>
    computeTopRated(archive, overlayRatings),
  );
}

/**
 * Runs a synchronous consultation computation behind the async API boundary:
 * contract errors reject exactly like the HTTP boundary would.
 */
export function analyticsCall<T>(run: () => T): Promise<T> {
  try {
    return Promise.resolve(run());
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}
