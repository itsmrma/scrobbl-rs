// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Duplicate review, conservative automatic review, recoverable Trash, and Undo
 * for the client-side demo (ticket #343).
 *
 * The demo seeds 4 reviewable possible-duplicate groups (paired listens with
 * playback context metadata), 1 undoable past decision, and 1 listen already
 * in Trash so every tab of Review duplicates feels lived-in on first arrival.
 * User decisions, trashed listen IDs, and undo state persist compactly in
 * the demo overlay (`overlay.review`) and survive page reloads.
 */
import type { DurationKind, Listen } from "../../frontend/src/generated";
import type { PlaybackContext, ReviewPage, ReviewRecord } from "./api";
import {
  saveOverlay,
  type DemoOverlay,
  type DemoStorageAdapter,
} from "./overlay.ts";

const PAGE_SIZE = 20;
const DECISIONS_PAGE_SIZE = 10;

export interface DemoReviewDecision {
  id: string;
  at_ms: number;
  group_id: string;
  item_ids: string[];
  keep_id: string | null;
  trashed_ids: string[];
  count: number;
  removed: number;
}

export interface DemoReviewTrashEntry {
  id: string;
  decision_id: string | null;
  trashed_at_ms: number;
}

export interface DemoReviewState {
  /** Group IDs resolved (kept separate or deduplicated) by manual or auto review. */
  resolvedGroups: string[];
  /** Undoable past decisions, newest first at read time. */
  decisions: DemoReviewDecision[];
  /** Currently trashed synthetic review listens. */
  trash: DemoReviewTrashEntry[];
  /** Optimistic revision counters per review item id. */
  revisions: Record<string, number>;
  /** Monotonic sequence for new decision ids. */
  nextDecisionSeq: number;
}

interface SeedGroupDef {
  id: string;
  items: ReviewRecord[];
}

export interface AutomaticReviewPreview {
  token: string;
  groups: number;
  records: number;
  trash: number;
  separate: number;
  lonely: number;
  remaining: number;
}

export interface TrashPage {
  total: number;
  items: (Listen & { decision_id: string | null; trashed_at_ms: number })[];
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function makeRecord(input: {
  id: string;
  played_at_ms: number;
  artist_id: string;
  artist_name: string;
  album_id: string;
  album_name: string;
  track_id: string;
  title: string;
  sources: string[];
  duration_kind: DurationKind;
  listened_ms: number | null;
  revision: number;
  playback?: PlaybackContext;
}): ReviewRecord {
  const local_date = isoDate(input.played_at_ms);
  return {
    id: input.id,
    track_id: input.track_id,
    title: input.title,
    album_id: input.album_id,
    timezone: "UTC",
    local_date,
    week_date: local_date,
    album: input.album_name,
    cover_url: `/api/v1/artwork/albums/${encodeURIComponent(input.album_id)}`,
    spotify_url: null,
    played_at_ms: input.played_at_ms,
    first_acquired_at_ms: input.played_at_ms,
    listened_ms: input.listened_ms,
    duration_kind: input.duration_kind,
    counted: true,
    needs_review: true,
    artists: [{ id: input.artist_id, name: input.artist_name }],
    sources: input.sources,
    revision: input.revision,
    ...(input.playback ? { playback: input.playback } : {}),
  };
}

/** Deterministic reviewable duplicate groups anchored to the session timestamp. */
function seedCatalog(anchorMs: number): {
  openGroups: SeedGroupDef[];
  pastDecision: DemoReviewDecision;
  pastItems: ReviewRecord[];
  pastTrashItem: ReviewRecord;
} {
  const hour = 3_600_000;
  const day = 24 * hour;

  const openGroups: SeedGroupDef[] = [
    {
      id: "dup-bts-dynamite",
      items: [
        makeRecord({
          id: "rev-bts-dynamite-1",
          played_at_ms: anchorMs - 2 * day - 3 * hour,
          artist_id: "ar-BTS",
          artist_name: "BTS",
          album_id: "al-BTS-Dynamite",
          album_name: "Dynamite",
          track_id: "tr-BTS-Dynamite",
          title: "Dynamite",
          sources: ["Spotify"],
          duration_kind: "actual",
          listened_ms: 199_054,
          revision: 1,
          playback: {
            device: "Desktop",
            offline: false,
            skipped: false,
            reason_start: "trackdone",
            reason_end: "trackdone",
          },
        }),
        makeRecord({
          id: "rev-bts-dynamite-2",
          played_at_ms: anchorMs - 2 * day - 3 * hour + 18_000,
          artist_id: "ar-BTS",
          artist_name: "BTS",
          album_id: "al-BTS-Dynamite",
          album_name: "Dynamite",
          track_id: "tr-BTS-Dynamite",
          title: "Dynamite",
          sources: ["ListenBrainz"],
          duration_kind: "estimated",
          listened_ms: 199_054,
          revision: 1,
          playback: {
            device: "Mobile",
            offline: false,
            skipped: false,
            reason_start: "clickrow",
            reason_end: "trackdone",
          },
        }),
      ],
    },
    {
      id: "dup-ado-usseewa",
      items: [
        makeRecord({
          id: "rev-ado-usseewa-1",
          played_at_ms: anchorMs - 5 * day - 6 * hour,
          artist_id: "ar-Ado",
          artist_name: "Ado",
          album_id: "al-Ado-Kyougen",
          album_name: "Kyougen",
          track_id: "tr-Ado-Usseewa",
          title: "Usseewa",
          sources: ["Spotify"],
          duration_kind: "actual",
          listened_ms: 206_386,
          revision: 1,
          playback: {
            device: "Mobile",
            offline: true,
            skipped: false,
            reason_start: "fwdbtn",
            reason_end: "trackdone",
          },
        }),
        makeRecord({
          id: "rev-ado-usseewa-2",
          played_at_ms: anchorMs - 5 * day - 6 * hour + 25_000,
          artist_id: "ar-Ado",
          artist_name: "Ado",
          album_id: "al-Ado-Kyougen",
          album_name: "Kyougen",
          track_id: "tr-Ado-Usseewa",
          title: "Usseewa",
          sources: ["Spotify Extended History"],
          duration_kind: "actual",
          listened_ms: 206_386,
          revision: 1,
          playback: {
            device: "Mobile",
            offline: true,
            skipped: false,
            reason_start: "fwdbtn",
            reason_end: "trackdone",
          },
        }),
      ],
    },
    {
      id: "dup-lp-numb",
      items: [
        makeRecord({
          id: "rev-lp-numb-1",
          played_at_ms: anchorMs - 9 * day - 2 * hour,
          artist_id: "ar-Linkin-Park",
          artist_name: "Linkin Park",
          album_id: "al-Linkin-Park-Meteora",
          album_name: "Meteora",
          track_id: "tr-Linkin-Park-Numb",
          title: "Numb",
          sources: ["Spotify"],
          duration_kind: "actual",
          listened_ms: 185_586,
          revision: 1,
          playback: {
            device: "Web Player",
            offline: false,
            skipped: false,
            reason_start: "trackdone",
            reason_end: "trackdone",
          },
        }),
        makeRecord({
          id: "rev-lp-numb-2",
          played_at_ms: anchorMs - 9 * day - 2 * hour + 42_000,
          artist_id: "ar-Linkin-Park",
          artist_name: "Linkin Park",
          album_id: "al-Linkin-Park-Meteora",
          album_name: "Meteora",
          track_id: "tr-Linkin-Park-Numb",
          title: "Numb",
          sources: ["ListenBrainz"],
          duration_kind: "unknown",
          listened_ms: null,
          revision: 1,
        }),
      ],
    },
    {
      id: "dup-lisa-gurenge",
      items: [
        makeRecord({
          id: "rev-lisa-gurenge-1",
          played_at_ms: anchorMs - 14 * day - 4 * hour,
          artist_id: "ar-LiSA",
          artist_name: "LiSA",
          album_id: "al-LiSA-LEO-NiNE",
          album_name: "LEO-NiNE",
          track_id: "tr-LiSA-Gurenge",
          title: "Gurenge",
          sources: ["Spotify"],
          duration_kind: "actual",
          listened_ms: 238_426,
          revision: 1,
          playback: {
            device: "Desktop",
            offline: false,
            skipped: false,
            reason_start: "playbtn",
            reason_end: "trackdone",
          },
        }),
        makeRecord({
          id: "rev-lisa-gurenge-2",
          played_at_ms: anchorMs - 14 * day - 4 * hour + 12_000,
          artist_id: "ar-LiSA",
          artist_name: "LiSA",
          album_id: "al-LiSA-LEO-NiNE",
          album_name: "LEO-NiNE",
          track_id: "tr-LiSA-Gurenge",
          title: "Gurenge",
          sources: ["ListenBrainz"],
          duration_kind: "estimated",
          listened_ms: 238_426,
          revision: 1,
          playback: {
            device: "Desktop",
            offline: false,
            skipped: false,
            reason_start: "playbtn",
            reason_end: "trackdone",
          },
        }),
      ],
    },
  ];

  const pastKeep = makeRecord({
    id: "rev-past-kept-1",
    played_at_ms: anchorMs - 20 * day - 5 * hour,
    artist_id: "ar-Aimer",
    artist_name: "Aimer",
    album_id: "al-Aimer-Sun-Dance",
    album_name: "Sun Dance",
    track_id: "tr-Aimer-Kataomoi",
    title: "Kataomoi",
    sources: ["Spotify"],
    duration_kind: "actual",
    listened_ms: 215_000,
    revision: 2,
  });

  const pastTrashItem = makeRecord({
    id: "rev-past-trashed-1",
    played_at_ms: anchorMs - 20 * day - 5 * hour + 15_000,
    artist_id: "ar-Aimer",
    artist_name: "Aimer",
    album_id: "al-Aimer-Sun-Dance",
    album_name: "Sun Dance",
    track_id: "tr-Aimer-Kataomoi",
    title: "Kataomoi",
    sources: ["ListenBrainz"],
    duration_kind: "estimated",
    listened_ms: 215_000,
    revision: 2,
  });

  const pastDecision: DemoReviewDecision = {
    id: "dec-seed-1",
    at_ms: anchorMs - 19 * day,
    group_id: "dup-past-aimer",
    item_ids: [pastKeep.id, pastTrashItem.id],
    keep_id: pastKeep.id,
    trashed_ids: [pastTrashItem.id],
    count: 2,
    removed: 1,
  };

  return {
    openGroups,
    pastDecision,
    pastItems: [pastKeep, pastTrashItem],
    pastTrashItem,
  };
}

function allRecordsById(
  anchorMs: number,
): Map<string, { groupId: string; record: ReviewRecord }> {
  const seed = seedCatalog(anchorMs);
  const map = new Map<string, { groupId: string; record: ReviewRecord }>();
  for (const g of seed.openGroups) {
    for (const item of g.items) {
      map.set(item.id, { groupId: g.id, record: item });
    }
  }
  for (const item of seed.pastItems) {
    map.set(item.id, { groupId: seed.pastDecision.group_id, record: item });
  }
  return map;
}

export function freshReviewState(anchorMs: number): DemoReviewState {
  const seed = seedCatalog(anchorMs);
  return {
    resolvedGroups: [seed.pastDecision.group_id],
    decisions: [seed.pastDecision],
    trash: [
      {
        id: seed.pastTrashItem.id,
        decision_id: seed.pastDecision.id,
        trashed_at_ms: seed.pastDecision.at_ms,
      },
    ],
    revisions: {},
    nextDecisionSeq: 2,
  };
}

function ensureReviewState(overlay: DemoOverlay): DemoReviewState {
  if (!overlay.review) {
    overlay.review = freshReviewState(overlay.anchorMs);
  }
  return overlay.review;
}

function itemRevision(
  state: DemoReviewState,
  baseRev: number,
  id: string,
): number {
  const stored = Object.prototype.hasOwnProperty.call(state.revisions, id)
    ? state.revisions[id]
    : undefined;
  return typeof stored === "number" ? stored : baseRev;
}

function bumpRevision(
  state: DemoReviewState,
  baseRev: number,
  id: string,
): void {
  state.revisions[id] = itemRevision(state, baseRev, id) + 1;
}

function currentOpenGroups(
  overlay: DemoOverlay,
  state: DemoReviewState,
): SeedGroupDef[] {
  const seed = seedCatalog(overlay.anchorMs);
  const resolved = new Set(state.resolvedGroups);
  const trashed = new Set(state.trash.map((t) => t.id));
  const groups: SeedGroupDef[] = [];

  for (const group of seed.openGroups) {
    if (resolved.has(group.id)) continue;
    const items = group.items
      .filter((item) => !trashed.has(item.id))
      .map((item) => ({
        ...item,
        revision: itemRevision(state, item.revision, item.id),
      }));
    if (items.length > 0) {
      groups.push({ id: group.id, items });
    }
  }

  if (!resolved.has(seed.pastDecision.group_id)) {
    const items = seed.pastItems
      .filter((item) => !trashed.has(item.id))
      .map((item) => ({
        ...item,
        revision: itemRevision(state, item.revision, item.id),
      }));
    if (items.length > 0) {
      groups.push({ id: seed.pastDecision.group_id, items });
    }
  }

  return groups;
}

export function reviewCount(overlay: DemoOverlay): number {
  const state = ensureReviewState(overlay);
  return currentOpenGroups(overlay, state).length;
}

export function reviewPage(
  overlay: DemoOverlay,
  page = 0,
  decisionsPage = 0,
): ReviewPage {
  const state = ensureReviewState(overlay);
  const safePage = Number.isInteger(page) && page >= 0 ? page : 0;
  const safeDecisionsPage =
    Number.isInteger(decisionsPage) && decisionsPage >= 0 ? decisionsPage : 0;
  const open = currentOpenGroups(overlay, state);
  const start = safePage * PAGE_SIZE;
  const sortedDecisions = [...state.decisions].sort(
    (a, b) => b.at_ms - a.at_ms,
  );
  const decStart = safeDecisionsPage * DECISIONS_PAGE_SIZE;

  return {
    total: open.length,
    page: safePage,
    decisions_total: sortedDecisions.length,
    groups: open.slice(start, start + PAGE_SIZE),
    recent: sortedDecisions
      .slice(decStart, decStart + DECISIONS_PAGE_SIZE)
      .map((d) => ({
        id: d.id,
        at_ms: d.at_ms,
        count: d.count,
        removed: d.removed,
      })),
  };
}

export function reviewTrashPage(overlay: DemoOverlay, page = 0): TrashPage {
  const state = ensureReviewState(overlay);
  const safePage = Number.isInteger(page) && page >= 0 ? page : 0;
  const byId = allRecordsById(overlay.anchorMs);
  const items: TrashPage["items"] = [];
  for (const entry of state.trash) {
    const found = byId.get(entry.id);
    if (!found) continue;
    const { revision: _rev, playback: _pb, ...listen } = found.record;
    items.push({
      ...listen,
      decision_id: entry.decision_id,
      trashed_at_ms: entry.trashed_at_ms,
    });
  }
  items.sort((a, b) => b.trashed_at_ms - a.trashed_at_ms);
  const start = safePage * PAGE_SIZE;
  return {
    total: items.length,
    items: items.slice(start, start + PAGE_SIZE),
  };
}

export function decideReviewFlow(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  ids: string[],
  revisions: number[],
  keepId: string | null,
  nowMs = Date.now(),
): { decision_id: string; removed: number } {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error("Select at least one listen to review.");
  }
  if (!Array.isArray(revisions) || revisions.length !== ids.length) {
    throw new Error("Review revisions must match the selected listens.");
  }
  if (keepId !== null && !ids.includes(keepId)) {
    throw new Error("Kept listen must belong to the reviewed group.");
  }

  const state = ensureReviewState(overlay);
  const byId = allRecordsById(overlay.anchorMs);
  let groupId: string | null = null;
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    const found = byId.get(id);
    if (!found) throw new Error("Review item not found.");
    if (groupId === null) groupId = found.groupId;
    const currentRev = itemRevision(state, found.record.revision, id);
    if (revisions[i] !== currentRev) {
      throw new Error("This review group changed. Refresh and try again.");
    }
  }

  const decisionId = `dec-demo-${state.nextDecisionSeq}`;
  state.nextDecisionSeq += 1;

  const trashedIds: string[] = [];
  if (keepId !== null) {
    for (const id of ids) {
      if (id === keepId) continue;
      if (!state.trash.some((t) => t.id === id)) {
        state.trash.push({
          id,
          decision_id: decisionId,
          trashed_at_ms: nowMs,
        });
      }
      trashedIds.push(id);
    }
  }

  for (const id of ids) {
    const found = byId.get(id);
    if (found) bumpRevision(state, found.record.revision, id);
  }

  if (groupId && !state.resolvedGroups.includes(groupId)) {
    state.resolvedGroups.push(groupId);
  }

  state.decisions.push({
    id: decisionId,
    at_ms: nowMs,
    group_id: groupId ?? `grp-${decisionId}`,
    item_ids: [...ids],
    keep_id: keepId,
    trashed_ids: trashedIds,
    count: ids.length,
    removed: trashedIds.length,
  });

  saveOverlay(overlay, storage);
  return { decision_id: decisionId, removed: trashedIds.length };
}

export function undoReviewFlow(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  decisionId: string,
): void {
  const state = ensureReviewState(overlay);
  const idx = state.decisions.findIndex((d) => d.id === decisionId);
  if (idx === -1) throw new Error("Decision not found.");
  const [decision] = state.decisions.splice(idx, 1);

  const restoreIds = new Set(decision.trashed_ids);
  state.trash = state.trash.filter((entry) => !restoreIds.has(entry.id));
  state.resolvedGroups = state.resolvedGroups.filter(
    (gid) => gid !== decision.group_id,
  );

  const byId = allRecordsById(overlay.anchorMs);
  for (const id of decision.item_ids) {
    const found = byId.get(id);
    if (found) bumpRevision(state, found.record.revision, id);
  }

  saveOverlay(overlay, storage);
}

const pendingAutoTokens = new Map<string, string[]>();

/** Conservative auto-review: only auto-resolves exact same-track pairs with matching listened_ms. */
function autoResolvableGroups(open: SeedGroupDef[]): {
  autoGroups: SeedGroupDef[];
  separateGroups: SeedGroupDef[];
} {
  const autoGroups: SeedGroupDef[] = [];
  const separateGroups: SeedGroupDef[] = [];
  for (const group of open) {
    if (group.items.length < 2) continue;
    const first = group.items[0];
    const allMatch = group.items.every(
      (item) =>
        item.track_id === first.track_id &&
        item.listened_ms !== null &&
        item.listened_ms === first.listened_ms,
    );
    if (allMatch) {
      autoGroups.push(group);
    } else {
      separateGroups.push(group);
    }
  }
  return { autoGroups, separateGroups };
}

export function previewAutomaticReview(
  overlay: DemoOverlay,
): AutomaticReviewPreview {
  const state = ensureReviewState(overlay);
  const open = currentOpenGroups(overlay, state);
  const { autoGroups, separateGroups } = autoResolvableGroups(open);

  const token = `auto-demo-${state.nextDecisionSeq}-${open.length}`;
  pendingAutoTokens.set(
    token,
    autoGroups.map((g) => g.id),
  );

  let records = 0;
  let trash = 0;
  for (const g of autoGroups) {
    records += g.items.length;
    trash += Math.max(0, g.items.length - 1);
  }
  return {
    token,
    groups: open.length,
    records,
    trash,
    separate: separateGroups.length,
    lonely: 0,
    remaining: separateGroups.length,
  };
}

export function executeAutomaticReviewFlow(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  token: string,
  nowMs = Date.now(),
): { removed: number } {
  const state = ensureReviewState(overlay);
  const open = currentOpenGroups(overlay, state);
  const targetIds = pendingAutoTokens.get(token);
  if (!token || !targetIds) {
    throw new Error("Automatic review preview expired. Run preview again.");
  }
  pendingAutoTokens.delete(token);

  const allowed = new Set(targetIds);
  let totalRemoved = 0;
  for (const group of open) {
    if (!allowed.has(group.id)) continue;
    const keep =
      group.items.find((item) => item.duration_kind === "actual") ??
      group.items[0];
    const result = decideReviewFlow(
      overlay,
      storage,
      group.items.map((item) => item.id),
      group.items.map((item) => item.revision),
      keep.id,
      nowMs,
    );
    totalRemoved += result.removed;
  }
  return { removed: totalRemoved };
}
