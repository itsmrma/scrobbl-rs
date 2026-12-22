// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Library Search and Listening History contract tests (ticket #341):
 * play-count-ordered search with listened-edition breakdowns (*edizione
 * ascoltata*), typeahead entity choices, paginated history filtering
 * (text, artist, album, source, period/date bounds, month, weekday,
 * newest/oldest order), the uncounted short-play toggle, duration
 * transparency (actual / estimated / unknown, never coerced to 0), local
 * name corrections from the overlay, and the wired demo API boundary.
 *
 * Fixed anchor + seed make every assertion reproducible (same fixtures as
 * analytics.test.mjs). Node has no localStorage, so api.* boundary tests
 * also exercise the in-memory overlay path.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { choicesFor, historyFor, searchFor } from "../src/search-history.ts";
import { generateArchive } from "../src/archive.ts";
import { CATALOG } from "../src/catalog.ts";
import { computeTotals } from "../src/analytics.ts";
import { api } from "../src/api.ts";

// Fixed anchor + seed make every assertion below reproducible.
const ANCHOR_MS = Date.UTC(2026, 11, 21, 12, 0, 0);
const SEED = 0xc0ffee;
const TODAY = "2026-12-21"; // Anchor day is a Monday in UTC.
const NOW = ANCHOR_MS;
const archive = generateArchive({
  seed: SEED,
  anchorMs: ANCHOR_MS,
  timezone: "UTC",
});

function params(entries) {
  return new URLSearchParams(entries);
}

/** A Listen with demo-safe defaults; overrides win. */
function syntheticListen(overrides = {}) {
  return {
    id: "lsn-synthetic",
    track_id: "tr-synthetic",
    title: "Synthetic Track",
    album_id: "al-synthetic",
    timezone: "UTC",
    local_date: TODAY,
    week_date: TODAY,
    album: "Synthetic Album",
    cover_url: "/api/v1/artwork/albums/al-synthetic",
    spotify_url: null,
    played_at_ms: Date.UTC(2026, 11, 21, 12, 0, 0),
    first_acquired_at_ms: Date.UTC(2026, 11, 21, 12, 0, 0),
    listened_ms: 60_000,
    duration_kind: "actual",
    counted: true,
    needs_review: false,
    artists: [{ id: "ar-synthetic", name: "Synthetic Artist" }],
    sources: ["spotify_import"],
    ...overrides,
  };
}

/** A minimal archive carrying only what the queries consume. */
function syntheticArchive(listens, options = {}) {
  return {
    seed: 1,
    anchorMs: ANCHOR_MS,
    timezone: options.timezone ?? "UTC",
    weekStart: options.weekStart ?? 0,
    listens,
    totals: computeTotals(listens),
    ratings: options.ratings ?? {},
    firstListenMs: listens.length > 0 ? listens.at(-1).played_at_ms : null,
    generationMs: 0,
  };
}

function countedPlays(trackId) {
  return archive.listens.filter(
    (listen) => listen.track_id === trackId && listen.counted,
  ).length;
}

function anyPlays(trackId) {
  return archive.listens.filter((listen) => listen.track_id === trackId).length;
}

const bts = CATALOG.artists.find((artist) => artist.name === "BTS");
const ado = CATALOG.artists.find((artist) => artist.name === "Ado");
const lisa = CATALOG.artists.find((artist) => artist.name === "LiSA");
const lisaUpper = CATALOG.artists.find((artist) => artist.name === "LISA");
const dionysusAlbum = CATALOG.albums.find((album) => album.name === "Dionysus");
const dionysusTracks = CATALOG.tracks.filter(
  (track) => track.name === "Dionysus",
);
const dynamite = CATALOG.tracks.find((track) => track.name === "Dynamite");

// ---------------------------------------------------------------------------
// Library search: ordering, editions, namesakes, corrections
// ---------------------------------------------------------------------------

test("search matches an artist by counted plays with a catalog subtitle", () => {
  const results = searchFor(archive, "artists", "BTS");
  assert.equal(results.length, 1);
  const [result] = results;
  assert.equal(result.id, bts.id);
  assert.equal(result.name, "BTS");
  assert.equal(result.subtitle, "11 albums · 14 tracks");
  assert.equal(result.cover_url, `/api/v1/artwork/artists/${bts.id}`);
  const expected = (CATALOG.tracksByArtist.get(bts.id) ?? []).reduce(
    (sum, track) => sum + countedPlays(track.id),
    0,
  );
  assert.ok(expected > 0);
  assert.equal(result.plays, expected);
  // Single-edition identities still carry exactly one edition entry.
  assert.equal(result.editions.length, 1);
  assert.deepEqual(result.editions[0], {
    id: bts.id,
    subtitle: result.subtitle,
    cover_url: result.cover_url,
    plays: result.plays,
  });
});

test("track search surfaces the listened edition breakdown", () => {
  const results = searchFor(archive, "tracks", "Dionysus");
  assert.equal(results.length, 1);
  const [group] = results;
  assert.equal(group.name, "Dionysus");
  assert.equal(group.editions.length, 2);
  const expected = dionysusTracks.reduce(
    (sum, track) => sum + countedPlays(track.id),
    0,
  );
  assert.ok(expected > 0);
  assert.equal(group.plays, expected);
  // The most-played edition leads; ties break by id, editions follow.
  const ordered = [...dionysusTracks].sort(
    (a, b) => countedPlays(b.id) - countedPlays(a.id) || (a.id < b.id ? -1 : 1),
  );
  assert.equal(group.id, ordered[0].id);
  assert.deepEqual(
    group.editions.map((edition) => edition.id),
    ordered.map((track) => track.id),
  );
  // Each edition keeps its own album cover, subtitle, and counted plays.
  for (const edition of group.editions) {
    const track = CATALOG.trackById.get(edition.id);
    const album = CATALOG.albumById.get(track.albumId);
    assert.equal(edition.cover_url, `/api/v1/artwork/albums/${album.id}`);
    assert.ok(edition.subtitle.includes(album.name));
    assert.equal(edition.plays, countedPlays(track.id));
  }
});

test("search results order by counted plays, then name, then id", () => {
  const results = searchFor(archive, "artists", "a");
  const expected = CATALOG.artists.filter((artist) =>
    artist.name.toLowerCase().includes("a"),
  );
  assert.ok(results.length >= 2);
  assert.equal(results.length, Math.min(50, expected.length));
  for (let index = 1; index < results.length; index += 1) {
    const previous = results[index - 1];
    const current = results[index];
    assert.ok(
      previous.plays > current.plays ||
        (previous.plays === current.plays &&
          (previous.name.toLowerCase() < current.name.toLowerCase() ||
            (previous.name.toLowerCase() === current.name.toLowerCase() &&
              previous.id < current.id))),
      `ordering violated at ${index}: ${previous.name} (${previous.plays}) before ${current.name} (${current.plays})`,
    );
  }
});

test("namesakes stay distinct in search results", () => {
  const results = searchFor(archive, "artists", "lisa");
  assert.equal(results.length, 2);
  assert.deepEqual(
    results.map((result) => result.id).sort(),
    [lisa.id, lisaUpper.id].sort(),
  );
  assert.equal(
    results.find((result) => result.id === lisa.id).subtitle,
    "5 albums · 5 tracks",
  );
  assert.equal(
    results.find((result) => result.id === lisaUpper.id).subtitle,
    "2 albums · 2 tracks",
  );
});

test("album search credits the album artist and counts album plays", () => {
  const results = searchFor(archive, "albums", "Dionysus");
  assert.equal(results.length, 1);
  assert.equal(results[0].id, dionysusAlbum.id);
  assert.equal(results[0].name, "Dionysus");
  assert.equal(results[0].subtitle, "BTS");
  assert.equal(
    results[0].cover_url,
    `/api/v1/artwork/albums/${dionysusAlbum.id}`,
  );
  const expected = (CATALOG.tracksByAlbum.get(dionysusAlbum.id) ?? []).reduce(
    (sum, track) => sum + countedPlays(track.id),
    0,
  );
  assert.equal(results[0].plays, expected);
});

test("track search matches track titles only", () => {
  // No demo track is named after an artist: artist names never match.
  assert.deepEqual(searchFor(archive, "tracks", "BTS"), []);
  assert.deepEqual(searchFor(archive, "artists", "zzzqqqxxx"), []);
});

test("search returns nothing for empty queries and rejects unknown kinds", () => {
  assert.deepEqual(searchFor(archive, "artists", ""), []);
  assert.deepEqual(searchFor(archive, "albums", "   "), []);
  // The empty-query short-circuit precedes kind validation, like the server.
  assert.deepEqual(searchFor(archive, "songs", ""), []);
  assert.throws(
    () => searchFor(archive, "songs", "x"),
    /Choose artists, albums or tracks\./,
  );
  assert.throws(
    () => searchFor(archive, "artists", "a".repeat(501)),
    /Search is limited to 500 bytes\./,
  );
});

test("search respects local name corrections from the overlay", () => {
  const localNames = { [bts.id]: "방탄소년단" };
  const corrected = searchFor(archive, "artists", "방탄", localNames);
  assert.equal(corrected.length, 1);
  assert.equal(corrected[0].id, bts.id);
  assert.equal(corrected[0].name, "방탄소년단");
  // Corrections rename without touching the counted play totals.
  const expected = (CATALOG.tracksByArtist.get(bts.id) ?? []).reduce(
    (sum, track) => sum + countedPlays(track.id),
    0,
  );
  assert.equal(corrected[0].plays, expected);
  // The original catalog name no longer matches once corrected.
  assert.deepEqual(searchFor(archive, "artists", "BTS", localNames), []);
  // Without the correction the catalog name matches as usual.
  assert.equal(searchFor(archive, "artists", "BTS").length, 1);
  // Corrections also rename tracks in the edition breakdown.
  const trackNames = { [dynamite.id]: "다이너마이트" };
  const renamed = searchFor(archive, "tracks", "다이너마이트", trackNames);
  assert.equal(renamed.length, 1);
  assert.equal(renamed[0].id, dynamite.id);
  assert.equal(renamed[0].name, "다이너마이트");
});

// ---------------------------------------------------------------------------
// Entity choices for the history filter pickers
// ---------------------------------------------------------------------------

test("choices typeahead filters entities and subtitles their tracks", () => {
  const results = choicesFor(archive, "artists", "ado");
  assert.ok(results.length >= 1);
  const choice = results.find((item) => item.id === ado.id);
  assert.ok(choice);
  assert.equal(choice.name, "Ado");
  const listenedTracks = (CATALOG.tracksByArtist.get(ado.id) ?? []).filter(
    (track) => anyPlays(track.id) > 0,
  );
  assert.ok(listenedTracks.length > 1);
  assert.equal(choice.subtitle, `${listenedTracks.length} tracks`);
  // Ordered by display name, then id.
  for (let index = 1; index < results.length; index += 1) {
    const previous = results[index - 1];
    const current = results[index];
    assert.ok(
      previous.name.toLowerCase() < current.name.toLowerCase() ||
        (previous.name.toLowerCase() === current.name.toLowerCase() &&
          previous.id < current.id),
    );
  }
});

test("choices with an empty query return entities with listens, capped at 50", () => {
  const results = choicesFor(archive, "artists", "");
  const expected = CATALOG.artists.filter((artist) =>
    (CATALOG.tracksByArtist.get(artist.id) ?? []).some(
      (track) => anyPlays(track.id) > 0,
    ),
  );
  assert.ok(results.length > 0);
  assert.equal(results.length, Math.min(50, expected.length));
  assert.ok(results.length <= 50);
});

test("album choices subtitle names the single track or counts tracks", () => {
  const single = choicesFor(archive, "albums", "dionysus");
  assert.equal(single.length, 1);
  assert.equal(single[0].id, dionysusAlbum.id);
  // One listened track: the subtitle is its title, not a count.
  assert.equal(single[0].subtitle, "Dionysus");
  const multiple = choicesFor(archive, "albums", "your.name");
  assert.equal(multiple.length, 1);
  assert.equal(multiple[0].subtitle, "2 tracks");
});

test("choices exclude entities without any listen and reject other kinds", () => {
  const synthetic = syntheticArchive([
    syntheticListen({
      track_id: dynamite.id,
      title: dynamite.name,
      album_id: dynamite.albumId,
      artists: [{ id: bts.id, name: "BTS" }],
    }),
  ]);
  const artists = choicesFor(synthetic, "artists", "");
  assert.equal(artists.length, 1);
  assert.equal(artists[0].id, bts.id);
  assert.equal(artists[0].subtitle, "Dynamite");
  const albums = choicesFor(synthetic, "albums", "");
  assert.equal(albums.length, 1);
  assert.equal(albums[0].id, dynamite.albumId);
  assert.throws(
    () => choicesFor(archive, "tracks", "x"),
    /Choose artists or albums\./,
  );
});

test("choices respect local name corrections", () => {
  const localNames = { [ado.id]: "アド" };
  const corrected = choicesFor(archive, "artists", "アド", localNames);
  assert.equal(corrected.length, 1);
  assert.equal(corrected[0].id, ado.id);
  assert.equal(corrected[0].name, "アド");
  assert.deepEqual(choicesFor(archive, "artists", "ado", localNames), []);
});

// ---------------------------------------------------------------------------
// Listening history: pagination, filtering, sorting, counting rules
// ---------------------------------------------------------------------------

test("history defaults to counted listens, newest first, 50 per page", () => {
  const result = historyFor(archive, params(), {}, NOW);
  assert.equal(result.total, archive.totals.listens);
  assert.equal(result.page, 1);
  assert.equal(result.page_size, 50);
  assert.equal(result.timezone, "UTC");
  assert.ok(result.items.length > 0);
  assert.ok(result.items.length <= 50);
  assert.ok(result.items.every((listen) => listen.counted));
  // Newest first with a deterministic id tie-break.
  for (let index = 1; index < result.items.length; index += 1) {
    const previous = result.items[index - 1];
    const current = result.items[index];
    assert.ok(
      previous.played_at_ms > current.played_at_ms ||
        (previous.played_at_ms === current.played_at_ms &&
          previous.id > current.id),
    );
  }
});

test("history paginates through the whole archive without gaps", () => {
  const first = historyFor(
    archive,
    params({ page: "1", page_size: "25" }),
    {},
    NOW,
  );
  const second = historyFor(
    archive,
    params({ page: "2", page_size: "25" }),
    {},
    NOW,
  );
  assert.equal(first.total, second.total);
  assert.equal(first.items.length, 25);
  assert.equal(second.items.length, 25);
  const firstIds = new Set(first.items.map((listen) => listen.id));
  assert.ok(second.items.every((listen) => !firstIds.has(listen.id)));
  const lastPage = Math.ceil(first.total / 25);
  const tail = historyFor(
    archive,
    params({ page: String(lastPage), page_size: "25" }),
    {},
    NOW,
  );
  assert.ok(tail.items.length >= 1);
  assert.ok(tail.items.length <= 25);
  const beyond = historyFor(
    archive,
    params({ page: String(lastPage + 1), page_size: "25" }),
    {},
    NOW,
  );
  assert.deepEqual(beyond.items, []);
  assert.equal(beyond.total, first.total);
  assert.equal(beyond.page, lastPage + 1);
});

test("history supports oldest-first order", () => {
  const result = historyFor(
    archive,
    params({ order: "asc", page_size: "10" }),
    {},
    NOW,
  );
  assert.equal(result.items.length, 10);
  assert.equal(result.items[0].played_at_ms, archive.firstListenMs);
  for (let index = 1; index < result.items.length; index += 1) {
    const previous = result.items[index - 1];
    const current = result.items[index];
    assert.ok(
      previous.played_at_ms < current.played_at_ms ||
        (previous.played_at_ms === current.played_at_ms &&
          previous.id < current.id),
    );
  }
});

test("history text search matches track, album, and artist names", () => {
  const result = historyFor(archive, params({ q: "dionysus" }), {}, NOW);
  assert.ok(result.total > 0);
  assert.ok(
    result.items.every(
      (listen) =>
        listen.title.toLowerCase().includes("dionysus") ||
        (listen.album ?? "").toLowerCase().includes("dionysus") ||
        listen.artists.some((artist) =>
          artist.name.toLowerCase().includes("dionysus"),
        ),
    ),
  );
  // No demo track or album is named "bts": the query matches BTS listens.
  const byArtist = historyFor(archive, params({ q: "bts" }), {}, NOW);
  const expected = archive.listens.filter(
    (listen) =>
      listen.counted &&
      (listen.title.toLowerCase().includes("bts") ||
        (listen.album ?? "").toLowerCase().includes("bts") ||
        listen.artists.some((artist) =>
          artist.name.toLowerCase().includes("bts"),
        )),
  ).length;
  assert.ok(expected > 0);
  assert.equal(byArtist.total, expected);
});

test("history filters by artist, album, and track", () => {
  const byArtist = historyFor(archive, params({ artist: bts.id }), {}, NOW);
  assert.equal(
    byArtist.total,
    archive.listens.filter(
      (listen) =>
        listen.counted && listen.artists.some((artist) => artist.id === bts.id),
    ).length,
  );
  assert.ok(
    byArtist.items.every((listen) =>
      listen.artists.some((artist) => artist.id === bts.id),
    ),
  );

  const byAlbum = historyFor(
    archive,
    params({ album: dionysusAlbum.id }),
    {},
    NOW,
  );
  assert.equal(
    byAlbum.total,
    archive.listens.filter(
      (listen) => listen.counted && listen.album_id === dionysusAlbum.id,
    ).length,
  );
  assert.ok(
    byAlbum.items.every((listen) => listen.album_id === dionysusAlbum.id),
  );

  const byTrack = historyFor(archive, params({ track: dynamite.id }), {}, NOW);
  assert.equal(byTrack.total, countedPlays(dynamite.id));
  assert.ok(byTrack.items.every((listen) => listen.track_id === dynamite.id));
});

test("history filters by source", () => {
  const all = historyFor(
    archive,
    params({ source: "spotify_import" }),
    {},
    NOW,
  );
  assert.equal(all.total, archive.totals.listens);
  const empty = historyFor(
    archive,
    params({ source: "listenbrainz" }),
    {},
    NOW,
  );
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.items, []);
});

test("history honors custom date bounds and named periods", () => {
  const bounded = historyFor(
    archive,
    params({ from: "2026-12-01", to: "2026-12-10" }),
    {},
    NOW,
  );
  assert.ok(bounded.total > 0);
  assert.ok(
    bounded.items.every(
      (listen) =>
        listen.local_date >= "2026-12-01" && listen.local_date <= "2026-12-10",
    ),
  );
  assert.equal(
    bounded.total,
    archive.listens.filter(
      (listen) =>
        listen.counted &&
        listen.local_date >= "2026-12-01" &&
        listen.local_date <= "2026-12-10",
    ).length,
  );

  const today = historyFor(archive, params({ period: "today" }), {}, NOW);
  assert.ok(today.items.every((listen) => listen.local_date === TODAY));
  assert.equal(
    today.total,
    archive.listens.filter(
      (listen) => listen.counted && listen.local_date === TODAY,
    ).length,
  );

  const week = historyFor(archive, params({ period: "7d" }), {}, NOW);
  assert.ok(
    week.items.every((listen) => listen.played_at_ms >= NOW - 7 * 86_400_000),
  );
});

test("history filters by calendar month and weekday", () => {
  const december = historyFor(archive, params({ month: "12" }), {}, NOW);
  assert.ok(december.total > 0);
  assert.ok(
    december.items.every((listen) => listen.local_date.slice(5, 7) === "12"),
  );
  assert.equal(
    december.total,
    archive.listens.filter(
      (listen) => listen.counted && listen.local_date.slice(5, 7) === "12",
    ).length,
  );

  const sundays = historyFor(archive, params({ weekday: "sunday" }), {}, NOW);
  assert.ok(
    sundays.items.every(
      (listen) => new Date(`${listen.local_date}T00:00:00Z`).getUTCDay() === 0,
    ),
  );
  assert.equal(
    sundays.total,
    archive.listens.filter(
      (listen) =>
        listen.counted &&
        new Date(`${listen.local_date}T00:00:00Z`).getUTCDay() === 0,
    ).length,
  );
});

test("the uncounted short-play toggle reveals sub-30s listens", () => {
  const before = { ...archive.totals };
  const counted = historyFor(archive, params(), {}, NOW);
  const all = historyFor(archive, params({ status: "all" }), {}, NOW);
  const short = historyFor(archive, params({ status: "short" }), {}, NOW);
  const uncounted = archive.listens.filter((listen) => !listen.counted).length;
  assert.ok(uncounted > 0);
  assert.equal(counted.total, archive.totals.listens);
  assert.equal(all.total, archive.listens.length);
  assert.equal(short.total, uncounted);
  assert.equal(all.total, counted.total + short.total);
  assert.ok(
    short.items.every(
      (listen) => !listen.counted && listen.listened_ms < 30_000,
    ),
  );
  // Counted Overview and Ranking totals stay untouched by the toggle.
  assert.deepEqual(archive.totals, before);
});

test("history status filters split the archive by duration kind", () => {
  const estimated = historyFor(
    archive,
    params({ status: "estimated", page_size: "100" }),
    {},
    NOW,
  );
  assert.ok(estimated.total > 0);
  assert.ok(
    estimated.items.every(
      (listen) =>
        listen.duration_kind === "estimated" ||
        listen.duration_kind === "unknown",
    ),
  );
  const actual = historyFor(archive, params({ status: "actual" }), {}, NOW);
  assert.ok(actual.items.every((listen) => listen.duration_kind === "actual"));
  const review = historyFor(archive, params({ status: "review" }), {}, NOW);
  // The demo archive flags no possible duplicates.
  assert.equal(review.total, 0);
});

test("unknown durations stay null in history items", () => {
  const unknownListen = syntheticListen({
    id: "lsn-unknown",
    track_id: dynamite.id,
    title: dynamite.name,
    album_id: dynamite.albumId,
    artists: [{ id: bts.id, name: "BTS" }],
    listened_ms: null,
    duration_kind: "unknown",
    counted: true,
  });
  const estimatedListen = syntheticListen({
    id: "lsn-estimated",
    track_id: dynamite.id,
    title: dynamite.name,
    album_id: dynamite.albumId,
    artists: [{ id: bts.id, name: "BTS" }],
    listened_ms: dynamite.durationMs,
    duration_kind: "estimated",
    counted: true,
  });
  const synthetic = syntheticArchive([unknownListen, estimatedListen]);
  const result = historyFor(synthetic, params({ status: "all" }), {}, NOW);
  assert.equal(result.total, 2);
  const unknown = result.items.find((listen) => listen.id === "lsn-unknown");
  assert.equal(unknown.duration_kind, "unknown");
  assert.equal(unknown.listened_ms, null);
  const estimated = result.items.find(
    (listen) => listen.id === "lsn-estimated",
  );
  assert.equal(estimated.duration_kind, "estimated");
  assert.equal(estimated.listened_ms, dynamite.durationMs);
  // The archive itself mixes all three duration kinds.
  const kinds = [
    ...new Set(archive.listens.map((listen) => listen.duration_kind)),
  ].sort();
  assert.deepEqual(kinds, ["actual", "estimated", "unknown"]);
});

test("history items reflect local name corrections", () => {
  const localNames = { [bts.id]: "방탄소년단", [dynamite.id]: "다이너마이트" };
  const scoped = historyFor(
    archive,
    params({ track: dynamite.id }),
    localNames,
    NOW,
  );
  assert.ok(scoped.total > 0);
  assert.ok(scoped.items.every((listen) => listen.title === "다이너마이트"));
  const withArtist = historyFor(
    archive,
    params({ artist: bts.id, page_size: "25" }),
    localNames,
    NOW,
  );
  assert.ok(
    withArtist.items.every((listen) =>
      listen.artists.every((artist) => artist.name === "방탄소년단"),
    ),
  );
  // Corrected names are searchable through history text search.
  const corrected = historyFor(
    archive,
    params({ q: "다이너마이트" }),
    localNames,
    NOW,
  );
  assert.equal(corrected.total, countedPlays(dynamite.id));
});

test("history rejects invalid filter parameters like the HTTP boundary", () => {
  assert.throws(
    () => historyFor(archive, params({ page_size: "7" }), {}, NOW),
    /Choose 10, 25, 50 or 100 results per page\./,
  );
  assert.throws(
    () => historyFor(archive, params({ order: "sideways" }), {}, NOW),
    /Choose ascending or descending order\./,
  );
  assert.throws(
    () => historyFor(archive, params({ period: "decade" }), {}, NOW),
    /Unknown period\./,
  );
  assert.throws(
    () => historyFor(archive, params({ month: "13" }), {}, NOW),
    /The month must be between 1 and 12\./,
  );
  assert.throws(
    () => historyFor(archive, params({ weekday: "brenda" }), {}, NOW),
    /Unknown weekday\./,
  );
  assert.throws(
    () => historyFor(archive, params({ status: "bogus" }), {}, NOW),
    /Unknown listen filter\./,
  );
  assert.throws(
    () => historyFor(archive, params({ q: "a".repeat(501) }), {}, NOW),
    /Search is limited to 500 bytes\./,
  );
});

// ---------------------------------------------------------------------------
// The wired demo API boundary
// ---------------------------------------------------------------------------

test("api.search serves library search through the demo boundary", async () => {
  const results = await api.search("artists", "BTS");
  assert.equal(results.length, 1);
  assert.equal(results[0].name, "BTS");
  assert.ok(results[0].plays > 0);
  const editions = await api.search("tracks", "Dionysus");
  assert.equal(editions.length, 1);
  assert.equal(editions[0].editions.length, 2);
  await assert.rejects(
    () => api.search("songs", "x"),
    /Choose artists, albums or tracks\./,
  );
});

test("api.choices serves typeahead entities through the demo boundary", async () => {
  const results = await api.choices("artists", "ado");
  assert.ok(results.some((choice) => choice.name === "Ado"));
  await assert.rejects(
    () => api.choices("tracks", "ado"),
    /Choose artists or albums\./,
  );
});

test("api.history paginates the synthetic archive through the demo boundary", async () => {
  const first = await api.history(params({ page: "1", page_size: "10" }));
  assert.equal(first.page, 1);
  assert.equal(first.page_size, 10);
  assert.equal(first.items.length, 10);
  assert.ok(first.total > 0);
  assert.ok(typeof first.timezone === "string" && first.timezone.length > 0);
  const defaults = await api.history(params());
  assert.equal(defaults.page_size, 50);
  assert.ok(defaults.items.every((listen) => listen.counted));
  const estimated = await api.history(
    params({ status: "estimated", page_size: "100" }),
  );
  assert.ok(
    estimated.items.every(
      (listen) =>
        listen.duration_kind === "estimated" ||
        listen.duration_kind === "unknown",
    ),
  );
});
