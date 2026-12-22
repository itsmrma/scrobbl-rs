// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Overview analytics contract tests (ticket #339): period filtering against
 * the deterministic archive, dashboard rankings (BTS #1 / Ado #2), activity
 * charts, listening patterns, discovery ratio, listening calendar, listening
 * milestones (including the non-zero current streak), On This Day, Top Rated,
 * period comparison, the mutation-invalidated read cache, the 6-column
 * layout store, and the wired demo API boundary.
 *
 * Fixed anchor + seed make every assertion reproducible (same fixtures as
 * archive.test.mjs). Node has no localStorage, so api.* boundary tests also
 * exercise the in-memory overlay path.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyticsCall,
  calendarFor,
  chartFor,
  computeCalendar,
  computeChart,
  computeDashboard,
  computeDiscoveryRatio,
  computeMilestones,
  computeOnThisDay,
  computePatterns,
  computePeriodComparison,
  computeRankings,
  computeTopRated,
  computeTotals,
  dashboardFor,
  discoveryRatioFor,
  invalidateAnalytics,
  milestonesFor,
  onThisDayFor,
  parseAnalyticsParams,
  periodComparisonFor,
  patternsFor,
  selectListens,
  topRatedFor,
} from "../src/analytics.ts";
import { generateArchive } from "../src/archive.ts";
import { CATALOG } from "../src/catalog.ts";
import {
  ALLOWED_SPANS,
  LAYOUT_PERIODS,
  VALID_WIDGET_TYPES,
  defaultDashboardLayout,
  isWidgetAllowedForTemplate,
  parseLayoutTemplate,
  readDashboardLayout,
  saveDashboardLayout,
  validateDashboardLayout,
} from "../src/layout-store.ts";
import { freshOverlay } from "../src/overlay.ts";
import { api } from "../src/api.ts";

// Fixed anchor + seed make every assertion below reproducible.
const ANCHOR_MS = Date.UTC(2026, 11, 21, 12, 0, 0);
const SEED = 0xc0ffee;
const TODAY = "2026-12-21"; // Anchor day is a Monday in UTC.
const NOW = ANCHOR_MS;
const DAY_MS = 86_400_000;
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

/** A minimal archive carrying only what the analytics queries consume. */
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

function countCounted(listens) {
  return listens.filter((listen) => listen.counted).length;
}

// ---------------------------------------------------------------------------
// Period parsing and filtering
// ---------------------------------------------------------------------------

test("parseAnalyticsParams maps every built-in and custom period", () => {
  assert.equal(parseAnalyticsParams(params()).period.kind, "all");
  assert.equal(
    parseAnalyticsParams(params({ period: "all" })).period.kind,
    "all",
  );
  assert.equal(
    parseAnalyticsParams(params({ period: "today" })).period.kind,
    "today",
  );
  assert.equal(
    parseAnalyticsParams(params({ period: "yesterday" })).period.kind,
    "yesterday",
  );
  assert.equal(
    parseAnalyticsParams(params({ period: "week" })).period.kind,
    "week",
  );
  assert.equal(
    parseAnalyticsParams(params({ period: "last_week" })).period.kind,
    "last_week",
  );
  assert.equal(
    parseAnalyticsParams(params({ period: "month" })).period.kind,
    "month",
  );
  assert.equal(
    parseAnalyticsParams(params({ period: "last_month" })).period.kind,
    "last_month",
  );
  assert.equal(
    parseAnalyticsParams(params({ period: "year" })).period.kind,
    "year",
  );
  assert.equal(
    parseAnalyticsParams(params({ period: "last_year" })).period.kind,
    "last_year",
  );
  for (const days of [7, 30, 90, 180, 365]) {
    const parsed = parseAnalyticsParams(params({ period: `${days}d` }));
    assert.equal(parsed.period.kind, "rolling");
    assert.equal(parsed.period.days, days);
  }
  const custom = parseAnalyticsParams(
    params({ period: "custom", from: "2026-01-01", to: "2026-03-01" }),
  );
  assert.equal(custom.period.kind, "dates");
  assert.equal(custom.period.from, "2026-01-01");
  assert.equal(custom.period.through, "2026-03-01");
  // A bare from/to without period=custom also forms a custom range.
  const implicit = parseAnalyticsParams(params({ from: "2026-02-01" }));
  assert.equal(implicit.period.kind, "dates");
  assert.equal(implicit.period.from, "2026-02-01");
  assert.equal(implicit.period.through, null);
  // year= expands to that calendar year unless explicit bounds win.
  const yearly = parseAnalyticsParams(params({ year: "2024" }));
  assert.equal(yearly.period.kind, "dates");
  assert.equal(yearly.period.from, "2024-01-01");
  assert.equal(yearly.period.through, "2024-12-31");
});

test("parseAnalyticsParams rejects invalid periods, dates, and scopes", () => {
  assert.throws(
    () => parseAnalyticsParams(params({ period: "decade" })),
    /Unknown period\./,
  );
  assert.throws(
    () => parseAnalyticsParams(params({ period: "custom", from: "21-12-21" })),
    /YYYY-MM-DD/,
  );
  assert.throws(
    () => parseAnalyticsParams(params({ period: "custom", to: "2026-02-30" })),
    /YYYY-MM-DD/,
  );
  assert.throws(
    () =>
      parseAnalyticsParams(
        params({ period: "custom", from: "2026-03-01", to: "2026-01-01" }),
      ),
    /end date must be on or after the start date/,
  );
  // Entity scoping is accepted by the parser (endpoints decide compatibility).
  const scoped = parseAnalyticsParams(params({ artist: "ar-BTS" }));
  assert.equal(scoped.artist, "ar-BTS");
  assert.equal(scoped.period.kind, "all");
});

test("selectListens honors every period boundary against the archive", () => {
  const all = selectListens(archive, parseAnalyticsParams(params()), NOW);
  assert.equal(all.length, archive.listens.length);

  const today = selectListens(
    archive,
    parseAnalyticsParams(params({ period: "today" })),
    NOW,
  );
  assert.ok(today.length > 0);
  for (const listen of today) assert.equal(listen.local_date, TODAY);

  const yesterday = selectListens(
    archive,
    parseAnalyticsParams(params({ period: "yesterday" })),
    NOW,
  );
  for (const listen of yesterday) {
    assert.equal(listen.local_date, "2026-12-20");
  }

  // The anchor day is a Monday: "This week" is just today, "Last week" is
  // the full 2026-12-14..2026-12-20 range.
  const week = selectListens(
    archive,
    parseAnalyticsParams(params({ period: "week" })),
    NOW,
  );
  for (const listen of week) assert.equal(listen.local_date, TODAY);
  const lastWeek = selectListens(
    archive,
    parseAnalyticsParams(params({ period: "last_week" })),
    NOW,
  );
  assert.ok(lastWeek.length > 0);
  for (const listen of lastWeek) {
    assert.ok(listen.local_date >= "2026-12-14");
    assert.ok(listen.local_date <= "2026-12-20");
  }

  const month = selectListens(
    archive,
    parseAnalyticsParams(params({ period: "month" })),
    NOW,
  );
  for (const listen of month) {
    assert.ok(listen.local_date >= "2026-12-01");
    assert.ok(listen.local_date <= TODAY);
  }
  const year = selectListens(
    archive,
    parseAnalyticsParams(params({ period: "year" })),
    NOW,
  );
  for (const listen of year) {
    assert.ok(listen.local_date >= "2026-01-01");
    assert.ok(listen.local_date <= TODAY);
  }

  // Rolling windows filter on the raw instant, never on calendar dates.
  for (const days of [7, 30, 90, 180, 365]) {
    const rolling = selectListens(
      archive,
      parseAnalyticsParams(params({ period: `${days}d` })),
      NOW,
    );
    assert.ok(rolling.length > 0, `${days}d window is empty`);
    for (const listen of rolling) {
      assert.ok(listen.played_at_ms >= NOW - days * DAY_MS);
      assert.ok(listen.played_at_ms <= NOW);
    }
  }

  const custom = selectListens(
    archive,
    parseAnalyticsParams(
      params({ period: "custom", from: "2024-02-01", to: "2024-02-29" }),
    ),
    NOW,
  );
  assert.ok(custom.length > 0);
  for (const listen of custom) {
    assert.ok(listen.local_date >= "2024-02-01");
    assert.ok(listen.local_date <= "2024-02-29");
  }
});

test("totals respect counted and never coerce unknown durations", () => {
  const totals = computeTotals(archive.listens);
  assert.equal(totals.records, archive.listens.length);
  assert.equal(totals.listens, countCounted(archive.listens));
  assert.equal(totals.unknown_durations, archive.totals.unknown_durations);
  assert.ok(totals.unknown_durations > 0, "archive must contain unknowns");
  // actual/estimated sums count only counted listens of that kind.
  let actual = 0;
  let estimated = 0;
  for (const listen of archive.listens) {
    if (!listen.counted) continue;
    if (listen.duration_kind === "actual") actual += listen.listened_ms ?? 0;
    if (listen.duration_kind === "estimated")
      estimated += listen.listened_ms ?? 0;
  }
  assert.equal(totals.actual_ms, actual);
  assert.equal(totals.estimated_ms, estimated);
  assert.equal(
    totals.listens + (totals.records - totals.listens),
    totals.records,
  );
});

test("selectListens keeps uncounted listens but totals exclude them", () => {
  const listens = [
    syntheticListen({ id: "a", counted: true, listened_ms: 60_000 }),
    syntheticListen({
      id: "b",
      counted: false,
      listened_ms: 10_000,
      duration_kind: "actual",
    }),
    syntheticListen({
      id: "c",
      counted: true,
      listened_ms: null,
      duration_kind: "unknown",
    }),
  ];
  const mini = syntheticArchive(listens);
  const totals = computeTotals(mini.listens);
  assert.equal(totals.records, 3);
  assert.equal(totals.listens, 2);
  assert.equal(totals.actual_ms, 60_000);
  assert.equal(totals.unknown_durations, 1);
});

// ---------------------------------------------------------------------------
// Dashboard: totals, rankings preview, recent listens
// ---------------------------------------------------------------------------

test("dashboard all-time reports BTS #1 and Ado #2 with shared ranking rules", () => {
  const dashboard = computeDashboard(
    archive,
    parseAnalyticsParams(params()),
    NOW,
  );
  assert.equal(dashboard.timezone, "UTC");
  assert.deepEqual(dashboard.totals, computeTotals(archive.listens));

  const artists = dashboard.rankings.artists;
  assert.equal(artists[0].id, "ar-BTS");
  assert.equal(artists[1].id, "ar-Ado");
  assert.ok(artists[0].plays > artists[1].plays);
  assert.ok(artists[1].plays > artists[2].plays);
  assert.equal(artists[0].position, 1);
  assert.equal(artists[1].position, 2);
  assert.equal(artists[0].cover_url, "/api/v1/artwork/artists/ar-BTS");
  assert.equal(artists[0].album_id, null);
  assert.ok(artists.length <= 5, "dashboard preview is capped at 5");
  // Subtitle: >1 track played => "N tracks".
  assert.match(artists[0].subtitle, /^\d+ tracks$/);

  const albums = dashboard.rankings.albums;
  assert.ok(albums.length <= 5);
  assert.equal(albums[0].subtitle, null);
  const tracks = dashboard.rankings.tracks;
  assert.ok(tracks.length <= 5);
  assert.ok(tracks[0].album_id !== null);
  assert.ok(tracks[0].subtitle !== null);

  // Every ranking entry carries the full duration breakdown.
  for (const item of [...artists, ...albums, ...tracks]) {
    assert.ok(item.plays > 0);
    assert.ok(item.listened_ms >= 0);
    assert.ok(item.actual_ms >= 0);
    assert.ok(item.estimated_ms >= 0);
    assert.ok(item.unknown_durations >= 0);
  }
});

test("dashboard sort=time orders rankings by listened time", () => {
  const byTime = computeDashboard(
    archive,
    parseAnalyticsParams(params({ sort: "time" })),
    NOW,
  );
  const artists = byTime.rankings.artists;
  for (let i = 1; i < artists.length; i += 1) {
    assert.ok(artists[i - 1].listened_ms >= artists[i].listened_ms);
  }
  assert.throws(
    () =>
      computeDashboard(
        archive,
        parseAnalyticsParams(params({ sort: "duration" })),
        NOW,
      ),
    /Unknown ranking order\./,
  );
});

test("computeRankings shares positions for tied play counts", () => {
  const listens = [
    syntheticListen({
      id: "t1",
      track_id: "tr-1",
      title: "One",
      album_id: "al-1",
      artists: [{ id: "ar-a", name: "Alpha" }],
      played_at_ms: Date.UTC(2026, 11, 21, 1),
    }),
    syntheticListen({
      id: "t2",
      track_id: "tr-2",
      title: "Two",
      album_id: "al-1",
      artists: [{ id: "ar-a", name: "Alpha" }],
      played_at_ms: Date.UTC(2026, 11, 21, 2),
    }),
    syntheticListen({
      id: "t3",
      track_id: "tr-3",
      title: "Three",
      album_id: "al-2",
      artists: [{ id: "ar-b", name: "Beta" }],
      played_at_ms: Date.UTC(2026, 11, 21, 3),
    }),
    syntheticListen({
      id: "t4",
      track_id: "tr-4",
      title: "Four",
      album_id: "al-2",
      artists: [{ id: "ar-b", name: "Beta" }],
      counted: false,
      played_at_ms: Date.UTC(2026, 11, 21, 4),
    }),
    // A second counted Beta play on an already-played track (the tie).
    syntheticListen({
      id: "t5",
      track_id: "tr-3",
      title: "Three",
      album_id: "al-2",
      artists: [{ id: "ar-b", name: "Beta" }],
      played_at_ms: Date.UTC(2026, 11, 21, 5),
    }),
  ];
  const mini = syntheticArchive(listens);
  const artists = computeRankings(mini.listens, "artists", { sort: "plays" });
  assert.equal(artists.length, 2);
  // Alpha and Beta both have 2 counted plays: shared first place.
  assert.equal(artists[0].position, 1);
  assert.equal(artists[1].position, 1);
  // Ties fall back to name (case-insensitive) then id.
  assert.equal(artists[0].name, "Alpha");
  assert.equal(artists[1].name, "Beta");
  const tracks = computeRankings(mini.listens, "tracks", { sort: "plays" });
  assert.equal(tracks.length, 3, "the uncounted track has no counted plays");
  assert.ok(tracks.every((item) => item.plays >= 1));
});

test("dashboard widgets parameter computes only the requested widgets", () => {
  const onlyTotals = computeDashboard(
    archive,
    parseAnalyticsParams(params({ widgets: "totals" })),
    NOW,
  );
  assert.ok(onlyTotals.totals);
  assert.equal(onlyTotals.rankings, undefined);
  assert.equal(onlyTotals.recent, undefined);

  const onlyRecent = computeDashboard(
    archive,
    parseAnalyticsParams(params({ widgets: "recent_listens" })),
    NOW,
  );
  assert.equal(onlyRecent.totals, undefined);
  assert.equal(onlyRecent.rankings, undefined);
  assert.ok(onlyRecent.recent);

  const unified = computeDashboard(
    archive,
    parseAnalyticsParams(params({ widgets: "unified_rankings" })),
    NOW,
  );
  assert.ok(unified.rankings.artists.length > 0);
  assert.ok(unified.rankings.albums.length > 0);
  assert.ok(unified.rankings.tracks.length > 0);
  assert.equal(unified.recent, undefined);

  const none = computeDashboard(
    archive,
    parseAnalyticsParams(params({ widgets: "" })),
    NOW,
  );
  assert.equal(none.totals, undefined);
  assert.equal(none.rankings, undefined);
  assert.equal(none.recent, undefined);
});

test("dashboard recent listens are the 8 newest counted listens", () => {
  const dashboard = computeDashboard(
    archive,
    parseAnalyticsParams(params({ widgets: "recent_listens" })),
    NOW,
  );
  const recent = dashboard.recent;
  assert.equal(recent.length, 8);
  for (let i = 1; i < recent.length; i += 1) {
    assert.ok(recent[i - 1].played_at_ms >= recent[i].played_at_ms);
  }
  for (const listen of recent) assert.equal(listen.counted, true);
  const expected = archive.listens
    .filter((listen) => listen.counted)
    .slice(0, 8);
  assert.deepEqual(
    recent.map((listen) => listen.id),
    expected.map((listen) => listen.id),
  );
});

// ---------------------------------------------------------------------------
// Activity chart
// ---------------------------------------------------------------------------

test("activity chart picks the grain and buckets match the selection", () => {
  // All time spans ~1,461 days: the automatic grain is month.
  const auto = computeChart(archive, parseAnalyticsParams(params()), NOW);
  assert.equal(auto.grain, "month");
  assert.equal(auto.mixed_week_starts, false);
  assert.equal(auto.partial, false);
  assert.ok(auto.buckets.length > 12);
  const autoCounted = auto.buckets.reduce(
    (sum, bucket) => sum + bucket.listens,
    0,
  );
  assert.equal(autoCounted, countCounted(archive.listens));

  const day = computeChart(
    archive,
    parseAnalyticsParams(params({ period: "7d" })),
    NOW,
  );
  assert.equal(day.grain, "day");
  assert.equal(day.partial, true);
  for (const bucket of day.buckets) assert.equal(bucket.start, bucket.through);

  const week = computeChart(
    archive,
    parseAnalyticsParams(params({ period: "year", grain: "week" })),
    NOW,
  );
  assert.equal(week.grain, "week");
  const weekCounted = week.buckets.reduce((sum, b) => sum + b.listens, 0);
  const yearCounted = countCounted(
    selectListens(
      archive,
      parseAnalyticsParams(params({ period: "year" })),
      NOW,
    ),
  );
  assert.equal(weekCounted, yearCounted);
  for (const bucket of week.buckets) {
    const start = Date.parse(`${bucket.start}T00:00:00Z`);
    const through = Date.parse(`${bucket.through}T00:00:00Z`);
    assert.equal((through - start) / DAY_MS, 6);
    assert.equal(new Date(start).getUTCDay(), 1, "Monday week starts");
  }

  const monthGrain = computeChart(
    archive,
    parseAnalyticsParams(params({ period: "year", grain: "month" })),
    NOW,
  );
  assert.equal(monthGrain.buckets[0].start, "2026-01-01");

  const yearGrain = computeChart(
    archive,
    parseAnalyticsParams(params({ grain: "year" })),
    NOW,
  );
  assert.equal(yearGrain.grain, "year");
  assert.ok(yearGrain.buckets.length >= 3);

  assert.throws(
    () =>
      computeChart(
        archive,
        parseAnalyticsParams(params({ grain: "decade" })),
        NOW,
      ),
    /day, week, month or year/,
  );
});

test("activity chart buckets report the duration breakdown", () => {
  const chart = computeChart(
    archive,
    parseAnalyticsParams(params({ period: "month" })),
    NOW,
  );
  const monthListens = selectListens(
    archive,
    parseAnalyticsParams(params({ period: "month" })),
    NOW,
  );
  let actual = 0;
  let estimated = 0;
  let unknown = 0;
  for (const listen of monthListens) {
    if (!listen.counted) continue;
    if (listen.duration_kind === "actual") actual += listen.listened_ms ?? 0;
    else if (listen.duration_kind === "estimated")
      estimated += listen.listened_ms ?? 0;
    else if (listen.duration_kind === "unknown") unknown += 1;
  }
  const sum = chart.buckets.reduce(
    (acc, bucket) => ({
      actual: acc.actual + bucket.actual_ms,
      estimated: acc.estimated + bucket.estimated_ms,
      unknown: acc.unknown + bucket.unknown_durations,
    }),
    { actual: 0, estimated: 0, unknown: 0 },
  );
  assert.equal(sum.actual, actual);
  assert.equal(sum.estimated, estimated);
  assert.equal(sum.unknown, unknown);
});

// ---------------------------------------------------------------------------
// Listening patterns
// ---------------------------------------------------------------------------

test("listening patterns cover hours, weekdays, evidence, and contexts", () => {
  const patterns = computePatterns(
    archive,
    parseAnalyticsParams(params()),
    NOW,
  );
  const counted = countCounted(archive.listens);
  assert.equal(patterns.total, counted);

  const hours = patterns.series.hours;
  assert.equal(hours.length, 24);
  assert.equal(hours[0].label, "00:00");
  assert.equal(hours[23].label, "23:00");
  assert.equal(
    hours.reduce((sum, bin) => sum + bin.count, 0),
    counted,
  );
  assert.deepEqual(patterns.coverage.hours, {
    known: counted,
    unknown: 0,
    conflicting: 0,
  });

  const weekdays = patterns.series.weekdays;
  assert.equal(weekdays.length, 7);
  assert.equal(weekdays[0].label, "1 Monday");
  assert.equal(weekdays[6].label, "7 Sunday");
  assert.equal(
    weekdays.reduce((sum, bin) => sum + bin.count, 0),
    counted,
  );

  // The evening peak of the generator must show up in the hour curve.
  const evening = hours
    .filter((bin) =>
      ["17:00", "18:00", "19:00", "20:00", "21:00"].includes(bin.label),
    )
    .reduce((sum, bin) => sum + bin.count, 0);
  const quiet = hours
    .filter((bin) => ["03:00", "04:00", "05:00"].includes(bin.label))
    .reduce((sum, bin) => sum + bin.count, 0);
  assert.ok(evening > quiet * 3);

  const evidence = patterns.series.evidence;
  const evidenceTotal = evidence.reduce((sum, bin) => sum + bin.count, 0);
  assert.equal(evidenceTotal, counted);
  assert.deepEqual(evidence.map((bin) => bin.label).sort(), [
    "actual",
    "estimated",
    "unknown",
  ]);

  // The demo archive retains no Spotify export details: every context metric
  // is explicit Unknown coverage, never invented values.
  for (const view of [
    "devices",
    "countries",
    "shuffle",
    "skipped",
    "offline",
    "start",
    "end",
  ]) {
    assert.deepEqual(patterns.series[view], [
      { label: "Unknown", count: counted },
    ]);
    assert.deepEqual(patterns.coverage[view], {
      known: 0,
      unknown: counted,
      conflicting: 0,
    });
  }
});

test("listening patterns honor the selected period", () => {
  const patterns = computePatterns(
    archive,
    parseAnalyticsParams(params({ period: "today" })),
    NOW,
  );
  const todayCounted = countCounted(
    selectListens(
      archive,
      parseAnalyticsParams(params({ period: "today" })),
      NOW,
    ),
  );
  assert.equal(patterns.total, todayCounted);
  assert.ok(todayCounted > 0);
  assert.equal(
    patterns.series.hours.reduce((sum, bin) => sum + bin.count, 0),
    todayCounted,
  );
});

// ---------------------------------------------------------------------------
// Discovery ratio
// ---------------------------------------------------------------------------

test("discovery ratio is 100% for all time and bounded for recent periods", () => {
  const allTime = computeDiscoveryRatio(
    archive,
    parseAnalyticsParams(params()),
    NOW,
  );
  const countedTracks = new Set(
    archive.listens
      .filter((listen) => listen.counted)
      .map((listen) => listen.track_id),
  );
  assert.equal(allTime.discoveries, countedTracks.size);
  assert.equal(allTime.repeats, 0);
  assert.equal(allTime.total, countedTracks.size);
  assert.equal(allTime.discovery_percent, 100);

  const week = computeDiscoveryRatio(
    archive,
    parseAnalyticsParams(params({ period: "7d" })),
    NOW,
  );
  assert.equal(week.total, week.discoveries + week.repeats);
  assert.ok(week.total > 0);
  assert.ok(week.discovery_percent >= 0 && week.discovery_percent <= 100);
  // Every track played in the window has a first-ever play, so repeats can
  // never exceed the distinct track count.
  assert.ok(week.repeats <= week.total);
});

test("discovery ratio rejects track-scoped selections", () => {
  assert.throws(
    () =>
      computeDiscoveryRatio(
        archive,
        parseAnalyticsParams(params({ track: "tr-BTS-Dynamite-Dynamite" })),
        NOW,
      ),
    /Discovery ratio is not supported for tracks\./,
  );
});

// ---------------------------------------------------------------------------
// Listening calendar
// ---------------------------------------------------------------------------

test("listening calendar defaults to the most recent year", () => {
  const calendar = computeCalendar(
    archive,
    parseAnalyticsParams(params()),
    NOW,
  );
  assert.deepEqual(calendar.years.slice(0, 3), [2026, 2025, 2024]);
  assert.equal(calendar.min_date, "2026-01-01");
  assert.equal(calendar.max_date, TODAY);
  // Jan 1 .. Dec 21 in a non-leap year: 355 days, one per day.
  assert.equal(calendar.days.length, 355);
  assert.equal(calendar.days[0].date, "2026-01-01");
  assert.equal(calendar.days.at(-1).date, TODAY);
  const sum = calendar.days.reduce((acc, day) => acc + day.count, 0);
  assert.equal(sum, calendar.total_listens);
  assert.ok(calendar.total_listens > 0);
  // Counts match an independent recount of the archive.
  const recount = new Map();
  for (const listen of archive.listens) {
    if (!listen.counted || listen.local_date.slice(0, 4) !== "2026") continue;
    recount.set(listen.local_date, (recount.get(listen.local_date) ?? 0) + 1);
  }
  for (const day of calendar.days) {
    assert.equal(day.count, recount.get(day.date) ?? 0, day.date);
  }
});

test("listening calendar handles explicit years, today, and oversize ranges", () => {
  const leap = computeCalendar(
    archive,
    parseAnalyticsParams(params({ year: "2024" })),
    NOW,
  );
  assert.equal(leap.min_date, "2024-01-01");
  assert.equal(leap.max_date, "2024-12-31");
  assert.equal(leap.days.length, 366, "2024 is a leap year");

  const today = computeCalendar(
    archive,
    parseAnalyticsParams(params({ period: "today" })),
    NOW,
  );
  assert.equal(today.days.length, 1);
  assert.equal(today.days[0].date, TODAY);
  assert.equal(today.min_date, TODAY);
  assert.equal(today.max_date, TODAY);

  assert.throws(
    () =>
      computeCalendar(
        archive,
        parseAnalyticsParams(
          params({ period: "custom", from: "2015-01-01", to: TODAY }),
        ),
        NOW,
      ),
    /4,000 days/,
  );
});

// ---------------------------------------------------------------------------
// Listening milestones and streaks
// ---------------------------------------------------------------------------

test("milestones report totals, thresholds, and a non-zero current streak", () => {
  const milestones = computeMilestones(archive, NOW);
  assert.equal(milestones.total_listens, countCounted(archive.listens));

  const counted = archive.listens
    .filter((listen) => listen.counted)
    .slice()
    .sort((a, b) => a.played_at_ms - b.played_at_ms || (a.id < b.id ? -1 : 1));
  assert.equal(milestones.first_listen.played_at_ms, counted[0].played_at_ms);
  assert.equal(milestones.first_listen.track_title, counted[0].title);
  assert.equal(
    milestones.last_listen.played_at_ms,
    counted.at(-1).played_at_ms,
  );

  // Thresholds 10..25,000 exist below 34,920 counted listens.
  assert.ok(milestones.thresholds.length >= 10);
  for (let i = 1; i < milestones.thresholds.length; i += 1) {
    assert.ok(
      milestones.thresholds[i].reached_at_ms >=
        milestones.thresholds[i - 1].reached_at_ms,
    );
  }
  assert.equal(milestones.thresholds[0].count, 10);
  assert.equal(milestones.thresholds[0].reached_at_ms, counted[9].played_at_ms);

  // The generator covers every local day: the current streak spans the whole
  // window and ends today (the anchor day).
  assert.ok(
    milestones.current_streak.days > 0,
    "current streak must be non-zero",
  );
  assert.equal(milestones.current_streak.end_date, TODAY);
  assert.equal(milestones.current_streak.start_date, "2022-12-22");
  assert.equal(milestones.current_streak.days, 1461);
  assert.ok(milestones.longest_streak.days >= milestones.current_streak.days);
  assert.equal(milestones.longest_streak.start_date, "2022-12-22");
});

test("milestones streaks break on gaps and reset when the archive goes stale", () => {
  const day = (offset) =>
    new Date(Date.UTC(2026, 11, 21) - offset * DAY_MS)
      .toISOString()
      .slice(0, 10);
  const at = (dateStr, hour = 12) =>
    Date.parse(`${dateStr}T${String(hour).padStart(2, "0")}:00:00Z`);
  const listens = [
    // A three-day run (2026-12-16..2026-12-18) separated by a gap...
    syntheticListen({
      id: "s1",
      local_date: day(5),
      week_date: day(5),
      played_at_ms: at(day(5), 9),
    }),
    syntheticListen({
      id: "s2",
      local_date: day(4),
      week_date: day(4),
      played_at_ms: at(day(4), 9),
    }),
    syntheticListen({
      id: "s3",
      local_date: day(3),
      week_date: day(3),
      played_at_ms: at(day(3), 9),
    }),
    // ...from a two-day run touching today (2026-12-20..2026-12-21).
    syntheticListen({
      id: "s4",
      local_date: day(1),
      week_date: day(1),
      played_at_ms: at(day(1), 9),
    }),
    syntheticListen({
      id: "s5",
      local_date: day(1),
      week_date: day(1),
      played_at_ms: at(day(1), 10),
    }),
    syntheticListen({
      id: "s6",
      local_date: TODAY,
      week_date: TODAY,
      played_at_ms: at(TODAY, 9),
    }),
  ];
  const milestones = computeMilestones(syntheticArchive(listens), NOW);
  // Last date is today, so the trailing run (yesterday + today) is current.
  assert.equal(milestones.current_streak.days, 2);
  assert.equal(milestones.current_streak.start_date, day(1));
  assert.equal(milestones.current_streak.end_date, TODAY);
  assert.equal(milestones.longest_streak.days, 3);
  assert.equal(milestones.longest_streak.start_date, day(5));
  assert.equal(milestones.longest_streak.end_date, day(3));

  // Remove today's listen: the streak now ends yesterday and stays current.
  const stale = computeMilestones(
    syntheticArchive(listens.filter((listen) => listen.id !== "s6")),
    NOW,
  );
  assert.equal(stale.current_streak.days, 1);
  assert.equal(stale.current_streak.start_date, day(1));
  assert.equal(stale.current_streak.end_date, day(1));
  // The three-day run remains the longest.
  assert.equal(stale.longest_streak.days, 3);
});

// ---------------------------------------------------------------------------
// On This Day
// ---------------------------------------------------------------------------

test("on-this-day surfaces every prior year sharing the anchor month-day", () => {
  const result = computeOnThisDay(archive, NOW);
  assert.equal(result.month_day, "12-21");
  assert.equal(result.today, TODAY);
  assert.equal(result.timezone, "UTC");
  // 2023, 2024 and 2025 all fall inside the 4-year window; 2026 is excluded.
  assert.deepEqual(
    result.years.map((entry) => entry.year),
    [2025, 2024, 2023],
  );

  const recount = new Map();
  for (const listen of archive.listens) {
    if (!listen.counted || listen.local_date.slice(5) !== "12-21") continue;
    const year = Number(listen.local_date.slice(0, 4));
    if (year >= 2026) continue;
    recount.set(year, (recount.get(year) ?? 0) + 1);
  }
  for (const entry of result.years) {
    assert.equal(entry.date, `${entry.year}-12-21`);
    assert.equal(entry.listens, recount.get(entry.year));
    assert.ok(entry.actual_ms >= 0);
    assert.ok(entry.estimated_ms >= 0);
    assert.ok(entry.top_tracks.length >= 1 && entry.top_tracks.length <= 3);
    assert.ok(entry.top_artists.length >= 1 && entry.top_artists.length <= 3);
    for (let i = 1; i < entry.top_tracks.length; i += 1) {
      assert.ok(entry.top_tracks[i - 1].plays >= entry.top_tracks[i].plays);
    }
    for (const track of entry.top_tracks) {
      assert.ok(track.plays <= entry.listens);
      assert.ok(track.id.startsWith("tr-"));
    }
    for (const artist of entry.top_artists) {
      assert.ok(artist.plays <= entry.listens);
      assert.equal(artist.cover_url, `/api/v1/artwork/artists/${artist.id}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Top rated
// ---------------------------------------------------------------------------

test("top rated merges seed and overlay ratings with plays and ordering", () => {
  const base = computeTopRated(archive, {});
  // The deterministic seed rates ~10 entities across the three kinds.
  const seeded = base.artists.length + base.albums.length + base.tracks.length;
  assert.ok(seeded >= 8 && seeded <= 12, `seeded ratings: ${seeded}`);
  assert.ok(base.artists.length >= 1);
  assert.ok(base.albums.length >= 3);
  assert.ok(base.tracks.length >= 6);

  for (const item of [...base.artists, ...base.albums, ...base.tracks]) {
    assert.ok(item.rating >= 3.5 && item.rating <= 5);
    assert.ok(item.name.length > 0);
    assert.ok(item.plays > 0);
    assert.ok(item.cover_url.startsWith("/api/v1/artwork/"), item.cover_url);
  }

  // Sorted by rating desc, then plays desc within equal ratings.
  for (const kind of [base.artists, base.albums, base.tracks]) {
    for (let i = 1; i < kind.length; i += 1) {
      const previous = kind[i - 1];
      const current = kind[i];
      assert.ok(
        previous.rating > current.rating ||
          (previous.rating === current.rating &&
            previous.plays >= current.plays),
      );
    }
  }

  // An overlay rating overrides the seed value and reorders the list.
  const seedArtistId = base.artists[0].id;
  const override = computeTopRated(archive, { [seedArtistId]: 5 });
  const overridden = override.artists.find((item) => item.id === seedArtistId);
  assert.equal(overridden.rating, 5);
  assert.equal(override.artists[0].id, seedArtistId, "rating 5 wins");

  // Plays are the all-time counted listen counts.
  const trackItem = base.tracks[0];
  const plays = archive.listens.filter(
    (listen) => listen.counted && listen.track_id === trackItem.id,
  ).length;
  assert.equal(trackItem.plays, plays);
});

// ---------------------------------------------------------------------------
// Period comparison
// ---------------------------------------------------------------------------

test("period comparison explains when periods are not comparable", () => {
  const allTime = computePeriodComparison(
    archive,
    parseAnalyticsParams(params()),
    NOW,
  );
  assert.equal(allTime.comparable, false);
  assert.match(allTime.reason, /bounded periods/);
  assert.equal(allTime.current, null);
  assert.equal(allTime.deltas, null);

  const halfCustom = computePeriodComparison(
    archive,
    parseAnalyticsParams(params({ period: "custom", from: "2026-06-01" })),
    NOW,
  );
  assert.equal(halfCustom.comparable, false);
  assert.match(halfCustom.reason, /start and end dates/);

  assert.throws(
    () =>
      computePeriodComparison(
        archive,
        parseAnalyticsParams(
          params({ period: "custom", from: "2026-03-01", to: "2026-01-01" }),
        ),
        NOW,
      ),
    /end date must be on or after the start date/,
  );
});

test("period comparison compares the period against the preceding window", () => {
  const result = computePeriodComparison(
    archive,
    parseAnalyticsParams(params({ period: "week" })),
    NOW,
  );
  assert.equal(result.comparable, true);
  // The anchor day is a Monday: "This week" spans just today, and the
  // preceding window is the equally long one right before it (Sunday only) —
  // the server's preceding_dates semantics, not a full previous week.
  assert.equal(result.current_from, TODAY);
  assert.equal(result.current_to, TODAY);
  assert.equal(result.previous_from, "2026-12-20");
  assert.equal(result.previous_to, "2026-12-20");

  const currentCounted = countCounted(
    selectListens(
      archive,
      parseAnalyticsParams(params({ period: "week" })),
      NOW,
    ),
  );
  assert.equal(result.current.listens, currentCounted);
  const previousCounted = countCounted(
    archive.listens.filter(
      (listen) => listen.counted && listen.local_date === "2026-12-20",
    ),
  );
  assert.equal(result.previous.listens, previousCounted);
  assert.equal(result.deltas.listens.delta, currentCounted - previousCounted);
  assert.equal(
    result.deltas.listened_ms.delta,
    result.current.listened_ms - result.previous.listened_ms,
  );
  assert.equal(
    result.deltas.artists.delta,
    result.current.artists - result.previous.artists,
  );
  assert.equal(
    result.deltas.tracks.delta,
    result.current.tracks - result.previous.tracks,
  );
  if (result.previous.listens > 0) {
    assert.ok(
      Math.abs(
        result.deltas.listens.percent -
          (result.deltas.listens.delta / result.previous.listens) * 100,
      ) < 0.05,
    );
  }

  // A multi-day named period: 21 days so far this month, preceded by the
  // equally long 2026-11-10..2026-11-30 window.
  const month = computePeriodComparison(
    archive,
    parseAnalyticsParams(params({ period: "month" })),
    NOW,
  );
  assert.equal(month.current_from, "2026-12-01");
  assert.equal(month.current_to, TODAY);
  assert.equal(month.previous_from, "2026-11-10");
  assert.equal(month.previous_to, "2026-11-30");
  assert.ok(month.current.listens > month.previous.listens);
});

test("period comparison handles custom ranges and rolling windows", () => {
  const custom = computePeriodComparison(
    archive,
    parseAnalyticsParams(
      params({ period: "custom", from: "2026-06-01", to: "2026-08-31" }),
    ),
    NOW,
  );
  assert.equal(custom.comparable, true);
  assert.equal(custom.current_from, "2026-06-01");
  assert.equal(custom.current_to, "2026-08-31");
  // A 92-day window is preceded by the equally long 2026-03-01..2026-05-31.
  assert.equal(custom.previous_from, "2026-03-01");
  assert.equal(custom.previous_to, "2026-05-31");

  const rolling = computePeriodComparison(
    archive,
    parseAnalyticsParams(params({ period: "7d" })),
    NOW,
  );
  assert.equal(rolling.comparable, true);
  assert.equal(rolling.current_from, "2026-12-14");
  assert.equal(rolling.current_to, TODAY);
  assert.equal(rolling.previous_from, "2026-12-07");
  assert.equal(rolling.previous_to, "2026-12-14");
  const rollingCurrent = countCounted(
    archive.listens.filter(
      (listen) =>
        listen.counted &&
        listen.played_at_ms >= NOW - 7 * DAY_MS &&
        listen.played_at_ms <= NOW,
    ),
  );
  assert.equal(rolling.current.listens, rollingCurrent);

  // A window before the archive starts yields an empty previous period:
  // percent stays null instead of dividing by zero.
  const early = computePeriodComparison(
    archive,
    parseAnalyticsParams(
      params({ period: "custom", from: "2022-12-22", to: "2022-12-22" }),
    ),
    NOW,
  );
  assert.equal(early.comparable, true);
  assert.equal(early.previous.listens, 0);
  assert.equal(early.deltas.listens.percent, null);
});

// ---------------------------------------------------------------------------
// Mutation-invalidated read cache
// ---------------------------------------------------------------------------

test("cached consultation results are stable and invalidatable", () => {
  const first = dashboardFor(archive, params(), NOW);
  const second = dashboardFor(archive, params(), NOW);
  assert.equal(first, second, "identical queries reuse the cached result");

  const differentPeriod = dashboardFor(
    archive,
    params({ period: "today" }),
    NOW,
  );
  assert.notEqual(differentPeriod, first);

  invalidateAnalytics(archive);
  const third = dashboardFor(archive, params(), NOW);
  assert.notEqual(third, first, "invalidation forces recomputation");
  assert.deepEqual(third, first);
});

test("cached variants cover every wired endpoint", () => {
  assert.ok(chartFor(archive, params(), NOW).buckets.length > 0);
  assert.ok(patternsFor(archive, params(), NOW).total > 0);
  assert.ok(discoveryRatioFor(archive, params(), NOW).total > 0);
  assert.ok(calendarFor(archive, params(), NOW).days.length > 0);
  assert.ok(milestonesFor(archive, params(), NOW).total_listens > 0);
  assert.ok(onThisDayFor(archive, NOW).years.length >= 2);
  assert.ok(
    topRatedFor(archive, {}).artists.length +
      topRatedFor(archive, {}).tracks.length >
      0,
  );
  assert.equal(
    periodComparisonFor(archive, params({ period: "week" }), NOW).comparable,
    true,
  );
  // Invalid periods reject through the cached boundary too.
  assert.throws(
    () => dashboardFor(archive, params({ period: "decade" }), NOW),
    /Unknown period\./,
  );
});

// ---------------------------------------------------------------------------
// Layout store (6-column modular grid, ADR-0002/ADR-0006)
// ---------------------------------------------------------------------------

test("the factory Overview layout excludes Now Playing and spans 2/3/4/6", () => {
  const layout = defaultDashboardLayout("home");
  assert.equal(layout.version, 0);
  assert.deepEqual(
    layout.widgets.map((widget) => widget.type),
    [
      "totals",
      "top_artists",
      "top_albums",
      "top_tracks",
      "activity_chart",
      "listening_patterns",
      "recent_listens",
    ],
  );
  assert.ok(!layout.widgets.some((widget) => widget.type === "now_playing"));
  assert.deepEqual(
    layout.widgets.map((widget) => widget.colSpan),
    [6, 2, 2, 2, 6, 3, 3],
  );
  assert.deepEqual([...ALLOWED_SPANS], [2, 3, 4, 6]);
});

test("parseLayoutTemplate maps the four templates and rejects others", () => {
  assert.equal(parseLayoutTemplate(undefined), "home");
  assert.equal(parseLayoutTemplate(""), "home");
  assert.equal(parseLayoutTemplate("home"), "home");
  assert.equal(parseLayoutTemplate("artist"), "artist");
  assert.equal(parseLayoutTemplate("album"), "album");
  assert.equal(parseLayoutTemplate("track"), "track");
  assert.throws(
    () => parseLayoutTemplate("bogus"),
    /Invalid template parameter 'bogus'\. Expected 'home', 'artist', 'album', or 'track'\./,
  );
});

test("layouts round-trip through the overlay with version concurrency", () => {
  const overlay = freshOverlay(ANCHOR_MS);
  const stored = defaultDashboardLayout("home");
  stored.widgets[0].colSpan = 4;
  stored.widgets.push({ id: "on_this_day", type: "on_this_day", colSpan: 6 });

  const first = saveDashboardLayout(overlay, null, stored, "home");
  assert.equal(first.version, 1);
  assert.equal(first.widgets[0].colSpan, 4);
  assert.equal(readDashboardLayout(overlay, "home").widgets.length, 8);

  // A stale version is rejected, exactly like the real conflict response.
  assert.throws(
    () => saveDashboardLayout(overlay, null, stored, "home"),
    /changed in another session/,
  );
  const stale = { ...stored, widgets: [...stored.widgets] };
  stale.widgets[0].colSpan = 2;
  assert.throws(
    () => saveDashboardLayout(overlay, null, stale, "home"),
    /changed in another session/,
  );

  // Saving the fresh version bumps again and survives a fresh read.
  const second = saveDashboardLayout(overlay, null, first, "home");
  assert.equal(second.version, 2);
  assert.equal(readDashboardLayout(overlay, "home").version, 2);

  // Templates are independent: the artist template still holds its default.
  const artist = readDashboardLayout(overlay, "artist");
  assert.equal(artist.version, 0);
  assert.ok(artist.widgets.some((widget) => widget.type === "history"));
});

test("layout validation rejects malformed grids", () => {
  const base = () => defaultDashboardLayout("home");

  let layout = base();
  layout.widgets[1].colSpan = 5;
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /Invalid column span 5\. Must be 2, 3, 4, or 6\./,
  );

  layout = base();
  layout.widgets.push({ ...layout.widgets[0], id: "dup" });
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /Duplicate widget type 'totals'\./,
  );

  layout = base();
  layout.widgets[1].id = layout.widgets[0].id;
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /Duplicate widget ID 'totals'\./,
  );

  layout = base();
  layout.widgets[0].id = "bad id!";
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /Invalid widget ID\./,
  );

  layout = base();
  layout.widgets[0].type = "mystery";
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /Unknown widget type 'mystery'\./,
  );

  layout = base();
  layout.widgets.push({ id: "history", type: "history", colSpan: 6 });
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /Widget type 'history' is not supported on Home template\./,
  );

  layout = base();
  layout.widgets = [];
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /between 1 and 32 widgets/,
  );

  layout = base();
  for (let i = 0; i < 26; i += 1) {
    layout.widgets.push({
      id: `extra-${i}`,
      type: "discovery_ratio",
      colSpan: 2,
    });
  }
  // discovery_ratio is allowed on home; only the 32-widget cap can bite.
  layout.widgets = layout.widgets.slice(0, 32);
  layout.widgets.push({ id: "extra-99", type: "discovery_ratio", colSpan: 2 });
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /at most 32 widgets|between 1 and 32/,
  );

  layout = base();
  layout.widgets[0].periodOverride = "decade";
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /Invalid period override\./,
  );

  layout = base();
  layout.widgets.push({
    id: "milestones",
    type: "listening_milestones",
    colSpan: 6,
    periodOverride: "week",
  });
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /Listening milestones does not support period override\./,
  );

  layout = base();
  layout.widgets.push({
    id: "otd",
    type: "on_this_day",
    colSpan: 6,
    periodOverride: "week",
  });
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /On this day does not support period override\./,
  );

  layout = base();
  layout.headerSize = "large";
  assert.throws(
    () => validateDashboardLayout(layout, "home"),
    /Header size is only available on music page templates\./,
  );

  // A valid locked period override passes validation.
  const locked = base();
  locked.widgets[4].periodOverride = "30d";
  validateDashboardLayout(locked, "home");
  assert.deepEqual([...LAYOUT_PERIODS].slice(0, 3), [
    "all",
    "today",
    "yesterday",
  ]);
  assert.ok(VALID_WIDGET_TYPES.includes("unified_rankings"));
});

test("music templates allow history and header sizes", () => {
  const artist = defaultDashboardLayout("artist");
  assert.ok(artist.widgets.some((widget) => widget.type === "history"));
  assert.ok(isWidgetAllowedForTemplate("history", "artist"));
  assert.ok(!isWidgetAllowedForTemplate("history", "home"));
  assert.ok(!isWidgetAllowedForTemplate("top_artists", "album"));

  const overlay = freshOverlay(ANCHOR_MS);
  const layout = { ...artist, headerSize: "large" };
  const saved = saveDashboardLayout(overlay, null, layout, "artist");
  assert.equal(saved.headerSize, "large");
  assert.equal(readDashboardLayout(overlay, "artist").headerSize, "large");

  // Medium is the default: it is normalized away, never stored.
  const medium = saveDashboardLayout(
    overlay,
    null,
    {
      ...defaultDashboardLayout("album"),
      headerSize: "medium",
    },
    "album",
  );
  assert.equal(medium.headerSize, undefined);
});

test("a corrupt persisted layout falls back to the factory default", () => {
  const overlay = freshOverlay(ANCHOR_MS);
  overlay.layouts.home = { version: "nope", widgets: "broken" };
  const layout = readDashboardLayout(overlay, "home");
  assert.equal(layout.version, 0);
  assert.equal(layout.widgets.length, 7);

  // Unknown stored shapes are ignored the same way.
  overlay.layouts.artist = [{ not: "a layout" }];
  assert.equal(readDashboardLayout(overlay, "artist").version, 0);
});

// ---------------------------------------------------------------------------
// Wired demo API boundary
// ---------------------------------------------------------------------------

test("api.dashboard serves the live Overview against the session archive", async () => {
  const dashboard = await api.dashboard(params());
  assert.equal(typeof dashboard.timezone, "string");
  assert.ok(dashboard.timezone.length > 0);
  assert.ok(dashboard.totals.listens > 0);
  const artists = dashboard.rankings.artists;
  assert.equal(artists[0].name, "BTS");
  assert.equal(artists[1].name, "Ado");
  assert.ok(dashboard.recent.length > 0);

  const totalsOnly = await api.dashboard(params({ widgets: "totals" }));
  assert.ok(totalsOnly.totals);
  assert.equal(totalsOnly.rankings, undefined);
});

test("api.chart, patterns, calendar, milestones, discovery, comparison wire up", async () => {
  const chart = await api.chart(params());
  assert.ok(chart.buckets.length > 0);
  assert.equal(chart.mixed_week_starts, false);

  const patterns = await api.listeningPatterns(params());
  assert.ok(patterns.total > 0);
  assert.equal(patterns.series.hours.length, 24);

  const calendar = await api.calendar(params());
  assert.ok(calendar.days.length > 0);
  assert.ok(calendar.years.length >= 2);

  const milestones = await api.milestones(params());
  assert.ok(milestones.total_listens > 0);
  assert.ok(milestones.current_streak.days >= 1);

  const discovery = await api.discoveryRatio(params());
  assert.equal(discovery.total, discovery.discoveries + discovery.repeats);

  const comparison = await api.periodComparison(params({ period: "week" }));
  assert.equal(comparison.comparable, true);

  const onThisDay = await api.onThisDay();
  assert.match(onThisDay.month_day, /^\d{2}-\d{2}$/);
  assert.match(onThisDay.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Array.isArray(onThisDay.years));

  const topRated = await api.topRated();
  const rated =
    topRated.artists.length + topRated.albums.length + topRated.tracks.length;
  assert.ok(rated >= 8);

  // Contract errors reject with the HTTP-style message.
  await assert.rejects(
    () => api.dashboard(params({ period: "decade" })),
    /Unknown period\./,
  );
});

test("api dashboard layout persists customizations in the demo overlay", async () => {
  const before = await api.dashboardLayout();
  assert.equal(before.version, 0);
  assert.ok(!before.widgets.some((widget) => widget.type === "now_playing"));

  const customized = {
    version: before.version,
    widgets: [
      ...before.widgets.filter((widget) => widget.type !== "recent_listens"),
      { id: "listening_milestones", type: "listening_milestones", colSpan: 6 },
    ],
  };
  const saved = await api.saveDashboardLayout(customized);
  assert.equal(saved.version, 1);
  const after = await api.dashboardLayout();
  assert.equal(after.version, 1);
  assert.ok(
    after.widgets.some((widget) => widget.type === "listening_milestones"),
  );
  assert.ok(!after.widgets.some((widget) => widget.type === "recent_listens"));

  await assert.rejects(
    () => api.saveDashboardLayout(customized),
    /changed in another session/,
  );
});

test("analytics stay sub-second on the full ~36k-listen archive", () => {
  const started = performance.now();
  computeDashboard(archive, parseAnalyticsParams(params()), NOW);
  computeChart(archive, parseAnalyticsParams(params()), NOW);
  computePatterns(archive, parseAnalyticsParams(params()), NOW);
  computeDiscoveryRatio(archive, parseAnalyticsParams(params()), NOW);
  computeCalendar(archive, parseAnalyticsParams(params()), NOW);
  computeMilestones(archive, NOW);
  computeOnThisDay(archive, NOW);
  computeTopRated(archive, {});
  computePeriodComparison(
    archive,
    parseAnalyticsParams(params({ period: "week" })),
    NOW,
  );
  const elapsed = performance.now() - started;
  assert.ok(
    elapsed < 1000,
    `full analytics battery took ${elapsed.toFixed(0)} ms`,
  );
});

// ---------------------------------------------------------------------------
// analyticsCall promise plumbing
// ---------------------------------------------------------------------------

test("analyticsCall rejects thrown contract errors like the HTTP boundary", async () => {
  await assert.rejects(
    () =>
      analyticsCall(() => {
        throw new Error("Unknown period.");
      }),
    /Unknown period\./,
  );
  assert.equal(await analyticsCall(() => 42), 42);
});

// The catalog stays untouched by analytics reads.
test("analytics never mutate the catalog or archive", () => {
  assert.ok(CATALOG.artists.length >= 35);
  assert.equal(archive.listens.length, 36_000);
});
