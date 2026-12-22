// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Music page & curation contract tests (ticket #342): the entity-scoped
 * music page engine (./curation.ts) against the deterministic synthetic
 * archive (ticket #337) with a fixed seed + anchor, the shared music page
 * templates (ticket #339 layout store), local name corrections (*correzione
 * locale*), personal ratings (*voto personale*), and reversible name groups
 * (*raggruppamento per nome*) including the distinct namesakes LiSA vs. LISA.
 *
 * Fixed anchor + seed make every assertion reproducible (same fixtures as
 * rankings.test.mjs). Node has no localStorage here, so the api-level tests
 * also exercise the in-memory overlay path; persistence-across-reload checks
 * use an explicit storage stub instead.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { generateArchive } from "../src/archive.ts";
import { CATALOG } from "../src/catalog.ts";
import {
  computeCalendar,
  computeMilestones,
  computeRankings,
  computeTotals,
  computeTopRated,
  parseAnalyticsParams,
} from "../src/analytics.ts";
import {
  changeNameGroup,
  consultationScope,
  detailsFor,
  editEntity,
  entityCalendarFor,
  entityMilestonesFor,
  musicFor,
  nameGroupPage,
} from "../src/curation.ts";
import {
  defaultDashboardLayout,
  readDashboardLayout,
  saveDashboardLayout,
} from "../src/layout-store.ts";
import { DEMO_OVERLAY_KEY, freshOverlay, loadOverlay, saveOverlay } from "../src/overlay.ts";
import { api } from "../src/api.ts";

// Fixed anchor + seed make every assertion below reproducible. The anchor is
// a Thursday (2026-12-17), so week windows are distinct from plain day
// windows, and the archive window ends at 2026-12-17 in UTC.
const ANCHOR_MS = Date.UTC(2026, 11, 17, 12, 0, 0);
const SEED = 0xc0ffee;
const ARCHIVE = generateArchive({
  seed: SEED,
  anchorMs: ANCHOR_MS,
  timezone: "UTC",
});
const NOW = ANCHOR_MS;

const LIS_A = CATALOG.artistById.get("ar-LiSA");
const LISA = CATALOG.artistById.get("ar-LISA");
const BTS = CATALOG.artistById.get("ar-BTS");
assert.ok(LIS_A && LISA && BTS, "catalog namesake fixture artists exist");

function params(pairs) {
  return new URLSearchParams(pairs);
}

function freshTestOverlay() {
  const overlay = freshOverlay(ANCHOR_MS);
  overlay.timezone = "UTC";
  overlay.weekStart = 0;
  return overlay;
}

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

/** Every listen credited to one artist (independent of the engine). */
function artistListens(artistId) {
  return ARCHIVE.listens.filter((listen) =>
    listen.artists.some((a) => a.id === artistId),
  );
}

/** Every listen of one album (independent of the engine). */
function albumListens(albumId) {
  return ARCHIVE.listens.filter((listen) => listen.album_id === albumId);
}

/** Every listen of one track (independent of the engine). */
function trackListens(trackId) {
  return ARCHIVE.listens.filter((listen) => listen.track_id === trackId);
}

/** Counted listens of one artist (independent of the curation engine). */
function countedListensOfArtist(artistId) {
  return artistListens(artistId).filter((listen) => listen.counted);
}

/** Counted listens of one album (independent of the curation engine). */
function countedListensOfAlbum(albumId) {
  return albumListens(albumId).filter((listen) => listen.counted);
}

/** Counted listens of one track (independent of the curation engine). */
function countedListensOfTrack(trackId) {
  return trackListens(trackId).filter((listen) => listen.counted);
}

// ---------------------------------------------------------------------------
// Entity-scoped Music pages
// ---------------------------------------------------------------------------

test("serves the BTS artist page with entity-scoped totals and the #1 rank", () => {
  const page = musicFor(
    ARCHIVE,
    "artists",
    "ar-BTS",
    params([["period", "all"]]),
    freshTestOverlay(),
    NOW,
  );
  assert.equal(page.id, "ar-BTS");
  assert.equal(page.name, "BTS");
  assert.equal(page.kind, "artists");
  assert.equal(page.cover_url, "/api/v1/artwork/artists/ar-BTS");
  assert.equal(page.album_id, null);
  assert.equal(page.album, null);
  assert.deepEqual(page.artists, []);
  assert.deepEqual(page.totals, computeTotals(artistListens("ar-BTS")));
  assert.ok(page.totals.listens > 0);
  // BTS is strictly #1 by all-time counted listens for every seed.
  assert.equal(page.rank, 1);
});

test("scopes artist totals and rank to the selected period", () => {
  const selection = params([["period", "30d"]]);
  const page = musicFor(ARCHIVE, "artists", "ar-BTS", selection, freshTestOverlay(), NOW);
  // Independent 30-day window: [now - 30d, now] on played_at_ms.
  const from = NOW - 30 * 86_400_000;
  const scoped = ARCHIVE.listens.filter(
    (listen) =>
      listen.played_at_ms >= from &&
      listen.played_at_ms <= NOW &&
      listen.artists.some((a) => a.id === "ar-BTS"),
  );
  assert.deepEqual(page.totals, computeTotals(scoped));
  // The badge mirrors the matching ranking page: position over plays for the
  // same selection, shared for ties, computed over the whole ranking.
  const ranked = computeRankings(
    ARCHIVE.listens.filter(
      (listen) => listen.played_at_ms >= from && listen.played_at_ms <= NOW,
    ),
    "artists",
  );
  const bts = ranked.find((item) => item.id === "ar-BTS");
  assert.ok(bts, "BTS appears in the 30-day ranking");
  assert.equal(page.rank, bts.position);
  assert.equal(page.rank, 1 + ranked.filter((item) => item.plays > bts.plays).length);
});

test("omits the rank when the entity has zero counted plays in the period", () => {
  // With a partial anchor day, most long-tail tracks have no counted play
  // "today"; the rank must be absent instead of zero or fake.
  const today = parseAnalyticsParams(params([["period", "today"]]));
  const rankedTracks = computeRankings(
    ARCHIVE.listens.filter(
      (listen) => listen.local_date === "2026-12-17" && listen.counted,
    ),
    "tracks",
  );
  const zeroPlayTrack = CATALOG.tracks.find(
    (track) => !rankedTracks.some((item) => item.id === track.id),
  );
  assert.ok(zeroPlayTrack, "fixture has a track with no counted play today");
  const page = musicFor(
    ARCHIVE,
    "tracks",
    zeroPlayTrack.id,
    params([["period", "today"]]),
    freshTestOverlay(),
    NOW,
  );
  assert.equal(page.rank, null);
  assert.equal(page.totals.listens, 0);
});

test("zeroes totals when include_totals=false but keeps the rank badge", () => {
  const page = musicFor(
    ARCHIVE,
    "artists",
    "ar-BTS",
    params([["period", "all"], ["include_totals", "false"]]),
    freshTestOverlay(),
    NOW,
  );
  assert.deepEqual(page.totals, {
    records: 0,
    listens: 0,
    tracks: 0,
    actual_ms: 0,
    estimated_ms: 0,
    unknown_durations: 0,
  });
  assert.equal(page.rank, 1);
});

test("serves the album page with its artist and the album rank", () => {
  const album = CATALOG.albums.find((item) => item.artistId === "ar-BTS");
  assert.ok(album);
  const page = musicFor(
    ARCHIVE,
    "albums",
    album.id,
    params([["period", "all"]]),
    freshTestOverlay(),
    NOW,
  );
  assert.equal(page.id, album.id);
  assert.equal(page.name, album.name);
  assert.equal(page.kind, "albums");
  assert.equal(page.cover_url, `/api/v1/artwork/albums/${album.id}`);
  assert.equal(page.album_id, null);
  assert.equal(page.album, null);
  const artist = CATALOG.artistById.get(album.artistId);
  assert.deepEqual(page.artists, [{ id: artist.id, name: artist.name }]);
  assert.deepEqual(page.totals, computeTotals(albumListens(album.id)));
  const ranked = computeRankings(
    ARCHIVE.listens.filter((listen) => listen.counted),
    "albums",
  );
  const item = ranked.find((entry) => entry.id === album.id);
  assert.ok(item, "album appears in the all-time ranking");
  assert.equal(page.rank, item.position);
});

test("serves the track page with album, cover, artists, and track rank", () => {
  const track = CATALOG.trackById.get("tr-BTS-Dionysus-Dionysus");
  assert.ok(track, "fixture track exists");
  const page = musicFor(
    ARCHIVE,
    "tracks",
    track.id,
    params([["period", "all"]]),
    freshTestOverlay(),
    NOW,
  );
  assert.equal(page.id, track.id);
  assert.equal(page.name, track.name);
  assert.equal(page.kind, "tracks");
  const album = CATALOG.albumById.get(track.albumId);
  assert.equal(page.album_id, album.id);
  assert.equal(page.album, album.name);
  assert.equal(page.cover_url, `/api/v1/artwork/albums/${album.id}`);
  const artist = CATALOG.artistById.get(track.artistId);
  assert.deepEqual(page.artists, [{ id: artist.id, name: artist.name }]);
  assert.deepEqual(page.totals, computeTotals(trackListens(track.id)));
  const ranked = computeRankings(
    ARCHIVE.listens.filter((listen) => listen.counted),
    "tracks",
  );
  const item = ranked.find((entry) => entry.id === track.id);
  assert.ok(item, "track appears in the all-time ranking");
  assert.equal(page.rank, item.position);
});

test("rejects unknown kinds, unknown entities, and invalid periods", () => {
  assert.throws(
    () =>
      musicFor(
        ARCHIVE,
        "playlists",
        "ar-BTS",
        params([["period", "all"]]),
        freshTestOverlay(),
        NOW,
      ),
    /Choose artists, albums or tracks\./,
  );
  assert.throws(
    () =>
      musicFor(
        ARCHIVE,
        "artists",
        "ar-NoSuchArtist",
        params([["period", "all"]]),
        freshTestOverlay(),
        NOW,
      ),
    /Page not found\./,
  );
  assert.throws(
    () =>
      musicFor(
        ARCHIVE,
        "artists",
        "ar-BTS",
        params([["period", "fortnight"]]),
        freshTestOverlay(),
        NOW,
      ),
    /Unknown period\./,
  );
});

// ---------------------------------------------------------------------------
// Local corrections, personal ratings, and details
// ---------------------------------------------------------------------------

test("serves details with the original name and a null Spotify link", () => {
  const details = detailsFor(freshTestOverlay(), "artists", "ar-Ado");
  assert.equal(details.name, "Ado");
  assert.equal(details.original_name, "Ado");
  assert.equal(details.rating, null);
  assert.equal(details.custom_image, false);
  // The demo never fakes an external Spotify link (spec #334).
  assert.equal(details.spotify_url, null);
});

test("applies a local correction while preserving the original observation name", () => {
  const overlay = freshTestOverlay();
  editEntity(overlay, null, "artists", "ar-Ado", {
    name: "Ado (live)",
    rating: null,
  });
  const details = detailsFor(overlay, "artists", "ar-Ado");
  assert.equal(details.name, "Ado (live)");
  assert.equal(details.original_name, "Ado");
  // The correction reflects immediately on the Music page.
  const page = musicFor(
    ARCHIVE,
    "artists",
    "ar-Ado",
    params([["period", "all"]]),
    overlay,
    NOW,
  );
  assert.equal(page.name, "Ado (live)");
  // Clearing the correction restores the original name.
  editEntity(overlay, null, "artists", "ar-Ado", { name: null, rating: null });
  const cleared = detailsFor(overlay, "artists", "ar-Ado");
  assert.equal(cleared.name, "Ado");
  assert.equal(cleared.original_name, "Ado");
});

test("stores group-card corrections on the representative entity", () => {
  // Editing either namesake card resolves to the shared group card, whose
  // displayed name comes from the representative (LiSA, first in catalog).
  const overlay = freshTestOverlay();
  editEntity(overlay, null, "artists", "ar-LISA", {
    name: "LISA (blackpink)",
    rating: null,
  });
  assert.equal(overlay.localNames["ar-LiSA"], "LISA (blackpink)");
  const page = musicFor(
    ARCHIVE,
    "artists",
    "ar-LISA",
    params([["period", "all"]]),
    overlay,
    NOW,
  );
  assert.equal(page.name, "LISA (blackpink)");
  assert.equal(detailsFor(overlay, "artists", "ar-LiSA").original_name, "LiSA");
});

test("validates corrected names between 1 and 300 characters", () => {
  const overlay = freshTestOverlay();
  for (const bad of ["", "   ", "x".repeat(301)]) {
    assert.throws(
      () => editEntity(overlay, null, "artists", "ar-Ado", { name: bad, rating: null }),
      /Use a name between 1 and 300 characters\./,
    );
  }
  // Boundary: 300 characters (the server counts untrimmed chars) is accepted
  // and the stored correction is trimmed.
  editEntity(overlay, null, "artists", "ar-Ado", {
    name: `  ${"x".repeat(296)}  `,
    rating: null,
  });
  assert.equal(detailsFor(overlay, "artists", "ar-Ado").name, "x".repeat(296));
});

test("sets personal ratings in half-star steps and clears them", () => {
  const overlay = freshTestOverlay();
  editEntity(overlay, null, "albums", "al-Queen-A-Night-at-the-Opera", {
    name: null,
    rating: 4.5,
  });
  assert.equal(
    detailsFor(overlay, "albums", "al-Queen-A-Night-at-the-Opera").rating,
    4.5,
  );
  // Clearing removes the rating; unrated stays distinct from zero stars.
  editEntity(overlay, null, "albums", "al-Queen-A-Night-at-the-Opera", {
    name: null,
    rating: null,
  });
  assert.equal(
    detailsFor(overlay, "albums", "al-Queen-A-Night-at-the-Opera").rating,
    null,
  );
  assert.equal(overlay.ratings["al-Queen-A-Night-at-the-Opera"], undefined);
});

test("rejects invalid ratings and keeps unrated distinct from zero", () => {
  const overlay = freshTestOverlay();
  for (const bad of [0, -0.5, 0.25, 4.3, 5.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => editEntity(overlay, null, "artists", "ar-Ado", { name: null, rating: bad }),
      /Choose 0.5 to 5 stars, in half-star steps, or clear the rating\./,
    );
  }
  // Every valid half-star step from 0.5 to 5.0 is accepted.
  for (const good of [0.5, 1, 1.5, 2.5, 3, 3.5, 4, 4.5, 5]) {
    editEntity(overlay, null, "artists", "ar-Ado", { name: null, rating: good });
    assert.equal(detailsFor(overlay, "artists", "ar-Ado").rating, good);
  }
});

test("reflects a personal rating in Top Rated immediately", () => {
  const overlay = freshTestOverlay();
  // Pick an entity without a seeded rating so the overlay is the only source.
  const trackId = CATALOG.tracks.find(
    (track) => overlay.ratings[track.id] === undefined && !ARCHIVE.ratings[track.id],
  )?.id;
  assert.ok(trackId);
  assert.equal(computeTopRated(ARCHIVE, overlay.ratings).tracks.some((item) => item.id === trackId), false);
  editEntity(overlay, null, "tracks", trackId, { name: null, rating: 5 });
  const topRated = computeTopRated(ARCHIVE, overlay.ratings);
  const rated = topRated.tracks.find((item) => item.id === trackId);
  assert.ok(rated, "the rated track enters Top Rated");
  assert.equal(rated.rating, 5);
});

test("persists corrections and ratings across reloads", () => {
  const storage = new MemoryStorage();
  const overlay = freshTestOverlay();
  editEntity(overlay, storage, "artists", "ar-Ado", {
    name: "Ado (live)",
    rating: 3.5,
  });
  assert.equal(saveOverlay(overlay, storage), true);
  const reloaded = loadOverlay(storage).overlay;
  const details = detailsFor(reloaded, "artists", "ar-Ado");
  assert.equal(details.name, "Ado (live)");
  assert.equal(details.original_name, "Ado");
  assert.equal(details.rating, 3.5);
});

// ---------------------------------------------------------------------------
// Shared music page templates and entity header size
// ---------------------------------------------------------------------------

test("loads independent factory music templates per kind", () => {
  const artist = readDashboardLayout(freshTestOverlay(), "artist");
  const album = readDashboardLayout(freshTestOverlay(), "album");
  const track = readDashboardLayout(freshTestOverlay(), "track");
  assert.deepEqual(artist, defaultDashboardLayout("artist"));
  assert.deepEqual(album, defaultDashboardLayout("album"));
  assert.deepEqual(track, defaultDashboardLayout("track"));
  // The three templates are independent: each holds its own widget set.
  assert.notDeepEqual(artist.widgets, album.widgets);
  assert.notDeepEqual(album.widgets, track.widgets);
});

test("saves the shared header size with optimistic version checks", () => {
  const overlay = freshTestOverlay();
  const current = readDashboardLayout(overlay, "artist");
  const saved = saveDashboardLayout(
    overlay,
    null,
    { version: current.version, widgets: current.widgets, headerSize: "large" },
    "artist",
  );
  assert.equal(saved.version, current.version + 1);
  assert.equal(saved.headerSize, "large");
  // The stored template applies to every artist page of the demo.
  assert.equal(readDashboardLayout(overlay, "artist").headerSize, "large");
  // A stale save rejects like the server's optimistic concurrency.
  assert.throws(
    () =>
      saveDashboardLayout(
        overlay,
        null,
        { version: current.version, widgets: current.widgets, headerSize: "small" },
        "artist",
      ),
    /Dashboard layout changed in another session\. Reload before saving\./,
  );
  // Invalid header sizes and home-template header sizes reject.
  assert.throws(
    () =>
      saveDashboardLayout(
        overlay,
        null,
        { version: saved.version, widgets: saved.widgets, headerSize: "huge" },
        "artist",
      ),
    /Invalid header size\./,
  );
  assert.throws(
    () =>
      saveDashboardLayout(
        overlay,
        null,
        { version: 0, widgets: defaultDashboardLayout("home").widgets, headerSize: "large" },
        "home",
      ),
    /Header size is only available on music page templates\./,
  );
});

test("keeps album and track templates independent of the artist template", () => {
  const overlay = freshTestOverlay();
  const artist = readDashboardLayout(overlay, "artist");
  saveDashboardLayout(
    overlay,
    null,
    { version: artist.version, widgets: artist.widgets, headerSize: "xlarge" },
    "artist",
  );
  assert.equal(readDashboardLayout(overlay, "album").headerSize, undefined);
  assert.equal(readDashboardLayout(overlay, "track").headerSize, undefined);
});

test("persists template edits across reloads", () => {
  const storage = new MemoryStorage();
  const overlay = freshTestOverlay();
  const current = readDashboardLayout(overlay, "track");
  saveDashboardLayout(
    overlay,
    storage,
    { version: current.version, widgets: current.widgets, headerSize: "small" },
    "track",
  );
  const reloaded = loadOverlay(storage).overlay;
  const layout = readDashboardLayout(reloaded, "track");
  assert.equal(layout.headerSize, "small");
  assert.equal(layout.version, current.version + 1);
  assert.deepEqual(layout.widgets, defaultDashboardLayout("track").widgets);
});

test("the api boundary round-trips music templates with version checks", async () => {
  const first = await api.dashboardLayout("artist");
  assert.equal(first.version, 0);
  const saved = await api.saveDashboardLayout(
    { version: first.version, widgets: first.widgets, headerSize: "large" },
    "artist",
  );
  assert.equal(saved.version, 1);
  assert.equal(saved.headerSize, "large");
  const again = await api.dashboardLayout("artist");
  assert.equal(again.headerSize, "large");
  await assert.rejects(
    api.saveDashboardLayout(
      { version: first.version, widgets: first.widgets, headerSize: "small" },
      "artist",
    ),
    /Dashboard layout changed in another session\. Reload before saving\./,
  );
});

// ---------------------------------------------------------------------------
// Reversible name grouping
// ---------------------------------------------------------------------------

test("lists the LiSA/LISA namesake group with source metadata", () => {
  const page = nameGroupPage(ARCHIVE, "artists", "ar-LiSA", "", 1, freshTestOverlay());
  assert.equal(page.total, 2);
  assert.equal(page.page, 1);
  assert.equal(page.can_rejoin, false);
  // Case-insensitive name order, then binary id order: "LiSA" and "LISA" tie
  // on name, and "ar-LISA" sorts before "ar-LiSA" (I < i), like SQLite's
  // ORDER BY name COLLATE NOCASE, id.
  assert.deepEqual(
    page.members.map((member) => member.id),
    ["ar-LISA", "ar-LiSA"],
  );
  const lisaMember = page.members.find((member) => member.id === "ar-LiSA");
  const lisaAloneMember = page.members.find((member) => member.id === "ar-LISA");
  assert.equal(lisaMember.name, "LiSA");
  assert.equal(lisaAloneMember.name, "LISA");
  // Distinct namesakes keep their own source names (never merged).
  assert.notEqual(lisaMember.name, lisaAloneMember.name);
  const lisaTracks = CATALOG.tracksByArtist.get("ar-LiSA") ?? [];
  const lisaAloneTracks = CATALOG.tracksByArtist.get("ar-LISA") ?? [];
  assert.equal(lisaMember.tracks, lisaTracks.length);
  assert.equal(lisaAloneMember.tracks, lisaAloneTracks.length);
  const lisaListens = countedListensOfArtist("ar-LiSA").length;
  const lisaAloneListens = countedListensOfArtist("ar-LISA").length;
  assert.equal(lisaMember.listens, lisaListens);
  assert.equal(lisaAloneMember.listens, lisaAloneListens);
  const minTitle = (tracks) =>
    tracks.map((track) => track.name).sort()[0];
  assert.equal(lisaMember.sample, minTitle(lisaTracks));
  assert.equal(lisaAloneMember.sample, minTitle(lisaAloneTracks));
});

test("filters group members by name or track title", () => {
  const overlay = freshTestOverlay();
  const byName = nameGroupPage(ARCHIVE, "artists", "ar-LiSA", "lisa", 1, overlay);
  assert.deepEqual(
    byName.members.map((member) => member.id).sort(),
    ["ar-LISA", "ar-LiSA"],
  );
  const byTrack = nameGroupPage(ARCHIVE, "artists", "ar-LiSA", "gurenge", 1, overlay);
  assert.deepEqual(
    byTrack.members.map((member) => member.id),
    ["ar-LiSA"],
  );
  const none = nameGroupPage(ARCHIVE, "artists", "ar-LiSA", "zzz-no-match", 1, overlay);
  assert.deepEqual(none.members, []);
  assert.equal(none.total, 0);
});

test("rejects oversized group searches and non-group kinds", () => {
  assert.throws(
    () => nameGroupPage(ARCHIVE, "artists", "ar-LiSA", "x".repeat(501), 1, freshTestOverlay()),
    /Search is limited to 500 bytes\./,
  );
  assert.throws(
    () => nameGroupPage(ARCHIVE, "tracks", "tr-BTS-Dionysus-Dionysus", "", 1, freshTestOverlay()),
    /Name groups are available for artists and albums\./,
  );
  assert.throws(
    () => changeNameGroup(freshTestOverlay(), null, "tracks", "tr-BTS-Dionysus-Dionysus", "rejoin", ["tr-BTS-Dionysus-Dionysus"]),
    /Name groups are available for artists and albums\./,
  );
});

test("separates selected namesakes into a manual group without losing listens", () => {
  const overlay = freshTestOverlay();
  const listensBefore = ARCHIVE.listens.length;
  const countedBefore = ARCHIVE.listens.filter((listen) => listen.counted).length;
  const saved = changeNameGroup(overlay, null, "artists", "ar-LiSA", "separate", ["ar-LISA"]);
  assert.match(saved.group_id, /^name:manual:artists:ar-LISA$/);
  // The default group keeps LiSA only; the manual group holds LISA.
  const defaultGroup = nameGroupPage(ARCHIVE, "artists", "ar-LiSA", "", 1, overlay);
  assert.deepEqual(
    defaultGroup.members.map((member) => member.id),
    ["ar-LiSA"],
  );
  assert.equal(defaultGroup.can_rejoin, false);
  const manualGroup = nameGroupPage(ARCHIVE, "artists", saved.group_id, "", 1, overlay);
  assert.deepEqual(
    manualGroup.members.map((member) => member.id),
    ["ar-LISA"],
  );
  assert.equal(manualGroup.can_rejoin, true);
  // Consultation views update reversibly: LISA's card now shows LISA alone.
  const lisaPage = musicFor(ARCHIVE, "artists", "ar-LISA", params([["period", "all"]]), overlay, NOW);
  assert.equal(lisaPage.name, "LISA");
  assert.deepEqual(lisaPage.totals, computeTotals(artistListens("ar-LISA")));
  // No listen is lost or duplicated by the separation.
  assert.equal(ARCHIVE.listens.length, listensBefore);
  assert.equal(ARCHIVE.listens.filter((listen) => listen.counted).length, countedBefore);
});

test("rejoins separated entries into the default name group", () => {
  const overlay = freshTestOverlay();
  const saved = changeNameGroup(overlay, null, "artists", "ar-LiSA", "separate", ["ar-LISA"]);
  const rejoined = changeNameGroup(overlay, null, "artists", saved.group_id, "rejoin", ["ar-LISA"]);
  // Rejoin returns to the default namesake group of the first member.
  assert.equal(rejoined.group_id, "name:artists:lisa");
  assert.equal(overlay.nameGroups["artists:ar-LISA"], undefined);
  const page = nameGroupPage(ARCHIVE, "artists", "ar-LiSA", "", 1, overlay);
  assert.equal(page.total, 2);
  assert.equal(page.can_rejoin, false);
  // The group card is joint again: combined listens across both namesakes.
  const card = musicFor(ARCHIVE, "artists", "ar-LISA", params([["period", "all"]]), overlay, NOW);
  assert.equal(card.name, "LiSA");
  const combined = countedListensOfArtist("ar-LiSA").length + countedListensOfArtist("ar-LISA").length;
  assert.equal(card.totals.listens, combined);
});

test("shows the joint namesake group card under its representative name", () => {
  const overlay = freshTestOverlay();
  const card = musicFor(ARCHIVE, "artists", "ar-LISA", params([["period", "all"]]), overlay, NOW);
  // LiSA is first in catalog order, so the group card carries her name.
  assert.equal(card.name, "LiSA");
  assert.equal(card.id, "ar-LISA");
  const combined =
    countedListensOfArtist("ar-LiSA").length + countedListensOfArtist("ar-LISA").length;
  assert.equal(card.totals.listens, combined);
  // The default group id resolves to the same card.
  const direct = musicFor(ARCHIVE, "artists", "name:artists:lisa", params([["period", "all"]]), overlay, NOW);
  assert.equal(direct.name, "LiSA");
  assert.equal(direct.totals.listens, combined);
});

test("rejects stale members, empty selections, and unknown actions", () => {
  const overlay = freshTestOverlay();
  assert.throws(
    () => changeNameGroup(overlay, null, "artists", "ar-LiSA", "separate", []),
    /Choose between 1 and 1000 source entries\./,
  );
  assert.throws(
    () =>
      changeNameGroup(
        overlay,
        null,
        "artists",
        "ar-LiSA",
        "separate",
        Array.from({ length: 1001 }, (_, index) => `ar-Member-${index}`),
      ),
    /Choose between 1 and 1000 source entries\./,
  );
  assert.throws(
    () => changeNameGroup(overlay, null, "artists", "ar-LiSA", "merge", ["ar-LISA"]),
    /Choose separate or rejoin\./,
  );
  // A member outside the resolved group rejects with the reload conflict.
  assert.throws(
    () => changeNameGroup(overlay, null, "artists", "ar-LiSA", "separate", ["ar-BTS"]),
    /A selected entry is no longer in this group\. Reload the page\./,
  );
});

test("treats unknown group ids as empty groups (canonical leniency)", () => {
  const page = nameGroupPage(ARCHIVE, "artists", "name:artists:nope", "", 1, freshTestOverlay());
  assert.deepEqual(page.members, []);
  assert.equal(page.total, 0);
  assert.equal(page.page, 1);
  assert.equal(page.can_rejoin, false);
});

test("supports album singleton groups with separate and rejoin", () => {
  const overlay = freshTestOverlay();
  const album = CATALOG.albums.find((item) => item.artistId === "ar-BTS");
  assert.ok(album);
  const page = nameGroupPage(ARCHIVE, "albums", album.id, "", 1, overlay);
  assert.equal(page.total, 1);
  assert.deepEqual(
    page.members.map((member) => member.id),
    [album.id],
  );
  const saved = changeNameGroup(overlay, null, "albums", album.id, "separate", [album.id]);
  assert.match(saved.group_id, /^name:manual:albums:/);
  // The album card now resolves to its own manual group (still one source).
  const separated = nameGroupPage(ARCHIVE, "albums", album.id, "", 1, overlay);
  assert.equal(separated.total, 1);
  assert.equal(separated.can_rejoin, true);
  // The emptied default name group has no members left.
  const defaultGroup = nameGroupPage(
    ARCHIVE,
    "albums",
    `name:albums:${album.name.trim().toLowerCase()}|${"bts"}`,
    "",
    1,
    overlay,
  );
  assert.equal(defaultGroup.total, 0);
  const rejoined = changeNameGroup(overlay, null, "albums", saved.group_id, "rejoin", [album.id]);
  assert.equal(rejoined.group_id, `name:albums:${album.name.trim().toLowerCase()}|${"bts"}`);
  const rejoinedPage = nameGroupPage(ARCHIVE, "albums", album.id, "", 1, overlay);
  assert.equal(rejoinedPage.total, 1);
  assert.equal(rejoinedPage.can_rejoin, false);
});

test("persists name group changes across reloads", () => {
  const storage = new MemoryStorage();
  const overlay = freshTestOverlay();
  const saved = changeNameGroup(overlay, storage, "artists", "ar-LiSA", "separate", ["ar-LISA"]);
  const reloaded = loadOverlay(storage).overlay;
  const defaultGroup = nameGroupPage(ARCHIVE, "artists", "ar-LiSA", "", 1, reloaded);
  assert.deepEqual(
    defaultGroup.members.map((member) => member.id),
    ["ar-LiSA"],
  );
  const manualGroup = nameGroupPage(ARCHIVE, "artists", saved.group_id, "", 1, reloaded);
  assert.deepEqual(
    manualGroup.members.map((member) => member.id),
    ["ar-LISA"],
  );
  assert.equal(manualGroup.can_rejoin, true);
});

// ---------------------------------------------------------------------------
// Entity-scoped consultation: calendar, milestones, streaks
// ---------------------------------------------------------------------------

test("normalizes consultation scope parameters", () => {
  const overlay = freshTestOverlay();
  assert.deepEqual(consultationScope(overlay, params([["artist", "ar-BTS"]])), {
    kind: "artists",
    id: "ar-BTS",
  });
  assert.deepEqual(consultationScope(overlay, params([["album", "al-BTS-Be"]])), {
    kind: "albums",
    id: "al-BTS-Be",
  });
  assert.deepEqual(consultationScope(overlay, params([["kind", "artists"], ["id", "ar-BTS"]])), {
    kind: "artists",
    id: "ar-BTS",
  });
  assert.equal(consultationScope(overlay, params([["period", "all"]])), null);
  assert.throws(
    () => consultationScope(overlay, params([["kind", "artists"]])),
    /Both kind and id must be provided\./,
  );
  assert.throws(
    () => consultationScope(overlay, params([["id", "ar-BTS"]])),
    /Both kind and id must be provided\./,
  );
  assert.throws(
    () => consultationScope(overlay, params([["kind", "labels"], ["id", "x"]])),
    /Unknown entity kind 'labels'\./,
  );
});

/** Counted listens per local date (independent of the engine). */
function countedByDate(listens) {
  const byDate = new Map();
  for (const listen of listens) {
    if (!listen.counted) continue;
    byDate.set(listen.local_date, (byDate.get(listen.local_date) ?? 0) + 1);
  }
  return byDate;
}

test("scopes the listening calendar to the entity", () => {
  const overlay = freshTestOverlay();
  // The calendar's "all" view defaults to the most recent active year (the
  // server's target-year rule), so assertions are range-based.
  const calendar = entityCalendarFor(
    ARCHIVE,
    { kind: "artists", id: "ar-BTS" },
    params([["period", "all"]]),
    overlay,
    NOW,
  );
  const btsListens = countedListensOfArtist("ar-BTS");
  const byDate = countedByDate(btsListens);
  assert.ok(calendar.days.length > 0);
  assert.equal(
    calendar.total_listens,
    calendar.days.reduce((acc, day) => acc + day.count, 0),
  );
  // Every displayed day counts BTS listens only.
  for (const day of calendar.days) {
    assert.equal(day.count, byDate.get(day.date) ?? 0, `BTS day ${day.date}`);
  }
  // The year list mirrors the entity's whole history, not the global one.
  const years = [
    ...new Set(btsListens.map((listen) => Number(listen.local_date.slice(0, 4)))),
  ].sort((a, b) => b - a);
  assert.deepEqual(calendar.years, years);
  // The default range is the most recent active year.
  assert.equal(calendar.min_date?.slice(0, 4), String(years[0]));
  assert.equal(calendar.max_date?.slice(0, 4), String(years[0]));
  // The global calendar differs: the widget on a music page is not Overview data.
  const global = computeCalendar(
    ARCHIVE,
    parseAnalyticsParams(params([["period", "all"]])),
    NOW,
  );
  assert.ok(calendar.total_listens < global.total_listens);
});

test("scopes milestones and streaks to the entity", () => {
  const overlay = freshTestOverlay();
  const milestones = entityMilestonesFor(ARCHIVE, { kind: "artists", id: "ar-BTS" }, overlay, NOW);
  const btsListens = countedListensOfArtist("ar-BTS");
  assert.equal(milestones.total_listens, btsListens.length);
  const earliest = btsListens.reduce((min, listen) => Math.min(min, listen.played_at_ms), Number.POSITIVE_INFINITY);
  const latest = btsListens.reduce((max, listen) => Math.max(max, listen.played_at_ms), 0);
  assert.equal(milestones.first_listen.played_at_ms, earliest);
  assert.equal(milestones.last_listen.played_at_ms, latest);
  for (const threshold of milestones.thresholds) {
    assert.ok(threshold.count <= milestones.total_listens);
  }
  // The longest streak is a run of consecutive local days with BTS plays.
  const dates = [...new Set(btsListens.map((listen) => listen.local_date))].sort();
  let longest = 0;
  let run = 0;
  let previous = null;
  for (const date of dates) {
    if (previous !== null && Date.parse(`${date}T00:00:00Z`) - Date.parse(`${previous}T00:00:00Z`) === 86_400_000) {
      run += 1;
    } else {
      run = 1;
    }
    longest = Math.max(longest, run);
    previous = date;
  }
  assert.equal(milestones.longest_streak.days, longest);
  assert.ok(milestones.longest_streak.start_date);
  assert.ok(milestones.longest_streak.end_date);
  // Entity milestones are not the global all-time milestones.
  const global = computeMilestones(ARCHIVE, NOW);
  assert.ok(milestones.total_listens < global.total_listens);
});

test("scopes calendar and milestones to name groups", () => {
  const overlay = freshTestOverlay();
  const combined =
    countedListensOfArtist("ar-LiSA").length + countedListensOfArtist("ar-LISA").length;
  const combinedByDate = countedByDate([
    ...countedListensOfArtist("ar-LiSA"),
    ...countedListensOfArtist("ar-LISA"),
  ]);
  const calendar = entityCalendarFor(
    ARCHIVE,
    { kind: "artists", id: "ar-LISA" },
    params([["period", "all"]]),
    overlay,
    NOW,
  );
  assert.equal(
    calendar.total_listens,
    calendar.days.reduce((acc, day) => acc + day.count, 0),
  );
  for (const day of calendar.days) {
    assert.equal(day.count, combinedByDate.get(day.date) ?? 0, `group day ${day.date}`);
  }
  const milestones = entityMilestonesFor(ARCHIVE, { kind: "artists", id: "ar-LISA" }, overlay, NOW);
  assert.equal(milestones.total_listens, combined);
  // After separation, the scoped views follow the group membership.
  changeNameGroup(overlay, null, "artists", "ar-LiSA", "separate", ["ar-LISA"]);
  const lisaByDate = countedByDate(countedListensOfArtist("ar-LISA"));
  const separated = entityCalendarFor(
    ARCHIVE,
    { kind: "artists", id: "ar-LISA" },
    params([["period", "all"]]),
    overlay,
    NOW,
  );
  assert.equal(
    separated.total_listens,
    separated.days.reduce((acc, day) => acc + day.count, 0),
  );
  for (const day of separated.days) {
    assert.equal(day.count, lisaByDate.get(day.date) ?? 0, `LISA day ${day.date}`);
  }
  assert.ok(separated.total_listens < calendar.total_listens);
});

test("scopes track calendars to the single track", () => {
  const overlay = freshTestOverlay();
  const trackId = "tr-BTS-Dionysus-Dionysus";
  const trackByDate = countedByDate(countedListensOfTrack(trackId));
  const calendar = entityCalendarFor(
    ARCHIVE,
    { kind: "tracks", id: trackId },
    params([["period", "all"]]),
    overlay,
    NOW,
  );
  assert.equal(
    calendar.total_listens,
    calendar.days.reduce((acc, day) => acc + day.count, 0),
  );
  for (const day of calendar.days) {
    assert.equal(day.count, trackByDate.get(day.date) ?? 0, `track day ${day.date}`);
  }
  assert.ok(calendar.total_listens > 0);
});

test("the api boundary scopes calendar and milestones by entity params", async () => {
  const globalCalendar = await api.calendar(params([["period", "all"]]));
  const artistCalendar = await api.calendar(
    params([["period", "all"], ["artist", "ar-BTS"]]),
  );
  assert.ok(artistCalendar.total_listens > 0);
  assert.ok(artistCalendar.total_listens < globalCalendar.total_listens);
  const sum = artistCalendar.days.reduce((acc, day) => acc + day.count, 0);
  assert.equal(sum, artistCalendar.total_listens);
  const globalMilestones = await api.milestones(params([["period", "all"]]));
  const artistMilestones = await api.milestones(
    params([["period", "all"], ["artist", "ar-BTS"]]),
  );
  assert.ok(artistMilestones.total_listens > 0);
  assert.ok(artistMilestones.total_listens < globalMilestones.total_listens);
});

// ---------------------------------------------------------------------------
// Wired api boundary (in-memory engine session)
// ---------------------------------------------------------------------------

test("api.music serves entity pages with invariants", async () => {
  const bts = await api.music("artists", "ar-BTS", params([["period", "all"]]));
  assert.equal(bts.name, "BTS");
  assert.equal(bts.kind, "artists");
  assert.equal(bts.rank, 1, "BTS is #1 for every seed");
  const ado = await api.music("artists", "ar-Ado", params([["period", "all"]]));
  assert.equal(ado.rank, 2, "Ado is #2 for every seed");
  // The namesake group card resolves to its representative.
  const card = await api.music("artists", "ar-LISA", params([["period", "all"]]));
  assert.equal(card.name, "LiSA");
  await assert.rejects(
    api.music("artists", "ar-NoSuchArtist", params([["period", "all"]])),
    /Page not found\./,
  );
});

test("api.music serves album and track pages", async () => {
  const album = await api.music("albums", "al-BTS-Dynamite", params([["period", "all"]]));
  assert.equal(album.name, "Dynamite");
  assert.equal(album.kind, "albums");
  assert.deepEqual(album.artists, [{ id: "ar-BTS", name: "BTS" }]);
  assert.ok(album.rank === null || album.rank > 0);
  const track = await api.music("tracks", "tr-BTS-Dynamite-Dynamite", params([["period", "all"]]));
  assert.equal(track.name, "Dynamite");
  assert.equal(track.album_id, "al-BTS-Dynamite");
  assert.equal(track.album, "Dynamite");
});

test("api curation round-trips corrections and ratings", async () => {
  const before = await api.libraryDetails("artists", "ar-Ado");
  assert.equal(before.name, "Ado");
  assert.equal(before.original_name, "Ado");
  assert.equal(before.spotify_url, null);
  await api.editMusic("artists", "ar-Ado", { name: "Ado (live)", rating: null });
  const corrected = await api.libraryDetails("artists", "ar-Ado");
  assert.equal(corrected.name, "Ado (live)");
  assert.equal(corrected.original_name, "Ado");
  const page = await api.music("artists", "ar-Ado", params([["period", "all"]]));
  assert.equal(page.name, "Ado (live)");
  await api.editMusic("artists", "ar-Ado", { name: null, rating: 4.5 });
  const rated = await api.libraryDetails("artists", "ar-Ado");
  assert.equal(rated.rating, 4.5);
  const topRated = await api.topRated();
  const listed = topRated.artists.find((item) => item.id === "ar-Ado");
  assert.ok(listed, "Ado enters Top Rated after rating");
  assert.equal(listed.rating, 4.5);
  await assert.rejects(
    api.editMusic("artists", "ar-Ado", { name: null, rating: 0 }),
    /Choose 0.5 to 5 stars, in half-star steps, or clear the rating\./,
  );
  await api.editMusic("artists", "ar-Ado", { name: null, rating: null });
  const cleared = await api.libraryDetails("artists", "ar-Ado");
  assert.equal(cleared.rating, null);
  // Restore the original name for subsequent tests.
  await api.editMusic("artists", "ar-Ado", { name: null, rating: null });
  const restored = await api.libraryDetails("artists", "ar-Ado");
  assert.equal(restored.name, "Ado");
});

test("api curation round-trips name groups", async () => {
  const page = await api.nameGroup("artists", "ar-LiSA", "", 1);
  assert.equal(page.total, 2);
  const saved = await api.changeNameGroup("artists", "ar-LiSA", "separate", ["ar-LISA"]);
  assert.ok(saved.group_id.startsWith("name:manual:artists:"));
  const separated = await api.nameGroup("artists", "ar-LiSA", "", 1);
  assert.equal(separated.total, 1);
  const rejoined = await api.changeNameGroup(
    "artists",
    saved.group_id,
    "rejoin",
    ["ar-LISA"],
  );
  assert.equal(rejoined.group_id, "name:artists:lisa");
  const together = await api.nameGroup("artists", "ar-LiSA", "", 1);
  assert.equal(together.total, 2);
});