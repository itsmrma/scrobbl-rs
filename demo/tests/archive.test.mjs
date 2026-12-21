// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Archive generator contract tests (ticket #337): determinism, volume,
 * ranking invariants, counting-rule fidelity, distribution shape, and the
 * < 150 ms boot budget.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COUNTED_THRESHOLD_MS,
  DEFAULT_TOTAL_LISTENS,
  generateArchive,
} from "../src/archive.ts";
import { CATALOG } from "../src/catalog.ts";

// Fixed anchor + seed make every assertion below reproducible.
const ANCHOR_MS = Date.UTC(2026, 11, 21, 12, 0, 0);
const SEED = 0xc0ffee;
const OPTIONS = { seed: SEED, anchorMs: ANCHOR_MS, timezone: "UTC" };

function fingerprint(archive) {
  return JSON.stringify(
    archive.listens.map((listen) => [
      listen.id,
      listen.track_id,
      listen.played_at_ms,
      listen.listened_ms,
      listen.counted ? 1 : 0,
    ]),
  );
}

function countedByArtist(archive) {
  const counts = new Map();
  for (const listen of archive.listens) {
    if (!listen.counted) continue;
    const id = listen.artists[0].id;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

test("generation is deterministic for a fixed seed and anchor", () => {
  const first = generateArchive(OPTIONS);
  const second = generateArchive(OPTIONS);
  assert.equal(first.listens.length, second.listens.length);
  assert.deepEqual(first.totals, second.totals);
  assert.equal(fingerprint(first), fingerprint(second));
  // A different seed produces a different archive.
  const other = generateArchive({ ...OPTIONS, seed: SEED + 1 });
  assert.notEqual(fingerprint(first), fingerprint(other));
  // A different anchor shifts the timeline.
  const shifted = generateArchive({
    ...OPTIONS,
    anchorMs: ANCHOR_MS + 86_400_000,
  });
  assert.notEqual(fingerprint(first), fingerprint(shifted));
  assert.ok(shifted.listens[0].played_at_ms <= ANCHOR_MS + 86_400_000);
});

test("archive volume stays within 25k-45k listens around the 36k target", () => {
  const archive = generateArchive(OPTIONS);
  assert.equal(DEFAULT_TOTAL_LISTENS, 36_000);
  assert.ok(
    archive.listens.length >= 25_000 && archive.listens.length <= 45_000,
  );
  assert.equal(archive.totals.records, archive.listens.length);
});

test("archive spans ~4 years ending at the session anchor", () => {
  const archive = generateArchive(OPTIONS);
  const newest = archive.listens[0].played_at_ms;
  const oldest = archive.listens[archive.listens.length - 1].played_at_ms;
  const fourYearsMs = 4 * 365.25 * 86_400_000;
  assert.ok(newest <= ANCHOR_MS, "no listen may postdate the session anchor");
  assert.ok(oldest >= ANCHOR_MS - fourYearsMs - 86_400_000);
  assert.ok(
    newest - oldest >= fourYearsMs - 86_400_000,
    "window shorter than 4 years",
  );
});

test("BTS is strictly #1 and Ado strictly #2 by all-time counted listens", () => {
  const archive = generateArchive(OPTIONS);
  const counts = countedByArtist(archive);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  assert.equal(ranked[0][0], "ar-BTS");
  assert.equal(ranked[1][0], "ar-Ado");
  assert.ok(ranked[0][1] > ranked[1][1]);
  assert.ok(ranked[1][1] > ranked[2][1]);
  // The ranking also holds by artist name.
  const byName = new Map();
  for (const [id, count] of counts) {
    byName.set(CATALOG.artistById.get(id).name, count);
  }
  assert.equal([...byName.entries()].sort((a, b) => b[1] - a[1])[0][0], "BTS");
});

test("the archive spans 35-50 artists and covers the whole catalog", () => {
  const archive = generateArchive(OPTIONS);
  const playedArtists = new Set(
    archive.listens.map((listen) => listen.artists[0].id),
  );
  assert.ok(
    playedArtists.size >= 35 && playedArtists.size <= 50,
    `expected 35-50 artists, got ${playedArtists.size}`,
  );
  assert.equal(playedArtists.size, CATALOG.artists.length);
  // Every catalog track gets at least one play in a 36k-listen archive.
  assert.equal(archive.totals.tracks, CATALOG.tracks.length);
});

test("duration distribution follows the scrobbl.rs counting rules", () => {
  const archive = generateArchive(OPTIONS);
  const total = archive.listens.length;
  let actualCounted = 0;
  let shortUncounted = 0;
  let estimated = 0;
  let unknown = 0;
  for (const listen of archive.listens) {
    if (listen.duration_kind === "estimated") {
      estimated += 1;
      assert.ok(listen.listened_ms !== null && listen.listened_ms > 0);
    } else if (listen.duration_kind === "unknown") {
      unknown += 1;
      // Unknown duration is null, never coerced to 0.
      assert.equal(listen.listened_ms, null);
    } else {
      assert.equal(listen.duration_kind, "actual");
      if (listen.counted) {
        actualCounted += 1;
        assert.ok(listen.listened_ms >= COUNTED_THRESHOLD_MS);
      } else {
        shortUncounted += 1;
        assert.ok(listen.listened_ms < COUNTED_THRESHOLD_MS);
        assert.ok(listen.listened_ms >= 5_000);
      }
    }
  }
  const pct = (value) => (value / total) * 100;
  assert.ok(
    Math.abs(pct(actualCounted) - 94) < 1.5,
    `actual ${pct(actualCounted)}%`,
  );
  assert.ok(
    Math.abs(pct(shortUncounted) - 3) < 1,
    `short ${pct(shortUncounted)}%`,
  );
  assert.ok(Math.abs(pct(estimated) - 2) < 1, `estimated ${pct(estimated)}%`);
  assert.ok(Math.abs(pct(unknown) - 1) < 0.75, `unknown ${pct(unknown)}%`);
});

test("estimated listens use the published track duration", () => {
  const archive = generateArchive(OPTIONS);
  let checked = 0;
  for (const listen of archive.listens) {
    if (listen.duration_kind !== "estimated") continue;
    const track = CATALOG.trackById.get(listen.track_id);
    assert.equal(listen.listened_ms, track.durationMs);
    checked += 1;
  }
  assert.ok(checked > 0);
});

test("every listen carries spotify_url null and demo-safe metadata", () => {
  const archive = generateArchive(OPTIONS);
  const ids = new Set();
  for (const listen of archive.listens) {
    assert.equal(listen.spotify_url, null);
    assert.equal(listen.needs_review, false);
    assert.deepEqual(listen.sources, ["spotify_import"]);
    assert.equal(listen.artists.length, 1);
    assert.ok(listen.album_id && listen.album && listen.title);
    assert.ok(!ids.has(listen.id), `duplicate listen id ${listen.id}`);
    ids.add(listen.id);
    // local_date/week_date are ISO calendar dates and week_date starts the
    // week (Monday-first) containing local_date.
    assert.match(listen.local_date, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(listen.week_date, /^\d{4}-\d{2}-\d{2}$/);
    const local = Date.parse(`${listen.local_date}T00:00:00Z`);
    const week = Date.parse(`${listen.week_date}T00:00:00Z`);
    assert.ok(week <= local && local - week < 7 * 86_400_000);
    assert.equal(new Date(week).getUTCDay(), 1);
  }
  assert.equal(ids.size, archive.listens.length);
});

test("hour-of-day, weekday, and seasonal weights are non-uniform", () => {
  const archive = generateArchive(OPTIONS);
  const hours = new Array(24).fill(0);
  const weekdays = new Array(7).fill(0);
  const months = new Array(12).fill(0);
  for (const listen of archive.listens) {
    const date = new Date(listen.played_at_ms);
    hours[date.getUTCHours()] += 1;
    weekdays[(date.getUTCDay() + 6) % 7] += 1;
    months[date.getUTCMonth()] += 1;
  }
  const peakHours = hours[17] + hours[18] + hours[19] + hours[20] + hours[21];
  const quietHours = hours[3] + hours[4] + hours[5];
  assert.ok(peakHours > quietHours * 3, "hour curve lacks evening peak");
  const maxWeekday = Math.max(...weekdays);
  const minWeekday = Math.min(...weekdays);
  assert.ok(maxWeekday > minWeekday * 1.15, "weekday curve is too flat");
  // Nov + Dec + Jan + Feb vs May + Jun + Jul + Aug.
  const winter = months[10] + months[11] + months[0] + months[1];
  const summer = months[4] + months[5] + months[6] + months[7];
  assert.ok(winter > summer * 1.15, "seasonal curve is too flat");
});

test("era/release-spike weights concentrate young-artist listens", () => {
  const archive = generateArchive(OPTIONS);
  // Nightcord at 25:00's only catalog release is from 2025, so the era
  // weighting must keep every one of its listens inside 2025-2026.
  const nightcord = archive.listens.filter(
    (listen) => listen.artists[0].id === "ar-Nightcord-at-25-00",
  );
  assert.ok(nightcord.length > 0);
  for (const listen of nightcord) {
    assert.ok(
      listen.played_at_ms >= Date.UTC(2025, 0, 1),
      "pre-debut listen escaped the era weighting",
    );
  }
});

test("initial ratings cover ~10 entities at 3.5-5.0 stars in 0.5 steps", () => {
  const archive = generateArchive(OPTIONS);
  const entries = Object.entries(archive.ratings);
  assert.ok(entries.length >= 8 && entries.length <= 12);
  const known = new Set([
    ...CATALOG.artists.map((e) => e.id),
    ...CATALOG.albums.map((e) => e.id),
    ...CATALOG.tracks.map((e) => e.id),
  ]);
  for (const [id, rating] of entries) {
    assert.ok(known.has(id), `rating on unknown entity ${id}`);
    assert.ok(rating >= 3.5 && rating <= 5.0);
    assert.equal(rating * 2, Math.round(rating * 2), "ratings step by 0.5");
  }
});

test("initial boot generation completes under 150 ms", () => {
  const archive = generateArchive(OPTIONS);
  assert.ok(
    archive.generationMs < 150,
    `generation took ${archive.generationMs.toFixed(1)} ms`,
  );
});
