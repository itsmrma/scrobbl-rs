// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Rankings engine contract tests (ticket #340). These exercise the demo
 * rankings module against the deterministic synthetic archive (ticket #337)
 * with a fixed seed + anchor, and the wired `api.rankings` boundary:
 * pagination, period windows, the BTS #1 / Ado #2 invariant, sort metric and
 * direction, standard competition ranking for ties, honest duration
 * breakdowns, counted-only plays, entity scope, q search, and the artwork
 * URLs the Collage rasterizer depends on (data URLs never taint the canvas).
 * Node has no localStorage here, so the api-level tests also prove the
 * in-memory degradation path.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { generateArchive } from "../src/archive.ts";
import { CATALOG } from "../src/catalog.ts";
import { rankingPage } from "../src/rankings.ts";
import { api, resolveArtworkSource } from "../src/api.ts";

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

function query(pairs) {
  return new URLSearchParams(pairs);
}

/** Fetch every page of a ranking (the scrolling UI fetch pattern). */
function fetchAll(kind, pairs) {
  const first = rankingPage(ARCHIVE, kind, withPage(pairs, 1));
  const items = [...first.items];
  for (let page = 2; items.length < first.total; page += 1) {
    const batch = rankingPage(ARCHIVE, kind, withPage(pairs, page));
    if (batch.items.length === 0) break;
    items.push(...batch.items);
  }
  return { ...first, items };
}

function withPage(pairs, page) {
  const params = query(pairs);
  params.set("page_size", "100");
  params.set("page", String(page));
  return params;
}

test("all-time artist ranking by listens keeps BTS #1 and Ado #2", () => {
  const page = rankingPage(ARCHIVE, "artists", query("sort=plays"));
  assert.equal(page.total, CATALOG.artists.length);
  assert.equal(page.items[0].id, "ar-BTS");
  assert.equal(page.items[0].position, 1);
  assert.equal(page.items[1].id, "ar-Ado");
  assert.equal(page.items[1].position, 2);
  assert.ok(page.items[0].plays > page.items[1].plays);
  // Counted-only plays match an independent recount of the archive.
  const counted = new Map();
  for (const listen of ARCHIVE.listens) {
    if (!listen.counted) continue;
    const id = listen.artists[0].id;
    counted.set(id, (counted.get(id) ?? 0) + 1);
  }
  assert.equal(page.items[0].plays, counted.get("ar-BTS"));
  assert.equal(page.items[1].plays, counted.get("ar-Ado"));
});

test("pagination slices the ranking without overlap or gaps", () => {
  const seen = [];
  for (let page = 1; page <= 5; page += 1) {
    const result = rankingPage(
      ARCHIVE,
      "artists",
      query(`page=${page}&page_size=10`),
    );
    assert.equal(result.page, page);
    assert.equal(result.page_size, 10);
    assert.equal(result.total, CATALOG.artists.length);
    assert.equal(result.items.length, page === 5 ? 2 : 10);
    seen.push(...result.items.map((item) => item.id));
  }
  assert.equal(new Set(seen).size, seen.length, "pages must not overlap");
  assert.equal(seen.length, CATALOG.artists.length);
  // Beyond the last page: empty items, unchanged total.
  const beyond = rankingPage(ARCHIVE, "artists", query("page=6&page_size=10"));
  assert.deepEqual(beyond.items, []);
  assert.equal(beyond.total, CATALOG.artists.length);
  // Page 0 and negative pages clamp to the first page.
  assert.deepEqual(
    rankingPage(ARCHIVE, "artists", query("page=0&page_size=10")).items,
    rankingPage(ARCHIVE, "artists", query("page=1&page_size=10")).items,
  );
  // The default page size is 50.
  assert.equal(rankingPage(ARCHIVE, "artists", query("")).page_size, 50);
});

test("invalid parameters reject with the production boundary messages", async () => {
  const cases = [
    ["songs", "", "Choose artists, albums or tracks."],
    ["artists", "page_size=7", "Choose 10, 25, 50 or 100 results per page."],
    ["artists", "sort=likes", "Unknown ranking order."],
    ["artists", "order=sideways", "Choose ascending or descending order."],
    ["artists", "period=fortnight", "Unknown period."],
    [
      "artists",
      "period=custom&from=2026-13-45",
      "Use dates in YYYY-MM-DD format.",
    ],
    [
      "artists",
      "period=custom&from=2026-12-10&to=2026-12-01",
      "The end date must be on or after the start date.",
    ],
    ["artists", `q=${"x".repeat(501)}`, "Search is limited to 500 bytes."],
  ];
  for (const [kind, pairs, message] of cases) {
    assert.throws(() => rankingPage(ARCHIVE, kind, query(pairs)), { message });
    await assert.rejects(() => api.rankings(kind, query(pairs)), { message });
  }
});

test("period windows filter the selection exactly", () => {
  const cases = [
    ["period=all", () => true],
    ["period=today", (l) => l.local_date === "2026-12-17"],
    ["period=yesterday", (l) => l.local_date === "2026-12-16"],
    [
      "period=week",
      (l) => l.local_date >= "2026-12-14" && l.local_date <= "2026-12-17",
    ],
    [
      "period=last_week",
      (l) => l.local_date >= "2026-12-07" && l.local_date <= "2026-12-13",
    ],
    [
      "period=month",
      (l) => l.local_date >= "2026-12-01" && l.local_date <= "2026-12-17",
    ],
    [
      "period=last_month",
      (l) => l.local_date >= "2026-11-01" && l.local_date <= "2026-11-30",
    ],
    [
      "period=year",
      (l) => l.local_date >= "2026-01-01" && l.local_date <= "2026-12-17",
    ],
    [
      "period=last_year",
      (l) => l.local_date >= "2025-01-01" && l.local_date <= "2025-12-31",
    ],
    ["period=7d", (l) => l.played_at_ms >= ANCHOR_MS - 7 * 86_400_000],
    [
      "period=custom&from=2026-12-01&to=2026-12-10",
      (l) => l.local_date >= "2026-12-01" && l.local_date <= "2026-12-10",
    ],
  ];
  for (const [pairs, predicate] of cases) {
    const counts = new Map();
    let windowListens = 0;
    for (const listen of ARCHIVE.listens) {
      if (!predicate(listen)) continue;
      windowListens += 1;
      if (!listen.counted) continue;
      const id = listen.artists[0].id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    assert.ok(windowListens > 0, `${pairs}: expected listens in window`);
    const full = fetchAll("artists", pairs);
    const expectedEntities = [...counts.values()].filter((n) => n > 0).length;
    const expectedPlays = [...counts.values()].reduce((a, b) => a + b, 0);
    assert.equal(full.items.length, expectedEntities, pairs);
    assert.equal(
      full.items.reduce((sum, item) => sum + item.plays, 0),
      expectedPlays,
      pairs,
    );
  }
});

test("tied counts share positions (standard competition ranking)", () => {
  const full = fetchAll("tracks", "period=7d&sort=plays");
  assert.ok(full.items.length > 1);
  let tiedItems = 0;
  for (const item of full.items) {
    const higher = full.items.filter(
      (other) => other.plays > item.plays,
    ).length;
    // Competition ranking: position = 1 + strictly-greater count (1, 1, 3).
    assert.equal(item.position, higher + 1, `position for ${item.id}`);
    const tied = full.items.some(
      (other) => other.id !== item.id && other.plays === item.plays,
    );
    if (tied) tiedItems += 1;
  }
  assert.ok(tiedItems > 0, "expected tied counts in a one-week window");
});

test("sort metric and direction order the ranking", () => {
  const byPlays = fetchAll("artists", "sort=plays&order=desc");
  const byTime = fetchAll("artists", "sort=time&order=desc");
  const ascPlays = fetchAll("artists", "sort=plays&order=asc");

  // Descending plays: non-increasing, and the leader is the maximum.
  for (let i = 1; i < byPlays.items.length; i += 1)
    assert.ok(byPlays.items[i - 1].plays >= byPlays.items[i].plays);
  // Descending listening time: non-increasing listened_ms.
  for (let i = 1; i < byTime.items.length; i += 1)
    assert.ok(byTime.items[i - 1].listened_ms >= byTime.items[i].listened_ms);
  assert.equal(
    byTime.items[0].listened_ms,
    Math.max(...byTime.items.map((item) => item.listened_ms)),
  );
  // Ascending display: least first, but positions still rank the
  // descending order (BTS stays #1 wherever it is displayed).
  for (let i = 1; i < ascPlays.items.length; i += 1)
    assert.ok(ascPlays.items[i - 1].plays <= ascPlays.items[i].plays);
  assert.equal(ascPlays.items[ascPlays.items.length - 1].id, "ar-BTS");
  const positions = (items) =>
    Object.fromEntries(items.map((item) => [item.id, item.position]));
  assert.deepEqual(positions(ascPlays.items), positions(byPlays.items));

  // Deterministic tie-breaking: rows with equal primary and secondary
  // metrics sort by name (case-insensitive), then id.
  for (let i = 1; i < byPlays.items.length; i += 1) {
    const prev = byPlays.items[i - 1];
    const cur = byPlays.items[i];
    if (prev.plays === cur.plays && prev.listened_ms === cur.listened_ms)
      assert.ok(prev.name.toLowerCase() <= cur.name.toLowerCase());
  }
  // The same query always produces the same page (pure, order-stable).
  assert.deepEqual(
    rankingPage(ARCHIVE, "artists", withPage("sort=plays&order=desc", 1)).items,
    byPlays.items,
  );
});

test("duration breakdowns never coerce unknown listens into milliseconds", () => {
  const page = fetchAll("artists", "sort=plays");
  const expected = new Map();
  for (const listen of ARCHIVE.listens) {
    if (!listen.counted) continue;
    const id = listen.artists[0].id;
    const acc = expected.get(id) ?? {
      plays: 0,
      actual: 0,
      estimated: 0,
      unknown: 0,
    };
    acc.plays += 1;
    if (listen.duration_kind === "actual") acc.actual += listen.listened_ms;
    else if (listen.duration_kind === "estimated")
      acc.estimated += listen.listened_ms;
    else acc.unknown += 1;
    expected.set(id, acc);
  }
  for (const item of page.items) {
    const acc = expected.get(item.id);
    assert.ok(acc, item.id);
    assert.equal(item.plays, acc.plays);
    assert.equal(item.actual_ms, acc.actual);
    assert.equal(item.estimated_ms, acc.estimated);
    assert.equal(item.unknown_durations, acc.unknown);
    // Unknown listens count separately; they never add milliseconds.
    assert.equal(item.listened_ms, acc.actual + acc.estimated);
  }
  // The breakdowns reconcile with the archive's counted Totals DTO.
  assert.equal(
    page.items.reduce((sum, item) => sum + item.plays, 0),
    ARCHIVE.totals.listens,
  );
  assert.equal(
    page.items.reduce((sum, item) => sum + item.actual_ms, 0),
    ARCHIVE.totals.actual_ms,
  );
  assert.equal(
    page.items.reduce((sum, item) => sum + item.estimated_ms, 0),
    ARCHIVE.totals.estimated_ms,
  );
  assert.equal(
    page.items.reduce((sum, item) => sum + item.unknown_durations, 0),
    ARCHIVE.totals.unknown_durations,
  );
  assert.ok(ARCHIVE.totals.unknown_durations > 0);
  // Short skips are excluded from plays.
  const bts = page.items.find((item) => item.id === "ar-BTS");
  const btsAll = ARCHIVE.listens.filter(
    (listen) => listen.artists[0].id === "ar-BTS",
  ).length;
  assert.ok(bts.plays < btsAll, "counted plays must exclude short skips");
});

test("artist subtitles name the single track or count the tracks", () => {
  const page = fetchAll("artists", "sort=plays");
  const byId = new Map(page.items.map((item) => [item.id, item]));
  // Agust D has exactly one catalog track: the subtitle names it.
  assert.equal(byId.get("ar-Agust-D").subtitle, "Daechwita");
  // All-time, every catalog track gets played, so the multi-track
  // subtitle counts exactly the catalog tracks.
  assert.equal(ARCHIVE.totals.tracks, CATALOG.tracks.length);
  for (const item of page.items) {
    const tracks = CATALOG.tracksByArtist.get(item.id);
    if (tracks.length === 1) {
      assert.equal(item.subtitle, tracks[0].name);
    } else {
      assert.equal(item.subtitle, `${tracks.length} tracks`);
    }
  }
});

test("artwork URLs resolve through the demo seam to untainted data URLs", async () => {
  const artists = rankingPage(ARCHIVE, "artists", query("sort=plays"));
  const albums = rankingPage(ARCHIVE, "albums", query("sort=plays"));
  const tracks = rankingPage(ARCHIVE, "tracks", query("sort=plays"));

  assert.equal(artists.items[0].cover_url, "/api/v1/artwork/artists/ar-BTS");
  assert.equal(artists.items[0].album_id, null);

  const topAlbum = albums.items[0];
  assert.match(topAlbum.cover_url, /^\/api\/v1\/artwork\/albums\//);
  assert.equal(topAlbum.album_id, null);
  assert.equal(topAlbum.subtitle, null);

  const topTrack = tracks.items[0];
  assert.ok(topTrack.album_id);
  assert.equal(
    topTrack.cover_url,
    `/api/v1/artwork/albums/${topTrack.album_id}`,
  );
  const albumName = ARCHIVE.listens.find(
    (listen) => listen.track_id === topTrack.id,
  )?.album;
  assert.equal(topTrack.subtitle, albumName);

  for (const url of [
    artists.items[0].cover_url,
    topAlbum.cover_url,
    topTrack.cover_url,
  ]) {
    const source = resolveArtworkSource(url);
    assert.ok(source !== null, `no local artwork for ${url}`);
    assert.ok(
      source.startsWith("data:image/svg+xml"),
      "covers must resolve to data URLs (no canvas tainting)",
    );
  }

  // The credit seam attributes every placeholder procedurally.
  const credit = await api.artworkCredit(artists.items[0].cover_url);
  assert.ok(credit !== null);
  assert.equal(credit.provider, "scrobbl.rs demo");
  assert.equal(credit.license, "GPL-3.0-or-later");
});

test("entity scope filters the selection like the shared predicate", () => {
  const artists = rankingPage(
    ARCHIVE,
    "artists",
    query("album=al-BTS-Dynamite&sort=plays"),
  );
  assert.equal(artists.total, 1);
  assert.equal(artists.items[0].id, "ar-BTS");
  const dynamitePlays = ARCHIVE.listens.filter(
    (listen) => listen.album_id === "al-BTS-Dynamite" && listen.counted,
  ).length;
  assert.equal(artists.items[0].plays, dynamitePlays);

  const tracks = rankingPage(
    ARCHIVE,
    "tracks",
    query("track=tr-BTS-Dynamite-Dynamite&sort=plays"),
  );
  assert.equal(tracks.total, 1);
  assert.equal(tracks.items[0].id, "tr-BTS-Dynamite-Dynamite");
  assert.equal(tracks.items[0].album_id, "al-BTS-Dynamite");

  const adoAlbums = rankingPage(
    ARCHIVE,
    "albums",
    query("artist=ar-Ado&sort=plays"),
  );
  const adoAlbumIds = new Set(
    CATALOG.albumsByArtist.get("ar-Ado").map((album) => album.id),
  );
  assert.equal(adoAlbums.total, adoAlbumIds.size);
  for (const item of adoAlbums.items) assert.ok(adoAlbumIds.has(item.id));

  const solo = rankingPage(
    ARCHIVE,
    "artists",
    query("artist=ar-Ado&sort=plays"),
  );
  assert.equal(solo.total, 1);
  assert.equal(solo.items[0].id, "ar-Ado");
});

test("q matches track titles, album names and artist names", () => {
  const gurenge = rankingPage(ARCHIVE, "tracks", query("q=Gurenge"));
  assert.equal(gurenge.total, 1);
  assert.equal(gurenge.items[0].id, "tr-LiSA-Gurenge-Gurenge");

  // Case-insensitive artist match.
  const ado = rankingPage(ARCHIVE, "artists", query("q=ado"));
  assert.equal(ado.total, 1);
  assert.equal(ado.items[0].id, "ar-Ado");

  const dynamite = rankingPage(ARCHIVE, "artists", query("q=dynamite"));
  assert.equal(dynamite.total, 1);
  assert.equal(dynamite.items[0].id, "ar-BTS");

  // An empty q is no filter at all.
  assert.equal(
    rankingPage(ARCHIVE, "artists", query("q=")).total,
    rankingPage(ARCHIVE, "artists", query("")).total,
  );
});

test("the api boundary serves paginated rankings on the demo engine", async () => {
  const first = await api.rankings(
    "artists",
    query("period=all&sort=plays&page=1&page_size=10"),
  );
  assert.equal(first.page, 1);
  assert.equal(first.page_size, 10);
  assert.equal(first.total, CATALOG.artists.length);
  // The seed-independent quota invariant holds on the live demo engine too.
  assert.equal(first.items[0].id, "ar-BTS");
  assert.equal(first.items[1].id, "ar-Ado");
  const second = await api.rankings(
    "artists",
    query("period=all&sort=plays&page=2&page_size=10"),
  );
  assert.notEqual(second.items[0].id, first.items[0].id);
  // The scrolling panel fetch pattern walks every page.
  const seen = [...first.items];
  for (let page = 2; seen.length < first.total; page += 1) {
    const batch = await api.rankings(
      "artists",
      query(`period=all&page=${page}&page_size=10`),
    );
    if (batch.items.length === 0) break;
    seen.push(...batch.items);
  }
  assert.equal(seen.length, first.total);
  await assert.rejects(() => api.rankings("songs", query("")), {
    message: "Choose artists, albums or tracks.",
  });
});
