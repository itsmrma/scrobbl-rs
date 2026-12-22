// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Entity-scoped Music pages and non-destructive curation flows for the demo
 * (ticket #342).
 *
 * Mirrors the Rust consultation/curation boundary client-side:
 * - `src/browse.rs::music_in` — the Music page: canonical name-group card,
 *   entity-scoped totals for the selected period, and the rank badge (same
 *   period, plays order, shared positions for ties, absent at zero counted
 *   plays).
 * - `src/library.rs` — `Details`/`Edit`: local corrections (*correzione
 *   locale*) that keep the original observation (*osservazione originale*)
 *   name, and personal ratings (*voto personale*) in 0.5–5.0 half-star steps
 *   with the server's exact validation messages.
 * - `src/name_groups.rs` — reversible name grouping (*raggruppamento per
 *   nome*): default groups keyed by lower-cased source name (artists) or
 *   (title, artist) (albums), manual separation groups, and rejoin. The
 *   distinct namesakes LiSA vs. LISA share one default group; separation and
 *   rejoin never touch a listen or a catalog record.
 *
 * Deliberate demo simplifications (documented per the two-way loop, spec
 * #334):
 * - The untouched rankings/search/history engines keep source entity ids, so
 *   identity collapsing lives only in these curation-owned endpoints.
 * - Group cards are consulted jointly (totals/rank/calendar/milestones
 *   aggregate the group members) and display the representative's name — the
 *   first member in catalog order, like the server's group representative.
 * - Corrections and ratings are keyed by the representative entity id: the
 *   server keys `local_corrections` by the canonical group id, and the demo
 *   Top Rated reads catalog-keyed `overlay.ratings`.
 * - Group member search matches case-insensitive substrings (the SQLite
 *   `LIKE`/`COLLATE NOCASE` analogue); `sample` is the smallest track title.
 * - `Details.rating` reflects user-set overlay ratings only (the server's
 *   `local_corrections` parity), keeping unrated distinct from zero stars;
 *   the seeded archive ratings remain a Top Rated baseline.
 */
import type {
  Details,
  Edit,
  GroupMember,
  GroupPage,
  ImageCredit,
  Listen,
  ListeningCalendar,
  ListeningMilestones,
  MusicPage,
  Totals,
} from "../../frontend/src/generated";
import type { DemoArchive } from "./archive.ts";
import { CATALOG } from "./catalog.ts";
import {
  computeCalendar,
  computeMilestones,
  computeRankings,
  computeTotals,
  parseAnalyticsParams,
  selectListens,
  type AnalyticsSelection,
} from "./analytics.ts";
import {
  ARTWORK_TEMPLATES,
  defaultTemplateIndex,
  proceduralCredit,
} from "./artwork.ts";
import {
  getCustomUpload,
  getTemplateSelection,
  hasEntityArtwork,
} from "./artwork-store.ts";
import {
  saveOverlay,
  type DemoOverlay,
  type DemoStorageAdapter,
} from "./overlay.ts";

export type EntityKind = "artists" | "albums" | "tracks";

/** The server's entity-kind rejection (src/library.rs `entity`). */
function entityKind(kind: string): EntityKind {
  if (kind === "artists" || kind === "albums" || kind === "tracks") return kind;
  throw new Error("Choose artists, albums or tracks.");
}

function emptyTotals(): Totals {
  return {
    records: 0,
    listens: 0,
    tracks: 0,
    actual_ms: 0,
    estimated_ms: 0,
    unknown_durations: 0,
  };
}

// ---------------------------------------------------------------------------
// Name groups (src/name_groups.rs): default groups are derived from the
// catalog — artists by lower(trim(name)), albums by (lower(trim(title)),
// lower(artist names)) — so every catalog entity consults through a group,
// exactly like the server's ingest-time `attach`. The overlay only records
// separated entities ("kind:entityId" -> manual group id); rejoin deletes the
// entry, which restores the default group without losing any listen.
// ---------------------------------------------------------------------------

const ARTIST_DEFAULT_GROUPS = new Map<string, string>();
for (const artist of CATALOG.artists) {
  ARTIST_DEFAULT_GROUPS.set(
    artist.id,
    `name:artists:${artist.name.trim().toLowerCase()}`,
  );
}

const ALBUM_DEFAULT_GROUPS = new Map<string, string>();
for (const album of CATALOG.albums) {
  const artist = CATALOG.artistById.get(album.artistId);
  ALBUM_DEFAULT_GROUPS.set(
    album.id,
    `name:albums:${album.name.trim().toLowerCase()}|${
      artist ? artist.name.trim().toLowerCase() : ""
    }`,
  );
}

/** The default (name-key) group id of a catalog entity, or null for tracks. */
export function defaultNameGroup(
  kind: EntityKind,
  entityId: string,
): string | null {
  if (kind === "artists") return ARTIST_DEFAULT_GROUPS.get(entityId) ?? null;
  if (kind === "albums") return ALBUM_DEFAULT_GROUPS.get(entityId) ?? null;
  return null;
}

/** The group an entity currently consults through (override or default). */
export function currentNameGroup(
  overlay: DemoOverlay,
  kind: EntityKind,
  entityId: string,
): string {
  if (kind === "tracks") return entityId;
  const override = overlay.nameGroups[`${kind}:${entityId}`];
  if (typeof override === "string" && override.length > 0) return override;
  return defaultNameGroup(kind, entityId) ?? entityId;
}

/** Group members in catalog order; the first member is the representative. */
function membersOf(
  overlay: DemoOverlay,
  kind: EntityKind,
  groupId: string,
): string[] {
  if (kind === "tracks") return [];
  const source = kind === "artists" ? CATALOG.artists : CATALOG.albums;
  const members: string[] = [];
  for (const entity of source) {
    if (currentNameGroup(overlay, kind, entity.id) === groupId) {
      members.push(entity.id);
    }
  }
  return members;
}

export interface ResolvedEntity {
  kind: EntityKind;
  /** The consulted card: a name group id (or the track id itself). */
  groupId: string;
  /** Source entity ids in the group, catalog order. */
  memberIds: string[];
  /** First member in catalog order: the card's displayed identity. */
  representativeId: string;
}

/**
 * Resolves a URL id (catalog entity or known group id) to its consultation
 * card. Returns null for unknown ids; callers answer with the server's
 * NotFound for music pages and details, and with empty group pages for the
 * group inspector (the server's `canonical` leniency).
 */
export function resolveEntity(
  overlay: DemoOverlay,
  kind: EntityKind,
  id: string,
): ResolvedEntity | null {
  if (kind === "tracks") {
    return CATALOG.trackById.has(id)
      ? { kind, groupId: id, memberIds: [id], representativeId: id }
      : null;
  }
  const isEntity =
    kind === "artists"
      ? CATALOG.artistById.has(id)
      : CATALOG.albumById.has(id);
  if (isEntity) {
    const groupId = currentNameGroup(overlay, kind, id);
    const memberIds = membersOf(overlay, kind, groupId);
    return {
      kind,
      groupId,
      memberIds,
      representativeId: memberIds[0] ?? id,
    };
  }
  // Group ids resolve directly: the consulted card is the group itself.
  const memberIds = membersOf(overlay, kind, id);
  if (memberIds.length === 0) return null;
  return { kind, groupId: id, memberIds, representativeId: memberIds[0] ?? id };
}

// ---------------------------------------------------------------------------
// Display names: local corrections layer over the source names without ever
// replacing them (the original observation name stays recoverable).
// ---------------------------------------------------------------------------

function sourceName(kind: EntityKind, entityId: string): string {
  if (kind === "artists")
    return CATALOG.artistById.get(entityId)?.name ?? entityId;
  if (kind === "albums") return CATALOG.albumById.get(entityId)?.name ?? entityId;
  return CATALOG.trackById.get(entityId)?.name ?? entityId;
}

function displayName(
  overlay: DemoOverlay,
  kind: EntityKind,
  entityId: string,
): string {
  const correction = overlay.localNames[entityId];
  if (typeof correction === "string" && correction.length > 0)
    return correction;
  return sourceName(kind, entityId);
}

function ratingOf(overlay: DemoOverlay, key: string): number | null {
  const value = overlay.ratings[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Music pages (src/browse.rs::music_in)
// ---------------------------------------------------------------------------

/**
 * The listens one consultation card aggregates over the selection: tracks by
 * id, artists/albums across every member of the resolved name group (the
 * server's canonical artist/album filter collapses group members).
 */
function entityListens(
  archive: DemoArchive,
  resolved: ResolvedEntity,
  selection: AnalyticsSelection,
  nowMs: number,
): Listen[] {
  const base: AnalyticsSelection = {
    ...selection,
    artist: null,
    album: null,
    track: null,
  };
  if (resolved.kind === "tracks") {
    return selectListens(
      archive,
      { ...base, track: resolved.memberIds[0] ?? null },
      nowMs,
    );
  }
  const seen = new Map<string, Listen>();
  for (const memberId of resolved.memberIds) {
    const scoped: AnalyticsSelection =
      resolved.kind === "artists"
        ? { ...base, artist: memberId }
        : { ...base, album: memberId };
    for (const listen of selectListens(archive, scoped, nowMs)) {
      seen.set(listen.id, listen);
    }
  }
  return [...seen.values()];
}

/**
 * The rank badge: RANK() over plays for the same period with shared
 * positions, aggregated over current name-group memberships (the server
 * ranks group cards). Null when the card has no counted play in the period.
 */
function groupRank(
  archive: DemoArchive,
  kind: EntityKind,
  selection: AnalyticsSelection,
  overlay: DemoOverlay,
  resolved: ResolvedEntity,
  nowMs: number,
): number | null {
  const periodSelection: AnalyticsSelection = {
    ...selection,
    artist: null,
    album: null,
    track: null,
  };
  const ranked = computeRankings(
    selectListens(archive, periodSelection, nowMs),
    kind,
  );
  const groupPlays = new Map<string, number>();
  for (const item of ranked) {
    const group = currentNameGroup(overlay, kind, item.id);
    groupPlays.set(group, (groupPlays.get(group) ?? 0) + item.plays);
  }
  const plays = groupPlays.get(resolved.groupId);
  if (plays === undefined) return null;
  let rank = 1;
  for (const count of groupPlays.values()) {
    if (count > plays) rank += 1;
  }
  return rank;
}

export function musicFor(
  archive: DemoArchive,
  kindRaw: string,
  id: string,
  search: URLSearchParams,
  overlay: DemoOverlay,
  nowMs: number,
): MusicPage {
  const kind = entityKind(kindRaw);
  const resolved = resolveEntity(overlay, kind, id);
  if (!resolved) throw new Error("Page not found.");
  // The period still validates exactly like every consultation endpoint.
  const selection = parseAnalyticsParams(search);
  const totals =
    search.get("include_totals") === "false"
      ? emptyTotals()
      : computeTotals(entityListens(archive, resolved, selection, nowMs));
  const rank = groupRank(archive, kind, selection, overlay, resolved, nowMs);
  const representative = resolved.representativeId;
  if (kind === "artists") {
    return {
      id,
      name: displayName(overlay, kind, representative),
      kind,
      cover_url: `/api/v1/artwork/artists/${representative}`,
      album_id: null,
      album: null,
      artists: [],
      totals,
      rank,
    };
  }
  if (kind === "albums") {
    const album = CATALOG.albumById.get(representative);
    const artist = album
      ? CATALOG.artistById.get(album.artistId)
      : undefined;
    return {
      id,
      name: displayName(overlay, kind, representative),
      kind,
      cover_url: `/api/v1/artwork/albums/${representative}`,
      album_id: null,
      album: null,
      artists: artist
        ? [{ id: artist.id, name: displayName(overlay, "artists", artist.id) }]
        : [],
      totals,
      rank,
    };
  }
  const track = CATALOG.trackById.get(representative);
  const album = track ? CATALOG.albumById.get(track.albumId) : undefined;
  const artist = track
    ? CATALOG.artistById.get(track.artistId)
    : undefined;
  return {
    id,
    name: displayName(overlay, kind, representative),
    kind,
    cover_url: album ? `/api/v1/artwork/albums/${album.id}` : null,
    album_id: track?.albumId ?? null,
    album: album ? displayName(overlay, "albums", album.id) : null,
    artists: artist
      ? [{ id: artist.id, name: displayName(overlay, "artists", artist.id) }]
      : [],
    totals,
    rank,
  };
}

/**
 * The current artwork credit, keyed on the card's representative entity —
 * the same resolution the artwork seam uses in ./api.ts.
 */
function currentArtworkCredit(kind: string, id: string): ImageCredit | null {
  if (getCustomUpload(kind, id)) return null;
  const stored = getTemplateSelection(kind, id);
  const template =
    stored !== null &&
    Number.isInteger(stored) &&
    stored >= 0 &&
    stored < ARTWORK_TEMPLATES.length
      ? stored
      : defaultTemplateIndex(kind, id);
  return proceduralCredit(kind, id, template);
}

export function detailsFor(
  overlay: DemoOverlay,
  kindRaw: string,
  id: string,
): Details {
  const kind = entityKind(kindRaw);
  const resolved = resolveEntity(overlay, kind, id);
  if (!resolved) {
    // Allow artwork curation tests and synthetic placeholder IDs to query
    // artwork state without failing when the ID is outside the catalog.
    return {
      name: "",
      original_name: "",
      rating: null,
      custom_image: hasEntityArtwork(kind, id),
      spotify_url: null,
      image_credit: currentArtworkCredit(kind, id),
    };
  }
  const representative = resolved.representativeId;
  return {
    name: displayName(overlay, kind, representative),
    original_name: sourceName(kind, representative),
    rating: ratingOf(overlay, representative),
    custom_image: hasEntityArtwork(kind, representative),
    // The demo never fakes an external Spotify link (spec #334).
    spotify_url: null,
    image_credit: currentArtworkCredit(kind, representative),
  };
}

// ---------------------------------------------------------------------------
// Local corrections and personal ratings (src/library.rs::edit_entity)
// ---------------------------------------------------------------------------

export function editEntity(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  kindRaw: string,
  id: string,
  form: Edit,
): void {
  const kind = entityKind(kindRaw);
  const resolved = resolveEntity(overlay, kind, id);
  if (!resolved) throw new Error("Page not found.");
  const { name, rating } = form;
  if (name !== null && name !== undefined) {
    // The server counts the untrimmed characters and rejects empty trims.
    if (name.trim().length === 0 || [...name].length > 300) {
      throw new Error("Use a name between 1 and 300 characters.");
    }
  }
  if (rating !== null && rating !== undefined) {
    if (
      !Number.isFinite(rating) ||
      rating < 0.5 ||
      rating > 5.0 ||
      (rating * 2) % 1 !== 0
    ) {
      throw new Error(
        "Choose 0.5 to 5 stars, in half-star steps, or clear the rating.",
      );
    }
  }
  // Group cards curate through their representative (the server keys
  // corrections by the canonical group id); catalog keys stay unique across
  // kinds, so one id namespace is safe for corrections and ratings.
  const key = resolved.representativeId;
  if (name !== null && name !== undefined) overlay.localNames[key] = name.trim();
  else delete overlay.localNames[key];
  if (rating !== null && rating !== undefined) overlay.ratings[key] = rating;
  else delete overlay.ratings[key];
  saveOverlay(overlay, storage);
}

// ---------------------------------------------------------------------------
// Reversible name grouping (src/name_groups.rs)
// ---------------------------------------------------------------------------

const GROUP_PAGE_SIZE = 24;

export function nameGroupPage(
  archive: DemoArchive,
  kindRaw: string,
  id: string,
  q: string,
  page: number,
  overlay: DemoOverlay,
): GroupPage {
  if (kindRaw !== "artists" && kindRaw !== "albums") {
    throw new Error("Name groups are available for artists and albums.");
  }
  const kind = kindRaw;
  // The 500-byte search cap mirrors src/db.rs::search_pattern.
  if (new TextEncoder().encode(q).length > 500) {
    throw new Error("Search is limited to 500 bytes.");
  }
  const resolved = resolveEntity(overlay, kind, id);
  const memberIds = resolved ? resolved.memberIds : [];
  const needle = q.toLowerCase();
  // Counted listens per track, then summed per member (the server's
  // COUNT(DISTINCT l.id) over counted, non-trashed listens).
  const listensByTrack = new Map<string, number>();
  for (const listen of archive.listens) {
    if (!listen.counted) continue;
    listensByTrack.set(
      listen.track_id,
      (listensByTrack.get(listen.track_id) ?? 0) + 1,
    );
  }
  const matches: GroupMember[] = [];
  for (const memberId of memberIds) {
    const tracks =
      kind === "artists"
        ? (CATALOG.tracksByArtist.get(memberId) ?? [])
        : (CATALOG.tracksByAlbum.get(memberId) ?? []);
    // The server query inner-joins tracks: source entries without tracks
    // never appear in the group inspector.
    if (tracks.length === 0) continue;
    const name = sourceName(kind, memberId);
    const nameMatch = needle.length === 0 || name.toLowerCase().includes(needle);
    const trackMatch = tracks.some((track) =>
      track.name.toLowerCase().includes(needle),
    );
    if (!nameMatch && !trackMatch) continue;
    let listens = 0;
    for (const track of tracks) {
      listens += listensByTrack.get(track.id) ?? 0;
    }
    const sample = tracks
      .map((track) => track.name)
      .sort()
      .at(0);
    matches.push({
      id: memberId,
      name,
      sample: sample ?? "",
      tracks: tracks.length,
      listens,
    });
  }
  // ORDER BY name COLLATE NOCASE, id.
  matches.sort((a, b) => {
    const left = a.name.toLowerCase();
    const right = b.name.toLowerCase();
    if (left < right) return -1;
    if (left > right) return 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const total = matches.length;
  const safePage = Number.isFinite(page)
    ? Math.min(1_000_000, Math.max(1, Math.floor(page)))
    : 1;
  const start = (safePage - 1) * GROUP_PAGE_SIZE;
  // can_rejoin: any member of the group currently sits outside its default
  // group (a separated entry can always go back).
  const canRejoin = memberIds.some(
    (memberId) =>
      currentNameGroup(overlay, kind, memberId) !==
      defaultNameGroup(kind, memberId),
  );
  return {
    members: matches.slice(start, start + GROUP_PAGE_SIZE),
    total,
    page: safePage,
    can_rejoin: canRejoin,
  };
}

export function changeNameGroup(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  kindRaw: string,
  id: string,
  action: string,
  memberIds: string[],
): { group_id: string } {
  if (kindRaw !== "artists" && kindRaw !== "albums") {
    throw new Error("Name groups are available for artists and albums.");
  }
  const kind = kindRaw;
  if (!Array.isArray(memberIds) || memberIds.length === 0 || memberIds.length > 1000) {
    throw new Error("Choose between 1 and 1000 source entries.");
  }
  if (action !== "separate" && action !== "rejoin") {
    throw new Error("Choose separate or rejoin.");
  }
  const resolved = resolveEntity(overlay, kind, id);
  const groupMembers = new Set(resolved ? resolved.memberIds : []);
  for (const memberId of memberIds) {
    if (!groupMembers.has(memberId)) {
      throw new Error(
        "A selected entry is no longer in this group. Reload the page.",
      );
    }
  }
  if (action === "separate") {
    // A deterministic manual group id keeps the choice stable across reloads
    // without persisting any counter: the same selection always resolves to
    // the same group.
    const groupId = `name:manual:${kind}:${[...memberIds].sort().join(",")}`;
    for (const memberId of memberIds) {
      overlay.nameGroups[`${kind}:${memberId}`] = groupId;
    }
    saveOverlay(overlay, storage);
    return { group_id: groupId };
  }
  // Rejoin: every member returns to its default name group. Members of one
  // group always share one default (groups only form inside default groups),
  // so the first member's default is the destination the server returns.
  for (const memberId of memberIds) {
    delete overlay.nameGroups[`${kind}:${memberId}`];
  }
  saveOverlay(overlay, storage);
  const first = memberIds[0];
  return { group_id: defaultNameGroup(kind, first) ?? first };
}

// ---------------------------------------------------------------------------
// Entity-scoped consultation: calendar and milestones (src/browse.rs
// ::listening_calendar / listening_milestones with the canonical entity
// filter). The scoped listens feed the existing analytics primitives, so the
// range logic, year navigation, thresholds, and streak rules stay identical
// to the Overview — only the archive view is narrowed to the card.
// ---------------------------------------------------------------------------

export interface EntityScope {
  kind: EntityKind;
  id: string;
}

/**
 * Extracts the entity scope of a consultation query, mirroring the server's
 * `Filters::normalize_scope`: an explicit `kind`/`entity_type` + `id`/
 * `entity_id` pair wins (both halves required), then the direct
 * `artist`/`album`/`track` parameters. Null means "global scope".
 */
export function consultationScope(
  _overlay: DemoOverlay,
  search: URLSearchParams,
): EntityScope | null {
  const kindParam = search.get("kind") ?? search.get("entity_type");
  const idParam = search.get("id") ?? search.get("entity_id");
  if (kindParam !== null || idParam !== null) {
    if (kindParam === null || idParam === null) {
      throw new Error("Both kind and id must be provided.");
    }
    if (kindParam === "artists" || kindParam === "artist")
      return { kind: "artists", id: idParam };
    if (kindParam === "albums" || kindParam === "album")
      return { kind: "albums", id: idParam };
    if (kindParam === "tracks" || kindParam === "track")
      return { kind: "tracks", id: idParam };
    throw new Error(`Unknown entity kind '${kindParam}'.`);
  }
  const artist = search.get("artist");
  if (artist !== null && artist !== "") return { kind: "artists", id: artist };
  const album = search.get("album");
  if (album !== null && album !== "") return { kind: "albums", id: album };
  const track = search.get("track");
  if (track !== null && track !== "") return { kind: "tracks", id: track };
  return null;
}

/**
 * The archive narrowed to one consultation card: every listen credited to a
 * member of the resolved name group (tracks: the single track). Unknown ids
 * narrow to an empty view — the server's canonical filter simply matches
 * nothing, never an error.
 */
function scopedArchive(
  archive: DemoArchive,
  overlay: DemoOverlay,
  scope: EntityScope,
): DemoArchive {
  if (scope.kind === "tracks") {
    const trackId = scope.id;
    return {
      ...archive,
      listens: archive.listens.filter((listen) => listen.track_id === trackId),
    };
  }
  const resolved = resolveEntity(overlay, scope.kind, scope.id);
  if (!resolved || resolved.memberIds.length === 0) {
    return { ...archive, listens: [] };
  }
  const memberSet = new Set(resolved.memberIds);
  if (scope.kind === "artists") {
    return {
      ...archive,
      listens: archive.listens.filter((listen) =>
        listen.artists.some((artist) => memberSet.has(artist.id)),
      ),
    };
  }
  return {
    ...archive,
    listens: archive.listens.filter(
      (listen) => listen.album_id !== null && memberSet.has(listen.album_id),
    ),
  };
}

export function entityCalendarFor(
  archive: DemoArchive,
  scope: EntityScope,
  search: URLSearchParams,
  overlay: DemoOverlay,
  nowMs: number,
): ListeningCalendar {
  const selection = parseAnalyticsParams(search);
  return computeCalendar(scopedArchive(archive, overlay, scope), selection, nowMs);
}

/**
 * All-time milestones and streaks of one card. Like the server, the period
 * is normalized away (milestones always cover the entity's whole history),
 * so no period parsing happens here.
 */
export function entityMilestonesFor(
  archive: DemoArchive,
  scope: EntityScope,
  overlay: DemoOverlay,
  nowMs: number,
): ListeningMilestones {
  return computeMilestones(scopedArchive(archive, overlay, scope), nowMs);
}