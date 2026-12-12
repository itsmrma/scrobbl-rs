const { test, expect } = require("@playwright/test");

const preferences = {
  name: "Test archive",
  initial_period: "all",
  selected_period: "all",
  selected_from: null,
  selected_to: null,
  hour_format: "24",
  timezone: "UTC",
  week_start: 1,
  version: 1,
};

const spotify = {
  configured: false,
  connected: false,
  connection: "disconnected",
  collection: "paused",
  imports: [],
  sync_seconds: 60,
  now_playing_seconds: 30,
  review_count: 0,
};

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

async function mockBaseApi(page, overrides = {}) {
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (
      path === "/api/v1/account/avatar" ||
      path.startsWith("/api/v1/artwork/")
    ) {
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        body: TINY_PNG,
      });
    }
    if (overrides[path]) {
      return overrides[path](route, url);
    }
    const responses = {
      "/api/session": { authenticated: true, csrf: "test" },
      "/api/v1/preferences": preferences,
      "/api/spotify/status": spotify,
      "/api/v1/account": {
        username: "owner",
        name: "Owner",
        avatar_url: "/api/v1/account/avatar",
      },
      "/api/v1/application/update": {
        current_version: "1.0.1",
        latest_version: null,
        update_available: false,
        checked_at_ms: null,
        error: null,
      },
      "/api/v1/activities": [],
      "/api/v1/recovery": {
        assets: [],
        paused: false,
        restart_required: false,
      },
      "/api/v1/review": {
        total: 0,
        groups: [],
        recent: [],
        decisions_total: 0,
      },
      "/api/dashboard": {
        summary: {
          listens: 0,
          listened_ms: 0,
          artists: 0,
          albums: 0,
          tracks: 0,
        },
        rankings: { artists: [], albums: [], tracks: [] },
        recent: [],
      },
      "/api/v1/dashboard/layout": { version: 1, widgets: [] },
      "/api/v1/library/artists/ar1": {
        id: "ar1",
        name: "Artist One",
        original_name: "Artist One",
        rating: null,
        custom_image: false,
        spotify_url: null,
        image_credit: null,
      },
    };
    return route.fulfill({
      status: path in responses ? 200 : 503,
      contentType: "application/json",
      body: JSON.stringify(responses[path] ?? { error: "Fixture unavailable" }),
    });
  });
}

test("head preloads material-icons.woff2", async ({ page }) => {
  await mockBaseApi(page);
  await page.goto("/");
  const preload = page.locator(
    'head link[rel="preload"][href="/material-icons.woff2"][as="font"][type="font/woff2"]',
  );
  await expect(preload).toHaveCount(1);
  await expect(preload).toHaveAttribute("crossorigin", "");
});

test("Cover and Avatar set fetchpriority, loading, decoding, and explicit dimensions", async ({
  page,
}) => {
  await mockBaseApi(page, {
    "/api/history": (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [
            {
              id: "1",
              track_id: "t1",
              title: "Track One",
              album_id: "al1",
              timezone: "UTC",
              local_date: "2025-06-01",
              week_date: "2025-05-26",
              album: "Album One",
              cover_url: "/api/v1/artwork/track/t1",
              spotify_url: null,
              played_at_ms: 1748779200000,
              first_acquired_at_ms: 1748779200000,
              listened_ms: 180000,
              duration_kind: "actual",
              counted: true,
              needs_review: false,
              artists: [{ id: "ar1", name: "Artist One" }],
              sources: ["spotify"],
            },
          ],
          total: 1,
          page: 1,
          page_size: 50,
          timezone: "UTC",
        }),
      }),
    "/api/v1/consultation/music/artists/ar1": (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "ar1",
          name: "Artist One",
          kind: "artists",
          cover_url: "/api/v1/artwork/artist/ar1",
          album_id: null,
          album: null,
          artists: [{ id: "ar1", name: "Artist One" }],
          totals: {
            records: 1,
            listens: 1,
            tracks: 1,
            actual_ms: 180000,
            estimated_ms: 0,
            unknown_durations: 0,
          },
          rank: 1,
        }),
      }),
  });

  await page.goto("/history");
  const listCover = page.locator(".listen-row img.cover-image").first();
  await expect(listCover).toBeVisible();
  await expect(listCover).toHaveAttribute("loading", "lazy");
  await expect(listCover).toHaveAttribute("decoding", "async");
  await expect(listCover).toHaveAttribute("width", "44");
  await expect(listCover).toHaveAttribute("height", "44");

  const smallAvatar = page.locator(".topbar .account-avatar img").first();
  await expect(smallAvatar).toBeVisible();
  await expect(smallAvatar).toHaveAttribute("width", "28");
  await expect(smallAvatar).toHaveAttribute("height", "28");

  await page.goto("/settings/account");
  const largeAvatar = page.locator(".account-avatar.large img").first();
  await expect(largeAvatar).toBeVisible();
  await expect(largeAvatar).toHaveAttribute("width", "64");
  await expect(largeAvatar).toHaveAttribute("height", "64");

  page.on("pageerror", (err) => {
    throw err;
  });
  await page.goto("/music/artists/ar1");
  await expect(page.locator(".music-heading h1")).toBeVisible();
  const heroCover = page.locator(".music-heading img.cover-image").first();
  await expect(heroCover).toBeVisible();
  await expect(heroCover).toHaveAttribute("fetchpriority", "high");
  await expect(heroCover).toHaveAttribute("loading", "eager");
});

test("periodic background polling passes priority: low through api.ts", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const recorded = [];
    window.__recordedPriorities = recorded;
    const origFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      recorded.push({ url, priority: init?.priority ?? null });
      return origFetch(input, init);
    };
  });
  await mockBaseApi(page);
  await page.goto("/");
  await expect
    .poll(async () => {
      const recorded = await page.evaluate(() => window.__recordedPriorities);
      const spotifyReq = recorded.find((r) =>
        r.url.includes("/api/spotify/status"),
      );
      const activitiesReq = recorded.find((r) =>
        r.url.includes("/api/v1/activities"),
      );
      const updateReq = recorded.find((r) =>
        r.url.includes("/api/v1/application/update"),
      );
      return {
        spotify: spotifyReq?.priority,
        activities: activitiesReq?.priority,
        update: updateReq?.priority,
      };
    })
    .toEqual({
      spotify: "low",
      activities: "low",
      update: "low",
    });
});

test("long Listening history, Rankings, and Activities lists apply content-visibility: auto on :nth-child(n + 12)", async ({
  page,
}) => {
  const historyItems = Array.from({ length: 15 }, (_, i) => ({
    id: String(i + 1),
    track_id: `t${i + 1}`,
    title: `Track ${i + 1}`,
    album_id: `al${i + 1}`,
    timezone: "UTC",
    local_date: "2025-06-01",
    week_date: "2025-05-26",
    album: `Album ${i + 1}`,
    cover_url: null,
    spotify_url: null,
    played_at_ms: 1748779200000 - i * 60000,
    first_acquired_at_ms: 1748779200000 - i * 60000,
    listened_ms: 180000,
    duration_kind: "actual",
    counted: true,
    needs_review: false,
    artists: [{ id: `ar${i + 1}`, name: `Artist ${i + 1}` }],
    sources: ["spotify"],
  }));

  const rankingItems = Array.from({ length: 15 }, (_, i) => ({
    id: `ar${i + 1}`,
    name: `Artist ${i + 1}`,
    subtitle: null,
    album_id: null,
    cover_url: null,
    plays: 50 - i,
    listened_ms: (50 - i) * 180000,
    position: i + 1,
    actual_ms: (50 - i) * 180000,
    estimated_ms: 0,
    unknown_durations: 0,
  }));

  const activityItems = Array.from({ length: 15 }, (_, i) => ({
    id: `act-${i + 1}`,
    kind: "spotify_import",
    state: "completed",
    phase: "finished",
    processed: 10,
    expected_rows: 10,
    added: 10,
    reconciled: 0,
    duplicates: 0,
    skipped: 0,
    invalid: 0,
    ambiguous: 0,
    created_at_ms: 1748779200000 - i * 60000,
    updated_at_ms: 1748779200000 - i * 60000,
    finished_at_ms: 1748779200000 - i * 60000,
    error_code: null,
    error_message: null,
    outcome: "ok",
    issues_total: 0,
    acknowledged: true,
    source_name: `import-${i + 1}.json`,
    cancel_requested: false,
    progress_percent: 100,
  }));

  await mockBaseApi(page, {
    "/api/history": (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: historyItems,
          total: 15,
          page: 1,
          page_size: 50,
          timezone: "UTC",
        }),
      }),
    "/api/v1/consultation/rankings/artists": (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: rankingItems,
          total: 15,
          page: 1,
          page_size: 50,
        }),
      }),
    "/api/v1/activities": (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(activityItems),
      }),
  });

  await page.goto("/history");
  const firstListen = page.locator(".listens-list > .listen-row").nth(0);
  const twelfthListen = page.locator(".listens-list > .listen-row").nth(11);
  await expect(twelfthListen).toBeAttached();
  expect(
    await firstListen.evaluate((el) => getComputedStyle(el).contentVisibility),
  ).toBe("visible");
  expect(
    await twelfthListen.evaluate(
      (el) => getComputedStyle(el).contentVisibility,
    ),
  ).toBe("auto");
  expect(
    await twelfthListen.evaluate(
      (el) => getComputedStyle(el).containIntrinsicBlockSize,
    ),
  ).toContain("auto");

  // Off-screen row link remains keyboard-focusable
  const fifteenthLink = page
    .locator(".listens-list > .listen-row")
    .nth(14)
    .locator("a")
    .first();
  await fifteenthLink.focus();
  await expect(fifteenthLink).toBeFocused();

  await page.goto("/rankings/artists");
  const firstRank = page.locator(".ranking-list > .ranking-row").nth(0);
  const twelfthRank = page.locator(".ranking-list > .ranking-row").nth(11);
  await expect(twelfthRank).toBeAttached();
  expect(
    await firstRank.evaluate((el) => getComputedStyle(el).contentVisibility),
  ).toBe("visible");
  expect(
    await twelfthRank.evaluate((el) => getComputedStyle(el).contentVisibility),
  ).toBe("auto");

  await page.goto("/activities");
  const firstAct = page.locator(".activities-list > .activity-row").nth(0);
  const twelfthAct = page.locator(".activities-list > .activity-row").nth(11);
  await expect(twelfthAct).toBeAttached();
  expect(
    await firstAct.evaluate((el) => getComputedStyle(el).contentVisibility),
  ).toBe("visible");
  expect(
    await twelfthAct.evaluate((el) => getComputedStyle(el).contentVisibility),
  ).toBe("auto");
});
