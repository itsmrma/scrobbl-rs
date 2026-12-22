// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Library Search, entity choices, and Listening History filtering for the
 * demo (ticket #341).
 *
 * Mirrors the Rust consultation boundary (`src/browse.rs` search/choices and
 * the `/api/history` handler on top of `consultation::selection_at`) against
 * the deterministic synthetic archive:
 *
 * - `searchFor` matches artists, albums, and track titles by name, ordered by
 *   counted play count first. Tracks published in several editions share a
 *   search key (normalized title + credited artists), so one result surfaces
 *   the most-listened edition first with the full listened-edition breakdown
 *   (*edizione ascoltata*) attached.
 * - `choicesFor` backs the history filter typeahead: artists and albums with
 *   at least one listen, ordered by name and capped at 50.
 * - `historyFor` paginates the archive behind the full filter set: text
 *   search, artist/album/track scope, source, period and custom date bounds,
 *   calendar month/weekday, newest/oldest order, and the status toggle that
 *   reveals uncounted short plays under 30 seconds (FR-08). Unknown durations
 *   stay `null` — never coerced to zero — and estimated/actual kinds pass
 *   through untouched.
 *
 * Local name corrections (*correzione locale*) from the demo overlay rename
 * entities everywhere here, exactly like the server's metadata CTE overlays
 * `local_corrections` onto every consultation read.
 */
import type {
  EntityChoice,
  History,
  Listen,
  SearchItem,
} from "../../frontend/src/generated";
import type { DemoArchive } from "./archive.ts";
import { CATALOG } from "./catalog.ts";
import { parseAnalyticsParams, selectListens } from "./analytics.ts";

/** The server caps search queries at 500 bytes (`db::search_pattern`). */
const SEARCH_BYTE_LIMIT = 500;

/** Page sizes the server accepts for paginated consultation reads. */
const VALID_PAGE_SIZES = [10, 25, 50, 100];

/** Status filter names accepted by `/api/history` (default: counted). */
const HISTORY_STATUSES = [
  "all",
  "counted",
  "short",
  "actual",
  "estimated",
  "review",
];

/** SQLite `%w` weekday indices (0 = Sunday), keyed by the API names. */
const WEEKDAY_INDEX = new Map<string, number>([
  ["sunday", 0],
  ["monday", 1],
  ["tuesday", 2],
  ["wednesday", 3],
  ["thursday", 4],
  ["friday", 5],
  ["saturday", 6],
]);

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Case-insensitive substring match, mirroring SQLite `LIKE '%q%'`. */
function matchesQuery(name: string, needle: string): boolean {
  return name.toLowerCase().includes(needle);
}

/**
 * Trims a query and enforces the server's 500-byte limit. Whitespace-only
 * queries normalize to the empty string.
 */
function trimmedQuery(q: string): string {
  const trimmed = q.trim();
  if (new TextEncoder().encode(trimmed).length > SEARCH_BYTE_LIMIT) {
    throw new Error("Search is limited to 500 bytes.");
  }
  return trimmed;
}

/** Own-property lookup for overlay corrections (prototype-safe). */
function localName(
  localNames: Record<string, string>,
  id: string,
  fallback: string,
): string {
  return Object.hasOwn(localNames, id) ? localNames[id] : fallback;
}

function compareText(left: string, right: string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareId(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** UTC weekday index of a YYYY-MM-DD local date (0 = Sunday). */
function weekdayIndexOf(dateStr: string): number {
  return new Date(Date.parse(`${dateStr}T00:00:00Z`)).getUTCDay();
}

// ---------------------------------------------------------------------------
// Per-archive listen index (memoized by archive identity, like analytics)
// ---------------------------------------------------------------------------

interface ListenIndex {
  /** Counted listens per track: the search `plays` counts. */
  countedByTrack: Map<string, number>;
  /** Every listen per track: the choices presence filter. */
  anyByTrack: Map<string, number>;
}

const indexCache = new WeakMap<DemoArchive, ListenIndex>();

function indexFor(archive: DemoArchive): ListenIndex {
  let index = indexCache.get(archive);
  if (!index) {
    const countedByTrack = new Map<string, number>();
    const anyByTrack = new Map<string, number>();
    for (const listen of archive.listens) {
      anyByTrack.set(
        listen.track_id,
        (anyByTrack.get(listen.track_id) ?? 0) + 1,
      );
      if (listen.counted) {
        countedByTrack.set(
          listen.track_id,
          (countedByTrack.get(listen.track_id) ?? 0) + 1,
        );
      }
    }
    index = { countedByTrack, anyByTrack };
    indexCache.set(archive, index);
  }
  return index;
}

// ---------------------------------------------------------------------------
// Library search (mirrors browse::search_in)
// ---------------------------------------------------------------------------

interface SearchRow {
  id: string;
  name: string;
  subtitle: string;
  coverUrl: string;
  plays: number;
  /** Editions of the same song share a key; identities key on their id. */
  searchKey: string;
}

/** The album's credited artists: primary credits, most-credited first. */
function albumArtists(
  albumId: string,
  localNames: Record<string, string>,
): string {
  const credits = new Map<string, number>();
  for (const track of CATALOG.tracksByAlbum.get(albumId) ?? []) {
    credits.set(track.artistId, (credits.get(track.artistId) ?? 0) + 1);
  }
  const named = [...credits.entries()].map(([id, count]) => ({
    name: localName(localNames, id, CATALOG.artistById.get(id)?.name ?? ""),
    count,
  }));
  named.sort((a, b) => b.count - a.count || compareText(a.name, b.name));
  return named.map((entry) => entry.name).join(", ");
}

/** The track's credited artists, in credit order (the demo is single-artist). */
function trackArtists(
  artistId: string,
  localNames: Record<string, string>,
): string {
  const artist = CATALOG.artistById.get(artistId);
  return artist ? localName(localNames, artist.id, artist.name) : "";
}

function artistRows(
  localNames: Record<string, string>,
  countedByTrack: Map<string, number>,
): SearchRow[] {
  return CATALOG.artists.map((artist) => {
    const albums = CATALOG.albumsByArtist.get(artist.id) ?? [];
    const tracks = CATALOG.tracksByArtist.get(artist.id) ?? [];
    let plays = 0;
    for (const track of tracks) {
      plays += countedByTrack.get(track.id) ?? 0;
    }
    return {
      id: artist.id,
      name: localName(localNames, artist.id, artist.name),
      subtitle: `${albums.length} album${albums.length === 1 ? "" : "s"} · ${tracks.length} track${tracks.length === 1 ? "" : "s"}`,
      coverUrl: `/api/v1/artwork/artists/${artist.id}`,
      plays,
      searchKey: artist.id,
    };
  });
}

function albumRows(
  localNames: Record<string, string>,
  countedByTrack: Map<string, number>,
): SearchRow[] {
  return CATALOG.albums.map((album) => {
    const tracks = CATALOG.tracksByAlbum.get(album.id) ?? [];
    let plays = 0;
    for (const track of tracks) {
      plays += countedByTrack.get(track.id) ?? 0;
    }
    return {
      id: album.id,
      name: localName(localNames, album.id, album.name),
      subtitle: albumArtists(album.id, localNames),
      coverUrl: `/api/v1/artwork/albums/${album.id}`,
      plays,
      searchKey: album.id,
    };
  });
}

function trackRows(
  localNames: Record<string, string>,
  countedByTrack: Map<string, number>,
): SearchRow[] {
  return CATALOG.tracks.map((track) => {
    const album = CATALOG.albumById.get(track.albumId);
    const title = localName(localNames, track.id, track.name);
    const artists = trackArtists(track.artistId, localNames);
    const subtitle =
      album === undefined
        ? artists
        : `${artists} · ${localName(localNames, album.id, album.name)}`;
    return {
      id: track.id,
      name: title,
      subtitle,
      coverUrl: `/api/v1/artwork/albums/${track.albumId}`,
      plays: countedByTrack.get(track.id) ?? 0,
      // Editions of one song group on the normalized title and the same
      // credited artists (the server's track search key).
      searchKey: JSON.stringify([
        title.trim().toLowerCase(),
        [track.artistId].sort(),
      ]),
    };
  });
}

/**
 * Groups matching rows into search results: the most-played edition leads,
 * results order by summed plays then name then id, capped at 50.
 */
function groupSearchRows(rows: SearchRow[], needle: string): SearchItem[] {
  const groups = new Map<string, SearchRow[]>();
  for (const row of rows) {
    if (!matchesQuery(row.name, needle)) continue;
    const group = groups.get(row.searchKey);
    if (group) group.push(row);
    else groups.set(row.searchKey, [row]);
  }
  const results: (SearchItem & { totalPlays: number })[] = [];
  for (const group of groups.values()) {
    const ordered = [...group].sort(
      (a, b) =>
        b.plays - a.plays ||
        compareText(a.name, b.name) ||
        compareId(a.id, b.id),
    );
    const primary = ordered[0];
    let totalPlays = 0;
    for (const row of ordered) totalPlays += row.plays;
    results.push({
      id: primary.id,
      name: primary.name,
      subtitle: primary.subtitle,
      cover_url: primary.coverUrl,
      plays: totalPlays,
      editions: ordered.map((row) => ({
        id: row.id,
        subtitle: row.subtitle,
        cover_url: row.coverUrl,
        plays: row.plays,
      })),
      totalPlays,
    });
  }
  results.sort(
    (a, b) =>
      b.totalPlays - a.totalPlays ||
      compareText(a.name, b.name) ||
      compareId(a.id, b.id),
  );
  return results
    .slice(0, 50)
    .map(({ totalPlays: _totalPlays, ...item }) => item);
}

/**
 * Library search for one kind. Empty queries return no results; unknown
 * kinds and over-long queries reject exactly like the HTTP boundary.
 */
export function searchFor(
  archive: DemoArchive,
  kind: string,
  q: string,
  localNames: Record<string, string> = {},
): SearchItem[] {
  const trimmed = trimmedQuery(q);
  if (trimmed === "") return [];
  if (kind !== "artists" && kind !== "albums" && kind !== "tracks") {
    throw new Error("Choose artists, albums or tracks.");
  }
  const countedByTrack = indexFor(archive).countedByTrack;
  const rows =
    kind === "artists"
      ? artistRows(localNames, countedByTrack)
      : kind === "albums"
        ? albumRows(localNames, countedByTrack)
        : trackRows(localNames, countedByTrack);
  return groupSearchRows(rows, trimmed.toLowerCase());
}

// ---------------------------------------------------------------------------
// Entity choices for the history filter pickers (mirrors browse::choices)
// ---------------------------------------------------------------------------

/**
 * Typeahead choices for artists or albums: entities with at least one listen
 * whose display name matches, ordered by name then id, capped at 50. The
 * subtitle names the single listened track or counts them.
 */
export function choicesFor(
  archive: DemoArchive,
  kind: string,
  q: string,
  localNames: Record<string, string> = {},
): EntityChoice[] {
  const needle = trimmedQuery(q).toLowerCase();
  if (kind !== "artists" && kind !== "albums") {
    throw new Error("Choose artists or albums.");
  }
  const anyByTrack = indexFor(archive).anyByTrack;
  const choices: EntityChoice[] = [];
  const consider = (
    id: string,
    name: string,
    tracks: { id: string; name: string }[],
  ) => {
    const displayName = localName(localNames, id, name);
    if (!matchesQuery(displayName, needle)) return;
    let listened = 0;
    let singleTitle = "";
    for (const track of tracks) {
      if ((anyByTrack.get(track.id) ?? 0) === 0) continue;
      listened += 1;
      singleTitle = localName(localNames, track.id, track.name);
    }
    if (listened === 0) return;
    choices.push({
      id,
      name: displayName,
      subtitle: listened === 1 ? singleTitle : `${listened} tracks`,
    });
  };
  if (kind === "artists") {
    for (const artist of CATALOG.artists) {
      consider(
        artist.id,
        artist.name,
        CATALOG.tracksByArtist.get(artist.id) ?? [],
      );
    }
  } else {
    for (const album of CATALOG.albums) {
      consider(album.id, album.name, CATALOG.tracksByAlbum.get(album.id) ?? []);
    }
  }
  choices.sort((a, b) => compareText(a.name, b.name) || compareId(a.id, b.id));
  return choices.slice(0, 50);
}

// ---------------------------------------------------------------------------
// Listening history (mirrors the /api/history handler)
// ---------------------------------------------------------------------------

/** Does one listen satisfy the `status` filter? Validated before calling. */
function statusAllows(listen: Listen, status: string): boolean {
  switch (status) {
    case "all":
      return true;
    case "counted":
      return listen.counted;
    case "short":
      return !listen.counted;
    case "actual":
      return listen.duration_kind === "actual";
    case "estimated":
      return (
        listen.duration_kind === "estimated" ||
        listen.duration_kind === "unknown"
      );
    case "review":
      return listen.needs_review;
    default:
      // The status whitelist rejects anything else before this runs.
      return false;
  }
}

/** History text search spans track titles, album names, and artist names. */
function listenMatchesQuery(
  listen: Listen,
  needle: string,
  localNames: Record<string, string>,
): boolean {
  if (
    matchesQuery(localName(localNames, listen.track_id, listen.title), needle)
  )
    return true;
  if (listen.album !== null && listen.album_id !== null) {
    if (
      matchesQuery(localName(localNames, listen.album_id, listen.album), needle)
    )
      return true;
  }
  for (const artist of listen.artists) {
    if (matchesQuery(localName(localNames, artist.id, artist.name), needle))
      return true;
  }
  return false;
}

/** Overlays local name corrections onto one history row (identity-preserving). */
function applyLocalNames(
  listen: Listen,
  localNames: Record<string, string>,
): Listen {
  const title = localName(localNames, listen.track_id, listen.title);
  const album =
    listen.album === null || listen.album_id === null
      ? listen.album
      : localName(localNames, listen.album_id, listen.album);
  let artists = listen.artists;
  let artistsCorrected = false;
  for (const artist of listen.artists) {
    if (Object.hasOwn(localNames, artist.id)) {
      artistsCorrected = true;
      break;
    }
  }
  if (artistsCorrected) {
    artists = listen.artists.map((artist) => ({
      id: artist.id,
      name: localName(localNames, artist.id, artist.name),
    }));
  }
  if (
    title === listen.title &&
    album === listen.album &&
    artists === listen.artists
  )
    return listen;
  return { ...listen, title, album, artists };
}

/**
 * One page of the Listening History. Defaults to counted listens, newest
 * first, 50 per page; `status=all` (or `short`) reveals the uncounted
 * sub-30-second plays without touching the counted totals. Period, custom
 * date bounds, artist/album/track scope, and chart segments reuse the
 * analytics selection; unknown durations stay `null` end to end.
 */
export function historyFor(
  archive: DemoArchive,
  search: URLSearchParams,
  localNames: Record<string, string> = {},
  nowMs: number = Date.now(),
): History {
  const pageSize =
    search.get("page_size") === null ? 50 : Number(search.get("page_size"));
  if (!VALID_PAGE_SIZES.includes(pageSize)) {
    throw new Error("Choose 10, 25, 50 or 100 results per page.");
  }
  const orderRaw = search.get("order");
  const order = orderRaw === null ? "desc" : orderRaw;
  if (order !== "desc" && order !== "asc") {
    throw new Error("Choose ascending or descending order.");
  }
  const page = Math.min(
    1_000_000,
    Math.max(1, Math.floor(Number(search.get("page") ?? "1")) || 1),
  );
  // Period, custom bounds, and year expansion (the server parses these first).
  const selection = parseAnalyticsParams(search);

  let month: number | null = null;
  const monthRaw = search.get("month");
  if (monthRaw !== null && monthRaw !== "") {
    month = Number(monthRaw);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new Error("The month must be between 1 and 12.");
    }
  }
  let weekday: number | null = null;
  const weekdayRaw = search.get("weekday");
  if (weekdayRaw !== null && weekdayRaw !== "") {
    const index = WEEKDAY_INDEX.get(weekdayRaw);
    if (index === undefined) throw new Error("Unknown weekday.");
    weekday = index;
  }
  const statusRaw = search.get("status");
  const status = statusRaw === null ? "counted" : statusRaw;
  if (!HISTORY_STATUSES.includes(status)) {
    throw new Error("Unknown listen filter.");
  }
  let needle: string | null = null;
  const queryRaw = search.get("q");
  if (queryRaw !== null && queryRaw.trim() !== "") {
    if (new TextEncoder().encode(queryRaw).length > SEARCH_BYTE_LIMIT) {
      throw new Error("Search is limited to 500 bytes.");
    }
    needle = queryRaw.toLowerCase();
  }
  const sourceRaw = search.get("source");
  const source = sourceRaw !== null && sourceRaw !== "" ? sourceRaw : null;

  let matched = selectListens(archive, selection, nowMs);
  if (
    needle !== null ||
    source !== null ||
    month !== null ||
    weekday !== null ||
    status !== "all"
  ) {
    matched = matched.filter((listen) => {
      if (needle !== null && !listenMatchesQuery(listen, needle, localNames))
        return false;
      if (!statusAllows(listen, status)) return false;
      if (source !== null && !listen.sources.includes(source)) return false;
      if (month !== null && Number(listen.local_date.slice(5, 7)) !== month)
        return false;
      if (weekday !== null && weekdayIndexOf(listen.local_date) !== weekday)
        return false;
      return true;
    });
  }

  // Newest first by default; ids break ties in the display direction.
  const direction = order === "asc" ? 1 : -1;
  matched.sort((a, b) => {
    const byTime = (a.played_at_ms - b.played_at_ms) * direction;
    if (byTime !== 0) return byTime;
    return compareId(a.id, b.id) * direction;
  });

  const total = matched.length;
  const start = (page - 1) * pageSize;
  return {
    items: matched
      .slice(start, start + pageSize)
      .map((listen) => applyLocalNames(listen, localNames)),
    total,
    page,
    page_size: pageSize,
    timezone: archive.timezone,
  };
}
