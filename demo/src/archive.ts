// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Seeded deterministic synthetic archive for the demo (ticket #337).
 *
 * Generates ~36,000 listens across a 4-year window anchored dynamically to
 * the session-start timestamp, so relative periods ("Today", "Last 7 days"),
 * listening streaks, and multi-year "On This Day" memories are always
 * populated regardless of the visit date (spec #334). The same (seed, anchor,
 * timezone) triple always rebuilds the exact same archive in memory; nothing
 * is serialized except the compact overlay (see ./overlay.ts).
 *
 * Distribution model:
 * - per-artist exact listen quotas (largest remainder) keep BTS strictly #1
 *   and Ado strictly #2 by all-time counted listens for every seed;
 * - day sampling combines seasonal, day-of-week, and per-artist era /
 *   release-spike weights; hour-of-day uses a non-uniform local-time curve;
 * - duration kinds follow the scrobbl.rs counting rules (FR-08): ~94% counted
 *   actual plays (>= 30,000 ms), ~3% uncounted short plays (< 30,000 ms,
 *   searchable in history), ~2% estimated, ~1% unknown (null, never 0).
 */
import { CATALOG, type CatalogAlbum, type CatalogTrack } from "./catalog.ts";
import type {
  DurationKind,
  Listen,
  Totals,
} from "../../frontend/src/generated";

/** Default archive volume (spec target ~36,000; tests allow 25,000-45,000). */
export const DEFAULT_TOTAL_LISTENS = 36_000;

/** FR-08 counting threshold: actual plays below this are not counted. */
export const COUNTED_THRESHOLD_MS = 30_000;

/** ~4 years of local calendar days (leap-aware average 365.25 x 4). */
const WINDOW_DAYS = 1_461;
const LAST_DAY = WINDOW_DAYS - 1;

// Kind slot codes; 0 (counted actual) is the switch default below.
const KIND_SHORT = 1;
const KIND_ESTIMATED = 2;
const KIND_UNKNOWN = 3;

/** Domain counting-rule mix (FR-08 / spec #334). */
const kindWeights = [94, 3, 2, 1];

/** Seasonal month weights, January first. */
const monthWeights = [
  1.15, 1.1, 1.0, 0.95, 0.9, 0.85, 0.85, 0.9, 1.0, 1.1, 1.2, 1.25,
];

/** Day-of-week weights, Monday first (midweek-heavy, lighter weekends). */
const weekdayWeights = [1.05, 1.1, 1.1, 1.05, 0.95, 0.85, 0.9];

/** Hour-of-day weights, local time, 0-23 (commute + evening peaks). */
const hourWeights = [
  0.3, 0.2, 0.15, 0.1, 0.1, 0.15, 0.4, 0.7, 1.0, 0.9, 0.8, 0.85, 0.9, 0.7, 0.65,
  0.7, 0.8, 1.0, 1.1, 1.0, 0.9, 0.95, 0.7, 0.45,
];

export interface ArchiveOptions {
  /** Deterministic PRNG seed (stored in the overlay until Reset demo). */
  seed: number;
  /** Session-start anchor: the 4-year window ends at this local day. */
  anchorMs: number;
  /** IANA timezone of the assigned calendar (fallback "UTC"). */
  timezone: string;
  /** Week start, 0 = Monday (matches the Rust calendar contract). */
  weekStart?: number;
  /** Total listen volume; defaults to DEFAULT_TOTAL_LISTENS. */
  totalListens?: number;
}

export interface DemoArchive {
  seed: number;
  anchorMs: number;
  timezone: string;
  weekStart: number;
  /** Sorted newest-first; ids are assigned after sorting. */
  listens: Listen[];
  /** Counted-only Totals DTO (FR-08 semantics, mirrors browse.rs). */
  totals: Totals;
  /** ~10 deterministic initial personal ratings (3.5-5.0 stars, 0.5 steps). */
  ratings: Record<string, number>;
  firstListenMs: number | null;
  /** Wall-clock generation time in ms (boot budget: < 150 ms). */
  generationMs: number;
}

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32): small, fast, and identical everywhere.
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Largest-remainder allocation: exact integer counts summing to total. */
function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  const exact = weights.map((weight) => (total * weight) / sum);
  const counts = exact.map((value) => Math.floor(value));
  let remainder = total - counts.reduce((acc, value) => acc + value, 0);
  const order = exact
    .map((value, index) => ({ fraction: value - Math.floor(value), index }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let i = 0; remainder > 0; i += 1, remainder -= 1) {
    counts[order[i % order.length].index] += 1;
  }
  return counts;
}

/** In-place Fisher-Yates shuffle driven by the seeded PRNG. */
function shuffle<T>(items: T[], random: () => number): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const swap = items[i];
    items[i] = items[j];
    items[j] = swap;
  }
  return items;
}

/** Cumulative-weight CDF whose last entry is the total mass. */
function buildCdf(weights: number[]): Float64Array {
  const cdf = new Float64Array(weights.length);
  let cumulative = 0;
  for (let i = 0; i < weights.length; i += 1) {
    cumulative += weights[i];
    cdf[i] = cumulative;
  }
  return cdf;
}

/** First index whose cumulative mass exceeds r (r in [0, total)). */
function sampleIndex(cdf: Float64Array, r: number): number {
  let low = 0;
  let high = cdf.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (cdf[mid] > r) high = mid;
    else low = mid + 1;
  }
  return low;
}

// ---------------------------------------------------------------------------
// Timezone helpers: exact local-midnight computation with DST correction.
// ---------------------------------------------------------------------------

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
    formatter = new Intl.DateTimeFormat("en-US", {
      ...options,
      timeZone,
    });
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

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function utcDateStr(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(
    date.getUTCDate(),
  )}`;
}

interface DayParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function dayPartsAt(timeZone: string, ms: number): DayParts {
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of partsFormatter(timeZone).formatToParts(ms)) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value) % 24;
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
      default:
        break;
    }
  }
  return { year, month, day, hour, minute, second };
}

function offsetAt(timeZone: string, ms: number): number {
  const parts = dayPartsAt(timeZone, ms);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Instant of 00:00 local wall-clock time on the given calendar date. */
function localMidnightMs(timeZone: string, dateStr: string): number {
  const utcMid = Date.parse(`${dateStr}T00:00:00Z`);
  let offset = offsetAt(timeZone, utcMid);
  let guess = utcMid - offset;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const nextOffset = offsetAt(timeZone, guess);
    if (nextOffset === offset) break;
    offset = nextOffset;
    guess = utcMid - offset;
  }
  return guess;
}

function localDateStr(timeZone: string, ms: number): string {
  const parts = dayPartsAt(timeZone, ms);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function addDays(dateStr: string, days: number): string {
  return utcDateStr(Date.parse(`${dateStr}T00:00:00Z`) + days * 86_400_000);
}

/** Week-start date (YYYY-MM-DD) of the week containing dateStr. */
function weekDateStr(dateStr: string, weekStart: number): string {
  const utcMid = Date.parse(`${dateStr}T00:00:00Z`);
  const sundayBased = new Date(utcMid).getUTCDay();
  const mondayBased = (sundayBased + 6) % 7;
  const offset = (((mondayBased - weekStart) % 7) + 7) % 7;
  return utcDateStr(utcMid - offset * 86_400_000);
}

// ---------------------------------------------------------------------------
// Era / release-spike weighting: an album contributes a spike in its release
// year that decays afterwards, plus a small permanent catalog baseline.
// ---------------------------------------------------------------------------

const ERA_BASELINE = 0.15;
const ERA_DECAY = 0.55;

function eraFactorFor(albums: CatalogAlbum[], year: number): number {
  let factor = 0;
  for (const album of albums) {
    if (album.year > year) continue;
    factor += ERA_BASELINE + Math.pow(ERA_DECAY, year - album.year);
  }
  return factor;
}

// ---------------------------------------------------------------------------
// Archive generation
// ---------------------------------------------------------------------------

export function generateArchive(options: ArchiveOptions): DemoArchive {
  const startedAt = performance.now();
  const {
    seed,
    anchorMs,
    timezone,
    weekStart = 0,
    totalListens = DEFAULT_TOTAL_LISTENS,
  } = options;
  const random = mulberry32(seed);

  // 1. Window: 1,461 local calendar days ending at the visitor's local today.
  const lastDayStr = localDateStr(timezone, anchorMs);
  const dayDate = new Array<string>(WINDOW_DAYS);
  const dayWeek = new Array<string>(WINDOW_DAYS);
  const dayYear = new Array<number>(WINDOW_DAYS);
  const dayMonth = new Array<number>(WINDOW_DAYS);
  const dayWeekday = new Array<number>(WINDOW_DAYS);
  const dayMidnight = new Array<number>(WINDOW_DAYS);
  for (let day = 0; day < WINDOW_DAYS; day += 1) {
    const dateStr = addDays(lastDayStr, day - LAST_DAY);
    const utcMid = Date.parse(`${dateStr}T00:00:00Z`);
    const sundayBased = new Date(utcMid).getUTCDay();
    const mondayBased = (sundayBased + 6) % 7;
    const month = Number(dateStr.slice(5, 7));
    dayDate[day] = dateStr;
    dayWeek[day] = weekDateStr(dateStr, weekStart);
    dayYear[day] = Number(dateStr.slice(0, 4));
    dayMonth[day] = month;
    dayWeekday[day] = mondayBased;
    dayMidnight[day] = localMidnightMs(timezone, dateStr);
  }
  // The anchor day only exposes the elapsed local seconds, so no listen can
  // be timestamped after the session started.
  const anchorDayElapsedSec = Math.max(
    0,
    Math.min(86_399, Math.floor((anchorMs - dayMidnight[LAST_DAY]) / 1000)),
  );

  // 2. Global day weights (seasonal x weekday) and hour CDF.
  const globalDayWeights = new Float64Array(WINDOW_DAYS);
  for (let day = 0; day < WINDOW_DAYS; day += 1) {
    globalDayWeights[day] =
      monthWeights[dayMonth[day] - 1] * weekdayWeights[dayWeekday[day]];
  }
  const hourCdf = buildCdf(hourWeights);
  const hourTotal = hourCdf[hourWeights.length - 1];

  // 3. Per-artist day CDFs: global shape x per-artist era / release spikes.
  const artists = CATALOG.artists;
  const dayCdfs = new Array<Float64Array>(artists.length);
  for (let artistIndex = 0; artistIndex < artists.length; artistIndex += 1) {
    const albums = CATALOG.albumsByArtist.get(artists[artistIndex].id) ?? [];
    const eraByYear = new Map<number, number>();
    const cdf = new Float64Array(WINDOW_DAYS);
    let cumulative = 0;
    for (let day = 0; day < WINDOW_DAYS; day += 1) {
      const year = dayYear[day];
      let era = eraByYear.get(year);
      if (era === undefined) {
        era = eraFactorFor(albums, year);
        eraByYear.set(year, era);
      }
      cumulative += globalDayWeights[day] * era;
      cdf[day] = cumulative;
    }
    dayCdfs[artistIndex] = cdf;
  }

  // 4. Per-artist track CDFs with a permanent recency bias.
  const anchorYear = Number(lastDayStr.slice(0, 4));
  const trackCdfs = new Array<Float64Array>(artists.length);
  const artistTracks = new Array<CatalogTrack[]>(artists.length);
  for (let artistIndex = 0; artistIndex < artists.length; artistIndex += 1) {
    const tracks = CATALOG.tracksByArtist.get(artists[artistIndex].id) ?? [];
    artistTracks[artistIndex] = tracks;
    const weights = tracks.map((track) => {
      const album = CATALOG.albumById.get(track.albumId);
      const recency =
        album === undefined
          ? 1
          : 1 + 1.2 * Math.exp(-(anchorYear - album.year) / 2.5);
      return track.weight * recency;
    });
    trackCdfs[artistIndex] = buildCdf(weights);
  }

  // 5. Exact per-artist quotas keep BTS #1 / Ado #2 for every seed, and the
  //    globally shuffled kind slots keep the counting-rule mix exact overall.
  const counts = allocate(
    totalListens,
    artists.map((artist) => artist.weight),
  );
  const kindCounts = allocate(totalListens, kindWeights);
  const kindSlots = new Array<number>(totalListens);
  let slotCursor = 0;
  for (let kind = 0; kind < kindCounts.length; kind += 1) {
    for (let i = 0; i < kindCounts[kind]; i += 1) {
      kindSlots[slotCursor] = kind;
      slotCursor += 1;
    }
  }
  shuffle(kindSlots, random);

  // 6. Generate the listens in artist blocks.
  const listens: Listen[] = [];
  let slot = 0;
  for (let artistIndex = 0; artistIndex < artists.length; artistIndex += 1) {
    const artist = artists[artistIndex];
    const tracks = artistTracks[artistIndex];
    const dayCdf = dayCdfs[artistIndex];
    const dayTotal = dayCdf[WINDOW_DAYS - 1];
    const trackCdf = trackCdfs[artistIndex];
    const trackTotal = trackCdf[tracks.length - 1];
    for (let n = 0; n < counts[artistIndex]; n += 1) {
      const day = sampleIndex(dayCdf, random() * dayTotal);
      let playedAtMs: number;
      if (day === LAST_DAY && anchorDayElapsedSec < 86_400) {
        playedAtMs =
          dayMidnight[day] + Math.floor(random() * anchorDayElapsedSec) * 1000;
      } else {
        const hour = sampleIndex(hourCdf, random() * hourTotal);
        const minute = Math.floor(random() * 60);
        const second = Math.floor(random() * 60);
        playedAtMs =
          dayMidnight[day] + (hour * 3600 + minute * 60 + second) * 1000;
      }
      const track = tracks[sampleIndex(trackCdf, random() * trackTotal)];
      const album = CATALOG.albumById.get(track.albumId);
      if (album === undefined) continue;

      let listenedMs: number | null;
      let durationKind: DurationKind;
      let counted: boolean;
      switch (kindSlots[slot]) {
        case KIND_SHORT:
          listenedMs = 5000 + Math.floor(random() * 25_000);
          durationKind = "actual";
          counted = false;
          break;
        case KIND_ESTIMATED:
          listenedMs = track.durationMs;
          durationKind = "estimated";
          counted = track.durationMs >= COUNTED_THRESHOLD_MS;
          break;
        case KIND_UNKNOWN:
          listenedMs = null;
          durationKind = "unknown";
          counted = true;
          break;
        default:
          // Counted actual play: near the published duration, never < 30 s.
          listenedMs = Math.max(
            COUNTED_THRESHOLD_MS,
            Math.round(track.durationMs * (0.88 + random() * 0.27)),
          );
          durationKind = "actual";
          counted = true;
          break;
      }
      slot += 1;

      listens.push({
        id: "",
        track_id: track.id,
        title: track.name,
        album_id: album.id,
        timezone,
        local_date: dayDate[day],
        week_date: dayWeek[day],
        album: album.name,
        cover_url: `/api/v1/artwork/albums/${album.id}`,
        spotify_url: null,
        played_at_ms: playedAtMs,
        first_acquired_at_ms: playedAtMs,
        listened_ms: listenedMs,
        duration_kind: durationKind,
        counted,
        needs_review: false,
        artists: [{ id: artist.id, name: artist.name }],
        sources: ["spotify_import"],
      });
    }
  }

  // 7. Newest-first order, then deterministic ids.
  listens.sort((a, b) => b.played_at_ms - a.played_at_ms);
  for (let i = 0; i < listens.length; i += 1) {
    listens[i].id = `lsn-${String(i + 1).padStart(6, "0")}`;
  }

  // 8. Counted-only totals (FR-08 semantics, mirrors the Rust totals query).
  let countedPlays = 0;
  let actualMs = 0;
  let estimatedMs = 0;
  let unknownDurations = 0;
  const playedTracks = new Set<string>();
  for (const listen of listens) {
    if (!listen.counted) continue;
    countedPlays += 1;
    playedTracks.add(listen.track_id);
    if (listen.duration_kind === "actual") {
      actualMs += listen.listened_ms ?? 0;
    } else if (listen.duration_kind === "estimated") {
      estimatedMs += listen.listened_ms ?? 0;
    } else {
      unknownDurations += 1;
    }
  }
  const totals: Totals = {
    records: listens.length,
    listens: countedPlays,
    tracks: playedTracks.size,
    actual_ms: actualMs,
    estimated_ms: estimatedMs,
    unknown_durations: unknownDurations,
  };

  // 9. ~10 deterministic initial personal ratings (3.5-5.0 in 0.5 steps).
  const ratingPool: string[] = [];
  for (const artist of CATALOG.artists) ratingPool.push(artist.id);
  for (const album of CATALOG.albums) ratingPool.push(album.id);
  for (const track of CATALOG.tracks) ratingPool.push(track.id);
  shuffle(ratingPool, random);
  const ratings: Record<string, number> = {};
  for (let i = 0; i < 10 && i < ratingPool.length; i += 1) {
    ratings[ratingPool[i]] = 3.5 + 0.5 * Math.floor(random() * 4);
  }

  return {
    seed: seed >>> 0,
    anchorMs,
    timezone,
    weekStart,
    listens,
    totals,
    ratings,
    firstListenMs:
      listens.length > 0 ? listens[listens.length - 1].played_at_ms : null,
    generationMs: performance.now() - startedAt,
  };
}
