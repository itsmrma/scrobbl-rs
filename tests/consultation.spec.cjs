const { chooseOption, settleDisclosure } = require("./controls.cjs");
const { test: base, expect } = require("@playwright/test");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const net = require("node:net");

const test = base.extend({
  archive: async ({ browser }, use) => {
    const directory = await mkdtemp(join(tmpdir(), "scrobbl-consultation-"));
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const port = socket.address().port;
    await new Promise((resolve) => socket.close(resolve));
    const child = spawn(
      resolve(
        process.env.CARGO_TARGET_DIR || "target",
        "debug",
        "scrobbl-rs" + (process.platform === "win32" ? ".exe" : ""),
      ),
      [],
      {
        env: {
          ...process.env,
          SCROBBL_PORT: String(port),
          SCROBBL_BIND: "127.0.0.1",
          SCROBBL_DATA_DIR: directory,
          SCROBBL_EXTERNAL_ORIGIN: `http://127.0.0.1:${port}`,
          SPOTIFY_CLIENT_ID: "",
          SPOTIFY_CLIENT_SECRET: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let logs = "";
    child.stdout.on("data", (data) => (logs += data));
    child.stderr.on("data", (data) => (logs += data));
    const context = await browser.newContext({
      baseURL: `http://127.0.0.1:${port}`,
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await expect
        .poll(
          async () => {
            if (child.exitCode !== null) throw new Error(logs);
            try {
              return (await context.request.get("/healthz")).status();
            } catch {
              return 0;
            }
          },
          { timeout: 20000 },
        )
        .toBe(200);
      await page.goto("/");
      await page.getByLabel("Username", { exact: true }).fill("owner");
      await page
        .getByLabel("Password", { exact: true })
        .fill("consultation browser password 7!");
      await page
        .getByLabel("Confirm password")
        .fill("consultation browser password 7!");
      await page.getByRole("button", { name: "Create your archive" }).click();
      await expect(page.locator("#total-listens")).toHaveText("0");
      const rows = [];
      for (let i = 0; i < 115; i++) {
        for (let n = 0; n < (i < 9 ? 3 : i < 11 ? 2 : 1); n++)
          rows.push({
            ts: new Date(Date.UTC(2025, 5, 1, 12, i * 5 + n)).toISOString(),
            ms_played: 60000 + i,
            master_metadata_track_name: `Consultation track ${String(i).padStart(3, "0")}`,
            master_metadata_album_artist_name: "Consultation artist",
            master_metadata_album_album_name: `Consultation album ${String(i).padStart(3, "0")}`,
            spotify_track_uri: `spotify:track:${String(i).padStart(22, "0")}`,
          });
      }
      rows.push({
        ts: "2025-06-02T12:00:00Z",
        ms_played: 29000,
        master_metadata_track_name: "Below threshold only",
        master_metadata_album_artist_name: "Consultation artist",
        master_metadata_album_album_name: "Hidden album",
        spotify_track_uri: "spotify:track:9999999999999999999999",
      });
      const session = await (await page.request.get("/api/session")).json();
      const upload = await page.request.post("/api/import/spotify", {
        headers: {
          "x-csrf-token": session.csrf,
          origin: new URL(page.url()).origin,
        },
        multipart: {
          files: {
            name: "consultation.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(rows)),
          },
        },
      });
      expect(upload.ok(), await upload.text()).toBeTruthy();
      const { job_id } = await upload.json();
      await expect
        .poll(
          async () =>
            (
              await (
                await page.request.get(`/api/v1/activities/${job_id}`)
              ).json()
            ).activity.state,
        )
        .toBe("completed");
      await page.goto("/dashboard");
      await expect(page.locator("#total-listens")).toHaveText("135");
      await use({ page, context, port });
      expect(errors).toEqual([]);
    } finally {
      await context.close().catch(() => {});
      if (child.exitCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }
      await rm(directory, { recursive: true, force: true });
    }
  },
});

test.describe("consultation", () => {
  test("consultation navigation, tied pages, persistent views, chart drilldown and accessible time help", async ({
    archive: { page },
  }) => {
    const help = page.getByRole("button", {
      name: "How we calculate listening time",
      exact: true,
    });
    await help.hover();
    await expect(
      page.getByRole("region", { name: "How we calculate listening time" }),
    ).toContainText("four-minute track");
    await page
      .getByRole("heading", { name: "Your listening, at a glance." })
      .hover();
    await expect(help).toHaveAttribute("aria-expanded", "false");
    await help.focus();
    await expect(help).toHaveAttribute("aria-expanded", "true");
    await help.press("Escape");
    await expect(help).toHaveAttribute("aria-expanded", "false");
    await help.click();
    await expect(help).toHaveAttribute("aria-expanded", "true");
    await help.click();
    await expect(help).toHaveAttribute("aria-expanded", "false");
    await page
      .getByRole("link", { name: "View all tracks", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Rankings." }),
    ).toBeVisible();
    const ranking = page.locator("article").filter({
      has: page.getByRole("heading", { name: "Your tracks", exact: true }),
    });
    await chooseOption(ranking.getByLabel("Results per page"), "10");
    await expect(ranking.locator(".ranking-row")).toHaveCount(10);
    await expect(ranking.locator(".rank-number").last()).toHaveText("10");
    await ranking.getByRole("button", { name: "Next", exact: true }).click();
    await expect(ranking.locator(".rank-number").first()).toHaveText("10");
    const firstName = await ranking
      .locator(".rank-name a:visible")
      .first()
      .textContent();
    const returnUrl = page.url();
    await ranking.locator(".rank-name a:visible").first().click();
    await expect(
      page.getByRole("heading", { name: firstName + ".", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Listening history", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".chart-segment:visible")).toHaveCount(1);
    await page.goBack();
    await expect(page).toHaveURL(returnUrl);
    await expect(ranking.locator(".rank-name a:visible").first()).toHaveText(
      firstName,
    );
    await page.getByRole("button", { name: "Grid", exact: true }).click();
    await expect(ranking.locator(".music-card")).toHaveCount(10);
    await expect(
      ranking.getByRole("button", { name: "Grid", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Grid", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Results per page")).toHaveAttribute(
      "data-value",
      "10",
    );
    await chooseOption(page.getByLabel("Period", { exact: true }), "custom");
    await page.getByLabel("From", { exact: true }).fill("2025-06-02");
    await page.getByLabel("Through", { exact: true }).fill("2025-06-02");
    await expect(ranking).toContainText("No tracks with counted listens");
    await page.goto("/history?period=all");
    await page.locator(".history-filter-disclosure > summary").click();
    await settleDisclosure(page.locator(".history-filter-disclosure"));
    await expect(page.locator("#history-total")).toHaveText("135 records");
    await expect(page.getByLabel("Results per page")).toHaveAttribute(
      "data-value",
      "10",
    );
    await page.getByRole("switch", { name: /Include short listens/ }).check();
    await expect(page.locator("#history-total")).toHaveText("136 records");
    await page.getByRole("switch", { name: /Include short listens/ }).uncheck();
    await page.getByLabel("Find artist").fill("Consultation artist");
    await page
      .getByRole("button", {
        name: "Consultation artist · 116 tracks",
        exact: true,
      })
      .click();
    await chooseOption(
      page.getByRole("combobox", { name: "Source", exact: true }),
      "spotify_api",
    );
    await expect(page.locator("#history-total")).toHaveText("0 records");
    await chooseOption(
      page.getByRole("combobox", { name: "Source", exact: true }),
      "spotify_import",
    );
    // The source-name artist now combines all of its imported tracks.
    await expect(page.locator("#history-total")).toHaveText("135 records");
    await page.getByLabel("Find album").fill("Consultation album 010");
    await page
      .getByRole("button", {
        name: "Consultation album 010 · Consultation track 010",
        exact: true,
      })
      .click();
    await expect(page.locator("#history-total")).toHaveText("2 records");
    await page.locator("#history-list .listen-album a").first().click();
    await expect(
      page.getByRole("heading", { name: "Consultation album 010." }),
    ).toBeVisible();
    await expect(page.locator(".rank-name a:visible")).toHaveCount(1);
    await page.locator(".rank-name a:visible").click();
    await expect(
      page.getByRole("heading", { name: "Consultation track 010." }),
    ).toBeVisible();
    await page
      .getByRole("link", { name: "Consultation artist", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "Consultation artist." }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Albums in this period" }),
    ).toBeVisible();
    await expect(
      page
        .locator("article")
        .filter({
          has: page.getByRole("heading", { name: "Albums in this period" }),
        })
        .locator(".music-card"),
    ).toHaveCount(10);
    await chooseOption(page.getByLabel("Period", { exact: true }), "custom");
    await page.getByLabel("From", { exact: true }).fill("2025-06-01");
    await page.getByLabel("Through", { exact: true }).fill("2025-06-03");
    await expect(page.getByRole("combobox", { name: "Group by" })).toHaveCount(
      0,
    );
    await expect(page.locator(".chart-segment:visible")).toHaveCount(3);
    await page.locator(".chart-segment:visible").first().click();
    await expect(page.locator("#history-total")).toHaveText("135 records");
    await expect(
      page.getByText("Chart segment:", { exact: false }),
    ).toBeVisible();
    await expect(page.getByLabel("Find artist")).toHaveAttribute(
      "value",
      "Consultation artist",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/rankings/albums?period=all");
    await expect(
      page.getByRole("heading", { name: "Rankings." }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: "test-results/consultation-mobile.png",
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/dashboard");
    await expect(page.locator("#total-listens")).toHaveText("135");
    await page.screenshot({
      path: "test-results/consultation-desktop.png",
      fullPage: true,
    });
  });

  test("dashboard customization persists layout, playback, rankings and listening patterns", async ({
    archive: { page },
  }) => {
    // Customization Edit Mode verification
    const customizeBtn = page.getByRole("button", { name: "Customize" });
    await expect(customizeBtn).toBeVisible();
    await customizeBtn.click();

    // Verify Edit Mode toolbar is displayed
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize dashboard",
    });
    await expect(editToolbar).toBeVisible();
    await expect(
      editToolbar.getByRole("button", { name: "Add widget" }),
    ).toBeVisible();
    await expect(
      editToolbar.getByRole("button", { name: "Reset to default" }),
    ).toBeVisible();
    await expect(
      editToolbar.getByRole("button", { name: "Cancel" }),
    ).toBeVisible();
    await expect(
      editToolbar.getByRole("button", { name: "Save layout" }),
    ).toBeVisible();

    // The default layout leaves Now playing to the sidebar card but keeps it
    // available in the widget catalog.
    const initialNowPlaying = page.locator(
      ".dashboard-widget[data-widget-type='now_playing']",
    );
    await expect(initialNowPlaying).toHaveCount(0);
    const totalsWidget = page.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await expect(totalsWidget).toHaveClass(/span-6/);
    const initialTopArtists = page.locator(
      ".dashboard-widget[data-widget-type='top_artists']",
    );
    await expect(initialTopArtists).toHaveClass(/span-2/);
    const initialTopAlbums = page.locator(
      ".dashboard-widget[data-widget-type='top_albums']",
    );
    await expect(initialTopAlbums).toHaveClass(/span-2/);
    const initialTopTracks = page.locator(
      ".dashboard-widget[data-widget-type='top_tracks']",
    );
    await expect(initialTopTracks).toHaveClass(/span-2/);
    const initialActivityChart = page.locator(
      ".dashboard-widget[data-widget-type='activity_chart']",
    );
    await expect(initialActivityChart).toHaveClass(/span-6/);
    const initialPatterns = page.locator(
      ".dashboard-widget[data-widget-type='listening_patterns']",
    );
    await expect(initialPatterns).toHaveClass(/span-3/);
    const initialRecent = page.locator(
      ".dashboard-widget[data-widget-type='recent_listens']",
    );
    await expect(initialRecent).toHaveClass(/span-3/);

    // Verify widgets show dashed border and edit controls
    await expect(totalsWidget).toHaveClass(/editing/);
    const spanButton = totalsWidget.locator(".widget-span-button");
    await expect(spanButton).toBeVisible();

    // Cycle span (6 -> 2)
    await spanButton.click();
    await expect(totalsWidget).toHaveClass(/span-2/);

    // Test adding now_playing widget from catalog
    await editToolbar.getByRole("button", { name: "Add widget" }).click();
    const catalogDialog = page.locator(".widget-catalog-dialog");
    await expect(catalogDialog).toBeVisible();
    const nowPlayingCard = catalogDialog
      .locator(".catalog-item-card")
      .filter({ hasText: "Now playing" });
    await expect(nowPlayingCard).toBeVisible();
    await expect(
      nowPlayingCard.getByText("Live track and playback progress"),
    ).toBeVisible();
    await nowPlayingCard.getByRole("button", { name: "Add" }).click();
    await expect(catalogDialog).toBeHidden();

    const nowPlayingWidget = page.locator(
      ".dashboard-widget[data-widget-type='now_playing']",
    );
    await expect(nowPlayingWidget).toBeVisible();
    await expect(nowPlayingWidget).toHaveClass(/span-3/);
    await expect(nowPlayingWidget.getByText("Now playing")).toBeVisible();
    await expect(
      nowPlayingWidget.getByText("No recent playback"),
    ).toBeVisible();

    // Cycle span (3 -> 4)
    const npSpanBtn = nowPlayingWidget.locator(".widget-span-button");
    await npSpanBtn.click();
    await expect(nowPlayingWidget).toHaveClass(/span-4/);

    // Save changes
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    const alert = editToolbar.getByRole("alert");
    if (await alert.isVisible().catch(() => false))
      console.log("TOOLBAR ALERT WAS:", await alert.innerText());
    await expect(editToolbar).toBeHidden();

    // Verify persistence across page reload
    await page.reload();
    const totalsReloaded = page.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await expect(totalsReloaded).toHaveClass(/span-2/);
    const nowPlayingReloaded = page.locator(
      ".dashboard-widget[data-widget-type='now_playing']",
    );
    await expect(nowPlayingReloaded).toBeVisible();
    await expect(nowPlayingReloaded).toHaveClass(/span-4/);
    await expect(
      nowPlayingReloaded.getByText("No recent playback"),
    ).toBeVisible();

    // Test active playback state in NowPlayingWidget
    await page.route("**/api/spotify/status", async (route) => {
      await route.fulfill({
        json: {
          configured: true,
          connected: true,
          credentials_from_env: false,
          redirect_uri: "http://127.0.0.1/callback",
          sync_seconds: 120,
          now_playing_seconds: 30,
          connection: "connected",
          collection: "active",
          last_attempt_ms: Date.now(),
          last_sync_ms: Date.now(),
          last_added: 0,
          verified_at_ms: Date.now(),
          last_error: null,
          now_playing_error: null,
          now_playing_timing: null,
          coverage_warning: null,
          retry_at_ms: null,
          review_count: 0,
        },
      });
    });
    await page.route("**/api/spotify/now-playing", async (route) => {
      await route.fulfill({
        json: {
          track_id: null,
          title: "Live Active Song",
          artists: [{ id: "artist_1", name: "Live Artist" }],
          album: "Live Album Name",
          cover_url: null,
          spotify_url: "https://open.spotify.com/track/xyz",
          duration_ms: 180000,
          progress_ms: 45000,
          observed_at_ms: Date.now(),
          source_timestamp_ms: null,
          requested_at_ms: Date.now(),
          source_requested_at_ms: Date.now(),
          response_received_at_ms: Date.now(),
          served_at_ms: Date.now(),
        },
      });
    });
    await page.reload();
    const activeWidget = page.locator(
      ".dashboard-widget[data-widget-type='now_playing']",
    );
    await expect(activeWidget.getByText("Live Active Song")).toBeVisible();
    await expect(activeWidget.getByText("Live Artist")).toBeVisible();
    await expect(activeWidget.getByText("Live Album Name")).toBeVisible();
    await expect(activeWidget.locator("progress")).toBeVisible();
    await expect(
      activeWidget.locator(".sync-status-badge.status-active"),
    ).toBeVisible();
    await expect(activeWidget.locator(".now-external-link")).toBeVisible();
    await page.unroute("**/api/spotify/now-playing");
    await page.unroute("**/api/spotify/status");

    // Open catalog and add Top Artists widget
    await page.getByRole("button", { name: "Customize" }).click();
    await expect(editToolbar).toBeVisible();
    const existingTopArtists = page.locator(
      ".dashboard-widget[data-widget-type='top_artists']",
    );
    await existingTopArtists.locator(".widget-remove-button").click();
    await expect(existingTopArtists).toHaveCount(0);

    await editToolbar.getByRole("button", { name: "Add widget" }).click();
    await expect(catalogDialog).toBeVisible();
    const topArtistsCard = catalogDialog
      .locator(".catalog-item-card")
      .filter({ hasText: "Top artists" });
    await expect(topArtistsCard).toBeVisible();
    await topArtistsCard.getByRole("button", { name: "Add" }).click();
    await expect(catalogDialog).toBeHidden();

    const topArtistsWidget = page.locator(
      ".dashboard-widget[data-widget-type='top_artists']",
    );
    await expect(topArtistsWidget).toBeVisible();
    await expect(topArtistsWidget).toHaveClass(/span-2/);

    // Save changes with added widget and verify persistence
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();
    await page.reload();
    const topArtistsReloaded = page.locator(
      ".dashboard-widget[data-widget-type='top_artists']",
    );
    await expect(topArtistsReloaded).toBeVisible();
    await expect(topArtistsReloaded.locator("h2")).toHaveText("Top artists");

    // Test adding listening_patterns widget from catalog (#120)
    await page.getByRole("button", { name: "Customize" }).click();
    await expect(editToolbar).toBeVisible();
    const existingPatterns = page.locator(
      ".dashboard-widget[data-widget-type='listening_patterns']",
    );
    await existingPatterns.locator(".widget-remove-button").click();
    await expect(existingPatterns).toHaveCount(0);

    await editToolbar.getByRole("button", { name: "Add widget" }).click();
    await expect(catalogDialog).toBeVisible();
    const patternCard = catalogDialog
      .locator(".catalog-item-card")
      .filter({ hasText: "Listening patterns" });
    await expect(patternCard).toBeVisible();
    await patternCard.getByRole("button", { name: "Add" }).click();

    const patternsWidget = page.locator(
      ".dashboard-widget[data-widget-type='listening_patterns']",
    );
    await expect(patternsWidget).toBeVisible();
    await expect(patternsWidget).toHaveClass(/span-3/);

    // Save and verify rendered listening_patterns widget
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();
    await expect(
      patternsWidget.getByRole("heading", { name: "Listening patterns" }),
    ).toBeVisible();
    await expect(patternsWidget.locator(".pattern-bars")).toBeVisible();
    await expect(
      patternsWidget.locator(".pattern-hours .pattern-row"),
    ).toHaveCount(24);

    // Switch view to weekdays
    await chooseOption(patternsWidget.getByRole("combobox"), "weekdays");
    await expect(
      patternsWidget.locator(".pattern-weekdays .pattern-row"),
    ).toHaveCount(7);

    // Switch view back to hours
    await chooseOption(patternsWidget.getByRole("combobox"), "hours");
    await expect(
      patternsWidget.locator(".pattern-hours .pattern-row"),
    ).toHaveCount(24);

    // Cycle span (3 -> 4 -> 6) and verify persistence
    await page.getByRole("button", { name: "Customize" }).click();
    await expect(editToolbar).toBeVisible();
    const patternSpanBtn = patternsWidget.locator(".widget-span-button");
    await patternSpanBtn.click(); // 3 -> 4
    await expect(patternsWidget).toHaveClass(/span-4/);
    await patternSpanBtn.click(); // 4 -> 6
    await expect(patternsWidget).toHaveClass(/span-6/);
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    await page.reload();
    await expect(
      page.locator(".dashboard-widget[data-widget-type='listening_patterns']"),
    ).toHaveClass(/span-6/);
  });

  test("discovery widget and local period overrides persist independently of the global period", async ({
    archive: { page },
  }) => {
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize dashboard",
    });
    // Add DiscoveryRatioWidget from catalog (#122)
    await page.getByRole("button", { name: "Customize" }).click();
    await expect(editToolbar).toBeVisible();
    await editToolbar.getByRole("button", { name: "Add widget" }).click();
    const catalogDialog122 = page.locator(".widget-catalog-dialog");
    await expect(catalogDialog122).toBeVisible();
    const addDiscoveryBtn = catalogDialog122
      .locator(".catalog-item-card")
      .filter({ hasText: "Discovery ratio" })
      .getByRole("button", { name: "Add" });
    await expect(addDiscoveryBtn).toBeVisible();
    await addDiscoveryBtn.click();
    await expect(catalogDialog122).toBeHidden();

    // Verify discovery_ratio widget appears in dashboard with default span 3
    const discoveryWidget = page.locator(
      ".dashboard-widget[data-widget-type='discovery_ratio']",
    );
    await expect(discoveryWidget).toBeVisible();
    await expect(discoveryWidget).toHaveClass(/span-3/);

    // Save and verify rendering after save
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();
    await expect(
      discoveryWidget.getByRole("heading", {
        name: "New vs repeat listens",
      }),
    ).toBeVisible();
    await expect(discoveryWidget.getByRole("progressbar")).toBeVisible();

    // Verify persistence across reload
    await page.reload();
    const discoveryReloaded = page.locator(
      ".dashboard-widget[data-widget-type='discovery_ratio']",
    );
    await expect(discoveryReloaded).toBeVisible();
    await expect(discoveryReloaded).toHaveClass(/span-3/);

    // Ticket #121: Override Locale del Periodo per Singolo Widget
    // 1. Enter edit mode and set periodOverride="30d" on discovery_ratio widget
    await page.getByRole("button", { name: "Customize" }).click();
    await expect(editToolbar).toBeVisible();

    const discoveryWidget121 = page.locator(
      ".dashboard-widget[data-widget-type='discovery_ratio']",
    );
    const discoveryPeriodSelect = discoveryWidget121.getByRole("combobox", {
      name: "Widget period",
    });
    await expect(discoveryPeriodSelect).toBeVisible();
    await chooseOption(discoveryPeriodSelect, "30d");

    // Save changes
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    // 2. Verify .pill badge appears indicating the locked period
    const discoveryBadge = discoveryWidget121.locator(
      ".pill.widget-period-badge",
    );
    await expect(discoveryBadge).toBeVisible();
    await expect(discoveryBadge).toHaveText("Last 30 days");
    await expect(discoveryBadge).toHaveAttribute("data-period", "30d");

    // For 30d (empty in test data), discovery_ratio shows empty state
    await expect(
      discoveryWidget121.getByText("No listening data in this period."),
    ).toBeVisible();

    // 3. Changing the global dashboard period filter does NOT alter the locked widget
    const globalPeriod = page.getByRole("combobox", { name: "Period" });
    await chooseOption(globalPeriod, "week");

    // Verify locked widget maintains its empty state and badge
    await expect(discoveryBadge).toBeVisible();
    await expect(
      discoveryWidget121.getByText("No listening data in this period."),
    ).toBeVisible();

    // Change global filter back to "all"
    await chooseOption(globalPeriod, "all");
    await expect(discoveryBadge).toBeVisible();
    await expect(
      discoveryWidget121.getByText("No listening data in this period."),
    ).toBeVisible();

    // 4. Persistence across page reload
    await page.reload();
    const discoveryAfterReload = page.locator(
      ".dashboard-widget[data-widget-type='discovery_ratio']",
    );
    const badgeAfterReload = discoveryAfterReload.locator(
      ".pill.widget-period-badge",
    );
    await expect(badgeAfterReload).toBeVisible();
    await expect(badgeAfterReload).toHaveText("Last 30 days");
    await expect(
      discoveryAfterReload.getByText("No listening data in this period."),
    ).toBeVisible();

    // 5. Test periodOverride on a dashboard-slice widget (e.g. totals)
    await page.getByRole("button", { name: "Customize" }).click();
    await expect(editToolbar).toBeVisible();
    const totalsWidget121 = page.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    const totalsPeriodSelect = totalsWidget121.getByRole("combobox", {
      name: "Widget period",
    });
    await expect(totalsPeriodSelect).toBeVisible();
    await chooseOption(totalsPeriodSelect, "30d");
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    const totalsBadge = totalsWidget121.locator(".pill.widget-period-badge");
    await expect(totalsBadge).toBeVisible();
    await expect(totalsBadge).toHaveText("Last 30 days");
    // Under 30d, total listens is 0
    await expect(totalsWidget121.locator("#total-listens")).toHaveText("0");

    // Reload and verify persistence of totals override
    await page.reload();
    const totalsPeriodReloaded = page.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await expect(
      totalsPeriodReloaded.locator(".pill.widget-period-badge"),
    ).toHaveText("Last 30 days");
    await expect(totalsPeriodReloaded.locator("#total-listens")).toHaveText(
      "0",
    );

    // Reset to default
    await page.getByRole("button", { name: "Customize" }).click();
    await expect(editToolbar).toBeVisible();
    await editToolbar.getByRole("button", { name: "Reset to default" }).click();
    const totalsAfterReset = page.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await expect(totalsAfterReset).toHaveClass(/span-6/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='now_playing']"),
    ).toHaveCount(0);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='top_artists']"),
    ).toHaveClass(/span-2/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='top_albums']"),
    ).toHaveClass(/span-2/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='top_tracks']"),
    ).toHaveClass(/span-2/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='activity_chart']"),
    ).toHaveClass(/span-6/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='listening_patterns']"),
    ).toHaveClass(/span-3/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='recent_listens']"),
    ).toHaveClass(/span-3/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='discovery_ratio']"),
    ).toHaveCount(0);
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    await page.reload();
    await expect(
      page.locator(".dashboard-widget[data-widget-type='totals']"),
    ).toHaveClass(/span-6/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='now_playing']"),
    ).toHaveCount(0);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='top_artists']"),
    ).toHaveClass(/span-2/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='top_albums']"),
    ).toHaveClass(/span-2/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='top_tracks']"),
    ).toHaveClass(/span-2/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='activity_chart']"),
    ).toHaveClass(/span-6/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='listening_patterns']"),
    ).toHaveClass(/span-3/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='recent_listens']"),
    ).toHaveClass(/span-3/);
    await expect(
      page.locator(".dashboard-widget[data-widget-type='discovery_ratio']"),
    ).toHaveCount(0);
  });

  test("dashboard polish contains long names, aligns controls and preserves loading geometry", async ({
    archive: { page },
  }, testInfo) => {
    test.setTimeout(120000);
    await page.route("**/api/dashboard?*", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      for (const items of Object.values(data.rankings || {})) {
        for (const item of items) {
          item.name = "長いアーティスト名とアルバムのタイトル".repeat(12);
          item.subtitle = "A very long album and artist name ".repeat(15);
        }
      }
      for (const item of data.recent || []) {
        item.title = "長い曲名と長いアルバムタイトル".repeat(12);
        item.album = "Long album ".repeat(30);
        item.artists = item.artists.map((artist) => ({
          ...artist,
          name: "長いアーティスト名".repeat(20),
        }));
      }
      await route.fulfill({ response, json: data });
    });
    await page.reload();
    await expect(page.locator("#total-listens")).toHaveText("135");
    await expect(
      page.locator(".widget-patterns-content .pattern-row").first(),
    ).toBeVisible();
    const customize = page.getByRole("button", {
      name: "Customize",
      exact: true,
    });
    for (const width of [320, 390, 601, 768, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate((theme) => {
          document.documentElement.classList.toggle(
            "theme-light",
            theme === "light",
          );
          document.documentElement.style.setProperty("--accent", "#c5a3ee");
        }, theme);
        await customize.click();
        const failures = await page
          .locator(".dashboard-grid")
          .evaluate((grid) => {
            const failures = [];
            if (document.documentElement.scrollWidth > innerWidth)
              failures.push("page overflows");
            const cells = [
              ...grid.querySelectorAll(":scope > .dashboard-widget"),
            ];
            for (const cell of cells) {
              const rect = cell.getBoundingClientRect();
              const mainPanel = cell.querySelector(".overview-ranking-panel");
              if (
                mainPanel &&
                Math.abs(mainPanel.getBoundingClientRect().width - rect.width) >
                  1
              )
                failures.push("ranking does not fill slot");
              for (const panel of cell.querySelectorAll(
                ".panel, .widget-edit-controls",
              )) {
                const box = panel.getBoundingClientRect();
                if (box.bottom > rect.bottom + 1 || box.right > rect.right + 1)
                  failures.push(cell.dataset.widgetType + " escapes slot");
              }
              for (const button of cell.querySelectorAll(
                ".widget-control, .select-trigger",
              )) {
                // Span selectors are intentionally hidden on narrow viewports.
                if (getComputedStyle(button).display === "none") continue;
                const box = button.getBoundingClientRect();
                if (box.width < 44 || box.height < 44)
                  failures.push("small target");
              }
            }
            for (let i = 0; i < cells.length; i++)
              for (let j = i + 1; j < cells.length; j++) {
                const a = cells[i].getBoundingClientRect(),
                  b = cells[j].getBoundingClientRect();
                if (
                  a.left < b.right - 1 &&
                  a.right > b.left + 1 &&
                  a.top < b.bottom - 1 &&
                  a.bottom > b.top + 1
                )
                  failures.push("overlap");
              }
            return failures;
          });
        expect(failures).toEqual([]);
        for (const selector of [
          ".rank-value",
          ".rank-number",
          ".pattern-readout",
          ".chart-bar-value",
        ]) {
          await expect(
            page.locator(".dashboard-widget " + selector).first(),
          ).toHaveCSS("font-variant-numeric", "tabular-nums");
        }
        await expect(
          page.locator(".widget-top-tracks .rank-name a").first(),
        ).toHaveCSS("text-overflow", "ellipsis");
        await page.screenshot({
          path: testInfo.outputPath(
            "dashboard-" + width + "-" + theme + ".png",
          ),
          fullPage: true,
        });
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(customize).toBeFocused();
      }
    }
    // Hold only the period read: the old, pending and empty states occupy the same slots.
    await page.setViewportSize({ width: 1440, height: 1000 });
    const heights = () =>
      page
        .locator(".dashboard-widget")
        .evaluateAll((cells) =>
          cells.map((cell) => Math.round(cell.getBoundingClientRect().height)),
        );
    const before = await heights();
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    await page.route("**/api/dashboard?*", async (route) => {
      await gate;
      await route.continue();
    });
    try {
      await chooseOption(
        page.getByRole("combobox", { name: "Period", exact: true }),
        "30d",
      );
      await expect(page.locator(".dashboard-grid")).toHaveAttribute(
        "aria-busy",
        "true",
      );
      expect(await heights()).toEqual(before);
      release();
      await expect(page.locator("#total-listens")).toHaveText("0");
      expect(await heights()).toEqual(before);
    } finally {
      release();
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await customize.click();
    await expect(page.locator(".dashboard-edit-toolbar")).toHaveCSS(
      "animation-name",
      "none",
    );
    await expect(page.locator(".dashboard-widget").first()).toHaveCSS(
      "transition-duration",
      "0s",
    );
    // The optional catalog widgets use the same anatomy at every supported span.
    for (const title of [
      "Now playing",
      "Combined rankings",
      "Discovery ratio",
    ]) {
      await page
        .getByRole("button", { name: "Add widget", exact: true })
        .click();
      await page
        .locator(".catalog-item-card")
        .filter({
          has: page.getByRole("heading", { name: title, exact: true }),
        })
        .getByRole("button", { name: `Add ${title}`, exact: true })
        .click();
    }
    for (const type of [
      "now_playing",
      "totals",
      "unified_rankings",
      "top_artists",
      "top_albums",
      "top_tracks",
      "activity_chart",
      "recent_listens",
      "listening_patterns",
      "discovery_ratio",
    ]) {
      const widget = page.locator(
        '.dashboard-widget[data-widget-type="' + type + '"]',
      );
      for (let i = 0; i < 4; i++) {
        await widget.locator(".widget-span-button").click();
        expect(
          await widget.evaluate((cell) => {
            const bounds = cell.getBoundingClientRect();
            return [
              ...cell.querySelectorAll(".panel, .widget-edit-controls"),
            ].every((panel) => {
              const rect = panel.getBoundingClientRect();
              return (
                rect.right <= bounds.right + 1 &&
                rect.bottom <= bounds.bottom + 1
              );
            });
          }),
          type,
        ).toBeTruthy();
      }
    }
    await page.getByRole("button", { name: "Add widget", exact: true }).click();
    await page.screenshot({
      path: testInfo.outputPath("widget-catalog.png"),
      fullPage: true,
    });
    await page.keyboard.press("Escape");
    await expect(page.locator(".widget-catalog-dialog")).toBeHidden();
  });

  test("listening time help remains accessible on touch screens and reports missing durations", async ({
    archive: { page, context, port },
    browser,
    browserName,
  }) => {
    if (browserName !== "firefox") {
      const touch = await browser.newContext({
        baseURL: `http://127.0.0.1:${port}`,
        storageState: await context.storageState(),
        hasTouch: true,
        viewport: { width: 390, height: 844 },
      });
      try {
        const touchPage = await touch.newPage();
        async function expectHelpAccessible(info) {
          await expect
            .poll(() =>
              info.evaluate((button) => {
                const panel = document.getElementById(
                  button.getAttribute("aria-controls"),
                );
                if (!panel) return false;
                const b = button.getBoundingClientRect();
                const p = panel.getBoundingClientRect();
                return (
                  (p.bottom <= b.top || p.top >= b.bottom) &&
                  p.top >= 0 &&
                  p.bottom <= innerHeight &&
                  p.left >= 0 &&
                  p.right <= innerWidth &&
                  document.elementFromPoint(
                    b.x + b.width / 2,
                    b.y + b.height / 2,
                  ) === button
                );
              }),
            )
            .toBe(true);
        }
        for (const height of [600, 844]) {
          await touchPage.setViewportSize({ width: 390, height });
          await touchPage.goto("/dashboard");
          const info = touchPage.getByRole("button", {
            name: "How we calculate listening time",
            exact: true,
          });
          // Touch devices can synthesize mouseover before delivering a click.
          await info.dispatchEvent("mouseover", { bubbles: true });
          await expect(info).toHaveAttribute("aria-expanded", "false");
          await info.tap();
          await expect(info).toHaveAttribute("aria-expanded", "true");
          // A fixed bottom panel covered the trigger on short WebKit viewports.
          await expectHelpAccessible(info);
          await info.tap();
          await expect(info).toHaveAttribute("aria-expanded", "false");
          await info.tap();
          await touchPage.setViewportSize({
            width: 390,
            height: height === 600 ? 844 : 600,
          });
          await info.scrollIntoViewIfNeeded();
          await expectHelpAccessible(info);
          await touchPage.evaluate(() => window.scrollBy(0, 80));
          await expectHelpAccessible(info);
          await info.tap();
          await expect(info).toHaveAttribute("aria-expanded", "false");
        }
      } finally {
        await touch.close();
      }
    }
    await page.route("**/api/dashboard?*", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      data.totals = {
        records: 1,
        listens: 1,
        tracks: 1,
        actual_ms: 0,
        estimated_ms: 0,
        unknown_durations: 1,
      };
      await route.fulfill({ json: data });
    });
    await page.reload();
    await expect(page.locator("#total-time")).toHaveText("Time unavailable");
    await expect(
      page.getByText("Missing durations limit the completeness", {
        exact: false,
      }),
    ).toHaveCount(0);
  });

  test("artist template customization persists layout, updates across artists, and isolates home", async ({
    archive: { page },
  }) => {
    // 1. Navigate to rankings and click an artist to open Artist consultation page
    await page.goto("/rankings/artists?period=all");
    const firstArtist = page.locator(".rank-name a").first();
    await expect(firstArtist).toBeVisible();
    const artistName = await firstArtist.innerText();
    await firstArtist.click();
    await expect(
      page.getByRole("heading", { name: artistName, exact: false }),
    ).toBeVisible();

    // 2. Verify external entity header components
    await expect(page.locator(".music-heading")).toBeVisible();
    await expect(page.locator(".music-personal")).toBeVisible();
    await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
    await expect(page.getByLabel("Period", { exact: true })).toBeVisible();

    // The header reports the position the artist has in the same ranking, and
    // the artist page keeps its three statistics.
    await expect(page.locator(".music-title-main .music-rank")).toContainText(
      "#1",
    );
    await expect(
      page.locator(
        ".dashboard-widget[data-widget-type='totals'] .stats-grid .stat",
      ),
    ).toHaveCount(3);

    // 3. Verify default 6-widget artist template layout in .dashboard-grid
    const artistGrid = page.locator(".dashboard-grid");
    await expect(artistGrid).toBeVisible();

    const totalsWidget = artistGrid.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await expect(totalsWidget).toBeVisible();
    await expect(totalsWidget).toHaveClass(/span-6/);

    const activityWidget = artistGrid.locator(
      ".dashboard-widget[data-widget-type='activity_chart']",
    );
    await expect(activityWidget).toBeVisible();
    await expect(activityWidget).toHaveClass(/span-6/);

    const patternsWidget = artistGrid.locator(
      ".dashboard-widget[data-widget-type='listening_patterns']",
    );
    await expect(patternsWidget).toBeVisible();
    await expect(patternsWidget).toHaveClass(/span-6/);

    const topAlbumsWidget = artistGrid.locator(
      ".dashboard-widget[data-widget-type='top_albums']",
    );
    await expect(topAlbumsWidget).toBeVisible();
    await expect(topAlbumsWidget).toHaveClass(/span-3/);

    const topTracksWidget = artistGrid.locator(
      ".dashboard-widget[data-widget-type='top_tracks']",
    );
    await expect(topTracksWidget).toBeVisible();
    await expect(topTracksWidget).toHaveClass(/span-3/);

    const historyWidget = artistGrid.locator(
      ".dashboard-widget[data-widget-type='history']",
    );
    await expect(historyWidget).toBeVisible();
    await expect(historyWidget).toHaveClass(/span-6/);

    // 4. Click "Customize artist template" action to enter Edit mode
    const customizeBtn = page.getByRole("button", {
      name: "Customize artist template",
    });
    await expect(customizeBtn).toBeVisible();
    await customizeBtn.click();

    // 5. Verify toolbar
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize artist template",
    });
    await expect(editToolbar).toBeVisible();
    await expect(
      editToolbar.getByText(/changes apply to every artist page/i),
    ).toBeVisible();

    // 6. Verify Catalog Modal does NOT show home-only widgets
    await editToolbar.getByRole("button", { name: "Add widget" }).click();
    const catalogDialog = page.locator(".widget-catalog-dialog");
    await expect(catalogDialog).toBeVisible();
    // home-only widgets must NOT be present
    await expect(catalogDialog.getByText("Now playing")).toHaveCount(0);
    await expect(catalogDialog.getByText("Top artists")).toHaveCount(0);
    await expect(catalogDialog.getByText("Combined rankings")).toHaveCount(0);
    await catalogDialog.getByRole("button", { name: "Close catalog" }).click();
    await expect(catalogDialog).toBeHidden();

    // 7. Cycle span on top_albums (3 -> 4)
    const albumSpanBtn = topAlbumsWidget.locator(".widget-span-button");
    await albumSpanBtn.click();
    await expect(topAlbumsWidget).toHaveClass(/span-4/);

    // Remove top_tracks
    await topTracksWidget.locator(".widget-remove-button").click();
    await expect(
      artistGrid.locator(".dashboard-widget[data-widget-type='top_tracks']"),
    ).toHaveCount(0);

    // 8. Save changes
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    // 9. Reload page and assert persistence
    await page.reload();
    await expect(
      artistGrid.locator(".dashboard-widget[data-widget-type='top_albums']"),
    ).toHaveClass(/span-4/);
    await expect(
      artistGrid.locator(".dashboard-widget[data-widget-type='top_tracks']"),
    ).toHaveCount(0);

    // 10. Navigate to a second artist and verify identical template layout
    await page.goto("/rankings/artists?period=all");
    const artists = page.locator(".rank-name a");
    if ((await artists.count()) > 1) {
      const secondArtist = artists.nth(1);
      const secondArtistName = await secondArtist.innerText();
      await secondArtist.click();
      await expect(
        page.getByRole("heading", { name: secondArtistName, exact: false }),
      ).toBeVisible();
      const secondGrid = page.locator(".dashboard-grid");
      await expect(
        secondGrid.locator(".dashboard-widget[data-widget-type='top_albums']"),
      ).toHaveClass(/span-4/);
      await expect(
        secondGrid.locator(".dashboard-widget[data-widget-type='top_tracks']"),
      ).toHaveCount(0);
    }

    // 11. Verify Home dashboard layout is independent / untouched
    await page.goto("/dashboard");
    const homeGrid = page.locator(".dashboard-grid");
    await expect(
      homeGrid.locator(".dashboard-widget[data-widget-type='top_tracks']"),
    ).toBeVisible();
    await expect(
      homeGrid.locator(".dashboard-widget[data-widget-type='top_artists']"),
    ).toBeVisible();

    // 12. Verify Settings entry point for template customization
    await page.goto("/settings/appearance");
    await expect(
      page.getByRole("heading", { name: "Music page templates" }),
    ).toBeVisible();
    const settingsCustomizeBtn = page.getByRole("button", {
      name: "Customize artist template",
    });
    await expect(settingsCustomizeBtn).toBeVisible();
    await settingsCustomizeBtn.click();
    // Navigates to artist page with editor toolbar open
    await expect(
      page.getByRole("toolbar", { name: "Customize artist template" }),
    ).toBeVisible();
  });

  test("artist template can resize the entity header and persist it", async ({
    archive: { page },
  }) => {
    await page.goto("/rankings/artists?period=all");
    await page.locator(".rank-name a").first().click();

    await page
      .getByRole("button", { name: "Customize artist template" })
      .click();
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize artist template",
    });
    await expect(editToolbar).toBeVisible();

    const heading = page.locator(".music-heading");
    const cover = page.locator(".music-heading > .cover");
    await expect(heading).toHaveAttribute("data-header-size", "medium");
    const initialBox = await cover.boundingBox();
    expect(initialBox).not.toBeNull();

    const sizeGroup = editToolbar.getByRole("group", { name: "Header size" });
    await sizeGroup.getByRole("button", { name: "Extra large" }).click();
    await expect(heading).toHaveAttribute("data-header-size", "xlarge");
    await expect
      .poll(async () => (await cover.boundingBox())?.width ?? 0)
      .toBeGreaterThan(initialBox.width);

    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    await page.reload();
    await expect(heading).toHaveAttribute("data-header-size", "xlarge");

    await page
      .getByRole("button", { name: "Customize artist template" })
      .click();
    await expect(editToolbar).toBeVisible();
    await editToolbar
      .getByRole("group", { name: "Header size" })
      .getByRole("button", { name: "Medium" })
      .click();
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();
    await expect(heading).toHaveAttribute("data-header-size", "medium");
  });

  test("artist template small header stays compact on the actions row", async ({
    archive: { page },
  }) => {
    await page.goto("/rankings/artists?period=all");
    await page.locator(".rank-name a").first().click();

    await page
      .getByRole("button", { name: "Customize artist template" })
      .click();
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize artist template",
    });
    await expect(editToolbar).toBeVisible();

    // The header size control shares the actions row of the edit toolbar.
    const actionsRow = page.locator(".dashboard-edit-actions");
    const sizeGroup = editToolbar.getByRole("group", { name: "Header size" });
    const [rowBox, groupBox] = await Promise.all([
      actionsRow.boundingBox(),
      sizeGroup.boundingBox(),
    ]);
    expect(rowBox).not.toBeNull();
    expect(groupBox).not.toBeNull();
    expect(groupBox.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(groupBox.x + groupBox.width).toBeLessThanOrEqual(
      rowBox.x + rowBox.width + 1,
    );
    expect(
      Math.abs(
        groupBox.y + groupBox.height / 2 - (rowBox.y + rowBox.height / 2),
      ),
    ).toBeLessThan(16);

    const heading = page.locator(".music-heading");
    const cover = page.locator(".music-heading > .cover");
    const content = page.locator(".music-header-content");
    const mediumCover = await cover.boundingBox();
    const mediumContent = await content.boundingBox();
    expect(mediumCover).not.toBeNull();
    expect(mediumContent).not.toBeNull();

    await sizeGroup.getByRole("button", { name: "Small" }).click();
    await expect(heading).toHaveAttribute("data-header-size", "small");
    // The compacted introduction shrinks, the cover stays flush with its
    // bottom edge, so the toolbar moves up and no gap is left under the photo.
    await expect
      .poll(async () => {
        const [coverBox, contentBox] = await Promise.all([
          cover.boundingBox(),
          content.boundingBox(),
        ]);
        return (
          coverBox.width < mediumCover.width &&
          contentBox.height < mediumContent.height &&
          Math.abs(contentBox.height - coverBox.height) < 8
        );
      })
      .toBeTruthy();
  });

  test("artist template handles dirty cancel confirmation, 409 conflict preserving draft, and empty preview", async ({
    archive: { page },
  }) => {
    // 1. Open artist page
    await page.goto("/rankings/artists?period=all");
    const firstArtist = page.locator(".rank-name a").first();
    await firstArtist.click();

    // 2. Click "Customize artist template"
    await page
      .getByRole("button", { name: "Customize artist template" })
      .click();
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize artist template",
    });
    await expect(editToolbar).toBeVisible();

    // Make a change to create dirty draft
    const artistGrid = page.locator(".dashboard-grid");
    const topAlbums = artistGrid.locator(
      ".dashboard-widget[data-widget-type='top_albums']",
    );
    await topAlbums.locator(".widget-span-button").click();

    // 3. Test Dirty confirmation on Cancel
    // When dialog is dismissed, stay in edit mode
    let dialogMessage = "";
    page.once("dialog", async (dialog) => {
      dialogMessage = dialog.message();
      await dialog.dismiss();
    });
    await editToolbar.getByRole("button", { name: "Cancel" }).click();
    expect(dialogMessage).toContain("unsaved changes");
    await expect(editToolbar).toBeVisible();

    // When dialog is accepted, exit edit mode and restore
    page.once("dialog", async (dialog) => {
      await dialog.accept();
    });
    await editToolbar.getByRole("button", { name: "Cancel" }).click();
    await expect(editToolbar).toBeHidden();

    // 4. Test 409 Concurrency Conflict preserving draft
    await page
      .getByRole("button", { name: "Customize artist template" })
      .click();
    await expect(editToolbar).toBeVisible();
    // Remove history widget
    await artistGrid
      .locator(".dashboard-widget[data-widget-type='history']")
      .locator(".widget-remove-button")
      .click();
    await expect(
      artistGrid.locator(".dashboard-widget[data-widget-type='history']"),
    ).toHaveCount(0);

    // Mock 409 Conflict from backend
    await page.route(
      "**/api/v1/dashboard/layout?template=artist",
      async (route) => {
        if (route.request().method() === "POST") {
          await route.fulfill({
            status: 409,
            json: {
              error:
                "Dashboard layout changed in another session. Reload before saving.",
            },
          });
        } else {
          await route.continue();
        }
      },
    );

    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    // Conflict message shown
    await expect(
      editToolbar.getByText("Dashboard layout changed in another session"),
    ).toBeVisible();
    // Draft preserved: editor is still open and history is still removed
    await expect(editToolbar).toBeVisible();
    await expect(
      artistGrid.locator(".dashboard-widget[data-widget-type='history']"),
    ).toHaveCount(0);

    await page.unroute("**/api/v1/dashboard/layout?template=artist");

    // 5. Test empty library preview from Settings
    await page.route(
      "**/api/v1/consultation/rankings/artists*",
      async (route) => {
        await route.fulfill({
          status: 200,
          json: { items: [], total: 0, page: 1, page_size: 20 },
        });
      },
    );

    await page.goto("/settings/appearance");
    await expect(
      page.getByText(
        "No artists in the archive. An empty preview will be used.",
      ),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Customize artist template" })
      .click();

    // Navigates to /music/artists/preview?edit=template with editor open
    await expect(
      page.getByRole("toolbar", { name: "Customize artist template" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Preview artist" }),
    ).toBeVisible();
    await expect(page.locator(".dashboard-grid")).toBeVisible();
  });

  test("album template customization persists layout, updates across albums, renders Album tracks with proportional bars, and isolates home and artist", async ({
    archive: { page },
  }) => {
    // 1. Navigate to rankings and click an album to open Album consultation page
    await page.goto("/rankings/albums?period=all");
    const firstAlbum = page.locator(".rank-name a").first();
    await expect(firstAlbum).toBeVisible();
    const albumName = await firstAlbum.innerText();
    await firstAlbum.click();
    await expect(
      page.getByRole("heading", { name: albumName, exact: false }),
    ).toBeVisible();

    // 2. Verify external entity header components
    await expect(page.locator(".music-heading")).toBeVisible();
    await expect(page.locator(".music-personal")).toBeVisible();
    await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
    await expect(page.getByLabel("Period", { exact: true })).toBeVisible();
    await expect(page.getByText("Album by")).toBeVisible();

    // 3. Verify default 5-widget album template layout in .dashboard-grid
    const albumGrid = page.locator(".dashboard-grid");
    await expect(albumGrid).toBeVisible();

    const totalsWidget = albumGrid.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await expect(totalsWidget).toBeVisible();
    await expect(totalsWidget).toHaveClass(/span-6/);

    const activityWidget = albumGrid.locator(
      ".dashboard-widget[data-widget-type='activity_chart']",
    );
    await expect(activityWidget).toBeVisible();
    await expect(activityWidget).toHaveClass(/span-6/);

    const patternsWidget = albumGrid.locator(
      ".dashboard-widget[data-widget-type='listening_patterns']",
    );
    await expect(patternsWidget).toBeVisible();
    await expect(patternsWidget).toHaveClass(/span-6/);

    const albumTracksWidget = albumGrid.locator(
      ".dashboard-widget[data-widget-type='top_tracks']",
    );
    await expect(albumTracksWidget).toBeVisible();
    await expect(albumTracksWidget).toHaveClass(/span-6/);

    const historyWidget = albumGrid.locator(
      ".dashboard-widget[data-widget-type='history']",
    );
    await expect(historyWidget).toBeVisible();
    await expect(historyWidget).toHaveClass(/span-6/);

    // 4. Verify widget "Album tracks" with proportional bars
    await expect(
      albumTracksWidget.getByRole("heading", { name: "Album tracks" }),
    ).toBeVisible();
    const bars = albumTracksWidget.locator(".ranking-meter");
    if ((await albumTracksWidget.locator(".ranking-row").count()) > 0) {
      await expect(bars.first()).toBeVisible();
    }

    // 5. Click "Customize album template" action to enter Edit mode
    const customizeBtn = page.getByRole("button", {
      name: "Customize album template",
    });
    await expect(customizeBtn).toBeVisible();
    await customizeBtn.click();

    // 6. Verify toolbar
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize album template",
    });
    await expect(editToolbar).toBeVisible();
    await expect(
      editToolbar.getByText(/changes apply to every album page/i),
    ).toBeVisible();

    // 7. Verify Catalog Modal does NOT show forbidden widgets (top_albums, top_artists, now_playing, unified_rankings)
    await editToolbar.getByRole("button", { name: "Add widget" }).click();
    const catalogDialog = page.locator(".widget-catalog-dialog");
    await expect(catalogDialog).toBeVisible();
    await expect(catalogDialog.getByText("Now playing")).toHaveCount(0);
    await expect(catalogDialog.getByText("Top artists")).toHaveCount(0);
    await expect(catalogDialog.getByText("Top albums")).toHaveCount(0);
    await expect(catalogDialog.getByText("Combined rankings")).toHaveCount(0);
    await catalogDialog.getByRole("button", { name: "Close catalog" }).click();
    await expect(catalogDialog).toBeHidden();

    // 8. Cycle span on albumTracksWidget (6 -> 2)
    const trackSpanBtn = albumTracksWidget.locator(".widget-span-button");
    await trackSpanBtn.click();
    await expect(albumTracksWidget).toHaveClass(/span-2/);

    // 9. Save changes
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    // 10. Reload page and assert persistence
    await page.reload();
    await expect(
      albumGrid.locator(".dashboard-widget[data-widget-type='top_tracks']"),
    ).toHaveClass(/span-2/);

    // 11. Navigate to a second album and verify identical template layout
    await page.goto("/rankings/albums?period=all");
    const albums = page.locator(".rank-name a");
    if ((await albums.count()) > 1) {
      const secondAlbum = albums.nth(1);
      const secondAlbumName = await secondAlbum.innerText();
      await secondAlbum.click();
      await expect(
        page.getByRole("heading", { name: secondAlbumName, exact: false }),
      ).toBeVisible();
      const secondGrid = page.locator(".dashboard-grid");
      await expect(
        secondGrid.locator(".dashboard-widget[data-widget-type='top_tracks']"),
      ).toHaveClass(/span-2/);
    }

    // 12. Verify Home and Artist dashboard layouts are independent / untouched
    await page.goto("/dashboard");
    const homeGrid = page.locator(".dashboard-grid");
    await expect(
      homeGrid.locator(".dashboard-widget[data-widget-type='top_tracks']"),
    ).toBeVisible();
    await expect(
      homeGrid.locator(".dashboard-widget[data-widget-type='top_albums']"),
    ).toBeVisible();

    await page.goto("/rankings/artists?period=all");
    const artist = page.locator(".rank-name a").first();
    await artist.click();
    const artistGrid = page.locator(".dashboard-grid");
    await expect(
      artistGrid.locator(".dashboard-widget[data-widget-type='top_albums']"),
    ).toBeVisible();

    // 13. Verify Settings entry point for template customization
    await page.goto("/settings/appearance");
    await expect(
      page.getByRole("heading", { name: "Music page templates" }),
    ).toBeVisible();
    await page.getByLabel("Page type").click();
    await page.getByRole("option", { name: "Album page" }).click();
    const settingsCustomizeBtn = page.getByRole("button", {
      name: "Customize album template",
    });
    await expect(settingsCustomizeBtn).toBeVisible();
    await settingsCustomizeBtn.click();
    // Navigates to album page with editor toolbar open
    await expect(
      page.getByRole("toolbar", { name: "Customize album template" }),
    ).toBeVisible();
  });

  test("album template handles dirty cancel confirmation, 409 conflict preserving draft, empty album template, and empty library preview", async ({
    archive: { page },
  }) => {
    // 1. Open album page
    await page.goto("/rankings/albums?period=all");
    const firstAlbum = page.locator(".rank-name a").first();
    await firstAlbum.click();

    // 2. Click "Customize album template"
    await page
      .getByRole("button", { name: "Customize album template" })
      .click();
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize album template",
    });
    await expect(editToolbar).toBeVisible();

    // Make a change to create dirty draft
    const albumGrid = page.locator(".dashboard-grid");
    const totals = albumGrid.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await totals.locator(".widget-span-button").click();

    // 3. Test Dirty confirmation on Cancel
    let dialogMessage = "";
    page.once("dialog", async (dialog) => {
      dialogMessage = dialog.message();
      await dialog.dismiss();
    });
    await editToolbar.getByRole("button", { name: "Cancel" }).click();
    expect(dialogMessage).toContain("unsaved changes");
    await expect(editToolbar).toBeVisible();

    page.once("dialog", async (dialog) => {
      await dialog.accept();
    });
    await editToolbar.getByRole("button", { name: "Cancel" }).click();
    await expect(editToolbar).toBeHidden();

    // 4. Test 409 Concurrency Conflict preserving draft
    await page
      .getByRole("button", { name: "Customize album template" })
      .click();
    await expect(editToolbar).toBeVisible();
    // Remove history widget
    await albumGrid
      .locator(".dashboard-widget[data-widget-type='history']")
      .locator(".widget-remove-button")
      .click();
    await expect(
      albumGrid.locator(".dashboard-widget[data-widget-type='history']"),
    ).toHaveCount(0);

    // Mock 409 Conflict from backend
    await page.route(
      "**/api/v1/dashboard/layout?template=album",
      async (route) => {
        if (route.request().method() === "POST") {
          await route.fulfill({
            status: 409,
            json: {
              error:
                "Dashboard layout changed in another session. Reload before saving.",
            },
          });
        } else {
          await route.continue();
        }
      },
    );

    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    // Conflict message shown
    await expect(
      editToolbar.getByText("Dashboard layout changed in another session"),
    ).toBeVisible();
    // Draft preserved: editor is still open and history is still removed
    await expect(editToolbar).toBeVisible();
    await expect(
      albumGrid.locator(".dashboard-widget[data-widget-type='history']"),
    ).toHaveCount(0);

    await page.unroute("**/api/v1/dashboard/layout?template=album");

    // 5. Test empty album template
    // Remove all remaining widgets
    for (let i = 0; i < 10; i++) {
      const removeBtns = albumGrid.locator(".widget-remove-button");
      if ((await removeBtns.count()) === 0) break;
      await removeBtns.first().click();
    }
    await expect(albumGrid.locator(".dashboard-widget")).toHaveCount(0);
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    // Reload and verify empty layout notice is displayed, while header and customize action remain
    await page.reload();
    await expect(page.locator(".dashboard-empty-notice")).toBeVisible();
    await expect(page.locator(".music-heading")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Customize album template" }),
    ).toBeVisible();

    // 6. Test empty library preview from Settings
    await page.route(
      "**/api/v1/consultation/rankings/albums*",
      async (route) => {
        await route.fulfill({
          status: 200,
          json: { items: [], total: 0, page: 1, page_size: 20 },
        });
      },
    );

    await page.goto("/settings/appearance");
    await page.getByLabel("Page type").click();
    await page.getByRole("option", { name: "Album page" }).click();
    await expect(
      page.getByText(
        "No albums in the archive. An empty preview will be used.",
      ),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Customize album template" })
      .click();

    // Navigates to /music/albums/preview?edit=template with editor open
    await expect(
      page.getByRole("toolbar", { name: "Customize album template" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Preview album" }),
    ).toBeVisible();
    await expect(page.locator(".dashboard-grid")).toBeVisible();
  });

  test("track consultation page uses shared grid engine and independent track template layout", async ({
    archive: { page },
  }) => {
    // 1. Navigate to rankings and click a track to open Track consultation page
    await page.goto("/rankings/tracks?period=all");
    const firstTrack = page.locator(".rank-name a").first();
    await expect(firstTrack).toBeVisible();
    const trackName = await firstTrack.innerText();
    await firstTrack.click();
    await expect(
      page.getByRole("heading", { name: trackName, exact: false }),
    ).toBeVisible();

    // 2. Verify external entity header components
    await expect(page.locator(".music-heading")).toBeVisible();
    await expect(page.locator(".music-personal")).toBeVisible();
    await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
    await expect(page.getByLabel("Period", { exact: true })).toBeVisible();

    // The header reports the track's position, and the page drops the track
    // count that would always read one.
    await expect(page.locator(".music-title-main .music-rank")).toContainText(
      "#1",
    );
    // The position reads as solid type, never hollow outlined numerals (#256),
    // and as a chart mark in the list's mono voice, never as title type.
    const rankPaint = await page
      .locator(".music-title-main .music-rank")
      .evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          color: style.color,
          stroke: style.webkitTextStrokeWidth,
          family: style.fontFamily,
          size: parseFloat(style.fontSize),
        };
      });
    const titlePaint = await page
      .locator(".music-heading h1")
      .evaluate((el) => {
        const style = getComputedStyle(el);
        return { family: style.fontFamily, size: parseFloat(style.fontSize) };
      });
    expect(rankPaint.color).not.toBe("transparent");
    expect(rankPaint.stroke).toBe("0px");
    expect(rankPaint.family).not.toBe(titlePaint.family);
    expect(rankPaint.size).toBe(20);
    expect(rankPaint.size).toBeLessThan(titlePaint.size);

    // Optical left alignment of personal rating stars with title & #N, compact
    // vertical grouping above actions, and compact Clear rating button (#270).
    const titleBox = await page.locator(".music-heading h1").boundingBox();
    const rankBox = await page
      .locator(".music-title-main .music-rank")
      .boundingBox();
    const firstStarIcon = page
      .locator(".music-personal .star-button")
      .first()
      .locator(".material-icons-outlined");
    const firstStarIconBox = await firstStarIcon.boundingBox();
    expect(Math.abs(firstStarIconBox.x - titleBox.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(firstStarIconBox.x - rankBox.x)).toBeLessThanOrEqual(2);

    const personalBox = await page.locator(".music-personal").boundingBox();
    const toolbarBox = await page.locator(".music-toolbar").boundingBox();
    expect(personalBox.y - (rankBox.y + rankBox.height)).toBeLessThanOrEqual(
      14,
    );
    expect(
      toolbarBox.y - (personalBox.y + personalBox.height),
    ).toBeLessThanOrEqual(20);

    await page.locator(".music-personal .star-button").nth(3).click();
    const clearButton = page.getByRole("button", { name: "Clear rating" });
    await expect(clearButton).toBeVisible();
    const clearBox = await clearButton.boundingBox();
    const clearIconBox = await clearButton
      .locator(".material-icons-outlined")
      .boundingBox();
    const starsBox = await page
      .locator(".music-personal .rating-stars")
      .boundingBox();
    expect(clearBox.width).toBeGreaterThanOrEqual(44);
    expect(clearBox.height).toBeGreaterThanOrEqual(44);
    expect(clearIconBox.width).toBeLessThanOrEqual(24);
    expect(clearIconBox.height).toBeLessThanOrEqual(24);
    expect(
      Math.abs(
        clearBox.y + clearBox.height / 2 - (starsBox.y + starsBox.height / 2),
      ),
    ).toBeLessThanOrEqual(2);
    const clearStyle = await clearButton.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        borderWidth: style.borderTopWidth,
        background: style.backgroundColor,
      };
    });
    expect(clearStyle.borderWidth).toBe("0px");
    expect(clearStyle.background).toBe("rgba(0, 0, 0, 0)");
    await clearButton.click();
    await expect(clearButton).toBeHidden();

    // Mobile baseline (<= 600px): no horizontal overflow or overlapping header rows.
    const originalViewport = page.viewportSize();
    await page.setViewportSize({ width: 375, height: 812 });
    const mobileOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    expect(mobileOverflow).toBe(false);
    const mobileStarIconBox = await firstStarIcon.boundingBox();
    expect(mobileStarIconBox.x).toBeGreaterThanOrEqual(0);
    if (originalViewport) {
      await page.setViewportSize(originalViewport);
    }
    const trackStats = page.locator(
      ".dashboard-widget[data-widget-type='totals'] .stats-grid",
    );
    await expect(trackStats.locator(".stat")).toHaveCount(2);
    await expect(trackStats).toHaveClass(/is-pair/);
    await expect(trackStats.getByText("Different tracks")).toHaveCount(0);

    // 3. Verify default 4-widget track template layout in .dashboard-grid
    const trackGrid = page.locator(".dashboard-grid");
    await expect(trackGrid).toBeVisible();

    const totalsWidget = trackGrid.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await expect(totalsWidget).toBeVisible();
    await expect(totalsWidget).toHaveClass(/span-6/);

    const activityWidget = trackGrid.locator(
      ".dashboard-widget[data-widget-type='activity_chart']",
    );
    await expect(activityWidget).toBeVisible();
    await expect(activityWidget).toHaveClass(/span-6/);

    const patternsWidget = trackGrid.locator(
      ".dashboard-widget[data-widget-type='listening_patterns']",
    );
    await expect(patternsWidget).toBeVisible();
    await expect(patternsWidget).toHaveClass(/span-6/);

    const historyWidget = trackGrid.locator(
      ".dashboard-widget[data-widget-type='history']",
    );
    await expect(historyWidget).toBeVisible();
    await expect(historyWidget).toHaveClass(/span-6/);

    // Verify top_albums and top_tracks are NOT present in track grid
    await expect(
      trackGrid.locator(".dashboard-widget[data-widget-type='top_albums']"),
    ).toHaveCount(0);
    await expect(
      trackGrid.locator(".dashboard-widget[data-widget-type='top_tracks']"),
    ).toHaveCount(0);

    // 4. Click "Customize track template" action to enter Edit mode
    const customizeBtn = page.getByRole("button", {
      name: "Customize track template",
    });
    await expect(customizeBtn).toBeVisible();
    await customizeBtn.click();

    // 5. Verify toolbar
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize track template",
    });
    await expect(editToolbar).toBeVisible();
    await expect(
      editToolbar.getByText(/changes apply to every track page/i),
    ).toBeVisible();

    // 6. Verify Catalog Modal shows only compatible widgets
    await editToolbar.getByRole("button", { name: "Add widget" }).click();
    const catalogDialog = page.locator(".widget-catalog-dialog");
    await expect(catalogDialog).toBeVisible();

    // Incompatible widgets must NOT be present
    await expect(catalogDialog.getByText("Now playing")).toHaveCount(0);
    await expect(catalogDialog.getByText("Top artists")).toHaveCount(0);
    await expect(catalogDialog.getByText("Top albums")).toHaveCount(0);
    await expect(catalogDialog.getByText("Top tracks")).toHaveCount(0);
    await expect(catalogDialog.getByText("Combined rankings")).toHaveCount(0);
    await expect(catalogDialog.getByText("Discovery ratio")).toHaveCount(0);

    // Compatible widget: Recent listens must be available
    const addRecentBtn = catalogDialog.getByRole("button", {
      name: /Recent listens/i,
    });
    await expect(addRecentBtn).toBeVisible();

    // 7. Add recent_listens widget to track template
    await addRecentBtn.click();
    await expect(catalogDialog).toBeHidden();

    const recentWidget = trackGrid.locator(
      ".dashboard-widget[data-widget-type='recent_listens']",
    );
    await expect(recentWidget).toBeVisible();

    // 8. Cycle span on totals (6 -> 2)
    const totalsSpanBtn = totalsWidget.locator(".widget-span-button");
    await totalsSpanBtn.click();
    await expect(totalsWidget).toHaveClass(/span-2/);

    // 9. Save changes
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    // 10. Reload page and assert persistence
    await page.reload();
    await expect(
      trackGrid.locator(".dashboard-widget[data-widget-type='totals']"),
    ).toHaveClass(/span-2/);
    await expect(
      trackGrid.locator(".dashboard-widget[data-widget-type='recent_listens']"),
    ).toBeVisible();

    // 11. Navigate to a second track and verify identical template layout
    await page.goto("/rankings/tracks?period=all");
    const tracks = page.locator(".rank-name a.music-item-link");
    if ((await tracks.count()) > 1) {
      const secondTrack = tracks.nth(1);
      const secondTrackName = await secondTrack.innerText();
      await secondTrack.click();
      await expect(
        page.getByRole("heading", { name: secondTrackName, exact: false }),
      ).toBeVisible();
      const secondGrid = page.locator(".dashboard-grid");
      await expect(
        secondGrid.locator(".dashboard-widget[data-widget-type='totals']"),
      ).toHaveClass(/span-2/);
      await expect(
        secondGrid.locator(
          ".dashboard-widget[data-widget-type='recent_listens']",
        ),
      ).toBeVisible();
    }

    // 12. Regression check: Home and Artist pages keep their independent layouts
    await page.goto("/dashboard");
    const homeGrid = page.locator(".dashboard-grid");
    await expect(
      homeGrid.locator(".dashboard-widget[data-widget-type='top_artists']"),
    ).toBeVisible();

    await page.goto("/rankings/artists?period=all");
    const artistLink = page.locator(".rank-name a").first();
    await artistLink.click();
    const artistGrid = page.locator(".dashboard-grid");
    await expect(
      artistGrid.locator(".dashboard-widget[data-widget-type='top_albums']"),
    ).toBeVisible();
  });

  test("music page keeps the rank row as #- when the period has no counted plays", async ({
    archive: { page },
  }) => {
    // 1. Open the top track for the all-time period: the header shows its rank.
    await page.goto("/rankings/tracks?period=all");
    const firstTrack = page.locator(".rank-name a").first();
    const trackHref = (await firstTrack.getAttribute("href")).split("?")[0];
    await firstTrack.click();
    const rank = page.locator(".music-title-main .music-rank");
    await expect(rank).toContainText("#1");
    await expect(page.locator(".dashboard-grid")).toBeVisible();
    const gridBox = await page.locator(".dashboard-grid").boundingBox();

    // 2. The same track in a period without counted plays: the rank row stays
    //    and reads #-, so the header height and the page below it do not shift.
    await page.goto(`${trackHref}?period=custom&from=2024-01-01&to=2024-01-31`);
    await expect(rank).toContainText("#-");
    await expect(rank).toHaveAttribute(
      "title",
      "No counted plays in this period",
    );
    await expect(rank.locator("span.visually-hidden")).toHaveText(
      "Not ranked: no counted plays in this period",
    );
    await expect(page.locator(".dashboard-grid")).toBeVisible();
    const gridBoxAfter = await page.locator(".dashboard-grid").boundingBox();
    expect(Math.abs(gridBoxAfter.y - gridBox.y)).toBeLessThanOrEqual(2);
  });

  test("track template handles dirty cancel, 409 conflict, empty layout, and settings entry", async ({
    archive: { page },
  }) => {
    // 1. Open track page
    await page.goto("/rankings/tracks?period=all");
    const firstTrack = page.locator(".rank-name a").first();
    await firstTrack.click();

    // 2. Click "Customize track template"
    await page
      .getByRole("button", { name: "Customize track template" })
      .click();
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize track template",
    });
    await expect(editToolbar).toBeVisible();

    // Make a change to create dirty draft
    const trackGrid = page.locator(".dashboard-grid");
    const totalsWidget = trackGrid.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await totalsWidget.locator(".widget-span-button").click();

    // 3. Test Dirty confirmation on Cancel
    let dialogMessage = "";
    page.once("dialog", async (dialog) => {
      dialogMessage = dialog.message();
      await dialog.dismiss();
    });
    await editToolbar.getByRole("button", { name: "Cancel" }).click();
    expect(dialogMessage).toContain("unsaved changes");
    await expect(editToolbar).toBeVisible();

    page.once("dialog", async (dialog) => {
      await dialog.accept();
    });
    await editToolbar.getByRole("button", { name: "Cancel" }).click();
    await expect(editToolbar).toBeHidden();

    // 4. Test 409 Concurrency Conflict preserving draft
    await page
      .getByRole("button", { name: "Customize track template" })
      .click();
    await expect(editToolbar).toBeVisible();
    await trackGrid
      .locator(".dashboard-widget[data-widget-type='history']")
      .locator(".widget-remove-button")
      .click();
    await expect(
      trackGrid.locator(".dashboard-widget[data-widget-type='history']"),
    ).toHaveCount(0);

    // Mock 409 Conflict from backend
    await page.route(
      "**/api/v1/dashboard/layout?template=track",
      async (route) => {
        if (route.request().method() === "POST") {
          await route.fulfill({
            status: 409,
            json: {
              error:
                "Dashboard layout changed in another session. Reload before saving.",
            },
          });
        } else {
          await route.continue();
        }
      },
    );

    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(
      editToolbar.getByText("Dashboard layout changed in another session"),
    ).toBeVisible();
    await expect(editToolbar).toBeVisible();
    await expect(
      trackGrid.locator(".dashboard-widget[data-widget-type='history']"),
    ).toHaveCount(0);

    await page.unroute("**/api/v1/dashboard/layout?template=track");

    // 5. Test empty template saving and reset
    page.once("dialog", async (dialog) => {
      await dialog.accept();
    });
    await editToolbar.getByRole("button", { name: "Cancel" }).click();
    await expect(editToolbar).toBeHidden();

    // Re-enter edit mode
    await page
      .getByRole("button", { name: "Customize track template" })
      .click();
    // Remove all remaining widgets
    const removeButtons = trackGrid.locator(".widget-remove-button");
    while ((await removeButtons.count()) > 0) {
      await removeButtons.first().click();
    }
    await expect(trackGrid.locator(".dashboard-widget")).toHaveCount(0);

    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    // Reload: empty template notice is displayed
    await page.reload();
    await expect(
      page.getByText(
        'No widgets are configured for this template. Select "Add widget" to customize the page.',
      ),
    ).toBeVisible();

    // Restore defaults
    await page
      .getByRole("button", { name: "Customize track template" })
      .click();
    await editToolbar.getByRole("button", { name: "Reset to default" }).click();
    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();
    await expect(trackGrid.locator(".dashboard-widget")).toHaveCount(4);

    // 6. Test Settings entry point for track template customization
    await page.goto("/settings/appearance");
    await expect(
      page.getByRole("heading", { name: "Music page templates" }),
    ).toBeVisible();

    await chooseOption(
      page.getByRole("combobox", { name: "Page type" }),
      "track",
    );
    await expect(
      page.getByRole("combobox", { name: "Preview track" }),
    ).toBeVisible();
    const settingsCustomizeBtn = page.getByRole("button", {
      name: "Customize track template",
    });
    await expect(settingsCustomizeBtn).toBeVisible();
    await settingsCustomizeBtn.click();

    // Navigates to track page with editor toolbar open
    await expect(
      page.getByRole("toolbar", { name: "Customize track template" }),
    ).toBeVisible();

    // 7. Test empty track library preview from Settings
    await page.route(
      "**/api/v1/consultation/rankings/tracks*",
      async (route) => {
        await route.fulfill({
          status: 200,
          json: { items: [], total: 0, page: 1, page_size: 20 },
        });
      },
    );

    await page.goto("/settings/appearance");
    await chooseOption(
      page.getByRole("combobox", { name: "Page type" }),
      "track",
    );
    await expect(
      page.getByText(
        "No tracks in the archive. An empty preview will be used.",
      ),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Customize track template" })
      .click();

    await expect(
      page.getByRole("toolbar", { name: "Customize track template" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Preview track" }),
    ).toBeVisible();
    await expect(page.locator(".dashboard-grid")).toBeVisible();
  });
  test("music templates and home support listening_calendar and listening_milestones, with scoped discovery_ratio and history isolation", async ({
    archive: { page },
  }) => {
    // 1. Home template catalog includes listening_calendar and listening_milestones,
    //    while excluding entity-scoped history
    await page.goto("/dashboard");
    const homeCustomizeBtn = page.getByRole("button", {
      name: "Customize",
    });
    await expect(homeCustomizeBtn).toBeVisible();
    await homeCustomizeBtn.click();

    const homeToolbar = page.getByRole("toolbar", {
      name: "Customize dashboard",
    });
    await expect(homeToolbar).toBeVisible();
    await homeToolbar.getByRole("button", { name: "Add widget" }).click();

    const homeCatalog = page.locator(".widget-catalog-dialog");
    await expect(homeCatalog).toBeVisible();
    await expect(
      homeCatalog.locator(".catalog-item-card", {
        hasText: "Listening calendar",
      }),
    ).toBeVisible();
    await expect(
      homeCatalog.locator(".catalog-item-card", {
        hasText: "Listening milestones",
      }),
    ).toBeVisible();
    await expect(homeCatalog.getByText("Listening history")).toHaveCount(0);
    await homeCatalog.getByRole("button", { name: "Close catalog" }).click();
    await homeToolbar.getByRole("button", { name: "Cancel" }).click();

    // 2. Artist template: add listening_calendar, listening_milestones, and discovery_ratio
    await page.goto("/rankings/artists?period=all");
    const firstArtist = page.locator(".rank-name a").first();
    await expect(firstArtist).toBeVisible();
    const artistName = await firstArtist.innerText();
    await firstArtist.click();
    await expect(
      page.getByRole("heading", { name: artistName, exact: false }),
    ).toBeVisible();

    const artistGrid = page.locator(".dashboard-grid");
    const artistCustomizeBtn = page.getByRole("button", {
      name: "Customize artist template",
    });
    await expect(artistCustomizeBtn).toBeVisible();
    await artistCustomizeBtn.click();

    const artistToolbar = page.getByRole("toolbar", {
      name: "Customize artist template",
    });
    await expect(artistToolbar).toBeVisible();

    // Open catalog on Artist template
    await artistToolbar.getByRole("button", { name: "Add widget" }).click();
    const artistCatalog = page.locator(".widget-catalog-dialog");
    await expect(artistCatalog).toBeVisible();

    // Verify all 3 advanced widgets are present in Artist catalog
    const addCalendarBtn = artistCatalog.getByRole("button", {
      name: /Listening calendar/i,
    });
    await expect(addCalendarBtn).toBeVisible();
    const addMilestonesBtn = artistCatalog.getByRole("button", {
      name: /Listening milestones/i,
    });
    await expect(addMilestonesBtn).toBeVisible();
    const addDiscoveryBtn = artistCatalog.getByRole("button", {
      name: /Discovery ratio/i,
    });
    await expect(addDiscoveryBtn).toBeVisible();

    // Add Listening calendar
    await addCalendarBtn.click();
    await expect(artistCatalog).toBeHidden();
    const calendarWidget = artistGrid.locator(
      ".dashboard-widget[data-widget-type='listening_calendar']",
    );
    await expect(calendarWidget).toBeVisible();

    // Verify calendar has period override select in edit mode
    await expect(
      calendarWidget.getByRole("combobox", { name: "Widget period" }),
    ).toBeVisible();

    // Add Listening milestones
    await artistToolbar.getByRole("button", { name: "Add widget" }).click();
    await addMilestonesBtn.click();
    await expect(artistCatalog).toBeHidden();
    const milestonesWidget = artistGrid.locator(
      ".dashboard-widget[data-widget-type='listening_milestones']",
    );
    await expect(milestonesWidget).toBeVisible();

    // Verify milestones widget displays 'All time' badge
    await expect(
      milestonesWidget.locator(".widget-period-badge.all-time"),
    ).toHaveText("All time");

    // Verify milestones widget has NO period override selector
    await expect(
      milestonesWidget.getByRole("combobox", { name: "Widget period" }),
    ).toHaveCount(0);

    // Add Discovery ratio
    await artistToolbar.getByRole("button", { name: "Add widget" }).click();
    await addDiscoveryBtn.click();
    await expect(artistCatalog).toBeHidden();
    const discoveryWidget = artistGrid.locator(
      ".dashboard-widget[data-widget-type='discovery_ratio']",
    );
    await expect(discoveryWidget).toBeVisible();

    // Save artist template
    await artistToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(artistToolbar).toBeHidden();

    // Reload and assert all 3 widgets persist on Artist page
    await page.reload();
    await expect(
      artistGrid.locator(
        ".dashboard-widget[data-widget-type='listening_calendar']",
      ),
    ).toBeVisible();
    await expect(
      artistGrid.locator(
        ".dashboard-widget[data-widget-type='listening_milestones']",
      ),
    ).toBeVisible();
    await expect(
      artistGrid.locator(
        ".dashboard-widget[data-widget-type='discovery_ratio']",
      ),
    ).toBeVisible();

    // 3. Track template: verify discovery_ratio is EXCLUDED from catalog, while calendar & milestones are available
    await page.goto("/rankings/tracks?period=all");
    const firstTrack = page.locator(".rank-name a").first();
    await expect(firstTrack).toBeVisible();
    await firstTrack.click();

    const trackGrid = page.locator(".dashboard-grid");
    const trackCustomizeBtn = page.getByRole("button", {
      name: "Customize track template",
    });
    await expect(trackCustomizeBtn).toBeVisible();
    await trackCustomizeBtn.click();

    const trackToolbar = page.getByRole("toolbar", {
      name: "Customize track template",
    });
    await expect(trackToolbar).toBeVisible();

    await trackToolbar.getByRole("button", { name: "Add widget" }).click();
    const trackCatalog = page.locator(".widget-catalog-dialog");
    await expect(trackCatalog).toBeVisible();

    // Discovery ratio MUST NOT be present in Track catalog
    await expect(trackCatalog.getByText("Discovery ratio")).toHaveCount(0);

    // Calendar and Milestones MUST be present
    const addTrackCalBtn = trackCatalog.getByRole("button", {
      name: /Listening calendar/i,
    });
    await expect(addTrackCalBtn).toBeVisible();
    const addTrackMsBtn = trackCatalog.getByRole("button", {
      name: /Listening milestones/i,
    });
    await expect(addTrackMsBtn).toBeVisible();

    // Add both to track
    await addTrackCalBtn.click();
    await trackToolbar.getByRole("button", { name: "Add widget" }).click();
    await addTrackMsBtn.click();

    // Save track template
    await trackToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(trackToolbar).toBeHidden();

    // Reload and assert widgets persist on Track page
    await page.reload();
    await expect(
      trackGrid.locator(
        ".dashboard-widget[data-widget-type='listening_calendar']",
      ),
    ).toBeVisible();
    await expect(
      trackGrid.locator(
        ".dashboard-widget[data-widget-type='listening_milestones']",
      ),
    ).toBeVisible();
    // Discovery ratio still absent on track
    await expect(
      trackGrid.locator(
        ".dashboard-widget[data-widget-type='discovery_ratio']",
      ),
    ).toHaveCount(0);
  });

  test("Overview supports adding, resizing, saving, and mobile-rendering listening_calendar and listening_milestones", async ({
    archive: { page },
  }) => {
    await page.goto("/dashboard");
    const homeGrid = page.locator("#dashboard-grid");
    await expect(homeGrid).toBeVisible();

    await page.getByRole("button", { name: "Customize" }).click();
    const toolbar = page.getByRole("toolbar", { name: "Customize dashboard" });
    await expect(toolbar).toBeVisible();

    await toolbar.getByRole("button", { name: "Add widget" }).click();
    const catalog = page.locator(".widget-catalog-dialog");
    await catalog
      .locator(".catalog-item-card", { hasText: "Listening calendar" })
      .getByRole("button", { name: "Add" })
      .click();
    await expect(catalog).toBeHidden();

    const calendarWidget = homeGrid.locator(
      ".dashboard-widget[data-widget-type='listening_calendar']",
    );
    await expect(calendarWidget).toBeVisible();
    await expect(calendarWidget).toHaveClass(/span-6/);
    await expect(
      calendarWidget.getByRole("combobox", { name: "Widget period" }),
    ).toBeVisible();

    await toolbar.getByRole("button", { name: "Add widget" }).click();
    await catalog
      .locator(".catalog-item-card", { hasText: "Listening milestones" })
      .getByRole("button", { name: "Add" })
      .click();
    await expect(catalog).toBeHidden();

    const milestonesWidget = homeGrid.locator(
      ".dashboard-widget[data-widget-type='listening_milestones']",
    );
    await expect(milestonesWidget).toBeVisible();
    await expect(milestonesWidget).toHaveClass(/span-6/);
    await expect(
      milestonesWidget.getByRole("combobox", { name: "Widget period" }),
    ).toHaveCount(0);

    // Resize both widgets to span-3 (6 -> 2 -> 3)
    await calendarWidget.locator(".widget-span-button").click();
    await expect(calendarWidget).toHaveClass(/span-2/);
    await calendarWidget.locator(".widget-span-button").click();
    await expect(calendarWidget).toHaveClass(/span-3/);

    await milestonesWidget.locator(".widget-span-button").click();
    await expect(milestonesWidget).toHaveClass(/span-2/);
    await milestonesWidget.locator(".widget-span-button").click();
    await expect(milestonesWidget).toHaveClass(/span-3/);

    await toolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(toolbar).toBeHidden();

    await page.reload();
    const reloadedCal = homeGrid.locator(
      ".dashboard-widget[data-widget-type='listening_calendar']",
    );
    const reloadedMs = homeGrid.locator(
      ".dashboard-widget[data-widget-type='listening_milestones']",
    );
    await expect(reloadedCal).toBeVisible();
    await expect(reloadedCal).toHaveClass(/span-3/);
    await expect(
      reloadedCal.getByText("Listens per day across your archive."),
    ).toBeVisible();
    await expect(reloadedCal.locator(".calendar-heatmap")).toBeVisible();

    await expect(reloadedMs).toBeVisible();
    await expect(reloadedMs).toHaveClass(/span-3/);
    await expect(
      reloadedMs.getByText(
        "Archive-wide first and last listen, streaks, and thresholds reached.",
      ),
    ).toBeVisible();
    await expect(reloadedMs.locator(".milestones-grid")).toBeVisible();

    // Verify Baseline mobile (<= 600px) with zero horizontal overflow
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(reloadedCal).toBeVisible();
    await expect(reloadedMs).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);
  });

  test("in-place period, rank-by, and custom dates keep Overview and music page headers mounted without skeletons", async ({
    archive: { page },
  }) => {
    await expect(page.locator("#total-listens")).toHaveText("135");
    await page.evaluate(() => {
      document
        .querySelector(".overview-heading")
        ?.setAttribute("data-e2e-mounted", "1");
    });

    await chooseOption(page.getByLabel("Rank by", { exact: true }), "time");
    await expect(page.locator(".skeleton-container:visible")).toHaveCount(0);
    await expect(page.locator("#total-listens")).toHaveText("135");
    await expect(page.locator(".overview-heading")).toHaveAttribute(
      "data-e2e-mounted",
      "1",
    );

    await chooseOption(page.getByLabel("Period", { exact: true }), "custom");
    const fromInput = page.getByLabel("From", { exact: true });
    const throughInput = page.getByLabel("Through", { exact: true });
    await expect(fromInput).toBeVisible();
    await expect(throughInput).toBeVisible();
    await expect(page.locator(".skeleton-container:visible")).toHaveCount(0);
    await expect(page.locator("#total-listens")).toHaveText("135");

    await fromInput.focus();
    await fromInput.fill("2025-06-02");
    await expect(fromInput).toBeFocused();
    await throughInput.focus();
    await throughInput.fill("2025-06-02");
    await expect(throughInput).toBeFocused();
    await expect(page.locator("#total-listens")).toHaveText("0");
    await expect(page.locator(".overview-heading")).toHaveAttribute(
      "data-e2e-mounted",
      "1",
    );

    // Navigate to artist page and verify header, personal rating, and PeriodFilters stay mounted
    await chooseOption(page.getByLabel("Period", { exact: true }), "all");
    await expect(page.locator("#total-listens")).toHaveText("135");
    await page
      .getByRole("link", { name: "Consultation artist", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "Consultation artist." }),
    ).toBeVisible();
    await expect(page.locator("#total-listens")).toHaveText("135");
    await expect(page.locator(".music-personal")).toBeVisible();

    await page.evaluate(() => {
      document
        .querySelector(".music-heading")
        ?.setAttribute("data-e2e-mounted", "1");
    });

    await chooseOption(page.getByLabel("Period", { exact: true }), "month");
    await expect(page.locator(".skeleton-container:visible")).toHaveCount(0);
    await expect(page.locator(".music-heading")).toHaveAttribute(
      "data-e2e-mounted",
      "1",
    );

    await chooseOption(page.getByLabel("Rank by", { exact: true }), "time");
    await expect(page.locator(".skeleton-container:visible")).toHaveCount(0);
    await expect(page.locator(".music-heading")).toHaveAttribute(
      "data-e2e-mounted",
      "1",
    );

    await chooseOption(page.getByLabel("Period", { exact: true }), "custom");
    const musicFrom = page.getByLabel("From", { exact: true });
    const musicThrough = page.getByLabel("Through", { exact: true });
    await expect(musicFrom).toBeVisible();
    await expect(musicThrough).toBeVisible();
    await expect(page.locator(".music-heading")).toHaveAttribute(
      "data-e2e-mounted",
      "1",
    );

    await musicFrom.focus();
    await musicFrom.fill("2025-06-01");
    await expect(musicFrom).toBeFocused();
    await musicThrough.focus();
    await musicThrough.fill("2025-06-01");
    await expect(musicThrough).toBeFocused();
    await expect(page.locator("#total-listens")).toHaveText("135");
    await expect(page.locator(".music-heading")).toHaveAttribute(
      "data-e2e-mounted",
      "1",
    );
  });

  test("customize keeps header actions visible, shares header size across music pages, and persists period with clean URLs", async ({
    archive: { page },
  }) => {
    await page
      .getByRole("link", { name: "Consultation artist", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "Consultation artist." }),
    ).toBeVisible();

    const changeArtwork = page
      .getByRole("button", { name: /artwork|details/i })
      .first();
    const customizeBtn = page
      .getByRole("button", { name: /Customize/i })
      .first();
    await expect(changeArtwork).toBeVisible();
    await expect(customizeBtn).toBeVisible();

    await customizeBtn.click();
    await expect(changeArtwork).toBeVisible();
    await expect(customizeBtn).toBeVisible();

    const saveBtn = page.getByRole("button", { name: /Save layout/i });
    const headerSize = page.locator(
      ".dashboard-edit-actions .dashboard-header-size",
    );
    await expect(headerSize).toBeVisible();
    const saveBox = await saveBtn.boundingBox();
    const sizeBox = await headerSize.boundingBox();
    expect(Math.abs(saveBox.y - sizeBox.y)).toBeLessThan(16);

    await headerSize
      .getByRole("button", { name: "Small", exact: true })
      .click();
    await saveBtn.click();
    await expect(page.locator(".music-heading")).toHaveAttribute(
      "data-header-size",
      "small",
    );

    await page.locator('a[href*="/music/tracks/"]').first().click();
    await expect(page.locator(".music-heading")).toHaveAttribute(
      "data-header-size",
      "small",
    );
    await page
      .locator('.music-heading a[href*="/music/albums/"]')
      .first()
      .click();
    await expect(page.locator(".music-heading")).toHaveAttribute(
      "data-header-size",
      "small",
    );

    await chooseOption(page.getByLabel("Period", { exact: true }), "month");
    await expect(page.getByLabel("Period", { exact: true })).toContainText(
      /month/i,
    );
    const url = new URL(page.url());
    expect(url.searchParams.has("period")).toBe(false);
    for (const k of [
      "page",
      "history_page",
      "artists_page",
      "albums_page",
      "tracks_page",
    ]) {
      expect(url.searchParams.get(k)).not.toBe("1");
    }

    await page.reload();
    await expect(page.getByLabel("Period", { exact: true })).toContainText(
      /month/i,
    );
  });

  test("Overview supports adding On this day and Top rated widgets, segmented switching, and mobile baseline", async ({
    archive: { page },
  }) => {
    // Rate an artist on its music page so Top rated has data
    await page
      .getByRole("link", { name: "Consultation artist", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "Consultation artist." }),
    ).toBeVisible();
    await page.locator(".music-personal .star-button").nth(3).click();

    await page.goto("/");
    await expect(page.locator("#total-listens")).toBeVisible();

    await page.getByRole("button", { name: "Customize" }).click();
    const editToolbar = page.getByRole("toolbar", {
      name: "Customize dashboard",
    });
    await expect(editToolbar).toBeVisible();

    const catalogDialog = page.getByRole("dialog", { name: "Add widget" });
    await editToolbar.getByRole("button", { name: "Add widget" }).click();
    await expect(catalogDialog).toBeVisible();

    const onThisDayCard = catalogDialog
      .locator(".catalog-item-card")
      .filter({ hasText: "On this day" });
    await expect(onThisDayCard).toBeVisible();
    await onThisDayCard.getByRole("button", { name: "Add" }).click();

    await editToolbar.getByRole("button", { name: "Add widget" }).click();
    await expect(catalogDialog).toBeVisible();
    const topRatedCard = catalogDialog
      .locator(".catalog-item-card")
      .filter({ hasText: "Top rated" });
    await expect(topRatedCard).toBeVisible();
    await topRatedCard.getByRole("button", { name: "Add" }).click();

    const onThisDayWidget = page.locator(
      ".dashboard-widget[data-widget-type='on_this_day']",
    );
    const topRatedWidget = page.locator(
      ".dashboard-widget[data-widget-type='top_rated']",
    );
    await expect(onThisDayWidget).toBeVisible();
    await expect(topRatedWidget).toBeVisible();
    await expect(
      onThisDayWidget.locator(".widget-period-override-control"),
    ).toHaveCount(0);

    await editToolbar.getByRole("button", { name: "Save layout" }).click();
    await expect(editToolbar).toBeHidden();

    await page.reload();
    await expect(onThisDayWidget).toBeVisible();
    await expect(onThisDayWidget.locator("h2")).toHaveText("On this day");
    await expect(onThisDayWidget).toContainText(/No listens recorded/i);

    await expect(topRatedWidget).toBeVisible();
    await expect(topRatedWidget.locator("h2")).toHaveText("Top rated");
    await expect(topRatedWidget).toContainText("Consultation artist");
    await expect(topRatedWidget).toContainText("4");

    await topRatedWidget.getByRole("button", { name: "Albums" }).click();
    await expect(topRatedWidget).toContainText("No rated albums yet.");
    await topRatedWidget.getByRole("button", { name: "Tracks" }).click();
    await expect(topRatedWidget).toContainText("No rated tracks yet.");
    await topRatedWidget.getByRole("button", { name: "Artists" }).click();
    await expect(topRatedWidget).toContainText("Consultation artist");

    // Verify mobile baseline (<= 600px) with zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(onThisDayWidget).toBeVisible();
    await expect(topRatedWidget).toBeVisible();
    const hasOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    expect(hasOverflow).toBe(false);
  });

  test("period comparison widget can be added to Overview, compares bounded periods, handles All time, and fits mobile", async ({
    archive: { page },
  }) => {
    // 1. Add Period comparison widget via Customize -> Add widget
    await page.getByRole("button", { name: "Customize" }).click();
    await page.getByRole("button", { name: "Add widget" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog
      .locator(".catalog-item-card", { hasText: "Period comparison" })
      .getByRole("button", { name: "Add" })
      .click();
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(
      page.locator('[data-widget-type="period_comparison"]'),
    ).toBeVisible();

    // Reload to verify persistence
    await page.reload();
    const widget = page.locator('[data-widget-type="period_comparison"]');
    await expect(widget).toBeVisible();

    // 2. When "All time" is active, shows informative unbounded state
    await chooseOption(page.getByLabel("Period", { exact: true }), "all");
    await expect(widget.locator(".period-comparison-unbounded")).toBeVisible();

    // 3. Switch to bounded period (Last 30 days) -> shows metrics, previous labels, and delta badges
    await chooseOption(page.getByLabel("Period", { exact: true }), "30d");
    await expect(widget.locator(".period-comparison-ranges")).toBeVisible();
    await expect(widget.locator(".period-comparison-card")).toHaveCount(4);
    await expect(widget.locator(".period-delta-badge")).toHaveCount(4);
    await expect(widget).toContainText("Listens");
    await expect(widget).toContainText("Listening time");
    await expect(widget).toContainText("Artists");
    await expect(widget).toContainText("Tracks");

    // 4. Mobile baseline (<= 600px): zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(widget).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  });

  test("period-change dims refreshing widgets on Overview and music pages while pinned periodOverride widgets stay bright", async ({
    archive: { page },
  }) => {
    await expect(page.locator("#total-listens")).toHaveText("135");

    // Pin activity_chart to 7d so it stays independent of the global period
    await page.getByRole("button", { name: "Customize" }).click();
    const chartWidget = page.locator(
      ".dashboard-widget[data-widget-type='activity_chart']",
    );
    await chooseOption(
      chartWidget.getByRole("combobox", { name: "Widget period" }),
      "7d",
    );
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(chartWidget.locator(".widget-period-badge")).toHaveText(
      "Last 7 days",
    );

    // Delay the next /api/dashboard response to observe the refreshing state
    let releaseDashboard;
    const dashboardGate = new Promise((resolve) => {
      releaseDashboard = resolve;
    });
    await page.route("**/api/dashboard*", async (route) => {
      if (route.request().url().includes("period=week")) {
        await dashboardGate;
      }
      await route.continue();
    });

    const totalsWidget = page.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await chooseOption(page.getByLabel("Period", { exact: true }), "week");

    await expect(totalsWidget).toHaveAttribute("data-refreshing", "true");
    await expect(totalsWidget).toHaveAttribute("aria-busy", "true");
    await expect(totalsWidget.locator(".skeleton-block")).toHaveCount(0);
    const dimmedOpacity = await totalsWidget.evaluate((el) =>
      parseFloat(getComputedStyle(el).opacity),
    );
    expect(dimmedOpacity).toBeLessThan(1);

    // Pinned widget must remain at full brightness and not marked busy
    await expect(chartWidget).not.toHaveAttribute("data-refreshing", "true");
    await expect(chartWidget).not.toHaveAttribute("aria-busy", "true");
    const chartOpacity = await chartWidget.evaluate((el) =>
      parseFloat(getComputedStyle(el).opacity),
    );
    expect(chartOpacity).toBe(1);

    releaseDashboard();
    await expect(totalsWidget).not.toHaveAttribute("data-refreshing", "true");
    await expect(totalsWidget).not.toHaveAttribute("aria-busy", "true");
    await page.unroute("**/api/dashboard*");

    // Verify Music Page (Artist) widget dimming on period change
    await page.goto("/rankings/artists?period=all");
    await page.locator(".rank-name a.music-item-link").first().click();
    const artistTotals = page.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    await expect(artistTotals).toBeVisible();

    let releaseMusic;
    const musicGate = new Promise((resolve) => {
      releaseMusic = resolve;
    });
    await page.route(
      "**/api/v1/consultation/music/artists/*",
      async (route) => {
        if (route.request().url().includes("period=month")) {
          await musicGate;
        }
        await route.continue();
      },
    );

    await chooseOption(page.getByLabel("Period", { exact: true }), "month");
    await expect(artistTotals).toHaveAttribute("data-refreshing", "true");
    await expect(artistTotals).toHaveAttribute("aria-busy", "true");
    await expect(artistTotals.locator(".skeleton-block")).toHaveCount(0);

    releaseMusic();
    await expect(artistTotals).not.toHaveAttribute("data-refreshing", "true");
    await page.unroute("**/api/v1/consultation/music/artists/*");

    // Verify widget stays continuously dimmed across overlapping read-data-changed / visibilitychange
    let callCount = 0;
    let releaseFirst;
    let releaseSecond;
    const firstGate = new Promise((r) => {
      releaseFirst = r;
    });
    const secondGate = new Promise((r) => {
      releaseSecond = r;
    });
    await page.route(
      "**/api/v1/consultation/music/artists/*",
      async (route) => {
        callCount++;
        if (callCount === 1) await firstGate;
        else if (callCount === 2) await secondGate;
        await route.continue();
      },
    );

    await page.evaluate(() => {
      window.dispatchEvent(new Event("read-data-changed"));
    });
    await expect(artistTotals).toHaveAttribute("data-refreshing", "true");
    // Trigger a second overlapping invalidation while the first is still in flight
    await page.evaluate(() => {
      window.dispatchEvent(new Event("read-data-changed"));
    });
    releaseFirst();
    // Must remain dimmed because the second request is still pending!
    await page.waitForTimeout(100);
    await expect(artistTotals).toHaveAttribute("data-refreshing", "true");
    const stillDimmed = await artistTotals.evaluate((el) =>
      parseFloat(getComputedStyle(el).opacity),
    );
    expect(stillDimmed).toBeLessThan(1);
    releaseSecond();
    await expect(artistTotals).not.toHaveAttribute("data-refreshing", "true");
    await page.unroute("**/api/v1/consultation/music/artists/*");
  });

  test("desktop sidebar collapse/expand animates smoothly and respects prefers-reduced-motion", async ({
    archive: { page },
  }) => {
    const layout = page.locator(".app-layout");
    await expect(layout).toBeVisible();

    const transitionDurationMs = await layout.evaluate((el) => {
      const raw = getComputedStyle(el).transitionDuration;
      return raw.endsWith("ms") ? parseFloat(raw) : parseFloat(raw) * 1000;
    });
    expect(transitionDurationMs).toBeGreaterThanOrEqual(140);
    expect(transitionDurationMs).toBeLessThanOrEqual(200);

    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(layout).toHaveClass(/collapsed/);

    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(layout).not.toHaveClass(/collapsed/);

    await page.emulateMedia({ reducedMotion: "reduce" });
    const reducedDurationMs = await layout.evaluate((el) => {
      const raw = getComputedStyle(el).transitionDuration;
      return raw.endsWith("ms") ? parseFloat(raw) : parseFloat(raw) * 1000;
    });
    expect(reducedDurationMs).toBe(0);
  });

  test("track ranking rows render clickable album links across Overview, Artist, and Rankings without nested links", async ({
    archive: { page },
  }) => {
    // 1. Overview "Top tracks"
    await page.goto("/dashboard?period=all&sort=time");
    const topTracksWidget = page.locator(
      ".dashboard-widget[data-widget-type='top_tracks']",
    );
    const overviewRow = topTracksWidget.locator(".ranking-row").first();
    const overviewTrackLink = overviewRow.locator("a.music-item-link");
    const overviewAlbumLink = overviewRow.locator("a.rank-subtitle-link");
    await expect(overviewTrackLink).toBeVisible();
    await expect(overviewAlbumLink).toBeVisible();

    const hasNestedLinks = await overviewRow.evaluate(
      (el) => el.querySelectorAll("a a").length > 0,
    );
    expect(hasNestedLinks).toBe(false);

    // Keyboard focus order: track link -> album link
    await overviewTrackLink.focus();
    await expect(overviewTrackLink).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(overviewAlbumLink).toBeFocused();

    const overviewAlbumHref = await overviewAlbumLink.getAttribute("href");
    expect(overviewAlbumHref).toContain("/music/albums/");
    expect(overviewAlbumHref).toContain("period=all");
    expect(overviewAlbumHref).toContain("sort=time");

    await overviewAlbumLink.click();
    await expect(page).toHaveURL(/\/music\/albums\//);

    // 2. Standalone /rankings/tracks
    await page.goto("/rankings/tracks?period=all");
    const standaloneRow = page.locator(".ranking-row").first();
    const standaloneTrackLink = standaloneRow.locator("a.music-item-link");
    const standaloneAlbumLink = standaloneRow.locator("a.rank-subtitle-link");
    await expect(standaloneTrackLink).toBeVisible();
    await expect(standaloneAlbumLink).toBeVisible();
    await standaloneAlbumLink.click();
    await expect(page).toHaveURL(/\/music\/albums\//);

    // 3. Artist page "Tracks in this period"
    await page.goto("/rankings/artists?period=all");
    await page.locator(".rank-name a.music-item-link").first().click();
    const tracksPanel = page.locator(
      ".dashboard-widget[data-widget-type='top_tracks']",
    );
    const artistTrackRow = tracksPanel.locator(".ranking-row").first();
    await expect(artistTrackRow.locator("a.music-item-link")).toBeVisible();
    const artistAlbumLink = artistTrackRow.locator("a.rank-subtitle-link");
    await expect(artistAlbumLink).toBeVisible();
    await artistAlbumLink.click();
    await expect(page).toHaveURL(/\/music\/albums\//);
  });

  test("Overview and music pages coordinate dimming and reveal while keeping pinned and All-time widgets bright", async ({
    archive: { page },
  }) => {
    await page.goto("/dashboard?period=all");
    await expect(page.locator("#total-listens")).toHaveText("135");

    // Add listening_milestones and pin activity_chart to 7d
    await page.getByRole("button", { name: "Customize" }).click();
    const chartWidget = page.locator(
      ".dashboard-widget[data-widget-type='activity_chart']",
    );
    await chooseOption(
      chartWidget.getByRole("combobox", { name: "Widget period" }),
      "7d",
    );
    await page.getByRole("button", { name: "Add widget" }).click();
    await page
      .locator(".catalog-item-card", { hasText: "Listening milestones" })
      .getByRole("button", { name: /Add/i })
      .click();
    await page.getByRole("button", { name: "Save layout" }).click();
    const milestonesWidget = page.locator(
      ".dashboard-widget[data-widget-type='listening_milestones']",
    );
    await expect(milestonesWidget.locator(".milestones-grid")).toBeVisible();

    let milestoneRequests = 0;
    let releasePatterns;
    const patternsGate = new Promise((resolve) => {
      releasePatterns = resolve;
    });
    await page.route("**/api/v1/consultation/milestones*", async (route) => {
      milestoneRequests++;
      await route.continue();
    });
    await page.route("**/api/v1/consultation/patterns*", async (route) => {
      if (route.request().url().includes("period=month")) {
        await patternsGate;
      }
      await route.continue();
    });

    const totalsWidget = page.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    const patternsWidget = page.locator(
      ".dashboard-widget[data-widget-type='listening_patterns']",
    );

    const dashResolved = page.waitForResponse(
      (res) =>
        res.url().includes("/api/dashboard") &&
        res.url().includes("period=month"),
    );
    await chooseOption(page.getByLabel("Period", { exact: true }), "month");
    await dashResolved;

    // Even after /api/dashboard resolves, totals MUST remain dimmed until patterns finishes.
    await expect(totalsWidget).toHaveAttribute("data-refreshing", "true");
    await expect(patternsWidget).toHaveAttribute("data-refreshing", "true");
    const totalsDimmed = await totalsWidget.evaluate((el) =>
      parseFloat(getComputedStyle(el).opacity),
    );
    expect(totalsDimmed).toBeLessThan(1);

    // Pinned periodOverride and All-time milestones stay bright and do not refetch.
    await expect(chartWidget).not.toHaveAttribute("data-refreshing", "true");
    await expect(milestonesWidget).not.toHaveAttribute(
      "data-refreshing",
      "true",
    );
    expect(milestoneRequests).toBe(0);

    releasePatterns();
    await expect(totalsWidget).not.toHaveAttribute("data-refreshing", "true");
    await expect(patternsWidget).not.toHaveAttribute("data-refreshing", "true");
    await page.unroute("**/api/v1/consultation/patterns*");
    await page.unroute("**/api/v1/consultation/milestones*");

    // Verify MusicPage coordinates .music-rank and totals with a slow widget.
    await page.goto("/rankings/artists?period=all");
    await page.locator(".rank-name a.music-item-link").first().click();
    const artistTotals = page.locator(
      ".dashboard-widget[data-widget-type='totals']",
    );
    const artistRank = page.locator(".music-rank");
    await expect(artistTotals).toBeVisible();

    let releaseArtistPatterns;
    const artistPatternsGate = new Promise((resolve) => {
      releaseArtistPatterns = resolve;
    });
    await page.route("**/api/v1/consultation/patterns*", async (route) => {
      if (route.request().url().includes("period=year")) {
        await artistPatternsGate;
      }
      await route.continue();
    });

    const musicResolved = page.waitForResponse(
      (res) =>
        res.url().includes("/api/v1/consultation/music/artists/") &&
        res.url().includes("period=year"),
    );
    await chooseOption(page.getByLabel("Period", { exact: true }), "year");
    await musicResolved;

    await expect(artistRank).toHaveAttribute("data-refreshing", "true");
    await expect(artistTotals).toHaveAttribute("data-refreshing", "true");

    releaseArtistPatterns();
    await expect(artistRank).not.toHaveAttribute("data-refreshing", "true");
    await expect(artistTotals).not.toHaveAttribute("data-refreshing", "true");
    await page.unroute("**/api/v1/consultation/patterns*");
  });

  test("rapid period switching ignores stale out-of-order preferences/period responses", async ({
    archive: { page },
  }) => {
    await page.goto("/dashboard?period=all");
    await expect(page.locator("#total-listens")).toHaveText("135");

    let releaseFirstPersist;
    const firstPersistGate = new Promise((resolve) => {
      releaseFirstPersist = resolve;
    });
    let persistCount = 0;
    await page.route("**/api/v1/preferences/period", async (route) => {
      persistCount++;
      if (persistCount === 1) {
        await firstPersistGate;
      }
      await route.continue();
    });

    await chooseOption(page.getByLabel("Period", { exact: true }), "week");
    const secondPersistDone = page.waitForResponse(
      (res) =>
        res.url().includes("/api/v1/preferences/period") &&
        res.request().postData()?.includes('"month"'),
    );
    await chooseOption(page.getByLabel("Period", { exact: true }), "month");
    await secondPersistDone;

    // Release the stale first response ("week") after "month" already succeeded.
    releaseFirstPersist();
    await page.waitForTimeout(150);

    await expect(page.getByLabel("Period", { exact: true })).toContainText(
      /This month|Month/i,
    );
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("scrobbl:selected-period") || "null"),
    );
    expect(stored?.period).toBe("month");
    await page.unroute("**/api/v1/preferences/period");
  });
});
