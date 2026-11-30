const { chooseOption, settleDisclosure } = require("./controls.cjs");
const { test: base, expect } = require("@playwright/test");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const net = require("node:net");
const test = base.extend({
  auditApp: [
    async ({ playwright }, use) => {
      const directory = await mkdtemp(join(tmpdir(), "scrobbl-gui-"));
      const socket = net.createServer();
      socket.listen(0, "127.0.0.1");
      await once(socket, "listening");
      const port = socket.address().port;
      await new Promise((resolve) => socket.close(resolve));
      const baseURL = `http://127.0.0.1:${port}`;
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
            SCROBBL_EXTERNAL_ORIGIN: baseURL,
            SPOTIFY_CLIENT_ID: "",
            SPOTIFY_CLIENT_SECRET: "",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let logs = "";
      child.stdout.on("data", (chunk) => (logs += chunk));
      child.stderr.on("data", (chunk) => (logs += chunk));
      const request = await playwright.request.newContext({ baseURL });
      try {
        await expect
          .poll(
            async () => {
              if (child.exitCode !== null) throw new Error(logs);
              try {
                const bootRes = await request.get("/api/boot-status");
                if (bootRes.status() === 200) {
                  const b = await bootRes.json();
                  return b.ready ? 200 : 0;
                }
                return (await request.get("/healthz")).status();
              } catch {
                return 0;
              }
            },
            { timeout: 20000 },
          )
          .toBe(200);
        const session = await (
          await request.post("/api/setup", {
            data: {
              username: "owner",
              password: "a local browser test password 7!",
            },
            headers: { Origin: baseURL },
          })
        ).json();
        // This suite exercises the GUI, not public services. Keep its queue
        // deterministic and avoid one external lookup per isolated test archive.
        const providers = await (
          await request.get("/api/v1/artwork-providers")
        ).json();
        expect(providers.providers).toBeDefined();
        const savedProviders = await request.post("/api/v1/artwork-providers", {
          data: {
            ...providers,
            providers: providers.providers.map((p) => ({
              ...p,
              enabled: false,
            })),
          },
          headers: { Origin: baseURL, "X-CSRF-Token": session.csrf },
        });
        expect(savedProviders.ok()).toBeTruthy();
        const received = await (
          await request.post("/api/import/spotify", {
            headers: { Origin: baseURL, "X-CSRF-Token": session.csrf },
            multipart: {
              files: {
                name: "seed.json",
                mimeType: "application/json",
                buffer: Buffer.from(
                  JSON.stringify([
                    {
                      ts: "2025-05-01T12:03:00Z",
                      ms_played: 180000,
                      master_metadata_track_name: "Seed song",
                      master_metadata_album_artist_name: "Seed artist",
                      master_metadata_album_album_name: "Seed album",
                      spotify_track_uri: "spotify:track:0000000000000000000088",
                      platform: "Android app",
                      conn_country: "IT",
                      shuffle: false,
                      offline: false,
                      skipped: false,
                      reason_end: "trackdone",
                    },
                  ]),
                ),
              },
            },
          })
        ).json();
        await expect
          .poll(
            async () =>
              (
                await (
                  await request.get(`/api/v1/activities/${received.job_id}`)
                ).json()
              ).activity.state,
          )
          .toBe("completed");
        await use(baseURL);
      } finally {
        await request.dispose();
        if (child.exitCode === null) {
          const stopped = once(child, "exit");
          child.kill("SIGINT");
          await stopped;
        }
        await rm(directory, { recursive: true, force: true });
      }
    },
    { scope: "test" },
  ],
  baseURL: async ({ auditApp }, use) => use(auditApp),
});

test.describe.configure({ mode: "parallel" });

test("artwork preview uses a revocable blob URL without interpreting the filename as HTML", async ({
  page,
}) => {
  await login(page);
  await page.addInitScript(() => {
    window.revokedPreviewUrls = [];
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url) => {
      window.revokedPreviewUrls.push(url);
      revoke.call(URL, url);
    };
  });
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.goto(`/music/artists/${archive.rankings.artists[0].id}/edit`);
  const upload = page.getByLabel("Upload an image");
  await upload.setInputFiles({
    name: '<img src=x onerror="window.previewInjected=true">.png',
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  const preview = page.getByRole("img", { name: "Selected image preview" });
  await expect(preview).toHaveAttribute("src", /^blob:http:\/\/127\.0\.0\.1:/);
  await expect.poll(() => preview.evaluate((img) => img.naturalWidth)).toBe(1);
  expect(await page.locator("img[onerror]").count()).toBe(0);
  expect(await page.evaluate(() => window.previewInjected)).toBeUndefined();
  const objectUrl = await preview.getAttribute("src");
  await upload.setInputFiles([]);
  await expect(preview).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.revokedPreviewUrls))
    .toContain(objectUrl);
});

test("rankings keep artwork square and long metadata and durations visible", async ({
  page,
  browserName,
}) => {
  await page.route("**/api/v1/artwork/**", (route) => {
    if (route.request().url().includes("/credit"))
      return route.fulfill({ json: null });
    return route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="600"><rect width="300" height="600" fill="#687f9c"/><circle cx="150" cy="300" r="120" fill="#d8c78c"/></svg>',
    });
  });
  await page.route("**/api/v1/consultation/rankings/*?*", async (route) => {
    const data = await (await route.fetch()).json();
    data.items = Array.from({ length: 3 }, (_, index) => ({
      ...data.items[0],
      id: `ranking-polish-${index}`,
      position: index + 100,
      name: "A long title with an anniversary edition and additional recordings",
      subtitle: "An artist with a long name and a featured collaborator",
      cover_url: index === 2 ? null : `/api/v1/artwork/albums/polish-${index}`,
      plays: 1234567,
      actual_ms: 1234567890,
      estimated_ms: 987654321,
      unknown_durations: 12345,
    }));
    data.total = data.items.length;
    await route.fulfill({ json: data });
  });
  await login(page, "/rankings/albums?period=all");
  const panel = page.getByRole("article", { name: "albums rankings" });
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const [view, size] of [
      ["Grid", "Small"],
      ["Grid", "Medium"],
      ["Grid", "Large"],
      ["List", null],
    ]) {
      await panel.getByRole("button", { name: view, exact: true }).click();
      if (size) {
        const smaller = panel.getByRole("button", {
          name: "Smaller cards",
          exact: true,
        });
        while (await smaller.isEnabled()) await smaller.click();
        for (
          let step = 0;
          step < ["Small", "Medium", "Large"].indexOf(size);
          step++
        )
          await panel
            .getByRole("button", { name: "Larger cards", exact: true })
            .click();
        await expect(
          panel.getByRole("status", { name: "Card size", exact: true }),
        ).toHaveText(size);
      }
      const items = panel.locator(
        view === "Grid" ? ".music-card" : ".ranking-row",
      );
      await expect(items).toHaveCount(3);
      await expect(items.first().locator("img")).toBeVisible();
      await expect(items.first().locator(".rank-metrics")).toBeVisible();
      const layout = await items.evaluateAll((nodes) =>
        nodes.map((node) => {
          const frame = node.querySelector(".cover").getBoundingClientRect();
          return {
            square: Math.abs(frame.width - frame.height) < 1,
            clipped: [
              ...node.querySelectorAll(
                ".rank-name a, .rank-name small, .rank-value",
              ),
            ].some(
              (el) =>
                el.scrollWidth > el.clientWidth + 1 ||
                el.scrollHeight > el.clientHeight + 1,
            ),
            right: node.getBoundingClientRect().right,
          };
        }),
      );
      expect(
        layout.every((item) => item.square),
        JSON.stringify(layout),
      ).toBe(true);
      expect(
        layout.some((item) => item.clipped),
        JSON.stringify(layout),
      ).toBe(false);
      expect(Math.max(...layout.map((item) => item.right))).toBeLessThanOrEqual(
        width,
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      if (size) {
        const badges = await items.evaluateAll((nodes) =>
          nodes.map((node) => {
            const cover = node.querySelector(".cover");
            const image = node.querySelector("img");
            const badge = node.querySelector(".rank-number");
            const box = badge.getBoundingClientRect();
            // Hit testing with pointer events enabled verifies the actual paint order.
            badge.style.pointerEvents = "auto";
            const top = document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
            badge.style.removeProperty("pointer-events");
            return {
              round: getComputedStyle(cover).borderRadius === "50%",
              fillsCircle:
                !image || getComputedStyle(image).objectFit === "cover",
              clipped: badge.scrollWidth > badge.clientWidth,
              onTop: box.bottom > innerHeight || box.y < 0 || top === badge,
            };
          }),
        );
        expect(
          badges.every(
            (badge) =>
              badge.round && badge.fillsCircle && !badge.clipped && badge.onTop,
          ),
          JSON.stringify(badges),
        ).toBe(true);
      }
      await page.screenshot({
        path: `test-results/rankings-polish-${browserName}-${width}-${view.toLowerCase()}${size ? "-" + size.toLowerCase() : ""}.png`,
        fullPage: true,
        animations: "disabled",
      });
    }
  }
});

async function login(page, path = "/dashboard") {
  const session = await (await page.request.get("/api/session")).json();
  await page.goto(path);
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page
    .getByLabel("Password", { exact: true })
    .fill("a local browser test password 7!");
  if (session.setup_required)
    await page
      .getByLabel("Confirm password")
      .fill("a local browser test password 7!");
  await page
    .getByRole("button", {
      name: session.setup_required ? "Create your archive" : "Sign in",
      exact: true,
    })
    .click();
  await expect(page.locator("#main")).toBeVisible({ timeout: 15000 });
}

test("mobile forms and history separators stay inside their panels", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await login(page, "/settings/data");
  await page.route("**/api/history?*", async (route) => {
    const data = await (await route.fetch()).json();
    data.items = Array.from({ length: 3 }, (_, i) => ({
      ...data.items[0],
      id: `mobile-listen-${i}`,
      title: "A long song title that should wrap within the history panel",
      timezone: "America/Argentina/Buenos_Aires",
    }));
    data.total = 3;
    await route.fulfill({ json: data });
  });
  for (const path of [
    "/settings/data",
    "/settings/api-keys",
    "/history?period=all",
  ]) {
    await page.goto(path);
    await expect(page.locator("#main")).toBeVisible();
    for (const input of await page
      .locator(
        'input[type="date"]:visible, input[type="datetime-local"]:visible',
      )
      .all()) {
      await input.fill(
        (await input.getAttribute("type")) === "date"
          ? "2025-05-01"
          : "2026-12-01T12:00",
      );
    }
    if (path.startsWith("/history"))
      await expect(
        page.locator("#history-list .listen-row").first(),
      ).toBeVisible();
    const escaped = await page
      .locator(
        "#main input, #history-list .listen-row, #history-list .listen-main > div",
      )
      .evaluateAll((nodes) =>
        nodes.flatMap((node) => {
          const panel = node.closest(".panel");
          if (!panel || !node.getClientRects().length) return [];
          const box = node.getBoundingClientRect(),
            bounds = panel.getBoundingClientRect();
          return box.right > bounds.right + 1 || box.left < bounds.left - 1
            ? [node.outerHTML.slice(0, 180)]
            : [];
        }),
      );
    expect(escaped, path).toEqual([]);
    await page.screenshot({
      path: `test-results/mobile-${browserName}-${path.split("/")[2] || "history"}.png`,
      fullPage: true,
    });
  }
});

test("mobile hourly pattern labels remain readable without split digits", async ({
  page,
  browserName,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.route("**/api/v1/consultation/patterns?*", async (route) => {
    const data = await (await route.fetch()).json();
    data.series.hours = data.series.hours.map((bin, i) => ({
      ...bin,
      count: ((i % 6) + 1) * 125,
    }));
    data.total = data.series.hours.reduce((sum, bin) => sum + bin.count, 0);
    await route.fulfill({ json: data });
  });
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(
    `/music/artists/${archive.rankings.artists[0].id}?period=all`,
  );
  const labels = page.locator(".pattern-temporal .pattern-label");
  await expect(labels).toHaveCount(24);
  const wrapped = await labels.evaluateAll((nodes) =>
    nodes
      .filter(
        (node) =>
          node.getBoundingClientRect().height >
          parseFloat(getComputedStyle(node).lineHeight) + 1,
      )
      .map((node) => node.textContent),
  );
  expect(wrapped).toEqual([]);
  await page.locator(".pattern-temporal .pattern-row").nth(17).focus();
  await expect(page.locator(".pattern-readout")).toContainText("17:00");
  await page.screenshot({
    path: `test-results/mobile-${browserName}-patterns.png`,
    fullPage: true,
  });
  await page.locator(".listening-patterns").screenshot({
    path: `test-results/mobile-${browserName}-pattern-detail.png`,
  });
  const historyTitle = page.locator(".embedded-history .listen-title").first();
  expect((await historyTitle.boundingBox()).width).toBeGreaterThan(100);
  // Rows are separated by their own card; there is no divider under each one.
  const dividers = await page
    .locator(".listen-context .listen-main")
    .evaluateAll(
      (nodes) =>
        nodes.filter((node) => {
          const content = getComputedStyle(node, "::after").content;
          return content !== "none" && content !== "normal";
        }).length,
    );
  expect(dividers).toBe(0);
  const historyRow = page.locator(".embedded-history .listen-row").first();
  const [cover, title] = await Promise.all([
    historyRow.locator(".cover").boundingBox(),
    historyRow.locator(".listen-title").boundingBox(),
  ]);
  expect(title.x).toBeGreaterThanOrEqual(cover.x + cover.width + 8);
});

test("mobile ranking controls use the available width and keep search on one row", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "/rankings/artists?period=all");
  const search = page.locator(".ranking-toolbar .search-inline");
  const input = await search.getByRole("searchbox").boundingBox();
  const button = await search.getByRole("button").boundingBox();
  expect(Math.abs(input.y - button.y)).toBeLessThan(1);
  const toggle = page.getByRole("group", { name: "Ranking view", exact: true });
  const toolbar = await page.locator(".ranking-toolbar").boundingBox();
  expect(
    Math.abs((await toggle.boundingBox()).width - toolbar.width),
  ).toBeLessThan(1);
  await page
    .locator(".rankings-panel")
    .screenshot({ path: `test-results/mobile-${browserName}-rankings.png` });
});

test.describe("now playing disclosure", () => {
  test.use({ hasTouch: true });
  test("now playing compacts on mobile and retains the choice across updates", async ({
    page,
    browserName,
  }) => {
    await page.route("**/api/spotify/status", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        json: {
          ...(await response.json()),
          connected: true,
          now_playing_seconds: 1,
        },
      });
    });
    let title = "Song without artwork";
    await page.route("**/api/spotify/now-playing", (route) =>
      route.fulfill({
        json: title
          ? {
              title,
              artists: [{ id: "artist", name: "Artist" }],
              album: "Album",
              cover_url: null,
              duration_ms: 180000,
              progress_ms: 45000,
              response_received_at_ms: Date.now(),
              observed_at_ms: Date.now(),
            }
          : null,
      }),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page);
    await page
      .getByRole("button", { name: "Open navigation", exact: true })
      .click();
    const widget = page.locator(".sidebar-now");
    await expect(
      widget.getByRole("link", { name: title, exact: true }),
    ).toBeVisible();
    const toggle = widget.getByRole("button", {
      name: "Collapse now playing",
      exact: true,
    });
    await expect(toggle).toBeVisible();
    expect((await widget.boundingBox()).height).toBeLessThan(175);
    await widget.screenshot({
      path: `test-results/mobile-${browserName}-now-expanded.png`,
    });
    await toggle.tap();
    const expand = widget.getByRole("button", {
      name: "Expand now playing",
      exact: true,
    });
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expect(widget.getByRole("progressbar")).toBeHidden();
    await expect(widget.getByRole("link", { name: title })).toBeVisible();
    await expect(widget.locator(".playback-copy > span")).toBeHidden();
    title = "Next song";
    await expect(widget).toContainText(title);
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await page.reload();
    await page
      .getByRole("button", { name: "Open navigation", exact: true })
      .click();
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await widget.screenshot({
      path: `test-results/mobile-${browserName}-now-collapsed.png`,
    });
    title = "";
    await expect(widget).toContainText("Nothing playing");
    await expand.press("Space");
    await expect(
      widget.getByRole("button", { name: "Collapse now playing", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    await widget
      .getByRole("button", { name: "Collapse now playing", exact: true })
      .press("Enter");
    await expect(expand).toHaveAttribute("aria-expanded", "false");
  });

  test("mobile drawer allows expanding now playing artwork and scrolls smoothly (#136)", async ({
    page,
    browserName,
  }) => {
    await page.route("**/api/spotify/status", async (route) => {
      try {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({
          json: { ...body, connected: true, now_playing_seconds: 1 },
        });
      } catch {
        // The page can navigate or close while the request is in flight.
        await route.abort().catch(() => {});
      }
    });
    await page.route("**/api/v1/artwork/albums/sidebar*", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#7c9bac"/></svg>',
      }),
    );
    await page.route("**/api/spotify/now-playing", (route) =>
      route.fulfill({
        json: {
          title: "Track with artwork",
          artists: [{ id: "artist-1", name: "Featured Artist" }],
          album: "Featured Album",
          cover_url: "/api/v1/artwork/albums/sidebar",
          spotify_url: "https://open.spotify.com/track/123",
          duration_ms: 210000,
          progress_ms: 60000,
          response_received_at_ms: Date.now(),
          observed_at_ms: Date.now(),
        },
      }),
    );

    await login(page);

    // Test on both mobile (< 600px) and tablet/drawer (< 900px) viewports
    for (const width of [390, 768]) {
      await page.setViewportSize({ width, height: 667 });
      await page.evaluate(() => document.fonts.ready);

      // Open navigation drawer
      const openMenuBtn = page.getByRole("button", {
        name: "Open navigation",
        exact: true,
      });
      await openMenuBtn.click();

      const sidebar = page.locator(".sidebar");
      await expect(sidebar).toBeVisible();

      const widget = sidebar.locator(".sidebar-now");
      await expect(
        widget.getByRole("link", { name: "Track with artwork" }),
      ).toBeVisible();

      // The artwork expansion toggle should be visible and have touch target >= 44x44
      const artworkToggle = widget.getByRole("button", {
        name: "Expand now playing artwork",
        exact: true,
      });
      await expect(artworkToggle).toBeVisible();
      const toggleBox = await artworkToggle.boundingBox();
      expect(Math.round(toggleBox.width)).toBeGreaterThanOrEqual(44);
      expect(Math.round(toggleBox.height)).toBeGreaterThanOrEqual(44);

      // Expand the artwork
      await artworkToggle.click();

      // Check expanded artwork is visible and large cover is shown
      await expect(
        widget.getByRole("button", {
          name: "Collapse now playing artwork",
          exact: true,
        }),
      ).toBeVisible();
      const expandedCover = widget.locator(
        ".now-artwork-expansion .cover.large",
      );
      await expect(expandedCover).toBeVisible();
      const coverBox = await expandedCover.boundingBox();
      expect(coverBox.width).toBeGreaterThan(150);

      // Verify sidebar has vertical scroll (scrollHeight > clientHeight) and scrolls
      const canScroll = await sidebar.evaluate((el) => {
        return el.scrollHeight > el.clientHeight;
      });
      expect(canScroll).toBe(true);

      // Scroll down inside the sidebar
      await sidebar.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const scrolledTop = await sidebar.evaluate((el) => el.scrollTop);
      expect(scrolledTop).toBeGreaterThan(0);

      // Ensure navigation links remain reachable
      const settingsLink = sidebar.getByRole("link", { name: "Settings" });
      await expect(settingsLink).toBeAttached();

      // Collapse artwork back
      const collapseToggle = widget.getByRole("button", {
        name: "Collapse now playing artwork",
        exact: true,
      });
      await collapseToggle.click();
      await expect(expandedCover).toBeHidden();

      // Close the drawer
      await sidebar
        .getByRole("button", { name: "Close navigation", exact: true })
        .click();
      await expect(sidebar).toBeHidden();
    }
  });
});

test("music listening patterns switch within one compact chart and header filters match action widths", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page);
  await page.route("**/api/v1/library/*/*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      json: {
        ...(await response.json()),
        spotify_url: "https://open.spotify.com/track/0000000000000000000088",
      },
    });
  });
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  for (const kind of ["artists", "albums", "tracks"]) {
    await page.goto(
      `/music/${kind}/${archive.rankings[kind][0].id}?period=all`,
    );
    const cover = page.locator(".music-heading > .cover");
    await expect(cover).toBeVisible();
    await expect
      .poll(() =>
        cover.evaluate((node) => {
          const main = document.querySelector("#main");
          return Math.abs(
            node.getBoundingClientRect().top -
              main.getBoundingClientRect().top -
              parseFloat(getComputedStyle(main).paddingTop),
          );
        }),
      )
      .toBeLessThan(1);
    await expect(page.locator(".music-actions > a")).toHaveCount(2);
    await expect(
      page.getByRole("link", { name: /Edit details/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Customize .* template/ }),
    ).toBeVisible();
    // One toolbar: every action has the same height and the selects close the
    // header at the bottom edge of the cover.
    await expect
      .poll(() =>
        cover.evaluate((node) => {
          const controls = node.parentElement.querySelectorAll(
            ".music-period .select-control",
          );
          return Math.max(
            ...Array.from(controls, (control) =>
              Math.abs(
                node.getBoundingClientRect().bottom -
                  control.getBoundingClientRect().bottom,
              ),
            ),
          );
        }),
      )
      .toBeLessThan(1);
    await expect
      .poll(async () => {
        const heights = await page
          .locator(".music-actions > a, .music-actions > button")
          .evaluateAll((nodes) =>
            nodes.map((n) => Math.round(n.getBoundingClientRect().height)),
          );
        return new Set(heights).size;
      })
      .toBe(1);
    const chart = page.getByRole("article", {
      name: "Listening patterns",
      exact: true,
    });
    await expect(chart).toContainText("1 listens");
    await expect(chart.getByRole("listitem")).toHaveCount(24);
    expect((await chart.boundingBox()).height).toBeLessThan(450);
    await chooseOption(chart.getByRole("combobox"), "devices");
    await expect(chart.getByRole("listitem")).toHaveAccessibleName(
      "Android app: 1 listens",
    );
    await chooseOption(chart.getByRole("combobox"), "shuffle");
    await expect(chart.getByRole("listitem")).toHaveAccessibleName(
      "No: 1 listens",
    );
    await chooseOption(chart.getByRole("combobox"), "weekdays");
    await expect(chart.getByRole("listitem")).toHaveCount(7);
    if (kind === "tracks") {
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
        window.scrollTo(0, 0);
      });
      await page.screenshot({
        path: `test-results/gui-listening-patterns-${browserName}.png`,
        fullPage: true,
        animations: "disabled",
      });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
});

test("owner account menu saves a private photo and password and moves sign out from the sidebar", async ({
  page,
  browserName,
}) => {
  await login(page);
  const trigger = page.getByRole("button", {
    name: "Account menu",
    exact: true,
  });
  await expect(
    page.locator(".sidebar-bottom").getByRole("button", { name: "Sign out" }),
  ).toHaveCount(0);
  await trigger.click();
  await expect(
    page.getByRole("navigation", { name: "Account actions" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.screenshot({
    path: `test-results/gui-account-menu-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("link", { name: "Account settings", exact: true })
    .click();
  await expect(page.getByLabel("Username", { exact: true })).toHaveValue(
    "owner",
  );
  await page
    .getByLabel("Display name", { exact: true })
    .fill("My music profile");
  await page.getByRole("button", { name: "Save profile", exact: true }).click();
  await expect(page.getByLabel("Profile photo", { exact: true })).toBeEnabled();
  const largePhoto = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1024;
      canvas.height = 1024;
      const context = canvas.getContext("2d");
      const image = context.createImageData(1024, 1024);
      for (let i = 0; i < image.data.length; i += 65536)
        crypto.getRandomValues(image.data.subarray(i, i + 65536));
      context.putImageData(image, 0, 0);
      return canvas.toDataURL("image/png").split(",")[1];
    }),
    "base64",
  );
  expect(largePhoto.length).toBeGreaterThan(1024 * 1024);
  await page.getByLabel("Profile photo", { exact: true }).setInputFiles({
    name: "profile.png",
    mimeType: "image/png",
    buffer: largePhoto,
  });
  await expect(page.locator(".account-avatar.large img")).toBeVisible();
  await expect(trigger.locator("img")).toBeVisible();
  await expect
    .poll(() => trigger.locator("img").evaluate((image) => image.naturalWidth))
    .toBe(512);
  await page.reload();
  await expect(page.getByLabel("Display name", { exact: true })).toHaveValue(
    "My music profile",
  );
  await expect(trigger.locator("img")).toBeVisible();
  await page.screenshot({
    path: `test-results/gui-account-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByLabel("Current password", { exact: true })
    .fill("wrong password");
  await page
    .getByLabel("New password", { exact: true })
    .fill("new personal music pass 9!");
  await page
    .getByLabel("Confirm new password", { exact: true })
    .fill("new personal music pass 9!");
  await page
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  await expect(
    page.getByText("The current password is incorrect.", { exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("Current password", { exact: true })
    .fill("a local browser test password 7!");
  await page
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  await expect(
    page.getByLabel("Current password", { exact: true }),
  ).toHaveValue("");
  await page.getByRole("button", { name: "Remove photo", exact: true }).click();
  await expect(trigger.locator("img")).toHaveCount(0);
  await trigger.click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page
    .getByLabel("Password", { exact: true })
    .fill("new personal music pass 9!");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(trigger).toBeVisible();
});

test("application controls restart the disposable app and stop only its process", async ({
  page,
}) => {
  await login(page, "/settings/application");
  const original = await (await page.request.get("/api/v1/application")).json();
  await page
    .getByRole("button", { name: "Restart application", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(
    (await (await page.request.get("/api/v1/application")).json()).boot_id,
  ).toBe(original.boot_id);
  await page
    .getByRole("button", { name: "Restart application", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Restart now", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "scrobbl.rs has restarted",
    { timeout: 30000 },
  );
  const restarted = await (
    await page.request.get("/api/v1/application")
  ).json();
  expect(restarted.boot_id).not.toBe(original.boot_id);
  expect(
    (await (await page.request.get("/api/dashboard?period=all")).json()).totals
      .listens,
  ).toBe(1);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: "Stop application", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Stop now", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Stop accepted");
  await expect
    .poll(async () => {
      try {
        return (await page.request.get("/healthz", { timeout: 1000 })).ok();
      } catch {
        return false;
      }
    })
    .toBe(false);
});

test("ranking metrics share type size and emphasize the chosen comparison measure", async ({
  page,
  browserName,
}) => {
  await login(page);
  async function verify(byTime) {
    const rows = page.locator(".rank-metrics");
    await expect(rows.first()).toBeVisible();
    for (const row of await rows.all()) {
      await expect(row.locator(".rank-separator")).toHaveText("·");
      await expect(row.locator("strong")).toHaveClass(
        byTime ? "rank-time" : "rank-plays",
      );
      const styles = await row.evaluate((node) => {
        const plays = getComputedStyle(node.querySelector(".rank-plays"));
        const time = getComputedStyle(node.querySelector(".rank-time"));
        return {
          playsSize: plays.fontSize,
          timeSize: time.fontSize,
          playsWeight: Number(plays.fontWeight),
          timeWeight: Number(time.fontWeight),
        };
      });
      expect(styles.playsSize).toBe(styles.timeSize);
      expect(byTime ? styles.timeWeight : styles.playsWeight).toBeGreaterThan(
        byTime ? styles.playsWeight : styles.timeWeight,
      );
    }
  }
  await verify(false);
  await chooseOption(page.getByLabel("Rank by", { exact: true }), "time");
  await verify(true);
  await page.screenshot({
    path: `test-results/gui-rank-metrics-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  for (const kind of ["artists", "albums", "tracks"]) {
    await page.goto(`/rankings/${kind}?sort=time`);
    await verify(true);
    await page.getByRole("button", { name: "Grid", exact: true }).click();
    await verify(true);
    await chooseOption(page.getByLabel("Rank by", { exact: true }), "plays");
    await verify(false);
  }
});

test("album tracks scroll inside their card without pagination or missing later results", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  let seed;
  await page.route(
    "**/api/v1/consultation/rankings/tracks?*",
    async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      const pageNumber = Number(
        new URL(route.request().url()).searchParams.get("page"),
      );
      seed ??= data.items[0];
      await route.fulfill({
        json: {
          ...data,
          total: 40,
          page: pageNumber,
          page_size: 20,
          items: Array.from({ length: 20 }, (_, i) => ({
            ...seed,
            id: `album-track-${(pageNumber - 1) * 20 + i}`,
            name: `Album track ${(pageNumber - 1) * 20 + i + 1}`,
            position: (pageNumber - 1) * 20 + i + 1,
          })),
        },
      });
    },
  );
  await page.goto(
    `/music/albums/${archive.rankings.albums[0].id}?tracks_page=2`,
  );
  const card = page.getByRole("article", { name: "tracks rankings" });
  await expect(card.locator(".ranking-row")).toHaveCount(40);
  await expect(
    card.getByRole("button", { name: "Next", exact: true }),
  ).toHaveCount(0);
  await expect(card.getByText("Results per page", { exact: true })).toHaveCount(
    0,
  );
  for (const view of ["List", "Grid"]) {
    await card.getByRole("button", { name: view, exact: true }).click();
    const results = card.locator(".ranking-results");
    await results.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        results.evaluate((node) => node.scrollHeight > node.clientHeight),
      )
      .toBe(true);
    await results.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(
      card.getByText("Album track 40", { exact: true }),
    ).toBeInViewport();
  }
});

test("review controls share a row and automatic review collapses with aligned animated content", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page, "/review");
  const automatic = page.getByRole("region", {
    name: "Automatic duplicate review",
  });
  const summary = automatic.locator(":scope > summary");
  await expect(automatic).not.toHaveAttribute("open");
  await expect(summary).toContainText("Nothing to resolve");
  const collapsed = await automatic.boundingBox();
  expect(collapsed.height).toBeLessThan(80);
  const views = await page
    .getByRole("group", { name: "Review views" })
    .boundingBox();
  const refresh = await page
    .getByRole("button", { name: "Refresh review", exact: true })
    .boundingBox();
  expect(
    Math.abs(views.y + views.height / 2 - refresh.y - refresh.height / 2),
  ).toBeLessThan(1);
  const timings = await summary.evaluate((node) => {
    node.click();
    return node.parentElement
      .getAnimations()
      .map((animation) => animation.effect.getTiming().duration);
  });
  expect(timings).toContain(160);
  await expect(
    automatic.locator(".automatic-review-body > p").first(),
  ).toBeVisible();
  await expect
    .poll(async () => (await automatic.boundingBox()).height)
    .toBeGreaterThan(collapsed.height + 80);
  const positions = await automatic.evaluate((node) =>
    [
      node.querySelector("summary h2"),
      node.querySelector(".automatic-review-body > p"),
      node.querySelector(".review-actions [role=status]"),
    ].map((element) => element.getBoundingClientRect().x),
  );
  expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(1);
  await summary.click();
  await expect(automatic).not.toHaveAttribute("open");
  await page.screenshot({
    path: `test-results/gui-review-compact-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(automatic).toHaveAttribute("open");
  expect(await automatic.evaluate((node) => node.getAnimations().length)).toBe(
    0,
  );
  await page.keyboard.press("Enter");
  await expect(automatic).not.toHaveAttribute("open");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `test-results/gui-review-compact-mobile-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
});

test("music page back preserves source filters across child filters reload and forward navigation", async ({
  page,
  browserName,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  const artistURL = `/music/artists/${archive.rankings.artists[0].id}?period=all&sort=time`;
  await page.goto(artistURL);
  await page
    .getByRole("article", { name: "albums rankings" })
    .getByRole("link", { name: "Seed album", exact: true })
    .click();
  await expect(page).toHaveURL(/\/music\/albums\//);
  const backBox = await page
    .getByRole("button", { name: "Back", exact: true })
    .boundingBox();
  const coverBox = await page.locator(".music-heading > .cover").boundingBox();
  const headingBox = await page.locator(".music-heading").boundingBox();
  expect(Math.abs(backBox.y - coverBox.y)).toBeLessThan(1);
  // Back sits on the title's row at the right edge, so it never pushes the
  // title down.
  const titleBox = await page.locator(".music-heading h1").boundingBox();
  expect(backBox.x).toBeGreaterThan(titleBox.x + titleBox.width);
  expect(backBox.x + backBox.width).toBeGreaterThan(
    headingBox.x + headingBox.width / 2,
  );
  expect(titleBox.y).toBeLessThan(backBox.y + backBox.height);
  await page.screenshot({
    path: `test-results/gui-music-back-right-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  const albumURL = page.url();
  await chooseOption(
    page.locator(".music-period [role=combobox]").first(),
    "year",
  );
  await page.reload();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp(artistURL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$"),
  );
  await expect(page.locator(".music-heading h1")).toContainText("Seed artist");
  await page.goForward();
  await expect(page).toHaveURL(albumURL);
  await page
    .getByRole("article", { name: "tracks rankings" })
    .getByRole("link", { name: "Seed song", exact: true })
    .click();
  await expect(page).toHaveURL(/\/music\/tracks\//);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(albumURL);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator(".music-heading h1")).toContainText("Seed artist");
  await page.goto(`/music/albums/${archive.rankings.albums[0].id}?period=all`);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/rankings\/albums\?period=all$/);
});

test("duplicate review uses the action button style and reports a quiet link", async ({
  page,
}) => {
  await login(page, "/history?period=all");
  const review = page.getByRole("link", {
    name: "Review possible duplicates",
    exact: true,
  });
  await expect(review).toHaveClass(/button secondary/);
  const status = await (await page.request.get("/api/spotify/status")).json();
  await page.route("**/api/spotify/status", (route) =>
    route.fulfill({
      json: { ...status, configured: true, connected: true, review_count: 470 },
    }),
  );
  await page.goto("/settings/connections");
  if ((await page.locator(".spotify-card > summary").count()) > 0) {
    await page.locator(".spotify-card > summary").click();
  }
  const reports = page.getByRole("link", {
    name: "Collection and import reports",
    exact: true,
  });
  const monitor = page
    .locator(".connection-monitor, .connection-diagnostics")
    .filter({ has: reports });
  if (
    (await monitor.count()) > 0 &&
    (await monitor.locator(":scope > summary").count()) > 0 &&
    (await monitor.getAttribute("open")) === null
  )
    await monitor.locator(":scope > summary").click();
  // The duplicate review is an action; the reports link is quiet navigation
  // beside the diagnostics heading. Neither is underlined.
  await expect(review).toBeVisible();
  await expect(review).toHaveClass(/button secondary/);
  await expect(reports).toBeVisible();
  await expect(reports).toHaveClass(/text-link/);
  for (const link of [reports, review])
    await expect(link).toHaveCSS("text-decoration-line", "none");
});

test("custom dropdowns support keyboard and mobile categories while grid controls stay stable", async ({
  page,
  browserName,
}) => {
  await login(page, "/settings/appearance");
  const theme = page.getByRole("combobox", { name: "Theme", exact: true });
  await theme.focus();
  await theme.press("Enter");
  await expect(
    page.getByRole("listbox", { name: "Theme options" }),
  ).toBeVisible();
  await theme.press("End");
  await theme.press("Enter");
  await expect(theme).toHaveAttribute("data-value", "dark");
  await theme.press("Enter");
  await theme.press("Home");
  await theme.press("Escape");
  await expect(theme).toHaveAttribute("data-value", "dark");
  await expect(theme).toBeFocused();
  await theme.press("Enter");
  await page.getByRole("heading", { name: "Appearance", exact: true }).click();
  await expect(theme).toHaveAttribute("aria-expanded", "false");
  expect(await page.locator("select").count()).toBe(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const category = page.getByRole("combobox", { name: "Settings section" });
  await expect(category).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Settings sections" }),
  ).not.toBeVisible();
  await chooseOption(category, "connections");
  await expect(page).toHaveURL(/settings\/connections/);
  await page.screenshot({
    path: `test-results/gui-ninth-settings-mobile-${browserName}.png`,
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/rankings/albums?period=all");
  const panel = page.locator(".rankings-panel").first();
  const toolbar = page.locator(".ranking-toolbar").first();
  const before = await toolbar.boundingBox();
  await page.getByRole("button", { name: "Grid", exact: true }).first().click();
  const after = await toolbar.boundingBox();
  expect(Math.abs(before.height - after.height)).toBeLessThan(1);
  const search = toolbar.getByRole("searchbox", { name: "Search rankings" });
  await expect(search).toBeVisible();
  const arrow = page.getByRole("button", { name: /Collapse sidebar/ });
  if (await arrow.count()) {
    const icon = arrow.locator(".material-icons-outlined"),
      initial = await icon.boundingBox();
    await arrow.hover();
    await expect
      .poll(async () => Math.abs((await icon.boundingBox()).x - initial.x))
      .toBeLessThan(0.1);
  }
  await page.screenshot({
    path: `test-results/gui-ninth-grid-${browserName}.png`,
    fullPage: true,
  });
});

test("custom categories and long option lists respond to touch without leaving the viewport", async ({
  page,
  browser,
  browserName,
  auditApp,
}) => {
  await login(page, "/settings/general");
  const touchContext = await browser.newContext({
    hasTouch: true,
    viewport: { width: 390, height: 640 },
    baseURL: auditApp,
    storageState: await page.context().storageState(),
  });
  try {
    const touch = await touchContext.newPage();
    await touch.goto("/settings/general");
    const category = touch.getByRole("combobox", {
      name: "Settings section",
      exact: true,
    });
    await category.tap();
    const options = touch.getByRole("listbox", {
      name: "Settings section options",
      exact: true,
    });
    await expect(options).toBeVisible();
    await touch.screenshot({
      path: `test-results/gui-ninth-dropdown-touch-${browserName}.png`,
      fullPage: false,
    });
    await options
      .getByRole("option", { name: "Appearance", exact: true })
      .tap();
    await expect(touch).toHaveURL(/settings\/appearance/);
    await expect(category).toHaveAttribute("data-value", "appearance");
    await category.tap();
    await touch.getByRole("heading", { name: "Settings & connections." }).tap();
    await expect(category).toHaveAttribute("aria-expanded", "false");
    await touch.goto("/settings/general");
    const zone = touch.getByRole("combobox", {
      name: "Time zone",
      exact: true,
    });
    await zone.fill("Europe/");
    await touch
      .getByRole("listbox", { name: "Time zone options", exact: true })
      .getByRole("option", { name: "Europe/Rome", exact: true })
      .tap();
    await expect(zone).toHaveValue("Europe/Rome");
    await touch.goto("/dashboard?period=all");
    const period = touch.getByRole("combobox", { name: "Period", exact: true });
    await period.tap();
    const list = touch.getByRole("listbox", {
      name: "Period options",
      exact: true,
    });
    const bounds = await list.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390.01);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(640.01);
    await list.getByRole("option", { name: "Custom dates", exact: true }).tap();
    await expect(period).toHaveAttribute("data-value", "custom");
    expect(
      await touch.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  } finally {
    await touchContext.close();
  }
});

test("imports complete missing artwork on the server with persistent progress", async ({
  page,
  browser,
  auditApp,
  browserName,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page, "/activities");
  let job;
  await expect
    .poll(async () => {
      const jobs = await (await page.request.get("/api/v1/activities")).json();
      job = jobs.find((item) => item.kind === "artwork");
      return job?.state;
    })
    .toBe("completed");
  expect(job.expected_rows).toBe(2);
  await page.goto(`/activities/${job.id}`);
  await expect(
    page.getByRole("heading", {
      name: "Download library artwork",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator(".activity-detail")).toContainText(
    "2 images checked",
  );
  await expect(page.locator(".activity-detail")).not.toContainText(
    "Seed album",
  );
  await expect(page.locator(".activity-detail")).not.toContainText(
    "Seed artist",
  );
  expect(
    (await (await page.request.get(`/api/v1/activities/${job.id}`)).json())
      .members,
  ).toHaveLength(2);
  await expect(
    page.getByRole("button", { name: "Cancel downloads", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: `test-results/gui-ninth-artwork-queue-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  const state = await page.context().storageState();
  await page.close();
  const reopened = await browser.newContext({
    baseURL: auditApp,
    storageState: state,
  });
  try {
    const resumed = await reopened.newPage();
    await resumed.goto(`/activities/${job.id}`);
    await expect(resumed.locator(".activity-detail")).toContainText(
      "2 of 2 images checked",
    );
    expect(
      (await (await resumed.request.get(`/api/v1/activities/${job.id}`)).json())
        .members,
    ).toHaveLength(2);
  } finally {
    await reopened.close();
  }
});

test("activity automatically fits dense daily and weekly data without horizontal scrolling", async ({
  page,
  browserName,
}) => {
  let grain = "day";
  const make = () =>
    Array.from({ length: 160 }, (_, i) => {
      const start = new Date(
        Date.UTC(2020, 0, 1 + i * (grain === "week" ? 7 : 1)),
      )
        .toISOString()
        .slice(0, 10);
      return {
        start,
        through: start,
        listens: (i % 7) + 1,
        actual_ms: ((i % 7) + 1) * 60000,
        estimated_ms: 0,
        unknown_durations: 0,
        partial: false,
      };
    });
  await page.route("**/api/v1/consultation/activity?*", (route) => {
    expect(new URL(route.request().url()).searchParams.has("grain")).toBe(
      false,
    );
    return route.fulfill({
      json: {
        grain,
        buckets: make(),
        mixed_week_starts: false,
        partial: false,
      },
    });
  });
  await login(page, "/dashboard?period=all&grain=day");
  await expect(page.getByRole("combobox", { name: "Group by" })).toHaveCount(0);
  for (const kind of ["day", "week"]) {
    grain = kind;
    await page.goto(`/dashboard?period=all&grain=${kind}`);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const bars = page.locator(".chart-segment");
      await expect.poll(() => bars.count()).toBeGreaterThan(0);
      await expect
        .poll(() => bars.count())
        .toBeLessThanOrEqual(width === 390 ? 5 : 18);
      expect(
        await page
          .locator(".chart-scroll")
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      await expect
        .poll(async () =>
          page
            .locator(".chart-bar-value")
            .evaluateAll((nodes) =>
              nodes.reduce((sum, node) => sum + Number(node.textContent), 0),
            ),
        )
        .toBe(make().reduce((sum, b) => sum + b.listens, 0));
      if (kind === "week")
        await expect(bars.first().locator("small").first()).toContainText(
          /202[0-3]/,
        );
    }
  }
  await page.screenshot({
    path: `test-results/gui-ninth-auto-chart-mobile-${browserName}.png`,
    fullPage: true,
  });
});

test("duplicate indicators preserve history density and the primary divider stays anchored", async ({
  page,
}) => {
  await page.route("**/api/history?*", async (route) => {
    const data = await (await route.fetch()).json();
    if (data.items.length)
      data.items = [
        data.items[0],
        { ...data.items[0], id: "duplicate-copy", needs_review: true },
      ];
    return route.fulfill({ json: data });
  });
  await login(page, "/history?period=all");
  const rows = page.locator(".listen-row");
  await expect(rows).toHaveCount(2);
  await expect
    .poll(async () =>
      Math.abs(
        (await rows.nth(0).boundingBox()).height -
          (await rows.nth(1).boundingBox()).height,
      ),
    )
    .toBeLessThan(1.01);
  const warning = rows
    .nth(1)
    .getByRole("link", { name: "Possible duplicate — review record" });
  await warning.hover();
  await expect(
    page.getByRole("tooltip", { name: "Possible duplicate" }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/gui-ninth-history-warning.png",
    fullPage: true,
  });
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.goto("/music/albums/" + archive.rankings.albums[0].id);
  const row = page.locator(".listen-context-albums").first();
  const divider = () =>
    row.evaluate((el) => {
      const main = el.querySelector(".listen-main");
      return (main || el).getBoundingClientRect().bottom + (main ? 10 : 0);
    });
  await row.scrollIntoViewIfNeeded();
  const before = await divider();
  await row.locator("summary").click();
  await expect(row.locator("dl")).toBeVisible();
  await expect
    .poll(async () => Math.abs((await divider()) - before))
    .toBeLessThan(1);
});

test("history artwork is large and never overlaps the title", async ({
  page,
}) => {
  await login(page, "/history?period=all");
  const row = page.locator(".listen-row").first();
  await page.evaluate(() => document.fonts.ready);
  const box = await row.evaluate((el) => {
    const cover = el.querySelector(".cover").getBoundingClientRect();
    const title = el.querySelector(".listen-title").getBoundingClientRect();
    return { width: cover.width, gap: title.left - cover.right };
  });
  expect(box.width).toBeGreaterThanOrEqual(52);
  expect(box.gap).toBeGreaterThanOrEqual(8);
  await expect(page.getByText("Private archive", { exact: true })).toHaveCount(
    0,
  );
});

test("monthly charts compact quieter ranges without losing listens or drilldown", async ({
  page,
  browserName,
}) => {
  const buckets = Array.from({ length: 84 }, (_, i) => {
    const start = new Date(Date.UTC(2019, i, 1)).toISOString().slice(0, 10);
    const through = new Date(Date.UTC(2019, i + 1, 0))
      .toISOString()
      .slice(0, 10);
    const listens = i % 13 === 0 ? 0 : i === 60 ? 600 : i % 7 === 0 ? 90 : 4;
    return {
      start,
      through,
      listens,
      actual_ms: listens * 60000,
      estimated_ms: 0,
      unknown_durations: 0,
      partial: false,
    };
  });
  await page.route("**/api/v1/consultation/activity?*", (route) =>
    route.fulfill({
      json: {
        grain: "month",
        buckets,
        mixed_week_starts: false,
        partial: false,
      },
    }),
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page, "/dashboard?period=all&grain=month");
  const bars = page.locator(".chart-segment");
  await expect.poll(() => bars.count()).toBeLessThanOrEqual(18);
  await expect.poll(() => bars.count()).toBeGreaterThan(0);
  await expect
    .poll(() =>
      page
        .locator(".chart-bars")
        .evaluate((chart) =>
          Array.from(chart.querySelectorAll(".chart-bar-value")).reduce(
            (sum, el) => sum + Number(el.textContent.replaceAll(",", "")),
            0,
          ),
        ),
    )
    .toBe(buckets.reduce((sum, b) => sum + b.listens, 0));
  await expect(
    page.getByRole("link", {
      name: "2024-01-01 – 2024-01-31: 600 listens",
      exact: true,
    }),
  ).toBeVisible();
  expect(
    await page
      .locator(".chart-scroll")
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: `test-results/gui-eighth-chart-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  const grouped = page.locator('.chart-segment[href*="period=custom"]').first();
  const href = new URL(await grouped.getAttribute("href"), page.url());
  const from = href.searchParams.get("from"),
    to = href.searchParams.get("to");
  await grouped.click();
  await expect(page).toHaveURL(new RegExp("from=" + from + ".*to=" + to));
  await page.goto("/dashboard?period=all&grain=month");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => bars.count()).toBeLessThanOrEqual(5);
  expect(
    await page
      .locator(".chart-scroll")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1),
  ).toBe(false);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("completed Spotify collection runs collapse into dated reports that fill the page", async ({
  page,
  browserName,
}) => {
  const jobs = Array.from({ length: 40 }, (_, i) => ({
    id: `collection-${i}`,
    kind: "spotify_collection",
    state: "completed",
    filename: "Spotify background collection",
    created_at_ms: Date.UTC(2026, 9, 23, 12, i),
    attempt: 1,
    processed: 2,
    added: 1,
    reconciled: 0,
    duplicates: 1,
    invalid: 0,
    skipped: 0,
    ambiguous: 0,
    retry_at_ms: null,
    error_code: null,
    expected_rows: null,
    phase: "finished",
    outcome: "complete",
    inventory_complete: true,
    originals: 1,
    variants: 0,
    below_threshold: 0,
    target_timezone: null,
    target_week_start: null,
  }));
  await page.route("**/api/v1/activities", (route) =>
    route.fulfill({ json: jobs }),
  );
  await page.route("**/api/v1/activities/collection-*", (route) =>
    route.fulfill({
      json: {
        activity: jobs[0],
        issues: [],
        members: [],
        source_parameters: null,
      },
    }),
  );
  await page.setViewportSize({ width: 1680, height: 1000 });
  await login(page, "/activities");
  await expect(page.locator(".collection-runs")).toContainText(
    "40 completed runs",
  );
  await expect(page.locator(".collection-run").first()).toBeHidden();
  await expect(page.locator(".activity-list .activity-row")).toHaveCount(0);
  const collection = page.locator(".collection-runs");
  const summary = collection.locator(":scope > summary");
  const animateToggle = () =>
    summary.evaluate((node) => {
      node.click();
      return node.parentElement
        .querySelector(":scope > div")
        .getAnimations()
        .map((animation) => animation.effect.getTiming().duration);
    });
  expect(await animateToggle()).toContain(160);
  await expect
    .poll(
      async () =>
        (await collection.locator(":scope > div").boundingBox()).height,
    )
    .toBeGreaterThan(400);
  expect(
    (await collection.locator(":scope > div").boundingBox()).height,
  ).toBeLessThanOrEqual(520);
  expect(await animateToggle()).toContain(160);
  await expect(collection).not.toHaveAttribute("open");
  await summary.focus();
  await summary.press("Enter");
  await expect(page.locator(".collection-run").first()).toContainText(
    "23 Oct 2026",
  );
  await page.screenshot({
    path: `test-results/gui-eighth-activities-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.locator(".collection-run").first().click();
  await expect(page.locator(".activity-detail")).toBeVisible();
  const widths = await page
    .locator(".activity-detail")
    .evaluate((el) => [
      el.getBoundingClientRect().width,
      (el.closest(".page-container") || el.closest("main")).clientWidth - 48,
    ]);
  expect(widths[1] - widths[0]).toBeLessThan(4);
  await page.screenshot({
    path: `test-results/gui-eighth-report-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
});

test("duplicate review supports an explicit choice, trash and undo from actual source imports", async ({
  page,
  browserName,
}) => {
  await login(page, "/import");
  const seedListen = (
    await (await page.request.get("/api/history?period=all&status=all")).json()
  ).items[0];
  await page
    .getByLabel("ListenBrainz username for files (optional)")
    .fill("review-sample");
  await page.getByLabel("ListenBrainz history files").setInputFiles({
    name: "review.jsonl",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        listened_at: Math.floor(seedListen.played_at_ms / 1000),
        track_metadata: {
          artist_name: "Seed artist",
          track_name: "Seed song",
          release_name: "Seed album",
        },
      }),
    ),
  });
  await page
    .getByRole("button", { name: "Upload ListenBrainz files", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get("/api/v1/review")).json()).total,
    )
    .toBe(2);
  await page.goto("/history?status=review&period=all");
  await page
    .getByRole("link", { name: "Review possible duplicates", exact: true })
    .click();
  await expect(page.locator(".review-record")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: /Keep selected/ }),
  ).toBeDisabled();
  await page
    .getByRole("radio", { name: "Keep spotify_import record", exact: true })
    .check();
  await page.screenshot({
    path: `test-results/gui-eighth-duplicates-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: /Keep selected/ }).click();
  await expect(
    page.getByRole("heading", { name: "All caught up" }),
  ).toBeVisible();
  expect(
    (
      await (
        await page.request.get("/api/history?period=all&status=all")
      ).json()
    ).total,
  ).toBe(1);
  await page.getByRole("button", { name: /Trash/ }).click();
  await expect(
    page.getByRole("heading", { name: "Trash", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".trash-record")).toHaveCount(1);
  await expect(page.locator(".trash-record")).toContainText("Seed song");
  await page.screenshot({
    path: `test-results/gui-trash-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `test-results/gui-trash-mobile-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.reload();
  await page.getByRole("button", { name: /Trash/ }).click();
  await page.getByRole("button", { name: /Restore decision/ }).click();
  await expect(page.getByText("Trash is empty", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Comparisons/ }).click();
  await expect(page.locator(".review-record")).toHaveCount(2);
  await page
    .getByRole("radio", { name: "Keep spotify_import record", exact: true })
    .check();
  await page.getByRole("button", { name: /Keep selected/ }).click();
  await page.getByText("Review decisions · Undo", { exact: true }).click();
  await settleDisclosure(page.locator(".review-decisions"));
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".review-record")).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `test-results/gui-eighth-duplicates-mobile-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  const automatic = page.getByRole("region", {
    name: "Automatic duplicate review",
  });
  await automatic.locator(":scope > summary").click();
  await settleDisclosure(automatic);
  await expect(automatic).toContainText("1 group to resolve");
  const [resolution] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/review/automatic" &&
        response.request().method() === "POST",
      { timeout: 5000 },
    ),
    automatic
      .getByRole("button", {
        name: "Resolve 1 group automatically",
        exact: true,
      })
      .click(),
  ]);
  expect(resolution.ok()).toBe(true);
  await expect(
    page.getByRole("heading", { name: "All caught up" }),
  ).toBeVisible();
  await expect(automatic.getByRole("button")).toBeDisabled();
  const feedback = page.locator(".review-feedback");
  await expect(feedback).toBeVisible();
  await expect(feedback).toContainText(
    "Duplicates resolved automatically. Undo below restores the entire batch.",
  );
  const decisions = page.locator(".review-decisions");
  await page.getByText("Review decisions · Undo", { exact: true }).click();
  await settleDisclosure(decisions);
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    for (const light of [false, true]) {
      await page.evaluate((useLight) => {
        document.documentElement.classList.toggle("theme-light", useLight);
      }, light);
      const metrics = await page.evaluate(() => {
        const fb = document.querySelector(".review-feedback");
        const fbStyle = getComputedStyle(fb);
        const fbRect = fb.getBoundingClientRect();
        const fbIconRect = fb
          .querySelector(".material-icons-outlined")
          .getBoundingClientRect();
        const panel = document.querySelector(".review-decisions");
        const summary = panel.querySelector(":scope > summary");
        const summaryStyle = getComputedStyle(summary);
        const row = panel.querySelector(".review-decision");
        const rowStyle = getComputedStyle(row);
        const rowRect = row.getBoundingClientRect();
        const strongRect = row.querySelector("strong").getBoundingClientRect();
        const smallRect = row.querySelector("small").getBoundingClientRect();
        const undoRect = row.querySelector("button").getBoundingClientRect();
        return {
          docOverflow: document.documentElement.scrollWidth > innerWidth,
          fbDisplay: fbStyle.display,
          fbAlign: fbStyle.alignItems,
          fbGap: parseFloat(fbStyle.columnGap || fbStyle.gap || "0"),
          fbPaddingLeft: parseFloat(fbStyle.paddingLeft),
          fbPaddingTop: parseFloat(fbStyle.paddingTop),
          fbBorderWidth: parseFloat(fbStyle.borderTopWidth),
          fbBg: fbStyle.backgroundColor,
          fbRight: fbRect.right,
          fbOverflow: fb.scrollWidth > fb.clientWidth,
          fbIconWidth: fbIconRect.width,
          summaryListStyle: summaryStyle.listStyleType,
          summaryPaddingLeft: parseFloat(summaryStyle.paddingLeft),
          summaryPaddingTop: parseFloat(summaryStyle.paddingTop),
          panelOverflow: panel.scrollWidth > panel.clientWidth,
          panelRight: panel.getBoundingClientRect().right,
          rowPaddingLeft: parseFloat(rowStyle.paddingLeft),
          rowPaddingTop: parseFloat(rowStyle.paddingTop),
          rowBorderWidth: parseFloat(rowStyle.borderTopWidth),
          rowBg: rowStyle.backgroundColor,
          rowOverflow: row.scrollWidth > row.clientWidth,
          summaryDateGap: smallRect.left - strongRect.right,
          summaryDateStacked: smallRect.top >= strongRect.bottom,
          undoRight: undoRect.right,
          rowRight: rowRect.right,
        };
      });
      expect(metrics.docOverflow).toBe(false);
      expect(metrics.fbDisplay).toBe("flex");
      expect(metrics.fbAlign).toBe("center");
      expect(metrics.fbGap).toBeGreaterThanOrEqual(8);
      expect(metrics.fbPaddingLeft).toBeGreaterThanOrEqual(12);
      expect(metrics.fbPaddingTop).toBeGreaterThanOrEqual(10);
      expect(metrics.fbBorderWidth).toBeGreaterThanOrEqual(1);
      expect(metrics.fbBg).not.toBe("rgba(0, 0, 0, 0)");
      expect(metrics.fbOverflow).toBe(false);
      expect(metrics.fbRight).toBeLessThanOrEqual(width + 0.5);
      expect(metrics.fbIconWidth).toBeGreaterThan(0);
      expect(metrics.summaryListStyle).toBe("none");
      expect(metrics.summaryPaddingLeft).toBeGreaterThanOrEqual(16);
      expect(metrics.summaryPaddingTop).toBeGreaterThanOrEqual(12);
      expect(metrics.panelOverflow).toBe(false);
      expect(metrics.panelRight).toBeLessThanOrEqual(width + 0.5);
      expect(metrics.rowPaddingLeft).toBeGreaterThanOrEqual(12);
      expect(metrics.rowPaddingTop).toBeGreaterThanOrEqual(8);
      expect(metrics.rowBorderWidth).toBeGreaterThanOrEqual(1);
      expect(metrics.rowBg).not.toBe("rgba(0, 0, 0, 0)");
      expect(metrics.rowOverflow).toBe(false);
      expect(metrics.summaryDateStacked || metrics.summaryDateGap >= 8).toBe(
        true,
      );
      expect(metrics.undoRight).toBeLessThanOrEqual(metrics.rowRight + 0.5);
      expect(metrics.rowRight - metrics.undoRight).toBeLessThanOrEqual(20);
    }
  }
  await page.evaluate(() => {
    document.documentElement.classList.remove("theme-light");
  });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".review-record")).toHaveCount(2);
  await page
    .getByRole("button", { name: "Keep all as separate listens", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "All caught up" }),
  ).toBeVisible();
  expect(
    (
      await (
        await page.request.get("/api/history?period=all&status=all")
      ).json()
    ).total,
  ).toBe(2);
});

test("extended-history drop selects actual files without opening a browser dialog", async ({
  page,
}) => {
  await login(page, "/import");
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(
      new File(
        [
          JSON.stringify([
            {
              ts: "2025-06-01T12:03:00Z",
              ms_played: 180000,
              master_metadata_track_name: "Dropped song",
              master_metadata_album_artist_name: "Drop artist",
              master_metadata_album_album_name: "Drop album",
              spotify_track_uri: "spotify:track:0000000000000000000099",
            },
          ]),
        ],
        "Streaming_History_Audio_drop.json",
        { type: "application/json" },
      ),
    );
    return data;
  });
  await page
    .locator("#spotify-dropzone")
    .dispatchEvent("drop", { dataTransfer: transfer });
  await expect(
    page.getByText("Streaming_History_Audio_drop.json", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Import listening history", exact: true })
    .click();
  await expect(page.locator("#import-result")).toContainText(
    "Import complete",
    { timeout: 15000 },
  );
  await expect(
    page
      .locator("#import-result .import-stats > div")
      .filter({ hasText: "Added" })
      .locator("dd"),
  ).toHaveText("1");
  await transfer.dispose();
});

test("listening-time explanation works with keyboard and touch-sized trigger", async ({
  page,
}) => {
  await login(page);
  await expect(page.locator("#total-time")).toBeVisible();
  const help = page
    .getByRole("button", { name: "How we calculate listening time" })
    .first();
  await help.focus();
  await expect(
    page.getByRole("region", { name: "How we calculate listening time" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toHaveAttribute("aria-expanded", "false");
  await help.click();
  await expect(
    page.getByRole("region", { name: "How we calculate listening time" }),
  ).toContainText("Missing information remains unknown");
  const box = await help.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
});

test("personal names, half-star ratings and custom images persist without changing source names", async ({
  page,
  baseURL,
  browserName,
}) => {
  await login(page);
  const dashboard = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  for (const kind of ["artists", "albums", "tracks"]) {
    const item = dashboard.rankings[kind][0];
    expect(item).toBeTruthy();
    await page.goto(`/music/${kind}/${item.id}/edit`);
    const label = kind === "artists" ? "Artist name" : "Title";
    await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    if (kind === "artists")
      await page.screenshot({
        path: `test-results/gui-${browserName}-edit.png`,
        fullPage: true,
        animations: "disabled",
      });
    await page.getByLabel(label, { exact: true }).fill(`Personal ${kind}`);
    const fourthStar = page.locator(".star-button").nth(3);
    await fourthStar.click({ position: { x: 8, y: 20 } });
    if (kind !== "tracks") {
      // Saving artwork must not discard an unsaved name or rating in the other form.
      await page.getByLabel("Upload an image").setInputFiles({
        name: "art.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
          "base64",
        ),
      });
      await page
        .getByRole("button", { name: "Save image", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "Reset custom image" }),
      ).toBeEnabled();
      await expect(page.getByLabel(label, { exact: true })).toHaveValue(
        `Personal ${kind}`,
      );
      await expect(page.getByLabel("Rating in stars")).toHaveText("3.5 / 5");
      const image = await page.request.get(
        `/api/v1/artwork/${kind}/${item.id}`,
      );
      expect(image.status()).toBe(200);
      expect(image.headers()["content-type"]).toBe("image/png");
      await page
        .getByLabel("Or paste an image URL")
        .fill("https://127.0.0.1/private.png");
      await page
        .getByRole("button", { name: "Save image", exact: true })
        .click();
      await expect(page.getByRole("alert").first()).toContainText(
        "public internet",
      );
    }
    await page
      .getByRole("button", { name: "Save details", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: `Personal ${kind}.`, exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Rating in stars")).toHaveText("3.5 / 5");
    await page.reload();
    await expect(page.getByLabel("Rating in stars")).toHaveText("3.5 / 5");
    const details = await (
      await page.request.get(`/api/v1/library/${kind}/${item.id}`)
    ).json();
    expect(details.original_name).not.toBe(`Personal ${kind}`);
    await page.getByRole("link", { name: /Edit details/ }).click();
    await page.getByRole("button", { name: "Use original name" }).click();
    await page.getByRole("button", { name: "Clear rating" }).click();
    await page
      .getByRole("button", { name: "Save details", exact: true })
      .click();
    await expect(
      page.getByRole("heading", {
        name: `${details.original_name}.`,
        exact: true,
      }),
    ).toBeVisible();
    const session = await (await page.request.get("/api/session")).json();
    const bad = await page.request.post(`/api/v1/library/${kind}/${item.id}`, {
      headers: { Origin: baseURL, "X-CSRF-Token": session.csrf },
      data: { name: null, rating: 3.3 },
    });
    expect(bad.status()).toBe(400);
  }
});

test("release routes fit phone and tablet viewports in both orientations", async ({
  page,
  browserName,
}) => {
  test.setTimeout(120000);
  await login(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const paths = [
    "/dashboard",
    "/history",
    "/rankings/artists",
    "/rankings/albums",
    "/rankings/tracks",
    "/import",
    "/activities",
    "/review",
    "/settings/general",
    "/settings/account",
    "/settings/application",
    "/settings/appearance",
    "/settings/connections",
    "/settings/images",
    "/settings/data",
    "/settings/api-keys",
  ];
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  for (const kind of ["artists", "albums", "tracks"]) {
    const id = archive.rankings[kind][0].id;
    paths.push(`/music/${kind}/${id}`, `/music/${kind}/${id}/edit`);
  }
  const viewports = [
    [320, 740],
    [375, 812],
    [390, 844],
    [430, 932],
    [600, 900],
    [601, 900],
    [900, 900],
    [901, 900],
    [1100, 900],
    [1101, 900],
    [844, 390],
    [768, 1024],
    [1024, 768],
    [1440, 1000],
  ];
  for (const path of paths) {
    await page.goto(path);
    await expect(page.locator("#main")).toBeVisible();
    if (path.startsWith("/music/")) {
      if (path.endsWith("/edit"))
        await expect(
          page.getByLabel(
            path.includes("/artists/") ? "Artist name" : "Title",
            { exact: true },
          ),
        ).toBeVisible();
      else {
        await expect(page.locator(".music-heading h1")).toBeVisible();
      }
    }
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height });
      if (
        path.startsWith("/music/") &&
        !path.endsWith("/edit") &&
        width === 320
      ) {
        await page.locator(".embedded-history").screenshot({
          path: `test-results/mobile-${browserName}-${path.split("/")[2]}-history.png`,
        });
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      );
      expect(overflow, `${path} at ${width}x${height}`).toBe(false);
      await expectContentFits(
        // The transparent time-help hit area intentionally extends beyond its icon.
        page.locator(
          "#main button:visible:not(.info-button), #main .button:visible",
        ),
        ".panel, #main",
      );
      if (
        [
          "/dashboard",
          "/import",
          "/activities",
          "/review",
          "/settings/connections",
        ].includes(path)
      )
        await page.screenshot({
          path: `test-results/gui-${browserName}-${width}-${path.split("/").filter(Boolean).join("-")}.png`,
          fullPage: true,
          animations: "disabled",
        });
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Open navigation", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "Overview", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Open navigation", exact: true }),
  ).toBeFocused();
  await page.evaluate(() => {
    localStorage.setItem("scrobbl:theme", JSON.stringify("dark"));
    localStorage.setItem("scrobbl:accent", JSON.stringify("#c5a3ee"));
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/dashboard");
  await expect(page.locator("#total-listens")).toBeVisible();
  await page.screenshot({
    path: `test-results/gui-${browserName}-dark-overview.png`,
    fullPage: true,
    animations: "disabled",
  });
  expect(errors).toEqual([]);
});

test("sidebar retains one playback sample while overview omits the duplicate", async ({
  page,
}) => {
  await page.route("**/api/spotify/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      json: {
        ...(await response.json()),
        connected: true,
        now_playing_seconds: 86400,
      },
    });
  });
  let requests = 0;
  await page.route("**/api/spotify/now-playing", (route) => {
    requests++;
    return route.fulfill({
      json: {
        title: "Shared playback",
        artists: [{ id: "demo", name: "Shared artist" }],
        album: "Album",
        cover_url: null,
        spotify_url: "https://open.spotify.com/track/0000000000000000000001",
        duration_ms: 180000,
        progress_ms: 1000,
        observed_at_ms: 1,
        source_timestamp_ms: 1,
        requested_at_ms: 1,
        source_requested_at_ms: 1,
        response_received_at_ms: 1,
        served_at_ms: 1,
      },
    });
  });
  await login(page);
  await expect(page.locator(".sidebar-now")).toContainText("Shared playback");
  await expect(page.locator(".now-panel")).toHaveCount(0);
  expect(requests).toBe(1);
  await page.getByRole("link", { name: "Import history", exact: true }).click();
  await expect(page.locator(".sidebar-now")).toContainText("Shared playback");
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(page.locator(".now-panel")).toHaveCount(0);
  expect(requests).toBe(1);
});

test("neutral tinted surfaces retain readable text for every palette and extreme custom accents", async ({
  page,
}) => {
  await login(page, "/settings/appearance");
  const ratios = await page.evaluate(() => {
    const root = document.documentElement;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    const luminance = (color) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const rgb = Array.from(context.getImageData(0, 0, 1, 1).data)
        .slice(0, 3)
        .map((v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    const contrast = (a, b) => {
      const x = luminance(a),
        y = luminance(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const original = root.style.getPropertyValue("--accent"),
      wasLight = root.classList.contains("theme-light");
    const result = [];
    for (const light of [false, true])
      for (const accent of [
        "#c9ee8b",
        "#91c9f7",
        "#c5a3ee",
        "#f7b68b",
        "#f099ad",
        "#64d9c3",
        "#000000",
        "#ffffff",
      ]) {
        root.classList.toggle("theme-light", light);
        root.style.setProperty("--accent", accent);
        // Resolve tokens through real computed styles; canvas converts oklab to sRGB.
        const panel = document.querySelector(".settings-form");
        const text = document.querySelector(".settings-form p");
        result.push({
          light,
          accent,
          ratio: contrast(
            getComputedStyle(text).color,
            getComputedStyle(panel).backgroundColor,
          ),
        });
      }
    root.classList.toggle("theme-light", wasLight);
    root.style.setProperty("--accent", original);
    return result;
  });
  for (const sample of ratios)
    expect(sample.ratio, JSON.stringify(sample)).toBeGreaterThanOrEqual(4.5);
});

test("ranking categories keep distinct identities during tab changes and back navigation", async ({
  page,
}) => {
  await login(page, "/rankings/artists?period=all");
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  const expected = Object.fromEntries(
    ["artists", "albums", "tracks"].map((kind) => [
      kind,
      archive.rankings[kind][0].name,
    ]),
  );
  for (const kind of ["albums", "tracks", "artists", "tracks"]) {
    const response = page.waitForResponse((r) =>
      r.url().includes(`/api/v1/consultation/rankings/${kind}?`),
    );
    await page
      .getByRole("navigation", { name: "Ranking categories" })
      .getByRole("link", { name: new RegExp(`^${kind}`, "i") })
      .click();
    const data = await (await response).json();
    expect(data.items[0].name).toBe(expected[kind]);
    const rows = page.locator(
      "#main .panel .rank-name a.music-item-link, #main .rankings-panel .rank-name a.music-item-link",
    );
    await expect(rows.filter({ hasText: expected[kind] })).toBeVisible();
    for (const other of Object.keys(expected).filter((k) => k !== kind))
      await expect(rows.filter({ hasText: expected[other] })).toHaveCount(0);
    await expect(
      page
        .getByRole("navigation", { name: "Ranking categories" })
        .locator('[aria-current="page"]'),
    ).toHaveAttribute("href", new RegExp(`/rankings/${kind}`));
  }
  await page.goBack();
  await expect(
    page
      .locator("#main .panel .rank-name a")
      .filter({ hasText: expected.artists }),
  ).toBeVisible();
});

test("connection cards show a verified check and a readable automatic wait", async ({
  page,
  browserName,
}) => {
  await login(page, "/settings/connections");
  const status = await (await page.request.get("/api/spotify/status")).json();
  await page.route("**/api/spotify/status", (route) =>
    route.fulfill({
      json: {
        ...status,
        configured: true,
        connected: true,
        connection: "verified",
        collection: "waiting",
        verified_at_ms: Date.now() - 60000,
        retry_at_ms: Date.now() + 35 * 60000,
        last_error: "Spotify request limit reached. Retrying in 2100 seconds.",
      },
    }),
  );
  await page.reload();
  await expect(page.locator("#connection-badge")).toContainText("Connected");
  await expect(page.locator("#connection-badge")).toHaveClass(
    /connection-verified/,
  );
  const identity = await page.locator(".connection-identity").boundingBox();
  const badge = await page.locator("#connection-badge").boundingBox();
  expect(
    Math.abs(identity.y + identity.height / 2 - badge.y - badge.height / 2),
  ).toBeLessThanOrEqual(1);
  if ((await page.locator(".spotify-card > summary").count()) > 0) {
    await page.locator(".spotify-card > summary").click();
  }
  await expect(
    page.getByRole("status").filter({ hasText: "Spotify requests are paused" }),
  ).toContainText("try again automatically");
  await expect(
    page.getByRole("status").filter({ hasText: "Spotify requests are paused" }),
  ).toContainText("Collection and now playing");
  await expect(
    page.getByRole("status").filter({ hasText: "Spotify requests are paused" }),
  ).not.toContainText("new artwork");
  await expect(
    page.locator(".connection-card-header, .spotify-card > summary"),
  ).not.toContainText("2100 seconds");
  if ((await page.locator(".guide > summary").count()) > 0) {
    await page.locator(".guide > summary").first().click();
  }
  await page.screenshot({
    path: `test-results/gui-feedback-connections-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
});

test("name groups can be separated and rejoined from the edit page", async ({
  page,
}) => {
  await login(page, "/rankings/artists?period=all");
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  const item = archive.rankings.artists[0];
  await page.goto(`/music/artists/${item.id}/edit`);
  await expect(
    page.getByRole("heading", { name: "Grouped by name" }),
  ).toBeVisible();
  await page.locator(".group-members input[type=checkbox]").first().check();
  await page.getByRole("button", { name: "Separate selected entries" }).click();
  await expect(page).not.toHaveURL(new RegExp(item.id));
  await expect(
    page.getByRole("button", { name: "Rejoin selected by name" }),
  ).toBeVisible();
  await page.locator(".group-members input[type=checkbox]").first().check();
  await page.getByRole("button", { name: "Rejoin selected by name" }).click();
  await expect(page).toHaveURL(new RegExp(item.id));
});

test("yearly activity labels and full details remain readable without clipped tooltips", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const values = [4738, 4581, 9469, 11761, 19815, 16559, 34462, 26764];
  await page.route("**/api/v1/consultation/activity?*", (route) =>
    route.fulfill({
      json: {
        grain: "year",
        mixed_week_starts: false,
        buckets: values.map((listens, index) => ({
          start: `${2019 + index}-01-01`,
          through: `${2019 + index}-12-31`,
          listens,
          actual_ms: listens * 180000,
          estimated_ms: 0,
          unknown_durations: 0,
          partial: index === 0 || index === 7,
        })),
      },
    }),
  );
  await login(page, "/dashboard?period=all&grain=year");
  await expect(page.locator(".chart-segment")).toHaveCount(8);
  await page.locator(".chart-segment").nth(6).hover();
  await expect(page.locator(".chart-readout")).toContainText("34,462");
  await expect(page.locator(".chart-readout")).toContainText(
    "2025-01-01 – 2025-12-31",
  );
  const inside = await page.locator(".chart-readout").evaluate((node) => {
    const box = node.getBoundingClientRect(),
      panel = node.closest("article").getBoundingClientRect();
    return (
      box.top >= panel.top &&
      box.bottom <= panel.bottom &&
      box.right <= panel.right
    );
  });
  expect(inside).toBe(true);
  await expect(
    page.locator(".chart-segment").nth(6).locator("small").first(),
  ).toHaveText("2025");
  await page.screenshot({
    path: `test-results/gui-activity-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
});

test("music charts start independently and back navigation restores the visited page while refreshing", async ({
  page,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  const album = archive.rankings.albums[0];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let hold = true;
  await page.route("**/api/v1/consultation/music/albums/*", async (route) => {
    if (hold) await gate;
    await route.continue();
  });
  try {
    await page.goto(`/music/albums/${album.id}`);
    await expect(page.locator(".chart-bars")).toBeVisible();
  } finally {
    hold = false;
    release();
  }
  await expect(page.locator(".music-heading h1")).toContainText(album.name);
  await page.locator(".music-heading .page-heading a").first().click();
  await expect(page.locator(".music-heading h1")).toContainText("Seed artist");
  await page.unroute("**/api/v1/consultation/music/albums/*");
  await page.route("**/api/v1/consultation/music/albums/*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.goBack();
  await expect(page.locator(".music-heading h1")).toContainText(album.name, {
    timeout: 500,
  });
  await expect(page.locator(".chart-bars")).toBeVisible();
});

test("history filters collapse without clearing the selection and music history keeps listen details", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() =>
    localStorage.setItem("scrobbl:accent", JSON.stringify("#c5a3ee")),
  );
  await login(page, "/history?period=all&source=spotify_import");
  await expect(
    page.locator(".history-actions").getByRole("button", { name: "Filters" }),
  ).toHaveCount(0);
  const titleBox = await page
    .getByRole("heading", { name: "Listening history." })
    .boundingBox();
  for (const control of [
    page.getByRole("link", { name: "Review possible duplicates", exact: true }),
  ]) {
    const box = await control.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(titleBox.y);
    expect(box.y).toBeLessThan(titleBox.y + titleBox.height);
  }
  await page.screenshot({
    path: `test-results/gui-history-heading-actions-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  const disclosure = page.locator(".history-filter-disclosure");
  await expect(disclosure).not.toHaveAttribute("open");
  await disclosure.locator("> summary").click();
  await settleDisclosure(page.locator(".history-filter-disclosure"));
  await expect(page.getByLabel("Source", { exact: true })).toHaveAttribute(
    "data-value",
    "spotify_import",
  );
  await disclosure.locator("> summary").click();
  await settleDisclosure(page.locator(".history-filter-disclosure"));
  await expect(page.getByLabel("Source", { exact: true })).toBeHidden();
  await expect(page).toHaveURL(/source=spotify_import/);
  await page.reload();
  await expect(disclosure).not.toHaveAttribute("open");
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  for (const kind of ["tracks", "albums", "artists"]) {
    const item = archive.rankings[kind][0];
    await page.goto(`/music/${kind}/${item.id}?period=all`);
    await expect(page.locator(".music-heading h1")).toContainText(item.name);
    await expect(page.locator(".listen-row").first()).toBeVisible();
    if (kind !== "artists") {
      const row = page.locator(`.listen-context-${kind}`).first();
      await expect(row.locator(".listen-album")).toHaveCount(0);
      await expect(row.locator(".listen-title")).toHaveCount(
        kind === "tracks" ? 0 : 1,
      );
      if (kind === "albums")
        await expect(row.locator(".listen-title .listen-artists")).toHaveCount(
          0,
        );
      await row.locator("summary").click();
      await expect(row).toContainText("Playback timestamp (UTC)");
      await expect(row).toContainText("Archived on");
      await expect(row).toContainText("Counted listen");
    }
    for (const control of await page
      .locator("#main [role=combobox]:visible")
      .all()) {
      // Gecko can report 43.99988 for a 44 CSS-pixel control. Allow only
      // subpixel layout precision, not a smaller interaction target.
      expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(
        44 - 0.01,
      );
    }
    const cover = await page.locator(".music-heading > .cover").boundingBox();
    expect(cover.width).toBeGreaterThanOrEqual(160);
    await page.screenshot({
      path: `test-results/gui-feedback-${kind}-${browserName}.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
  await page.goto("/import");
  await expect(
    page.getByRole("heading", { name: "Import your export" }),
  ).toBeVisible();
  await expect(page.getByLabel("Public ListenBrainz username")).toBeHidden();
  await page.screenshot({
    path: `test-results/gui-feedback-listenbrainz-upload-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Fetch public listens", exact: true })
    .click();
  await page.getByLabel("Public ListenBrainz username").fill("public-listener");
  await page.getByRole("button", { name: "Import files", exact: true }).click();
  await page
    .getByRole("button", { name: "Fetch public listens", exact: true })
    .click();
  await expect(page.getByLabel("Public ListenBrainz username")).toHaveValue(
    "public-listener",
  );
  await page.screenshot({
    path: `test-results/gui-feedback-listenbrainz-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.goto("/activities");
  await page.locator(".activity-row-heading a").first().click();
  const back = page.getByRole("link", { name: "All activities", exact: true });
  await expect(back).toBeVisible();
  expect((await back.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await page.screenshot({
    path: `test-results/gui-feedback-activity-detail-${browserName}.png`,
    fullPage: true,
    animations: "disabled",
  });
  await back.click();
  await expect(page.locator(".activity-row").first()).toBeVisible();
});

test("visible artwork waits in the client while music data remains available", async ({
  page,
}) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route("**/api/v1/artwork/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/artwork/unavailable")
      return route.continue();
    if (url.searchParams.has("cached"))
      return route.fulfill({ status: 404, body: "" });
    requests++;
    await gate;
    await route.fulfill({ status: 404, body: "" });
  });
  try {
    await login(page);
    await expect(page.locator(".chart-bars")).toBeVisible();
    await page.locator(".rankings-grid").scrollIntoViewIfNeeded();
    await expect.poll(() => requests).toBeGreaterThan(0);
    await page.waitForTimeout(150);
    expect(
      requests,
      "cold images must not occupy all browser HTTP connections",
    ).toBeLessThanOrEqual(2);
  } finally {
    release();
  }
  await page.getByRole("link", { name: "Import history", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Import your export" }),
  ).toBeVisible();
});

test("artist autocomplete matches artist names rather than track titles", async ({
  page,
}) => {
  await login(page, "/history?period=all");
  const response = await page.request.get(
    "/api/v1/consultation/choices/artists?q=song",
  );
  expect(await response.json()).toEqual([]);
});

test("selected filters and source-entry checkboxes stay compact", async ({
  page,
}) => {
  await login(page, "/history?period=all");
  await page.locator(".history-filter-disclosure > summary").click();
  await settleDisclosure(page.locator(".history-filter-disclosure"));
  await page.getByLabel("Find artist").fill("Seed");
  await page
    .getByRole("button", { name: "Seed artist · Seed song", exact: true })
    .click();
  const chip = page.locator(".entity-field").first();
  await expect(page.getByLabel("Find artist")).toHaveValue("Seed artist");
  expect((await chip.boundingBox()).height).toBeLessThanOrEqual(44);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.goto(`/music/artists/${archive.rankings.artists[0].id}/edit`);
  const checkbox = page.locator(".group-members input").first();
  await expect(checkbox).toBeVisible();
  const box = await checkbox.boundingBox();
  expect(box.width).toBeLessThanOrEqual(24);
  expect(box.height).toBeLessThanOrEqual(24);
});

test("page size lives below results while filters are collapsed", async ({
  page,
}) => {
  await login(page, "/history?period=all");
  await expect(page.locator("#history-list .listen-row")).toHaveCount(1);
  await expect(page.getByLabel("Results per page")).toBeVisible();
  const size = await page.getByLabel("Results per page").boundingBox();
  const row = await page
    .locator("#history-list .listen-row")
    .last()
    .boundingBox();
  expect(size.y).toBeGreaterThan(row.y + row.height);
});

test("stars preview half ratings and track history uses compact rows", async ({
  page,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.goto(`/music/tracks/${archive.rankings.tracks[0].id}`);
  const star = page.locator(".star-button").nth(3);
  await expect(star).toBeVisible();
  const rect = await star.boundingBox();
  await page.mouse.move(rect.x + rect.width * 0.25, rect.y + rect.height / 2);
  await expect(star.locator(".material-icons-outlined")).toHaveText(
    "star_half",
  );
  await expect(page.locator(".star-button").nth(2).locator("span")).toHaveText(
    "star",
  );
  await page.mouse.move(0, 0);
  await expect(star.locator("span")).toHaveText("star_outline");
  await expect(
    page.getByRole("combobox", { name: "Rating in stars" }),
  ).toHaveCount(0);
  const row = page.locator(".listen-context-tracks").first();
  await expect(row).toBeVisible();
  expect((await row.boundingBox()).height).toBeLessThanOrEqual(100);
});

test("music layouts fill wide viewports and album and track views switch independently", async ({
  page,
  browserName,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  for (const width of [1440, 2400]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const kind of ["artists", "tracks"]) {
      const id = archive.rankings[kind][0].id;
      await page.goto(`/music/${kind}/${id}/edit`);
      await expect(page.locator(".details-editor")).toBeVisible();
      const main = await page.locator("#main").boundingBox();
      const layout = await page.locator(".edit-layout").boundingBox();
      expect(layout.width).toBeGreaterThan(main.width * 0.95);
      if (kind === "tracks") {
        expect(
          (await page.locator(".details-editor").boundingBox()).width,
        ).toBeGreaterThan(main.width * 0.95);
        expect(
          (await page.locator(".details-editor").boundingBox()).height,
        ).toBeLessThan(440);
      }
      const back = page.locator(".back-link");
      expect(
        await back.evaluate((e) => getComputedStyle(e).textDecorationLine),
      ).toBe("none");
      await page.screenshot({
        path: `test-results/gui-${browserName}-${width}-compact-edit-${kind}.png`,
        fullPage: true,
        animations: "disabled",
      });
    }
  }
  await page.goto(`/music/artists/${archive.rankings.artists[0].id}`);
  const albums = page.getByRole("article", { name: "albums rankings" });
  const tracks = page.getByRole("article", { name: "tracks rankings" });
  await albums.getByRole("button", { name: "List", exact: true }).click();
  await tracks.getByRole("button", { name: "Grid", exact: true }).click();
  await expect(albums.locator(".ranking-row")).toHaveCount(1);
  await expect(tracks.locator(".music-card")).toHaveCount(1);
  await page.reload();
  await expect(
    albums.getByRole("button", { name: "List", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    tracks.getByRole("button", { name: "Grid", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({
    path: `test-results/gui-${browserName}-compact-artist.png`,
    fullPage: true,
    animations: "disabled",
  });
});
test("password field fills the form and visibility control stays compact", async ({
  page,
}) => {
  await page.goto("/");
  const input = page.getByLabel("Password", { exact: true });
  await expect(input).toBeVisible();
  const field = await input.boundingBox();
  const form = await page.locator(".auth-card form").boundingBox();
  expect(field.width).toBeGreaterThan(form.width * 0.75);
  expect(
    (
      await page
        .getByRole("button", { name: "Show password", exact: true })
        .boundingBox()
    ).width,
  ).toBeLessThanOrEqual(48);
});
test("visible artwork retries temporary server contention without a reload", async ({
  page,
}) => {
  let attempts = 0;
  await page.route("**/api/v1/artwork/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cached")) return route.fulfill({ status: 404 });
    if (!url.pathname.endsWith("/retry-test"))
      return route.fulfill({ status: 404 });
    attempts++;
    if (attempts === 1)
      return route.fulfill({ status: 503, headers: { "Retry-After": "1" } });
    return route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTwAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  });
  await page.route("**/api/v1/activities", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("**/api/v1/consultation/rankings/*?*", async (route) => {
    const data = await (await route.fetch()).json();
    data.items = [
      { ...data.items[0], cover_url: "/api/v1/artwork/albums/retry-test" },
    ];
    data.total = 1;
    await route.fulfill({ json: data });
  });
  await login(page, "/rankings/albums?period=all");
  await expect
    .poll(() => attempts, { timeout: 2000, intervals: [100] })
    .toBe(2);
  await expect(
    page.locator('.music-card .cover img[src^="blob:"]').first(),
  ).toBeVisible();
});

test("cached artwork bypasses a slow cold image", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let first;
  const cached = new Set();
  await page.route("**/api/v1/artwork/**", async (route) => {
    const url = new URL(route.request().url());
    if (!first) first = url.pathname;
    if (url.searchParams.has("cached")) {
      if (url.pathname === first)
        return route.fulfill({ status: 404, body: "" });
      cached.add(url.pathname);
      return route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTwAAAABJRU5ErkJggg==",
          "base64",
        ),
      });
    }
    if (url.pathname === first) await gate;

    await route.fulfill({ status: 404, body: "" });
  });
  try {
    await login(page);
    await expect.poll(() => cached.size, { timeout: 2000 }).toBeGreaterThan(0);
  } finally {
    release();
  }
});
test("password setup uses the requested policy and matching feedback", async ({
  page,
  browserName,
}) => {
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        authenticated: false,
        setup_required: true,
        username_required: true,
      },
    }),
  );
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("owner");
  const password = page.getByLabel("Password", { exact: true });
  const confirm = page.getByLabel("Confirm password");
  const submit = page.getByRole("button", {
    name: "Create your archive",
    exact: true,
  });
  for (const value of [
    "M7!pL9$",
    "MppLL9xx",
    "MppLL!xx",
    "7777799!",
    "Abc!7mRp",
    "M7!123xy",
    "Qwe!7mRp",
  ]) {
    await password.fill(value);
    await confirm.fill(value);
    await expect(submit).toBeDisabled();
  }
  await password.fill("M7!pL9$x");
  await confirm.fill("M7!pL9$x");
  await expect(submit).toBeEnabled();
  await expect(page.locator(".password-match")).toHaveText(
    "check_circlePasswords match",
  );
  expect(
    await page
      .locator(".password-match")
      .evaluate((e) => getComputedStyle(e).fontSize),
  ).toBe(
    await page
      .locator(".password-guidance li")
      .first()
      .evaluate((e) => getComputedStyle(e).fontSize),
  );
  await page.screenshot({
    path: `test-results/gui-${browserName}-password-policy.png`,
    fullPage: true,
    animations: "disabled",
  });
});

test("copy actions show a nearby check without success toasts and report failures inline", async ({
  page,
  browserName,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          if (window.failClipboard) throw new Error("denied");
          window.copiedText = text;
        },
      },
    }),
  );
  await login(page, "/settings/api-keys");
  const copy = page.getByRole("button", { name: "Copy API URL", exact: true });
  await copy.click();
  await expect(copy.locator("..").getByRole("status")).toHaveText(
    "checkCopied",
  );
  await expect(page.locator(".toast")).toHaveCount(0);
  expect(await page.evaluate(() => window.copiedText)).toContain("/api/v1");
  await page.getByLabel("Key name", { exact: true }).fill("Copy feedback test");
  await page
    .getByRole("button", { name: "Create read-only key", exact: true })
    .click();
  const keyCopy = page.getByRole("button", { name: "Copy key", exact: true });
  await keyCopy.click();
  await expect(keyCopy.locator("..").getByRole("status")).toContainText(
    "Copied",
  );
  await expect(
    page.locator(".toast").filter({ hasText: "Key copied." }),
  ).toHaveCount(0);
  await page.evaluate(() => (window.failClipboard = true));
  await keyCopy.click();
  await expect(keyCopy.locator("..").getByRole("alert")).toContainText(
    "Could not copy",
  );
  await page.evaluate(() => (window.failClipboard = false));
  await page.screenshot({
    path: `test-results/gui-${browserName}-api-spacing.png`,
    mask: [page.getByLabel("New key secret", { exact: true })],
    fullPage: true,
    animations: "disabled",
  });
  await page.goto("/settings/connections");
  await page.locator(".spotify-card").evaluate((e) => {
    if ("open" in e) e.open = true;
  });
  await page
    .locator(".guide")
    .first()
    .evaluate((e) => (e.open = true));
  const redirect = page.getByRole("button", {
    name: "Copy redirect URI",
    exact: true,
  });
  await redirect.click();
  await expect(redirect.locator("..").getByRole("status")).toContainText(
    "Copied",
  );
  await expect(page.locator(".toast")).toHaveCount(0);
});

test("music artwork and metrics stay proportionate and the full album card opens", async ({
  page,
  browserName,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  const artist = archive.rankings.artists[0];
  await page.route("**/api/v1/library/artists/*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      json: {
        ...(await response.json()),
        spotify_url: "https://open.spotify.com/artist/0000000000000000000088",
      },
    });
  });
  await page.goto(`/music/artists/${artist.id}?period=all`);
  for (const width of [390, 768, 1440, 2400]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.locator(".music-heading h1")).toHaveText(
      artist.name + ".",
    );
    await expect(page.getByText("Your rating", { exact: true })).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await page.locator(".music-heading > .cover").boundingBox())
            ?.width || 0,
      )
      .toBeGreaterThanOrEqual(width < 400 ? 112 : 160);
    for (const stat of await page.locator(".stat").all())
      expect((await stat.boundingBox()).height).toBeLessThan(165);
    const spotify = page.locator(".spotify-attribution");
    await expect(spotify).toBeVisible();
    expect(
      await spotify.evaluate((e) => getComputedStyle(e).textDecorationLine),
    ).toBe("none");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      JSON.stringify(
        await page.locator("body *").evaluateAll((nodes) =>
          nodes
            .filter((node) => {
              const box = node.getBoundingClientRect();
              return box.width && box.right > innerWidth + 1;
            })
            .map((node) => ({
              tag: node.tagName,
              class: node.className,
              right: node.getBoundingClientRect().right,
              width: node.getBoundingClientRect().width,
            }))
            .slice(-8),
        ),
      ),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `test-results/gui-${browserName}-${width}-balanced-artist.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
  const panel = page.getByRole("article", { name: "albums rankings" });
  await panel.getByRole("button", { name: "Grid", exact: true }).click();
  const card = panel.locator(".music-card").first();
  await card.click({ position: { x: 30, y: 60 } });
  await expect(page).toHaveURL(/\/music\/albums\//);
});

test("sidebar playback card displays artwork, progress and remains usable collapsed", async ({
  page,
  browserName,
}) => {
  let songTitle = "A song with a long title for the sidebar";
  await page.route("**/api/spotify/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      json: {
        ...(await response.json()),
        connected: true,
        connection: "verified",
      },
    });
  });
  await page.route("**/api/v1/artwork/albums/sidebar*", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#7c9bac"/></svg>',
    }),
  );
  await page.route("**/api/spotify/now-playing", (route) =>
    route.fulfill({
      json: songTitle
        ? {
            title: songTitle,
            artists: [{ id: "artist", name: "An artist with a long name" }],
            album: "Album",
            cover_url: "/api/v1/artwork/albums/sidebar",
            spotify_url:
              "https://open.spotify.com/track/0000000000000000000088",
            duration_ms: 180000,
            progress_ms: 45000,
            response_received_at_ms: Date.now(),
            observed_at_ms: Date.now(),
          }
        : null,
    }),
  );
  await login(page);
  const widget = page.locator(".sidebar-now");
  await expect(widget.getByRole("link")).toContainText("A song");
  await expect(widget.getByRole("progressbar")).toBeVisible();
  const titleText = widget.locator(".playback-title-text");
  await expect
    .poll(() => titleText.evaluate((node) => node.getAnimations().length))
    .toBe(1);
  const frames = await titleText.evaluate((node) =>
    node
      .getAnimations()[0]
      .effect.getKeyframes()
      .map((frame) => frame.transform),
  );
  expect(frames[0]).toBe(frames.at(-1));
  expect(frames.some((frame) => frame.includes("translateX(-"))).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(() => titleText.evaluate((node) => node.getAnimations().length))
    .toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const lefts = await widget
    .locator(".playback-copy")
    .locator(":scope > small, :scope > a, :scope > span")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().left),
    );
  expect(Math.max(...lefts) - Math.min(...lefts)).toBeLessThanOrEqual(1);
  const collapse = page.getByRole("button", {
    name: "Collapse sidebar",
    exact: true,
  });
  await collapse.hover();
  await expect(collapse).toHaveCSS("box-shadow", "none");
  await expect(page.locator(".sidebar .wordmark > .accent")).toHaveText(".");
  expect((await widget.boundingBox()).height).toBeLessThan(175);
  const compactHeight = (await widget.boundingBox()).height;
  expect(
    await widget.evaluate((node) => {
      const cover = node
        .querySelector(".now-details > .cover")
        .getBoundingClientRect();
      const copy = node.querySelector(".playback-copy").getBoundingClientRect();
      const style = getComputedStyle(node);
      return Math.abs(
        Math.min(cover.top, copy.top) -
          node.getBoundingClientRect().top -
          parseFloat(style.borderTopWidth) -
          parseFloat(style.paddingTop),
      );
    }),
  ).toBeLessThan(1);
  const artworkToggle = widget.locator(".now-expand-toggle");
  await page.mouse.move(800, 100);
  await expect(artworkToggle).toHaveCSS("opacity", "0");
  await widget.hover();
  await expect(artworkToggle).toHaveCSS("opacity", "1");
  await artworkToggle.click();
  await expect
    .poll(async () => (await widget.boundingBox()).height)
    .toBeGreaterThan(compactHeight + 100);
  await expect(widget.locator(".now-details > .cover")).toBeHidden();
  await expect(widget.locator(".playback-copy > a")).toHaveCSS(
    "font-size",
    "16px",
  );
  await page.locator("#main").click({ position: { x: 5, y: 5 } });
  await page.mouse.move(800, 100);
  await expect(artworkToggle).toHaveCSS("opacity", "0");
  await artworkToggle.focus();
  await expect(artworkToggle).toHaveCSS("opacity", "1");
  await widget.hover();
  await page.screenshot({
    path: "test-results/now-playing-toggle-hover.png",
    animations: "disabled",
  });
  await widget
    .getByRole("button", { name: "Collapse now playing artwork", exact: true })
    .click();
  await expect
    .poll(async () => (await widget.boundingBox()).height)
    .toBeLessThan(compactHeight + 1);
  await expect(widget.locator(".now-details > .cover")).toBeVisible();
  await page.screenshot({
    path: `test-results/gui-${browserName}-sidebar-playback.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Collapse sidebar", exact: true })
    .click();
  await expect(widget.getByRole("progressbar")).toBeHidden();
  songTitle = "Short";
  await page.reload();
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click();
  await expect(
    widget.getByRole("link", { name: "Short", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => titleText.evaluate((node) => node.getAnimations().length))
    .toBe(0);
  // No song after the expanded state: never leave a large empty music-note panel.
  await widget
    .getByRole("button", { name: "Expand now playing artwork", exact: true })
    .click();
  songTitle = "";
  await page.reload();
  await expect(widget).toContainText("Nothing playing");
  await expect(widget.locator(".now-expand-toggle")).toHaveCount(0);
  expect((await widget.boundingBox()).height).toBeLessThan(155);
});
test("first star accepts half a star and album listen rows stay compact", async ({
  page,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.goto(`/music/albums/${archive.rankings.albums[0].id}`);
  const first = page.locator(".star-button").first();
  await expect(first).toBeVisible();
  const box = await first.boundingBox();
  await first.hover({ position: { x: box.width * 0.25, y: box.height / 2 } });
  await expect(first.locator(".material-icons-outlined")).toHaveText(
    "star_half",
  );
  await first.click({ position: { x: box.width * 0.25, y: box.height / 2 } });
  await expect(page.getByLabel("Rating in stars", { exact: true })).toHaveText(
    "0.5 / 5",
  );
  await page.reload();
  await expect(page.getByLabel("Rating in stars", { exact: true })).toHaveText(
    "0.5 / 5",
  );
  const row = page.locator(".listen-context-albums").first();
  expect((await row.boundingBox()).height).toBeLessThanOrEqual(100);
});
test("compact music toolbar, adjustable grids, aligned collections and collage PNG export", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/v1/artwork/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#687f9c"/><circle cx="300" cy="300" r="170" fill="#d8c78c"/></svg>',
    }),
  );
  let includeImageCredits = false;
  await page.route("**/api/v1/artwork/**/credit", (route) =>
    route.fulfill({
      json: includeImageCredits
        ? {
            provider: "wikidata",
            source_url: "https://commons.wikimedia.org/wiki/File:Fixture.jpg",
            image_url: "https://upload.wikimedia.org/fixture.jpg",
            author:
              '<b>Fixture author</b><img src=x onerror="window.creditAttack=true">',
            license: "CC BY 4.0",
            license_url: "https://creativecommons.org/licenses/by/4.0/",
            credit: "Fixture attribution",
          }
        : null,
    }),
  );
  await page.route("**/api/v1/consultation/rankings/*?*", async (route) => {
    const response = await route.fetch(),
      data = await response.json();
    if (data.items.length)
      data.items = Array.from({ length: 20 }, (_, index) => ({
        ...data.items[0],
        id: `${data.items[0].id}-${index}`,
        name: `${data.items[0].name} ${index + 1}`,
        position: index + 1,
        plays: 40 - index,
        listened_ms: (40 - index) * 180000,
      }));
    data.total = data.items.length;
    await route.fulfill({ json: data });
  });
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.goto(`/music/artists/${archive.rankings.artists[0].id}`);
  await expect(
    page.locator(".music-heading").getByLabel("Period", { exact: true }),
  ).toBeVisible();
  const albums = page.getByRole("article", { name: "albums rankings" }),
    tracks = page.getByRole("article", { name: "tracks rankings" });
  await albums.getByRole("button", { name: "Grid", exact: true }).click();
  await expect(
    albums.getByRole("status", { name: "Card size", exact: true }),
  ).toHaveText("Medium");
  await albums
    .getByRole("button", { name: "Smaller cards", exact: true })
    .click();
  const small = (await albums.locator(".music-card").first().boundingBox())
    .width;
  expect(small).toBeGreaterThanOrEqual(100);
  expect(small).toBeLessThan(140);
  const gridBox = await albums.locator(".music-grid").boundingBox();
  const firstRow = await albums.locator(".music-card").evaluateAll((nodes) => {
    const y = nodes[0].getBoundingClientRect().y;
    return nodes
      .map((node) => node.getBoundingClientRect())
      .filter((box) => Math.abs(box.y - y) < 1)
      .map((box) => ({ x: box.x, width: box.width }));
  });
  const lastCell = firstRow.at(-1);
  expect(
    Math.abs(lastCell.x + lastCell.width - gridBox.x - gridBox.width),
  ).toBeLessThan(1);
  await albums
    .getByRole("button", { name: "Larger cards", exact: true })
    .click();
  await expect(
    albums.getByRole("status", { name: "Card size", exact: true }),
  ).toHaveText("Medium");
  expect(
    (await albums.locator(".music-card").first().boundingBox()).width,
  ).toBeGreaterThan(small + 25);
  await page.reload();
  await expect(
    albums.getByRole("status", { name: "Card size", exact: true }),
  ).toHaveText("Medium");
  let medium = 0;
  await expect
    .poll(async () => {
      medium =
        (await albums.locator(".music-card").first().boundingBox())?.width || 0;
      return medium;
    })
    .toBeGreaterThan(0);
  await albums
    .getByRole("button", { name: "Larger cards", exact: true })
    .click();
  await expect(
    albums.getByRole("status", { name: "Card size", exact: true }),
  ).toHaveText("Large");
  expect(
    (await albums.locator(".music-card").first().boundingBox()).width,
  ).toBeGreaterThan(medium + 25);
  await albums
    .getByRole("button", { name: "Smaller cards", exact: true })
    .click();
  await tracks.getByRole("button", { name: "List", exact: true }).click();
  const ab = await albums.boundingBox(),
    tb = await tracks.boundingBox();
  expect(Math.abs(ab.y + ab.height - tb.y - tb.height)).toBeLessThanOrEqual(2);
  const last = tracks.locator(".ranking-row").last();
  expect(
    parseFloat(await last.evaluate((e) => getComputedStyle(e).paddingBottom)),
  ).toBeGreaterThanOrEqual(10);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: `test-results/gui-${browserName}-music-density.png`,
    fullPage: true,
    animations: "disabled",
  });
  await albums.getByRole("button", { name: "Collage", exact: true }).click();
  const collage = albums.getByRole("region", { name: "Album collage" });
  await expect(collage.locator(".collage-tile")).toHaveCount(16);
  await expect.poll(() => collage.locator("img").count()).toBe(16);
  const cells = await collage.locator(".collage-tile").evaluateAll((nodes) =>
    nodes.map((e) => ({
      x: parseFloat(e.style.left) / 100,
      y: parseFloat(e.style.top) / 100,
      w: parseFloat(e.style.width) / 100,
      h: parseFloat(e.style.height) / 100,
    })),
  );
  expect(cells.reduce((sum, t) => sum + t.w * t.h, 0)).toBeCloseTo(1, 5);
  await expect(
    collage.getByRole("list", { name: "Collage listening shares" }),
  ).toBeVisible();
  const collageBtn = albums.getByRole("button", {
    name: "Collage",
    exact: true,
  });
  await expect(collageBtn).toHaveAttribute("aria-pressed", "true");
  await expect(collageBtn).toHaveCSS("outline-style", "none");

  for (let i = 0; i < cells.length; i++)
    for (let j = i + 1; j < cells.length; j++) {
      const a = cells[i],
        b = cells[j];
      expect(
        Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
          Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)),
      ).toBeLessThan(0.000001);
    }
  const readyDownload = page.waitForEvent("download");
  await collage
    .getByRole("button", { name: "Download PNG", exact: true })
    .click();
  const download = await readyDownload;
  expect(download.suggestedFilename()).toBe("scrobbl-albums-collage.png");
  const png = await require("node:fs/promises").readFile(await download.path());
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  expect(png.readUInt32BE(16)).toBe(1200);
  const preview = await collage.locator(".collage-preview").boundingBox();
  expect(png.readUInt32BE(20)).toBe(
    Math.round((preview.height / preview.width) * 1200) + 120,
  );
  includeImageCredits = true;
  await page.evaluate(() => {
    window.collageText = [];
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.collageText.push(text);
      return original.call(this, text, ...args);
    };
  });
  const creditedDownload = page.waitForEvent("download");
  await collage
    .getByRole("button", { name: "Download PNG", exact: true })
    .click();
  const creditedPng = await require("node:fs/promises").readFile(
    await (await creditedDownload).path(),
  );
  expect(creditedPng.readUInt32BE(20)).toBeGreaterThan(png.readUInt32BE(20));
  const attribution = await page.evaluate(() => window.collageText.join(" "));
  expect(attribution).toContain("Fixture author");
  expect(attribution).toContain("CC BY 4.0");
  expect(attribution).toContain(
    "https://commons.wikimedia.org/wiki/File:Fixture.jpg",
  );
  expect(await page.evaluate(() => window.creditAttack)).toBeUndefined();
  await page.screenshot({
    path: `test-results/gui-${browserName}-album-collage.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.goto("/rankings/artists?period=all");
  await page.getByRole("button", { name: "Collage", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Artist collage" })
      .locator(".collage-tile"),
  ).toHaveCount(16);
});

test("now playing opens the archived track locally and handles tracks awaiting collection", async ({
  page,
}) => {
  let trackId = null;
  await page.route("**/api/spotify/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      json: {
        ...(await response.json()),
        connected: true,
        connection: "verified",
      },
    });
  });
  await page.route("**/api/spotify/now-playing", (route) =>
    route.fulfill({
      json: {
        track_id: trackId,
        title: "Seed song",
        artists: [{ id: "artist", name: "Seed artist" }],
        album: "Seed album",
        cover_url: null,
        spotify_url: "https://open.spotify.com/track/0000000000000000000088",
        duration_ms: 180000,
        progress_ms: 45000,
        response_received_at_ms: Date.now(),
        observed_at_ms: Date.now(),
      },
    }),
  );
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  trackId = archive.rankings.tracks[0].id;
  await page.reload();
  const link = page
    .locator(".sidebar-now")
    .getByRole("link", { name: "Seed song", exact: true });
  await expect(link).toHaveAttribute("href", /\/music\/tracks\//);
  await link.click();
  await expect(page.locator(".music-heading")).toContainText(
    "Track by Seed artist",
  );
  await page.goto(`/music/albums/${archive.rankings.albums[0].id}`);
  await expect(page.locator(".music-heading")).toContainText(
    "Album by Seed artist",
  );
  trackId = null;
  await page.reload();
  await page
    .locator(".sidebar-now")
    .getByRole("link", { name: "Seed song", exact: true })
    .click();
  await expect(page).toHaveURL(/\/music\/now-playing/);
  await expect(
    page.getByRole("heading", { name: "Playing now", exact: true }),
  ).toBeVisible();
  expect(
    (await (await page.request.get("/api/dashboard?period=all")).json()).totals
      .records,
  ).toBe(archive.totals.records);
});
test("music header and history disclosure keep their geometry", async ({
  page,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  for (const kind of ["albums", "tracks"]) {
    await page.goto(
      `/music/${kind}/${archive.rankings[kind][0].id}?period=all`,
    );
    await expect(page.locator(".music-heading h1")).toBeVisible();
    const row = page.locator(`.listen-context-${kind}`).first();
    const arrow = row.locator("summary");
    await arrow.scrollIntoViewIfNeeded();
    const before = await arrow.boundingBox();
    await arrow.click();
    await expect(row.locator("details")).toHaveAttribute("open");
    const after = await arrow.boundingBox();
    expect(Math.abs(after.x - before.x)).toBeLessThan(1);
    expect(Math.abs(after.y - before.y)).toBeLessThan(1);
    await page.mouse.click(
      before.x + before.width / 2,
      before.y + before.height / 2,
    );
    await expect(row.locator("details")).not.toHaveAttribute("open");
    const heading = page.locator(".music-heading");
    await heading.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        heading.evaluate((node) => {
          const cover = node
            .querySelector(":scope > .cover")
            .getBoundingClientRect();
          const back = node
            .querySelector(".music-back")
            .getBoundingClientRect();
          const filters = node
            .querySelector(".music-period")
            .getBoundingClientRect();
          return Math.max(
            Math.abs(cover.top - back.top),
            Math.abs(cover.bottom - filters.bottom),
          );
        }),
      )
      .toBeLessThan(1);
    await page.screenshot({
      path: "test-results/gui-sixth-" + kind + ".png",
      fullPage: true,
      animations: "disabled",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await arrow.scrollIntoViewIfNeeded();
    const mobile = await arrow.boundingBox();
    await arrow.click();
    const expanded = await arrow.boundingBox();
    expect(Math.abs(expanded.x - mobile.x)).toBeLessThan(1);
    expect(Math.abs(expanded.y - mobile.y)).toBeLessThan(1);
    await arrow.click();
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  await page.goto("/activities");
  await expect(
    page.getByRole("button", { name: /^Activities:/ }),
  ).toBeVisible();
  await expect(page.locator(".sidebar-activities")).toHaveCount(0);
});

test("overview charts and activity reports have compact responsive layouts", async ({
  page,
  browserName,
}) => {
  const running = {
    id: "demo-import",
    kind: "spotify_import",
    filename: "Streaming history · October",
    state: "running",
    phase: "processing",
    attempt: 1,
    processed: 1250,
    expected_rows: 5000,
    added: 1040,
    duplicates: 210,
    reconciled: 0,
    invalid: 0,
    skipped: 0,
    ambiguous: 0,
    originals: 1250,
    variants: 0,
    below_threshold: 0,
    outcome: null,
    inventory_complete: true,
    retry_at_ms: null,
    error_code: null,
    target_timezone: null,
    target_week_start: null,
  };
  await page.route("**/api/v1/activities", (route) =>
    route.fulfill({ json: [running] }),
  );
  await page.route("**/api/v1/activities/demo-import", (route) =>
    route.fulfill({
      json: {
        activity: running,
        source_parameters: { account: "Your Spotify account" },
        members: [],
        issues: [],
      },
    }),
  );
  await page.route("**/api/dashboard?*", async (route) => {
    const data = await (await route.fetch()).json();
    for (const kind of ["artists", "albums", "tracks"]) {
      const first = data.rankings[kind][0];
      data.rankings[kind] = ["First", "Second", "Third", "Fourth", "Fifth"].map(
        (label, i) => ({
          ...first,
          id: first.id + "-" + i,
          name: label + " " + kind.slice(0, -1),
          position: i + 1,
          plays: 50 - i * 9,
          actual_ms: 0,
          listened_ms: (5 - i) * 180000,
          estimated_ms: (5 - i) * 180000,
        }),
      );
    }
    return route.fulfill({ json: data });
  });
  await login(page);
  await expect(page.locator(".now-panel")).toHaveCount(0);
  await expect(page.locator(".ranking-meter")).toHaveCount(15);
  const first = page.locator(".overview-rankings article").first();
  const title = await first.locator(".panel-title").boundingBox();
  const item = await first.locator(".ranking-row").first().boundingBox();
  expect(item.y - title.y - title.height).toBeGreaterThanOrEqual(12);
  const bars = first.locator(".ranking-meter > span");
  await expect(bars.last()).toHaveAttribute("style", "width: 28%;");
  await chooseOption(
    page.getByRole("combobox", { name: "Rank by", exact: true }),
    "time",
  );
  await expect(bars.last()).toHaveAttribute("style", "width: 20%;");
  await chooseOption(
    page.getByRole("combobox", { name: "Rank by", exact: true }),
    "plays",
  );
  await first.locator(".ranking-row").first().hover();
  await page.screenshot({
    path: "test-results/gui-sixth-overview-" + browserName + ".png",
    fullPage: true,
    animations: "disabled",
  });
  await page.goto("/activities");
  const activityTrigger = page.getByRole("button", { name: /^Activities:/ });
  await activityTrigger.click();
  await expect(activityTrigger).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.locator(".sidebar-job").first().getByRole("progressbar"),
  ).toHaveAttribute("value", "1250");
  await page.keyboard.press("Escape");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(
      page.locator(".activity-row:not(.artwork-work)").first(),
    ).toContainText("Streaming history");
    await page.screenshot({
      path:
        "test-results/gui-sixth-activities-" +
        width +
        "-" +
        browserName +
        ".png",
      fullPage: true,
      animations: "disabled",
    });
    await page.locator(".activity-row-heading a").first().click();
    await expect(page.locator(".activity-detail")).toBeVisible();
    await expect(
      page.locator(".activity-detail .activity-progress progress"),
    ).toHaveAttribute("value", "1250");
    await expect(page.locator(".activity-results")).toContainText("1,040");
    await expect(page.locator(".activity-diagnostics")).not.toHaveAttribute(
      "open",
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path:
        "test-results/gui-sixth-activity-detail-" +
        width +
        "-" +
        browserName +
        ".png",
      fullPage: true,
      animations: "disabled",
    });
    await page
      .getByRole("link", { name: "All activities", exact: true })
      .click();
  }
});

test("period notices do not move controls and music artwork stays square", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page);
  await expect(page.locator("#dashboard-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  const controls = page.locator(".overview-heading .filters [role=combobox]");
  const before = await controls.evaluateAll((nodes) =>
    nodes.map((node) => ({
      x: node.getBoundingClientRect().x,
      y: node.getBoundingClientRect().y,
    })),
  );
  await chooseOption(controls.first(), "month");
  const after = await controls.evaluateAll((nodes) =>
    nodes.map((node) => ({
      x: node.getBoundingClientRect().x,
      y: node.getBoundingClientRect().y,
    })),
  );
  for (let i = 0; i < before.length; i++) {
    expect(Math.abs(after[i].x - before[i].x)).toBeLessThan(1);
    expect(Math.abs(after[i].y - before[i].y)).toBeLessThan(1);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: "test-results/gui-seventh-period.png",
    fullPage: true,
    animations: "disabled",
  });
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  for (const kind of ["artists", "albums", "tracks"]) {
    await page.goto("/music/" + kind + "/" + archive.rankings[kind][0].id);
    const cover = page.locator(".music-heading > .cover");
    await expect(cover).toBeVisible();
    await expect
      .poll(async () => {
        const box = await cover.boundingBox();
        return box ? Math.abs(box.width - box.height) : Infinity;
      })
      .toBeLessThan(1);
    await expect(cover).toHaveCSS("object-fit", "contain");
    if (kind === "albums") {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: "test-results/gui-seventh-square-header.png",
        fullPage: true,
        animations: "disabled",
      });
    }
  }
});

test("music artwork is square from the first frame through delayed image loading", async ({
  page,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.addInitScript(() => {
    window.artworkFrames = [];
    const sample = () => {
      const node = document.querySelector(".music-heading > .cover");
      if (node) {
        const box = node.getBoundingClientRect();
        window.artworkFrames.push({
          tag: node.tagName,
          width: box.width,
          height: box.height,
        });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.route("**/api/v1/artwork/**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#7c9bac"/></svg>',
    });
  });
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const kind of ["artists", "albums", "tracks"]) {
      await page.goto("/music/" + kind + "/" + archive.rankings[kind][0].id);
      await expect(page.locator(".music-heading .cover-image")).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document.querySelector(".music-heading .cover-image")?.complete,
          ),
        )
        .toBe(true);
      const frames = await page.evaluate(() => window.artworkFrames);
      expect(frames.some((frame) => frame.tag === "SPAN")).toBe(true);
      expect(
        frames.filter((frame) => Math.abs(frame.width - frame.height) > 1),
      ).toEqual([]);
    }
  }
});

test("history collaborators share a baseline and album edits have equal panels", async ({
  page,
}) => {
  await page.route("**/api/history?*", async (route) => {
    const response = await route.fetch(),
      data = await response.json();
    data.items = data.items.map((item) => ({
      ...item,
      artists: [
        { id: "first", name: "First artist" },
        { id: "second", name: "Second artist" },
      ],
    }));
    await route.fulfill({ json: data });
  });
  await login(page, "/history?period=all");
  const artists = page.locator(".listen-title small").first().getByRole("link");
  await expect(artists).toHaveCount(2);
  const first = await artists.first().boundingBox(),
    second = await artists.last().boundingBox();
  expect(Math.abs(first.y - second.y)).toBeLessThan(1);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: "test-results/gui-seventh-collaborators.png",
    fullPage: true,
    animations: "disabled",
  });
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.goto("/music/albums/" + archive.rankings.albums[0].id + "/edit");
  const details = await page.locator(".details-editor").boundingBox(),
    artwork = await page.locator(".artwork-editor").boundingBox();
  expect(Math.abs(details.height - artwork.height)).toBeLessThan(1);
  await expect(
    page.getByRole("link", { name: "Back to album", exact: true }),
  ).toHaveClass(/button/);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: "test-results/gui-seventh-album-edit.png",
    fullPage: true,
    animations: "disabled",
  });
});

test("artwork downloads appear in activities and continue across navigation", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const saved = new Set();
  let downloads = 0;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#7c9bac"/><circle cx="300" cy="150" r="130" fill="#e8cb8b"/></svg>';
  await page.route("**/api/v1/artwork/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/artwork/unavailable")
      return route.continue();
    if (url.pathname.endsWith("/credit")) return route.fulfill({ json: null });
    if (url.searchParams.has("cached"))
      return route.fulfill(
        saved.has(url.pathname)
          ? { contentType: "image/svg+xml", body: svg }
          : { status: 404, body: "" },
      );
    downloads++;
    await gate;
    saved.add(url.pathname);
    await route.fulfill({ contentType: "image/svg+xml", body: svg });
  });
  try {
    await login(page, "/rankings/albums?period=all");
    await page.getByRole("button", { name: /^Activities:/ }).click();
    await page.locator("#activity-menu .artwork-work").click();
    const work = page.getByRole("article", {
      name: "Artwork downloads",
      exact: true,
    });
    await expect(work).toContainText("1 remaining");
    await expect(work.getByRole("progressbar")).toHaveAttribute("value", "0");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: "test-results/gui-seventh-artwork-" + browserName + ".png",
      fullPage: true,
      animations: "disabled",
    });
    release();
    await expect(work).toContainText("1 saved");
    await expect(work).toContainText(
      /Complete|Finished with unavailable images/,
    );
    await expect(page.locator(".sidebar .artwork-work")).toHaveCount(0);
    await page.goto("/rankings/albums?period=all");
    await expect(
      page.locator(".music-card img, .ranking-row img").first(),
    ).toBeVisible();
    expect(downloads).toBe(1);
  } finally {
    release();
  }
});

test("queued artwork survives leaving the requesting page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const downloaded = new Set();
  await page.route(
    "**/api/v1/consultation/rankings/albums?*",
    async (route) => {
      const data = await (await route.fetch()).json();
      data.items = Array.from({ length: 3 }, (_, i) => ({
        ...data.items[0],
        id: `queued-${i}`,
        name: `Queued album ${i}`,
        cover_url: `/api/v1/artwork/albums/queued-${i}`,
      }));
      data.total = 3;
      await route.fulfill({ json: data });
    },
  );
  await page.route("**/api/v1/artwork/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/artwork/unavailable")
      return route.continue();
    if (url.pathname.endsWith("/credit")) return route.fulfill({ json: null });
    if (url.searchParams.has("cached"))
      return route.fulfill({ status: 404, body: "" });
    await gate;
    downloaded.add(url.pathname);
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#7c9bac"/></svg>',
    });
  });
  try {
    await login(page, "/rankings/albums?period=all");
    await page.getByRole("button", { name: /^Activities:/ }).click();
    await expect(page.locator("#activity-menu .artwork-work")).toContainText(
      "3 remaining",
    );
    await page.screenshot({
      path: "test-results/artwork-activity-desktop.png",
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    // SPA navigation unmounts every requesting ranking card.
    await page
      .locator(".sidebar nav")
      .getByRole("link", { name: "Settings", exact: true })
      .click();
    await page.evaluate(() => {
      history.pushState({}, "", "/activities");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    const work = page.getByRole("article", {
      name: "Artwork downloads",
      exact: true,
    });
    await expect(work).toContainText("3 remaining");
    release();
    await expect(work).toContainText("3 saved");
    expect(
      [...downloaded].filter((url) => url.includes("queued-")),
    ).toHaveLength(3);
  } finally {
    release();
  }
});

test("library search opens every music kind and keeps the query on return", async ({
  page,
}) => {
  await login(page, "/search");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  expect(
    await nav
      .getByRole("link")
      .evaluateAll((links) =>
        links.slice(0, 2).map((link) => link.getAttribute("aria-label")),
      ),
  ).toEqual(["Overview", "Search"]);
  await expect(page.locator(".sidebar-activities")).toHaveCount(0);
  const query = page.getByRole("searchbox", {
    name: "Artist, album or track name",
  });
  await query.fill("Seed");
  await query.press("Enter");
  for (const [kind, name] of [
    ["artists", "Seed artist"],
    ["albums", "Seed album"],
    ["tracks", "Seed song"],
  ]) {
    const group = page.locator(`section[aria-labelledby="search-${kind}"]`);
    await expect(group.getByRole("link")).toContainText(name);
    await group.getByRole("link").click();
    await expect(page.locator(".music-heading h1")).toContainText(name);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(query).toHaveValue("Seed");
    await expect(page).toHaveURL(/\/search\?q=Seed$/);
  }
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.locator(".search-result-list")).toHaveCount(3);
    const form = await page.locator(".library-search-form").boundingBox();
    const main = await page.locator(".library-search").boundingBox();
    expect(Math.abs(form.width - main.width)).toBeLessThan(1);
    await query.focus();
    await expect(query).toHaveCSS("outline-style", "none");
    await expect(page.locator(".library-search-form")).toHaveCSS(
      "outline-style",
      "none",
    );
    await expect(
      page.locator(".search-result-list > li > a > .cover"),
    ).toHaveCount(3);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/library-search-${width}.png`,
      animations: "disabled",
    });
    await page.getByRole("button", { name: /^Activities:/ }).click();
    await expect(
      page.getByRole("region", { name: "Current activities" }),
    ).toBeVisible();
    await page.screenshot({
      path: `test-results/activity-menu-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: /^Activities:/ }),
    ).toBeFocused();
  }
  await page
    .getByRole("group", { name: "Search categories" })
    .getByRole("button", { name: "Tracks", exact: true })
    .click();
  await expect(page.locator(".search-result-group")).toHaveCount(1);
  await page.reload();
  await expect(query).toHaveValue("Seed");
  await expect(
    page.getByRole("button", { name: "Tracks", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await query.fill("No matching song");
  await query.press("Enter");
  await expect(page.locator(".search-no-matches")).toContainText(
    "No tracks match",
  );
  await page.route("**/api/v1/consultation/search/tracks?*", (route) =>
    route.fulfill({
      status: 503,
      json: { error: "Search unavailable. Try again." },
    }),
  );
  await query.fill("Seed");
  await query.press("Enter");
  await expect(
    page.locator(".search-result-group").getByRole("alert"),
  ).toContainText("Search unavailable");
  await page.unroute("**/api/v1/consultation/search/tracks?*");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.locator(".search-result-list")).toContainText("Seed song");
  await query.fill("");
  await query.press("Enter");
  await expect(page.locator(".search-result-list")).toHaveCount(0);
  await expect(page.locator(".search-start")).toBeVisible();
});

test("search editions show artwork and keep every edition accessible in both themes", async ({
  page,
}) => {
  await login(page, "/search");
  await page.route("**/api/v1/consultation/search/tracks?*", (route) =>
    route.fulfill({
      json: [
        {
          id: "popular-edition",
          name: "NORMAL",
          subtitle: "Artist · Album",
          cover_url: "/api/v1/artwork/albums/search-test",
          plays: 12,
          editions: [
            {
              id: "popular-edition",
              subtitle: "Artist · Album",
              cover_url: "/api/v1/artwork/albums/search-test",
              plays: 9,
            },
            {
              id: "other-edition",
              subtitle: "Artist · Another edition with a long album title",
              cover_url: "/api/v1/artwork/albums/search-test",
              plays: 3,
            },
          ],
        },
      ],
    }),
  );
  await page.route("**/api/v1/artwork/albums/search-test*", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY5kAAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
  await page.goto("/search?q=Normal&kind=tracks");
  const result = page.locator(".search-result-list > li");
  await expect(result).toHaveCount(1);
  await expect(result.locator(":scope > a")).toHaveAttribute(
    "href",
    "/music/tracks/popular-edition?period=all",
  );
  await expect(result.locator(":scope > a .search-result-plays")).toContainText(
    "12",
  );
  await result.locator("summary").click();
  await expect(result.locator(".search-editions a")).toHaveCount(2);
  await expect(result.locator(".search-editions a").last()).toHaveAttribute(
    "href",
    "/music/tracks/other-edition?period=all",
  );
  await expect(result.locator(".cover-image")).toHaveCount(3);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `test-results/search-editions-${colorScheme}-${width}.png`,
        animations: "disabled",
      });
    }
  }
  await page.goto("/search");
  await expect(page.locator(".search-start")).toBeVisible();
  await page.screenshot({
    path: "test-results/search-empty-dark.png",
    animations: "disabled",
  });
});

test("image credits open beside square artwork without moving page content", async ({
  page,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.route("**/api/v1/artwork/**", (route) => {
    if (new URL(route.request().url()).pathname.endsWith("/credit"))
      return route.fulfill({
        json: {
          provider: "wikidata",
          source_url: "https://commons.wikimedia.org/wiki/File:Example.jpg",
          image_url: "https://upload.wikimedia.org/example.jpg",
          author: "<b>Example photographer</b>",
          credit: "A long credit ".repeat(25),
          license: "CC BY-SA 4.0",
          license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
        },
      });
    return route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#7c9bac"/></svg>',
    });
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const kind of ["albums", "artists", "tracks"]) {
      await page.goto(
        `/music/${kind}/${archive.rankings[kind][0].id}?period=all`,
      );
      const credit = page.getByRole("button", {
        name: "Image credits",
        exact: true,
      });
      await page.locator(".music-heading .cover").hover();
      await expect(credit).toBeVisible();
      const header = page.locator(".music-heading");
      const before = await header.boundingBox();
      await credit.click();
      await expect(
        page.getByRole("region", { name: "Image credits" }),
      ).toContainText("Example photographer");
      expect(await header.boundingBox()).toEqual(before);
      await expect(page.locator(".music-heading .cover-image")).toHaveCSS(
        "object-fit",
        "cover",
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `test-results/image-credits-${kind}-${width}.png`,
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      await expect(credit).toBeFocused();
      const coverImage = page.locator(".music-heading .cover-image");
      await coverImage.click();
      const lightbox = page.getByRole("dialog", { name: "Enlarged artwork" });
      await expect(lightbox).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(lightbox).not.toBeVisible();
    }
  }
});

test("album evidence aligns with closed columns and disclosures animate", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.goto("/music/albums/" + archive.rankings.albums[0].id);
  const row = page.locator(".listen-context-albums").first();
  const dateX = (await row.locator(".listen-date").boundingBox()).x;
  await expect(row.locator(".listen-artists")).toHaveCount(0);
  const motion = await row.locator("summary").evaluate((summary) => {
    summary.click();
    const body = summary.parentElement.querySelector("dl");
    const animation = body.getAnimations()[0];
    if (!animation) return null;
    animation.pause();
    animation.currentTime = 0;
    const start = body.getBoundingClientRect().height;
    animation.currentTime = 80;
    const middle = body.getBoundingClientRect().height;
    animation.finish();
    return {
      start,
      middle,
      end: body.getBoundingClientRect().height,
      duration: animation.effect.getTiming().duration,
    };
  });
  expect(motion.duration).toBe(160);
  expect(motion.middle).toBeGreaterThan(motion.start);
  expect(motion.middle).toBeLessThan(motion.end);
  expect(
    Math.abs((await row.locator("dl > div").nth(0).boundingBox()).x - dateX),
  ).toBeLessThan(1);
  await row.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: "test-results/gui-seventh-evidence-" + browserName + ".png",
    fullPage: true,
    animations: "disabled",
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await row.locator("summary").evaluate((summary) => {
    summary.click();
    return {
      open: summary.parentElement.open,
      animations: summary.parentElement.querySelector("dl").getAnimations()
        .length,
    };
  });
  expect(reduced).toEqual({ open: false, animations: 0 });
});

test("weighted collages preserve listening share across sizes and exports", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1440, height: 1600 });
  await page.route("**/api/v1/artwork/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/credit")) return route.fulfill({ json: null });
    const hue =
      [...path].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360;
    return route.fulfill({
      contentType: "image/svg+xml",
      body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="hsl(' +
        hue +
        ',40%,36%)"/><circle cx="300" cy="300" r="210" fill="hsl(' +
        (hue + 75) +
        ',60%,72%)"/></svg>',
    });
  });
  await page.route(
    "**/api/v1/consultation/rankings/albums?*",
    async (route) => {
      const data = await (await route.fetch()).json();
      const source = data.items[0];
      data.items = Array.from({ length: 25 }, (_, i) => ({
        ...source,
        id: "mosaic-" + i,
        name: "Album " + (i + 1),
        position: i + 1,
        cover_url: "/api/v1/artwork/albums/mosaic-" + i,
        plays: Math.max(1, Math.round(400 / 2 ** (i / 2))),
        listened_ms: Math.max(1, Math.round(400 / 2 ** (i / 2))) * 180000,
      }));
      data.total = 25;
      return route.fulfill({ json: data });
    },
  );
  await login(page, "/rankings/albums?period=all");
  await page.getByRole("button", { name: "Collage", exact: true }).click();
  const collage = page.getByRole("region", {
    name: "Album collage",
    exact: true,
  });
  for (const count of [9, 16, 25]) {
    await chooseOption(collage.getByRole("combobox"), String(count));
    await expect(collage.locator(".collage-tile")).toHaveCount(count);
    const boxes = await collage.locator(".collage-tile").evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, w: box.width, h: box.height };
      }),
    );
    expect(boxes[0].w).toBeGreaterThan(boxes.at(-1).w * 1.5);
    for (let i = 0; i < boxes.length; i++) {
      const expectedRatio = Math.max(1, Math.round(400 / 2 ** (i / 2))) / 400;
      expect((boxes[i].w * boxes[i].h) / (boxes[0].w * boxes[0].h)).toBeCloseTo(
        expectedRatio,
        3,
      );
      for (let j = i + 1; j < boxes.length; j++)
        expect(
          Math.max(
            0,
            Math.min(boxes[i].x + boxes[i].w, boxes[j].x + boxes[j].w) -
              Math.max(boxes[i].x, boxes[j].x),
          ) *
            Math.max(
              0,
              Math.min(boxes[i].y + boxes[i].h, boxes[j].y + boxes[j].h) -
                Math.max(boxes[i].y, boxes[j].y),
            ),
        ).toBeLessThan(1);
    }
  }
  await expect.poll(() => collage.locator("img").count()).toBe(25);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: "test-results/gui-seventh-weighted-collage-" + browserName + ".png",
    fullPage: true,
    animations: "disabled",
  });
  const download = page.waitForEvent("download");
  await collage
    .getByRole("button", { name: "Download PNG", exact: true })
    .click();
  const file = await download;
  const png = await require("node:fs/promises").readFile(await file.path());
  const box = await collage.locator(".collage-preview").boundingBox();
  expect(png.readUInt32BE(16)).toBe(1200);
  expect(png.readUInt32BE(20)).toBe(
    Math.round((box.height / box.width) * 1200) + 120,
  );
});

test("returning from music edits keeps the original back destination", async ({
  page,
}) => {
  await login(page, "/rankings/artists?period=all&sort=time");
  for (const action of ["Back to artist", "Cancel", "Save details"]) {
    await page
      .getByRole("link", { name: "Seed artist", exact: true })
      .first()
      .click();
    const artistURL = page.url();
    await page
      .getByRole("link", { name: "Edit details & image", exact: true })
      .click();
    await page
      .getByRole(action === "Save details" ? "button" : "link", {
        name: action,
        exact: true,
      })
      .click();
    await expect(page).toHaveURL(artistURL);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(/rankings\/artists\?period=all&sort=time$/);
  }
});

test("completed artwork reports show missing images without Spotify waits", async ({
  page,
}) => {
  await login(page, "/activities");
  const jobs = await (await page.request.get("/api/v1/activities")).json();
  const job = jobs.find((j) => j.kind === "artwork");
  await expect
    .poll(async () => {
      const detail = await (
        await page.request.get("/api/v1/activities/" + job.id)
      ).json();
      return detail.activity.state;
    })
    .toBe("completed");
  await page.goto("/activities/" + job.id);
  await expect(page.locator(".activity-detail")).toContainText(
    "work independently of Spotify",
  );
  await expect(page.locator(".activity-detail")).not.toContainText(
    "Spotify fallback",
  );
  await expect(
    page.getByRole("link", { name: "Connect Spotify", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Cancel downloads", exact: true }),
  ).toHaveCount(0);
  const completed = await (
    await page.request.get("/api/v1/activities/" + job.id)
  ).json();
  expect(completed.activity.processed).toBe(completed.activity.expected_rows);
  expect(completed.activity.skipped).toBeGreaterThan(0);
});

test("connection disclosures and import layout use the available card width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await login(page, "/settings/connections");
  const card = page.locator(".spotify-card");
  const cardSummary = card.locator(":scope > summary");
  if ((await cardSummary.count()) > 0 && !(await card.evaluate((e) => e.open)))
    await cardSummary.first().click();
  await expect(
    card.getByText("Collection status & diagnostics", { exact: true }),
  ).toBeVisible();
  await expect(card.getByLabel("Collection interval (seconds)")).toBeVisible();
  const guideBtn = card.getByRole("button", { name: /HTTPS/i });
  await guideBtn.click();
  const guideDialog = page.getByRole("dialog");
  await expect(guideDialog).not.toContainText("AdGuard");
  await expect(
    guideDialog.getByText("Use a free DuckDNS name", { exact: true }),
  ).toBeVisible();
  await guideDialog.getByRole("button", { name: "Close" }).click();
  await page.goto("/import");
  const panel = page.locator(".listenbrainz-import");
  const drop = panel.locator(".upload-dropzone");
  await expect(drop).toBeVisible();
  expect((await drop.boundingBox()).width).toBeGreaterThan(
    (await panel.boundingBox()).width * 0.9,
  );
  const resize = page.locator(".sidebar-resizer");
  await resize.hover();
  await expect(resize).toHaveCSS("transition-delay", "0.35s");
  await page.screenshot({
    path: "test-results/gui-wide-import.png",
    fullPage: true,
    animations: "disabled",
  });
});

test("duplicate review controls share a height with flagged history first", async ({
  page,
}) => {
  await login(page, "/review");
  const controls = page.locator(".review-controls");
  const history = controls.getByRole("link", {
    name: "Flagged history",
    exact: true,
  });
  const comparisons = controls.getByRole("button", {
    name: "Comparisons",
    exact: true,
  });
  const trash = controls.getByRole("button", { name: "Trash", exact: true });
  await expect(history).toBeVisible();
  const group = controls.getByRole("group", {
    name: "Review views",
    exact: true,
  });
  const boxes = await Promise.all(
    [history, group, comparisons, trash].map((e) => e.boundingBox()),
  );
  expect(boxes[0].x).toBeLessThan(boxes[1].x);
  expect(Math.abs(boxes[0].height - boxes[1].height)).toBeLessThan(1);
  expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThan(1);
  expect(boxes[2].height).toBe(boxes[3].height);
  await expect(group).toHaveCSS("border-top-width", "1px");
  await expect(comparisons).toHaveCSS("border-top-width", "0px");
  await trash.hover();
  await expect(trash).toHaveCSS("outline-style", "none");
  await trash.click();
  await expect(trash).toHaveAttribute("aria-pressed", "true");
  await expect(group).toHaveAttribute("data-view", "trash");
  await expect(page.locator(".review-view-content")).toHaveCSS(
    "animation-name",
    "review-view-enter",
  );
  await expect
    .poll(() =>
      group.evaluate((node) => getComputedStyle(node, "::before").transform),
    )
    .not.toBe("none");
  await page.screenshot({
    path: "test-results/review-tabs-polished.png",
    animations: "disabled",
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await comparisons.click();
  await expect(page.locator(".review-view-content")).toHaveCSS(
    "animation-name",
    "none",
  );
});

test("artwork editor keeps image credits beside the preview and fields in the wide column", async ({
  page,
}) => {
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.route("**/api/v1/library/artists/*", async (route) => {
    if (new URL(route.request().url()).pathname.endsWith("/group"))
      return route.continue();
    const data = await (await route.fetch()).json();
    data.image_credit = {
      provider: "wikidata",
      source_url: "https://commons.wikimedia.org/wiki/File:Example.jpg",
      image_url: "https://upload.wikimedia.org/example.jpg",
      author: "Example photographer",
      credit: null,
      license: "CC BY-SA 4.0",
      license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
    };
    await route.fulfill({ json: data });
  });
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`/music/artists/${archive.rankings.artists[0].id}/edit`);
    const panel = page.locator(".artwork-editor");
    const preview = panel.locator(".artwork-visual");
    const credit = panel.getByRole("button", {
      name: "Image credits",
      exact: true,
    });
    await expect(credit).toBeVisible();
    const coverBox = await preview.boundingBox();
    const creditBox = await credit.boundingBox();
    expect(creditBox.width).toBeLessThanOrEqual(44);
    expect(creditBox.x).toBeGreaterThanOrEqual(coverBox.x);
    expect(creditBox.x + creditBox.width).toBeLessThanOrEqual(
      coverBox.x + coverBox.width,
    );
    const form = await panel.locator("form").boundingBox();
    expect(form.width).toBeGreaterThan(200);
    if (width > 600)
      expect(form.x).toBeGreaterThan(coverBox.x + coverBox.width);
    await credit.click();
    await expect(
      panel.getByRole("region", { name: "Image credits" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/artwork-editor-polished-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
});

test("listening pattern values reserve room beside the scrollbar", async ({
  page,
}) => {
  await page.route("**/api/v1/consultation/patterns?*", async (route) => {
    const data = await (await route.fetch()).json();
    data.series.devices = Array.from({ length: 30 }, (_, i) => ({
      label: `Device ${i + 1}`,
      count: 10000 - i,
    }));
    data.total = data.series.devices.reduce((sum, bin) => sum + bin.count, 0);
    return route.fulfill({ json: data });
  });
  await login(page);
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  await page.goto("/music/artists/" + archive.rankings.artists[0].id);
  const panel = page.getByRole("article", {
    name: "Listening patterns",
    exact: true,
  });
  await chooseOption(panel.getByRole("combobox"), "devices");
  await expect(panel.getByRole("listitem")).toHaveCount(30);
  const geometry = await panel.locator(".pattern-bars").evaluate((node) => ({
    scrolls: node.scrollHeight > node.clientHeight,
    gap:
      node.getBoundingClientRect().left +
      node.clientWidth -
      Math.max(
        ...Array.from(
          node.querySelectorAll("strong"),
          (text) => text.getBoundingClientRect().right,
        ),
      ),
  }));
  expect(geometry.scrolls).toBe(true);
  expect(geometry.gap).toBeGreaterThanOrEqual(16);
});

test("every active activity offers cancellation in the list and report", async ({
  page,
}) => {
  await login(page, "/activities");
  const template = (
    await (await page.request.get("/api/v1/activities")).json()
  ).find((job) => job.kind === "artwork");
  let job = {
    ...template,
    id: "cancel-any-kind",
    filename: "Test activity",
    state: "running",
    phase: "processing",
    error_code: null,
    retry_at_ms: null,
  };
  await page.route("**/api/v1/activities**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST" && path.endsWith("/cancel")) {
      job = { ...job, state: "cancelled" };
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({
      json:
        path === "/api/v1/activities"
          ? [job]
          : { activity: job, members: [], issues: [], source_parameters: null },
    });
  });
  for (const kind of [
    "spotify_collection",
    "recovery_export",
    "recovery_backup",
    "recovery_verify",
    "recovery_inspect",
    "recovery_restore",
    "calendar",
    "spotify_import",
    "listenbrainz_file",
    "listenbrainz_fetch",
  ]) {
    job = { ...job, kind, state: "running" };
    await page.goto("/activities");
    await page
      .getByRole("button", {
        name: /^Cancel (Test activity|Recalculate assigned calendar)$/,
      })
      .click();
    await expect(
      page.locator(".activity-row:not(.artwork-work) .state-badge"),
    ).toContainText("Cancelled");
    job = { ...job, state: "running" };
    await page.goto("/activities/" + job.id);
    await page
      .getByRole("button", { name: /^Cancel (activity|import|recalculation)$/ })
      .click();
    await expect(page.locator(".activity-detail .state-badge")).toContainText(
      "Cancelled",
    );
  }
});

// A page can have no horizontal scrollbar while text escapes a clipped panel.
// Check each affected container as well as the document width.
async function expectContentFits(locator, boundarySelector) {
  const escaped = await locator.evaluateAll(
    (nodes, selector) =>
      nodes.flatMap((node) => {
        if (!node.getClientRects().length) return [];
        const box = node.getBoundingClientRect();
        const parent = node.parentElement.closest(selector);
        const bounds = parent.getBoundingClientRect();
        return node.scrollWidth > node.clientWidth + 1 ||
          box.left < bounds.left - 1 ||
          box.right > bounds.right + 1
          ? [
              {
                text: node.textContent.slice(0, 80),
                width: box.width,
                scrollWidth: node.scrollWidth,
                available: bounds.width,
              },
            ]
          : [];
      }),
    boundarySelector,
  );
  expect.soft(escaped, `${locator} content bounds`).toEqual([]);
}

test("expanded connection steps and API help keep text and buttons within their panels", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page);
  for (const width of [320, 600, 601, 900, 901, 1100, 1101, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings/connections");
    const spotify = page.locator(".spotify-card");
    await expect(spotify).toBeVisible();
    await expect(page.locator(".connection-step").first()).toBeVisible();
    for (const disclosure of await spotify.locator("details").all()) {
      if (!(await disclosure.evaluate((node) => node.open)))
        await disclosure.locator(":scope > summary").click();
    }
    await page.evaluate(() => document.fonts.ready);
    await expectContentFits(
      page.locator(".connection-step"),
      ".spotify-details",
    );
    await expectContentFits(
      page.locator(".connection-step button:visible"),
      ".connection-step",
    );
    if (width === 320) {
      // Fit the full setup card in one capture without compositor stitching.
      await page.setViewportSize({ width, height: 2000 });
      await page
        .locator(".connection-step")
        .nth(1)
        .screenshot({
          path: `test-results/responsive-${browserName}-spotify-setup.png`,
          animations: "disabled",
          // Chromium can composite this offscreen fixed link into a tall crop.
          style: ".skip-link:not(:focus-visible) { visibility: hidden; }",
        });
    }
    await page.goto("/settings/api-keys");
    await expect(page.locator(".api-step-card")).toHaveCount(3);
    await expectContentFits(
      page.locator(".api-step-content > p"),
      ".api-step-content",
    );
    await expectContentFits(
      page.locator(".api-step-content button"),
      ".api-step-content",
    );
    if (width === 320)
      await page
        .locator(".api-step-card")
        .nth(1)
        .screenshot({
          path: `test-results/responsive-${browserName}-api-origins.png`,
          animations: "disabled",
        });
  }
});

test("long original metadata wraps inside music credits and source-entry controls", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page);
  const names = {
    artists: "AReallyLongUnbrokenArtistName".repeat(5),
    albums: "AReallyLongUnbrokenAlbumTitle".repeat(5),
    tracks: "AReallyLongUnbrokenSongTitle".repeat(5),
  };
  const session = await (await page.request.get("/api/session")).json();
  const upload = await page.request.post("/api/import/spotify", {
    headers: {
      Origin: new URL(page.url()).origin,
      "X-CSRF-Token": session.csrf,
    },
    multipart: {
      files: {
        name: "long-metadata.json",
        mimeType: "application/json",
        buffer: Buffer.from(
          JSON.stringify([
            {
              ts: "2025-05-02T12:03:00Z",
              ms_played: 180000,
              master_metadata_track_name: names.tracks,
              master_metadata_album_artist_name: names.artists,
              master_metadata_album_album_name: names.albums,
              spotify_track_uri: "spotify:track:0000000000000000000099",
            },
          ]),
        ),
      },
    },
  });
  expect(upload.ok()).toBeTruthy();
  const { job_id } = await upload.json();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`/api/v1/activities/${job_id}`)).json())
          .activity.state,
    )
    .toBe("completed");
  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  for (const width of [320, 601, 901, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const kind of ["artists", "albums", "tracks"]) {
      const id = archive.rankings[kind].find(
        (item) => item.name === names[kind],
      ).id;
      await page.goto(`/music/${kind}/${id}?period=all`);
      await expect(page.locator(".music-heading h1")).toContainText(
        names[kind],
      );
      await expectContentFits(
        page.locator(".music-heading .page-heading p"),
        ".page-heading",
      );
      await expectContentFits(
        page.locator(".music-personal > a"),
        ".music-personal",
      );
      if (width === 320 && kind === "albums")
        await page.locator(".music-heading").screenshot({
          path: `test-results/responsive-${browserName}-music-credits.png`,
          animations: "disabled",
        });
      if (kind === "tracks") continue;
      await page.goto(`/music/${kind}/${id}/edit`);
      await expect(page.locator(".group-members .check")).toHaveCount(1);
      await expectContentFits(
        page.locator(".group-members .check > span"),
        ".check",
      );
      await expectContentFits(
        page.locator(".name-group-editor button"),
        ".name-group-editor",
      );
      if (width === 320 && kind === "artists")
        await page.locator(".name-group-editor").screenshot({
          path: `test-results/responsive-${browserName}-source-entries.png`,
          animations: "disabled",
        });
    }
  }
});

test("totals widget lays out three compact columns with left-aligned labels above values and no overlap on narrow viewports", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page);

  for (const width of [320, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);

    const totalsWidget = page.locator(".widget-totals");
    await expect(totalsWidget).toBeVisible();

    const stats = totalsWidget.locator(".stats-grid .stat");
    await expect(stats).toHaveCount(3);

    // 1. Check absence of horizontal overflow
    const hasHorizontalOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth + 1;
    });
    expect(hasHorizontalOverflow).toBeFalsy();

    // 2. Check layout of each stat block
    const statsData = await stats.evaluateAll((nodes) => {
      return nodes.map((stat) => {
        const statBox = stat.getBoundingClientRect();
        const statStyle = window.getComputedStyle(stat);
        const label = stat.querySelector(":scope > span");
        const value = stat.querySelector(":scope > strong");
        const small = stat.querySelector(":scope > small");

        const labelBox = label ? label.getBoundingClientRect() : null;
        const valueBox = value ? value.getBoundingClientRect() : null;
        const smallBox = small ? small.getBoundingClientRect() : null;

        const labelStyle = label ? window.getComputedStyle(label) : null;
        const valueStyle = value ? window.getComputedStyle(value) : null;

        return {
          statBox: {
            top: statBox.top,
            bottom: statBox.bottom,
            left: statBox.left,
            right: statBox.right,
            width: statBox.width,
          },
          statStyle: {
            display: statStyle.display,
            flexDirection: statStyle.flexDirection,
            alignItems: statStyle.alignItems,
            textAlign: statStyle.textAlign,
            justifyContent: statStyle.justifyContent,
          },
          labelBox: labelBox
            ? {
                top: labelBox.top,
                bottom: labelBox.bottom,
                left: labelBox.left,
                right: labelBox.right,
                width: labelBox.width,
              }
            : null,
          valueBox: valueBox
            ? {
                top: valueBox.top,
                bottom: valueBox.bottom,
                left: valueBox.left,
                right: valueBox.right,
                width: valueBox.width,
              }
            : null,
          smallBox: smallBox
            ? {
                top: smallBox.top,
                bottom: smallBox.bottom,
                left: smallBox.left,
                right: smallBox.right,
              }
            : null,
          labelStyle: labelStyle
            ? {
                textAlign: labelStyle.textAlign,
              }
            : null,
          valueStyle: valueStyle
            ? {
                textAlign: valueStyle.textAlign,
              }
            : null,
        };
      });
    });

    // Verify compact layout: the three stats sit side by side in one row
    for (let i = 0; i < statsData.length - 1; i++) {
      expect(
        statsData[i + 1].statBox.left,
        `Stat ${i + 1} should be beside Stat ${i} at ${width}px`,
      ).toBeGreaterThanOrEqual(statsData[i].statBox.right - 1);
      expect(
        Math.abs(statsData[i + 1].statBox.top - statsData[i].statBox.top),
      ).toBeLessThan(1);
    }

    // Verify label on top, value below, left-aligned, and no overlap
    for (let i = 0; i < statsData.length; i++) {
      const { statBox, statStyle, labelBox, valueBox, smallBox } = statsData[i];
      expect(labelBox).not.toBeNull();
      expect(valueBox).not.toBeNull();

      // Label is on top of value (vertical stacking)
      expect(
        valueBox.top,
        `Value should be below label in stat ${i} at ${width}px`,
      ).toBeGreaterThanOrEqual(labelBox.bottom - 1);

      // No geometric overlap between label and value
      const overlapsLabelValue =
        labelBox.left < valueBox.right &&
        labelBox.right > valueBox.left &&
        labelBox.top < valueBox.bottom &&
        labelBox.bottom > valueBox.top;
      expect(
        overlapsLabelValue,
        `Label and value must not overlap geometrically in stat ${i} at ${width}px`,
      ).toBeFalsy();

      // If small/composition is present, it is below value and does not overlap
      if (smallBox) {
        expect(
          smallBox.top,
          `Composition should be below value in stat ${i} at ${width}px`,
        ).toBeGreaterThanOrEqual(valueBox.bottom - 1);
        const overlapsValueSmall =
          valueBox.left < smallBox.right &&
          valueBox.right > smallBox.left &&
          valueBox.top < smallBox.bottom &&
          valueBox.bottom > smallBox.top;
        expect(
          overlapsValueSmall,
          `Value and small must not overlap in stat ${i} at ${width}px`,
        ).toBeFalsy();
      }

      // Left alignment: both label and value start at or near the left edge of the stat box
      // (within padding / rounding tolerance, and definitely not pushed to the right)
      expect(
        Math.abs(labelBox.left - statBox.left),
        `Label left offset in stat ${i} at ${width}px`,
      ).toBeLessThan(16);
      expect(
        Math.abs(valueBox.left - statBox.left),
        `Value left offset in stat ${i} at ${width}px`,
      ).toBeLessThan(16);

      // Align items and text align checks. Newer Chromium (Playwright 1.65)
      // serialises a start alignment as "flow-start"; every engine reports an
      // equivalent keyword for the same computed start alignment.
      for (const value of [statStyle.alignItems, statStyle.justifyContent]) {
        expect(["flex-start", "start", "flow-start"]).toContain(value);
      }
      expect(statStyle.textAlign).toBe("left");
    }
  }
});

test("mobile baseline: overview header uses a two-column filter grid, icon-only topbar Customize button and edit mode hides span controls (< 600px)", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page);

  for (const width of [320, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);

    // 1. Check absence of horizontal overflow
    const hasHorizontalOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth + 1;
    });
    expect(hasHorizontalOverflow).toBeFalsy();

    const overviewHeading = page.locator(".overview-heading");
    await expect(overviewHeading).toBeVisible();

    const headingActions = page.locator(".overview-heading-actions");
    await expect(headingActions).toBeVisible();
    await expect(
      headingActions.getByRole("button", { name: "Customize" }),
    ).toHaveCount(0);

    const topbarActions = page.locator(".topbar-actions");
    const customizeBtn = topbarActions.getByRole("button", {
      name: "Customize",
    });
    const accountBtn = topbarActions.getByRole("button", {
      name: "Account menu",
    });
    await expect(customizeBtn).toBeVisible();
    await expect(customizeBtn).toContainText("tune");

    const periodFilters = page.locator(".overview-heading .filters");
    await expect(periodFilters).toBeVisible();

    // Check touch target & placement of topbar Customize button immediately left of Account menu
    const custBox = await customizeBtn.boundingBox();
    const accountBox = await accountBtn.boundingBox();
    expect(custBox).not.toBeNull();
    expect(accountBox).not.toBeNull();
    expect(Math.round(custBox.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(custBox.height)).toBeGreaterThanOrEqual(44);
    expect(custBox.x + custBox.width).toBeLessThanOrEqual(accountBox.x + 1);

    // Period filter comboboxes (Period and Sort)
    const filterComboboxes = periodFilters.locator("[role=combobox]");
    const comboCount = await filterComboboxes.count();
    expect(comboCount).toBeGreaterThanOrEqual(1);

    const filtersBox = await periodFilters.boundingBox();
    for (let i = 0; i < comboCount; i++) {
      const combo = filterComboboxes.nth(i);
      const box = await combo.boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
      expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);

      // Period and Rank by fill one half each of the two-column filter grid;
      // Order takes the whole next row.
      const expected = i < 2 ? (filtersBox.width - 12) / 2 : filtersBox.width;
      expect(Math.abs(box.width - expected)).toBeLessThan(4);
    }

    // Period and Rank by share one row
    for (let i = 0; i < Math.min(comboCount, 2) - 1; i++) {
      const boxA = await filterComboboxes.nth(i).boundingBox();
      const boxB = await filterComboboxes.nth(i + 1).boundingBox();
      expect(boxB.x).toBeGreaterThanOrEqual(boxA.x + boxA.width - 1);
      expect(Math.abs(boxA.y - boxB.y)).toBeLessThan(1);
    }
  }

  // Interacting with period filter on mobile
  await page.setViewportSize({ width: 390, height: 900 });
  const periodCombo = page
    .locator(".overview-heading .filters [role=combobox]")
    .first();
  await chooseOption(periodCombo, "month");

  // Enter Edit Mode on mobile (390px) via the icon-only topbar button
  const customizeBtn = page
    .locator(".topbar-actions")
    .getByRole("button", { name: "Customize" });
  await customizeBtn.click();

  const editToolbar = page.getByRole("toolbar", {
    name: "Customize dashboard",
  });
  await expect(editToolbar).toBeVisible();

  // In edit mode on mobile (< 600px), check widget edit controls
  const widgets = page.locator(".dashboard-widget.editing");
  const widgetCount = await widgets.count();
  expect(widgetCount).toBeGreaterThan(0);

  for (let i = 0; i < widgetCount; i++) {
    const widget = widgets.nth(i);

    // Span button must be hidden on mobile (< 600px)
    const spanBtn = widget.locator(".widget-span-button");
    await expect(spanBtn).toBeHidden();

    // Reorder buttons (move up/down) must be visible and >= 44px
    const moveUp = widget.locator(".widget-move-up");
    const moveDown = widget.locator(".widget-move-down");
    await expect(moveUp).toBeVisible();
    await expect(moveDown).toBeVisible();
    const upBox = await moveUp.boundingBox();
    const downBox = await moveDown.boundingBox();
    expect(Math.round(upBox.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(upBox.height)).toBeGreaterThanOrEqual(44);
    expect(Math.round(downBox.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(downBox.height)).toBeGreaterThanOrEqual(44);

    // Remove button must be visible and >= 44px
    const removeBtn = widget.locator(".widget-remove-button");
    await expect(removeBtn).toBeVisible();
    const removeBox = await removeBtn.boundingBox();
    expect(Math.round(removeBox.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(removeBox.height)).toBeGreaterThanOrEqual(44);

    // Period override if present
    const overrideControl = widget.locator(".widget-period-override-control");
    if (await overrideControl.isVisible()) {
      const trigger = overrideControl.locator(".select-trigger");
      await expect(trigger).toBeVisible();
      const triggerBox = await trigger.boundingBox();
      expect(Math.round(triggerBox.width)).toBeGreaterThanOrEqual(44);
      expect(Math.round(triggerBox.height)).toBeGreaterThanOrEqual(44);
    }
  }

  // Test period override interaction in edit mode
  const overrideCombobox = page
    .locator(
      ".dashboard-widget.editing .widget-period-override-control [role=combobox]",
    )
    .first();
  if (await overrideCombobox.isVisible()) {
    await chooseOption(overrideCombobox, "week");
  }

  // Test reordering: move second widget up
  const firstIdBefore = await widgets.nth(0).getAttribute("data-widget-id");
  const secondIdBefore = await widgets.nth(1).getAttribute("data-widget-id");
  expect(firstIdBefore).not.toEqual(secondIdBefore);

  await widgets.nth(1).locator(".widget-move-up").click();

  const firstIdAfter = await page
    .locator(".dashboard-widget.editing")
    .nth(0)
    .getAttribute("data-widget-id");
  expect(firstIdAfter).toBe(secondIdBefore);

  // Restore order by moving it back down
  await page
    .locator(".dashboard-widget.editing")
    .nth(0)
    .locator(".widget-move-down")
    .click();
  const firstIdRestored = await page
    .locator(".dashboard-widget.editing")
    .nth(0)
    .getAttribute("data-widget-id");
  expect(firstIdRestored).toBe(firstIdBefore);

  // Exit edit mode (Cancel with confirmation when dirty)
  const cancelBtn = editToolbar.getByRole("button", { name: "Cancel" });
  await expect(cancelBtn).toBeVisible();
  page.once("dialog", async (dialog) => {
    await dialog.accept();
  });
  await cancelBtn.click();
  await expect(editToolbar).toBeHidden();
  await expect(page.locator(".dashboard-widget.editing")).toHaveCount(0);
});

test("mobile baseline: ranking rows and recent listen entries preserve clear spacing without overlap on 320px (#133)", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page);

  await page.setViewportSize({ width: 320, height: 900 });
  await page.evaluate(() => document.fonts.ready);

  // 1. Check absence of horizontal overflow
  const hasHorizontalOverflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth > window.innerWidth + 1;
  });
  expect(hasHorizontalOverflow).toBeFalsy();

  // Helper to check 2D AABB geometric collision between two bounding rects
  const checkNoOverlap = (boxA, boxB, descA, descB) => {
    expect(boxA).not.toBeNull();
    expect(boxB).not.toBeNull();
    const overlaps =
      boxA.left < boxB.right - 0.5 &&
      boxA.right > boxB.left + 0.5 &&
      boxA.top < boxB.bottom - 0.5 &&
      boxA.bottom > boxB.top + 0.5;
    expect(
      overlaps,
      `${descA} must not collide or overlap with ${descB}`,
    ).toBeFalsy();
  };

  // Check ranking rows in overview rankings (.overview-rankings .ranking-row)
  const rankingRows = page.locator(".overview-rankings .ranking-row");
  await expect(rankingRows.first()).toBeVisible();
  const rankRowCount = await rankingRows.count();
  expect(rankRowCount).toBeGreaterThan(0);

  for (let i = 0; i < rankRowCount; i++) {
    const row = rankingRows.nth(i);
    await expect(row).toBeVisible();

    const rowData = await row.evaluate((el) => {
      const rankNum = el.querySelector(".rank-number");
      const cover = el.querySelector(".cover");
      const rankName = el.querySelector(".rank-name");
      const nameLink = rankName?.querySelector(".music-item-link, a");
      const subtitle = rankName?.querySelector("small");
      const rankVal = el.querySelector(".rank-value");
      const plays = rankVal?.querySelector(".rank-plays");
      const time = rankVal?.querySelector(".rank-time");

      const toBox = (node) => {
        if (!node) return null;
        const r = node.getBoundingClientRect();
        return {
          top: r.top,
          bottom: r.bottom,
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
        };
      };

      return {
        rankNumBox: toBox(rankNum),
        coverBox: toBox(cover),
        rankNameBox: toBox(rankName),
        nameLinkBox: toBox(nameLink),
        subtitleBox: toBox(subtitle),
        rankValBox: toBox(rankVal),
        playsBox: toBox(plays),
        timeBox: toBox(time),
      };
    });

    const {
      rankNumBox,
      coverBox,
      rankNameBox,
      nameLinkBox,
      subtitleBox,
      rankValBox,
      playsBox,
      timeBox,
    } = rowData;

    expect(rankNumBox).not.toBeNull();
    expect(rankNameBox).not.toBeNull();
    expect(rankValBox).not.toBeNull();

    // Rank number is to the left of rank name / value
    expect(rankNumBox.right).toBeLessThanOrEqual(rankNameBox.left + 1);
    checkNoOverlap(
      rankNumBox,
      rankNameBox,
      `Rank number in row ${i}`,
      `Rank name in row ${i}`,
    );
    checkNoOverlap(
      rankNumBox,
      rankValBox,
      `Rank number in row ${i}`,
      `Rank value in row ${i}`,
    );

    if (coverBox && coverBox.width > 0) {
      // Cover is between rank number and rank name
      expect(rankNumBox.right).toBeLessThanOrEqual(coverBox.left + 1);
      expect(coverBox.right).toBeLessThanOrEqual(rankNameBox.left + 1);
      checkNoOverlap(
        coverBox,
        rankNameBox,
        `Cover in row ${i}`,
        `Rank name in row ${i}`,
      );
      checkNoOverlap(
        coverBox,
        rankValBox,
        `Cover in row ${i}`,
        `Rank value in row ${i}`,
      );
    }

    // Rank name is vertically stacked above rank value
    expect(rankNameBox.bottom).toBeLessThanOrEqual(rankValBox.top + 1);
    checkNoOverlap(
      rankNameBox,
      rankValBox,
      `Rank name in row ${i}`,
      `Rank value in row ${i}`,
    );

    // Inside rank name: name link and subtitle
    if (nameLinkBox && subtitleBox && subtitleBox.height > 0) {
      checkNoOverlap(
        nameLinkBox,
        subtitleBox,
        `Name link in row ${i}`,
        `Subtitle in row ${i}`,
      );
    }

    // Inside rank value: plays and duration
    if (playsBox && timeBox && timeBox.height > 0) {
      checkNoOverlap(
        playsBox,
        timeBox,
        `Play count in row ${i}`,
        `Duration in row ${i}`,
      );
    }
  }

  // Check recent listen entries (.widget-recent-listens .listen-row)
  const recentListens = page.locator(".widget-recent-listens .listen-row");
  const listenCount = await recentListens.count();
  if (listenCount > 0) {
    for (let i = 0; i < listenCount; i++) {
      const row = recentListens.nth(i);
      await expect(row).toBeVisible();

      const listenData = await row.evaluate((el) => {
        const cover = el.querySelector(".cover");
        const heading = el.querySelector(".listen-heading");
        const headingLink = heading?.querySelector("a");
        const artists = el.querySelector(".listen-artists");

        const toBox = (node) => {
          if (!node) return null;
          const r = node.getBoundingClientRect();
          return {
            top: r.top,
            bottom: r.bottom,
            left: r.left,
            right: r.right,
            width: r.width,
            height: r.height,
          };
        };

        return {
          coverBox: toBox(cover),
          headingBox: toBox(heading),
          headingLinkBox: toBox(headingLink),
          artistsBox: toBox(artists),
        };
      });

      const { coverBox, headingBox, headingLinkBox, artistsBox } = listenData;

      if (coverBox && headingBox) {
        // Cover is to the left of track heading
        expect(coverBox.right).toBeLessThanOrEqual(headingBox.left + 1);
        checkNoOverlap(
          coverBox,
          headingBox,
          `Listen cover in entry ${i}`,
          `Track heading in entry ${i}`,
        );
      }

      if (headingBox && artistsBox && artistsBox.height > 0) {
        // Track heading is above artist name with clear vertical stacking
        expect(headingBox.bottom).toBeLessThanOrEqual(artistsBox.top + 1);
        checkNoOverlap(
          headingBox,
          artistsBox,
          `Track heading in entry ${i}`,
          `Artist name in entry ${i}`,
        );
      }
    }
  }
});

test("segmented controls use recessed container, solid active surface, touch targets >= 44px and no fluorescent outline", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "/rankings/artists?period=all");

  // 1. Ranking view segmented control
  const rankingToggle = page.getByRole("group", {
    name: "Ranking view",
    exact: true,
  });
  await expect(rankingToggle).toBeVisible();
  await expect(rankingToggle).toHaveClass(/segmented-control/);

  const rankingButtons = rankingToggle.getByRole("button");
  const rankingBtnCount = await rankingButtons.count();
  expect(rankingBtnCount).toBeGreaterThanOrEqual(2);

  for (let i = 0; i < rankingBtnCount; i++) {
    const btn = rankingButtons.nth(i);
    const box = await btn.boundingBox();
    expect(box).not.toBeNull();
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
  }

  // Active option (List) has solid surface, crisp text, and no fluorescent outline
  const listBtn = rankingToggle.getByRole("button", {
    name: "List",
    exact: true,
  });
  await expect(listBtn).toHaveAttribute("aria-pressed", "true");
  await expect(listBtn).toHaveCSS("outline-style", "none");

  // Switch to Grid
  const gridBtn = rankingToggle.getByRole("button", {
    name: "Grid",
    exact: true,
  });
  await gridBtn.click();
  await expect(gridBtn).toHaveAttribute("aria-pressed", "true");
  await expect(listBtn).toHaveAttribute("aria-pressed", "false");
  await expect(gridBtn).toHaveCSS("outline-style", "none");

  // Switch to Collage (if present)
  const collageOption = rankingToggle.getByRole("button", {
    name: "Collage",
    exact: true,
  });
  if ((await collageOption.count()) > 0) {
    await collageOption.click();
    await expect(collageOption).toHaveAttribute("aria-pressed", "true");
    await expect(collageOption).toHaveCSS("outline-style", "none");
  }

  // 2. Search category filters segmented control
  await page.goto("/search?q=Seed");
  const searchFilters = page.getByRole("group", {
    name: "Search categories",
    exact: true,
  });
  await expect(searchFilters).toBeVisible();
  await expect(searchFilters).toHaveClass(/segmented-control/);

  const searchButtons = searchFilters.getByRole("button");
  const searchBtnCount = await searchButtons.count();
  expect(searchBtnCount).toBeGreaterThanOrEqual(3);

  for (let i = 0; i < searchBtnCount; i++) {
    const btn = searchButtons.nth(i);
    const box = await btn.boundingBox();
    expect(box).not.toBeNull();
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
  }

  const allFilter = searchFilters.getByRole("button", {
    name: "All",
    exact: true,
  });
  await expect(allFilter).toHaveAttribute("aria-pressed", "true");
  await expect(allFilter).toHaveCSS("outline-style", "none");

  const tracksFilter = searchFilters.getByRole("button", {
    name: "Tracks",
    exact: true,
  });
  await tracksFilter.click();
  await expect(tracksFilter).toHaveAttribute("aria-pressed", "true");
  await expect(allFilter).toHaveAttribute("aria-pressed", "false");
  await expect(tracksFilter).toHaveCSS("outline-style", "none");

  // 3. Review views segmented control
  await page.goto("/review");
  const reviewViews = page.getByRole("group", {
    name: "Review views",
    exact: true,
  });
  await expect(reviewViews).toBeVisible();
  await expect(reviewViews).toHaveClass(/segmented-control/);

  const reviewButtons = reviewViews.getByRole("button");
  const reviewBtnCount = await reviewButtons.count();
  expect(reviewBtnCount).toBe(2);

  for (let i = 0; i < reviewBtnCount; i++) {
    const btn = reviewButtons.nth(i);
    const box = await btn.boundingBox();
    expect(box).not.toBeNull();
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
  }

  const comparisonsBtn = reviewViews.getByRole("button", {
    name: "Comparisons",
    exact: true,
  });
  await expect(comparisonsBtn).toHaveAttribute("aria-pressed", "true");
  await expect(comparisonsBtn).toHaveCSS("outline-style", "none");

  const trashBtn = reviewViews.getByRole("button", {
    name: "Trash",
    exact: true,
  });
  await trashBtn.hover();
  await expect(trashBtn).toHaveCSS("outline-style", "none");
  await trashBtn.click();
  await expect(trashBtn).toHaveAttribute("aria-pressed", "true");
  await expect(trashBtn).toHaveCSS("outline-style", "none");

  // 4. Import methods segmented control
  await page.goto("/import");
  const importMethods = page.getByRole("group", {
    name: "ListenBrainz import method",
    exact: true,
  });
  await expect(importMethods).toBeVisible();
  await expect(importMethods).toHaveClass(/segmented-control/);

  const importButtons = importMethods.getByRole("button");
  const importBtnCount = await importButtons.count();
  expect(importBtnCount).toBe(2);

  for (let i = 0; i < importBtnCount; i++) {
    const btn = importButtons.nth(i);
    const box = await btn.boundingBox();
    expect(box).not.toBeNull();
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
  }

  const uploadBtn = importMethods.getByRole("button", {
    name: "Import files",
    exact: true,
  });
  await expect(uploadBtn).toHaveAttribute("aria-pressed", "true");
  await expect(uploadBtn).toHaveCSS("outline-style", "none");

  const fetchBtn = importMethods.getByRole("button", {
    name: "Fetch public listens",
    exact: true,
  });
  await fetchBtn.click();
  await expect(fetchBtn).toHaveAttribute("aria-pressed", "true");
  await expect(fetchBtn).toHaveCSS("outline-style", "none");
});

test("layout tokens: .page-container uses fluid full-width workspace on desktop, 14px padding and 12px gap full-width mobile (#162)", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page);

  const views = [
    { name: "Dashboard", path: "/dashboard" },
    { name: "Consultation History", path: "/history" },
    { name: "Consultation Rankings", path: "/rankings/artists?period=all" },
    { name: "Settings", path: "/settings/account" },
    { name: "Activities", path: "/activities" },
    { name: "Library Import", path: "/import" },
  ];

  // 1. Desktop checks (1440px)
  await page.setViewportSize({ width: 1440, height: 900 });

  for (const view of views) {
    await page.goto(view.path);
    const container = page.locator(".page-container:visible").first();
    await expect(
      container,
      `page-container should exist in ${view.name}`,
    ).toBeVisible();

    const box = await container.boundingBox();
    expect(box).not.toBeNull();
    const parentWidth = await container.evaluate(
      (el) => el.parentElement.getBoundingClientRect().width,
    );
    expect(Math.abs(box.width - parentWidth)).toBeLessThanOrEqual(2);

    const styles = await container.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        paddingLeft: parseFloat(cs.paddingLeft),
        paddingRight: parseFloat(cs.paddingRight),
      };
    });
    expect(styles.paddingLeft).toBeCloseTo(24, 0);
    expect(styles.paddingRight).toBeCloseTo(24, 0);

    const margins = await container.evaluate((el) => {
      const parent = el.parentElement;
      const pRect = parent.getBoundingClientRect();
      const cRect = el.getBoundingClientRect();
      return {
        leftSpace: cRect.left - pRect.left,
        rightSpace: pRect.right - cRect.right,
      };
    });
    expect(
      Math.abs(margins.leftSpace - margins.rightSpace),
    ).toBeLessThanOrEqual(2);
  }

  // 2. Mobile checks (375px and 412px)
  for (const width of [375, 412]) {
    await page.setViewportSize({ width, height: 800 });

    for (const view of views) {
      await page.goto(view.path);
      const container = page.locator(".page-container:visible").first();
      await expect(container).toBeVisible();

      const hasHorizontalOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(
        hasHorizontalOverflow,
        `No horizontal scroll at ${width}px in ${view.name}`,
      ).toBeFalsy();

      const styles = await container.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          paddingLeft: parseFloat(cs.paddingLeft),
          paddingRight: parseFloat(cs.paddingRight),
        };
      });
      expect(
        styles.paddingLeft,
        `paddingLeft at ${width}px in ${view.name}`,
      ).toBeCloseTo(14, 0);
      expect(
        styles.paddingRight,
        `paddingRight at ${width}px in ${view.name}`,
      ).toBeCloseTo(14, 0);

      const containerBox = await container.boundingBox();
      const contentWidth = containerBox.width - 28;

      // Top-level cards and panels take full 100% available width in container
      const cards = container.locator(
        ".dashboard-widget, .panel, .activity-card, .worker-card",
      );
      const cardCount = await cards.count();
      for (let i = 0; i < Math.min(cardCount, 3); i++) {
        const card = cards.nth(i);
        if (await card.isVisible()) {
          const cardBox = await card.boundingBox();
          if (cardBox && cardBox.width > 50) {
            expect(
              Math.abs(cardBox.width - contentWidth),
              `Card ${i} width in ${view.name} at ${width}px should take full available width`,
            ).toBeLessThanOrEqual(4);
            // Verify right edge alignment (no asymmetrical empty margin on the right)
            const cardRight = cardBox.x + cardBox.width;
            const containerInnerRight =
              containerBox.x + containerBox.width - 14;
            expect(
              Math.abs(cardRight - containerInnerRight),
              `Card ${i} in ${view.name} at ${width}px should eliminate asymmetrical dead space on the right`,
            ).toBeLessThanOrEqual(3);
          }
        }
      }

      // Forms take 100% of their container's content width
      const forms = container.locator("form:not(.search-inline)");
      const formCount = await forms.count();
      for (let i = 0; i < Math.min(formCount, 2); i++) {
        const form = forms.nth(i);
        if (await form.isVisible()) {
          const formBox = await form.boundingBox();
          const parentContentWidth = await form.evaluate((el) => {
            const p = el.parentElement;
            const cs = getComputedStyle(p);
            return (
              p.clientWidth -
              parseFloat(cs.paddingLeft) -
              parseFloat(cs.paddingRight)
            );
          });
          if (formBox && parentContentWidth > 50) {
            expect(
              Math.abs(formBox.width - parentContentWidth),
              `Form ${i} in ${view.name} at ${width}px should take 100% width of its container`,
            ).toBeLessThanOrEqual(4);
          }
        }
      }
    }

    await page.goto("/dashboard");
    const grid = page.locator(".dashboard-grid");
    await expect(grid).toBeVisible();
    const gap = await grid.evaluate((el) => {
      const cs = getComputedStyle(el);
      return parseFloat(cs.rowGap || cs.gap);
    });
    expect(gap).toBeCloseTo(12, 0);
  }
});

test("list rows and micro-transitions: vertical separation, dedicated surface, desktop hover, and fast animations (#163)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);

  // 1. Seed second item to have multiple rows in lists
  const session = await (await page.request.get("/api/session")).json();
  const importResp = await (
    await page.request.post("/api/import/spotify", {
      headers: {
        Origin: new URL(page.url()).origin,
        "X-CSRF-Token": session.csrf,
      },
      multipart: {
        files: {
          name: "seed2.json",
          mimeType: "application/json",
          buffer: Buffer.from(
            JSON.stringify([
              {
                ts: "2025-05-01T12:10:00Z",
                ms_played: 210000,
                master_metadata_track_name: "Second track",
                master_metadata_album_artist_name: "Another artist",
                master_metadata_album_album_name: "Another album",
                spotify_track_uri: "spotify:track:0000000000000000000089",
                platform: "Android app",
                conn_country: "IT",
                shuffle: false,
                offline: false,
                skipped: false,
                reason_end: "trackdone",
              },
            ]),
          ),
        },
      },
    })
  ).json();
  await expect
    .poll(
      async () =>
        (
          await (
            await page.request.get(`/api/v1/activities/${importResp.job_id}`)
          ).json()
        ).activity.state,
    )
    .toBe("completed");

  // 2. Check History list rows (.listen-row)
  await page.goto("/history");
  const listenRows = page.locator("#history-list .listen-row");
  await expect(listenRows).toHaveCount(2);

  const listenBox0 = await listenRows.nth(0).boundingBox();
  const listenBox1 = await listenRows.nth(1).boundingBox();
  expect(listenBox0).not.toBeNull();
  expect(listenBox1).not.toBeNull();

  // 4px vertical separation between consecutive rows (no overlap)
  const listenSeparation = listenBox1.y - (listenBox0.y + listenBox0.height);
  expect(Math.abs(listenSeparation - 4)).toBeLessThanOrEqual(1.5);
  expect(listenBox1.y).toBeGreaterThanOrEqual(listenBox0.y + listenBox0.height);

  // Border-radius 4px or 6px, and dedicated surface background distinct from parent panel
  const listenStyle = await listenRows.nth(0).evaluate((el) => {
    const cs = getComputedStyle(el);
    const panel = el.closest(".panel");
    return {
      borderRadius: parseFloat(cs.borderRadius),
      bg: cs.backgroundColor,
      panelBg: panel ? getComputedStyle(panel).backgroundColor : "",
      hasTabularNums: cs.fontVariantNumeric.includes("tabular-nums"),
    };
  });
  expect(listenStyle.borderRadius).toBeGreaterThanOrEqual(4);
  expect(listenStyle.borderRadius).toBeLessThanOrEqual(6.5);
  expect(listenStyle.bg).not.toBe("rgba(0, 0, 0, 0)");
  expect(listenStyle.bg).not.toBe(listenStyle.panelBg);
  expect(listenStyle.hasTabularNums).toBeTruthy();

  // Column alignment: secondary column .listen-duration has tabular nums and crisp right alignment
  const durationAlign = await listenRows
    .nth(0)
    .locator(".listen-duration")
    .evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        textAlign: cs.textAlign,
        tabular: cs.fontVariantNumeric.includes("tabular-nums"),
      };
    });
  expect(durationAlign.tabular).toBeTruthy();

  // Desktop hover effect on .listen-row
  await listenRows.nth(0).hover();
  await expect
    .poll(async () =>
      listenRows.nth(0).evaluate((el) => getComputedStyle(el).backgroundColor),
    )
    .not.toBe(listenStyle.bg);
  const listenHoverBg = await listenRows
    .nth(0)
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(listenHoverBg).not.toBe("rgba(0, 0, 0, 0)");

  // 3. Check Rankings rows (.ranking-row)
  await page.goto("/rankings/artists?period=all");
  const rankingRows = page.locator(".rankings-panel .ranking-row");
  await expect(rankingRows).toHaveCount(2);

  const rankBox0 = await rankingRows.nth(0).boundingBox();
  const rankBox1 = await rankingRows.nth(1).boundingBox();
  expect(rankBox0).not.toBeNull();
  expect(rankBox1).not.toBeNull();

  // 4px vertical separation
  const rankSeparation = rankBox1.y - (rankBox0.y + rankBox0.height);
  expect(Math.abs(rankSeparation - 4)).toBeLessThanOrEqual(1.5);
  expect(rankBox1.y).toBeGreaterThanOrEqual(rankBox0.y + rankBox0.height);

  const rankStyle = await rankingRows.nth(0).evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      borderRadius: parseFloat(cs.borderRadius),
      bg: cs.backgroundColor,
    };
  });
  expect(rankStyle.borderRadius).toBeGreaterThanOrEqual(4);
  expect(rankStyle.borderRadius).toBeLessThanOrEqual(6.5);
  expect(rankStyle.bg).not.toBe("rgba(0, 0, 0, 0)");

  // Secondary elements tabular alignment (.rank-number, .rank-plays, .rank-time)
  const rankNumTabular = await rankingRows
    .nth(0)
    .locator(".rank-number")
    .evaluate((el) => {
      return getComputedStyle(el).fontVariantNumeric.includes("tabular-nums");
    });
  expect(rankNumTabular).toBeTruthy();

  // Desktop hover effect on .ranking-row
  await rankingRows.nth(0).hover();
  await expect
    .poll(async () =>
      rankingRows.nth(0).evaluate((el) => getComputedStyle(el).backgroundColor),
    )
    .not.toBe("rgba(0, 0, 0, 0)");

  // 4. Check Activities rows (.activity-row)
  await page.goto("/activities");
  const activityRows = page.locator(".activity-row:not(.artwork-work)");
  await expect(activityRows.first()).toBeVisible();
  const actCount = await activityRows.count();
  if (actCount >= 2) {
    const actBox0 = await activityRows.nth(0).boundingBox();
    const actBox1 = await activityRows.nth(1).boundingBox();
    expect(actBox0).not.toBeNull();
    expect(actBox1).not.toBeNull();

    const actSeparation = actBox1.y - (actBox0.y + actBox0.height);
    expect(Math.abs(actSeparation - 4)).toBeLessThanOrEqual(1.5);
    expect(actBox1.y).toBeGreaterThanOrEqual(actBox0.y + actBox0.height);

    const actStyle = await activityRows.nth(0).evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        borderRadius: parseFloat(cs.borderRadius),
        bg: cs.backgroundColor,
      };
    });
    expect(actStyle.borderRadius).toBeGreaterThanOrEqual(4);
    expect(actStyle.borderRadius).toBeLessThanOrEqual(6.5);
    expect(actStyle.bg).not.toBe("rgba(0, 0, 0, 0)");

    await activityRows.nth(0).hover();
    await expect
      .poll(async () =>
        activityRows
          .nth(0)
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      )
      .not.toBe("rgba(0, 0, 0, 0)");
  }

  // 5. Check micro-animations & transitions (150-180ms)
  const motionValues = await page.evaluate(() => {
    const rootStyle = getComputedStyle(document.documentElement);
    const mainSection =
      document.querySelector("#main > section:not([hidden])") ||
      document.querySelector(".page-container");
    const sectionAnim = mainSection
      ? getComputedStyle(mainSection).animationDuration
      : "";
    const dialogEl = document.createElement("dialog");
    document.body.appendChild(dialogEl);
    const dialogAnim = getComputedStyle(dialogEl).animationDuration;
    dialogEl.remove();

    const sidebar = document.querySelector(".sidebar");
    const sidebarTransition = sidebar
      ? getComputedStyle(sidebar).transitionDuration
      : "";

    return {
      motionView: rootStyle.getPropertyValue("--motion-view").trim(),
      sectionAnim,
      dialogAnim,
      sidebarTransition,
    };
  });

  const parseMs = (val) => {
    if (!val) return 0;
    if (val.endsWith("ms")) return parseFloat(val);
    if (val.endsWith("s")) return parseFloat(val) * 1000;
    return parseFloat(val);
  };

  const sectionMs = parseMs(motionValues.sectionAnim);
  expect(sectionMs).toBeGreaterThanOrEqual(150);
  expect(sectionMs).toBeLessThanOrEqual(180);

  const dialogMs = parseMs(motionValues.dialogAnim);
  expect(dialogMs).toBeGreaterThanOrEqual(150);
  expect(dialogMs).toBeLessThanOrEqual(180);

  // 6. Check prefers-reduced-motion: reduce sets instantaneous transitions (0s)
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/dashboard");

  const reducedMotionValues = await page.evaluate(() => {
    const mainSection =
      document.querySelector("#main > section:not([hidden])") ||
      document.querySelector(".page-container");
    const sectionAnimDuration = mainSection
      ? getComputedStyle(mainSection).animationDuration
      : "0s";

    const dialogEl = document.createElement("dialog");
    document.body.appendChild(dialogEl);
    const dialogAnimDuration = getComputedStyle(dialogEl).animationDuration;
    dialogEl.remove();

    const sidebar = document.querySelector(".sidebar");
    const sidebarTransitionDuration = sidebar
      ? getComputedStyle(sidebar).transitionDuration
      : "0s";

    return {
      sectionAnimDuration,
      dialogAnimDuration,
      sidebarTransitionDuration,
    };
  });

  expect(parseMs(reducedMotionValues.sectionAnimDuration)).toBeLessThanOrEqual(
    1,
  );
  expect(parseMs(reducedMotionValues.dialogAnimDuration)).toBeLessThanOrEqual(
    1,
  );
  expect(
    parseMs(reducedMotionValues.sidebarTransitionDuration),
  ).toBeLessThanOrEqual(1);
});

test("startup screen (#158), interactive image picker modal (#155), and signature Name. header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page);

  // 1. Startup screen preview (#158) fills viewport with 4 boot stages
  await page.goto("/dashboard?boot=preview");
  const startup = page.getByTestId("startup-screen");
  await expect(startup).toBeVisible();
  await expect(startup.locator(".startup-stage")).toHaveCount(4);
  const startupBox = await startup.boundingBox();
  expect(startupBox.height).toBeGreaterThanOrEqual(798);
  await startup.getByRole("button", { name: "Continue to archive" }).click();
  await expect(startup).toBeHidden();

  // 2. Entity page has signature Name. accent dot and interactive Image Picker (#155)
  await page.goto("/rankings/artists?period=all");
  await page.locator(".ranking-row .music-item-link").first().click();
  await expect(page.locator(".music-heading h1 .accent")).toHaveText(".");

  const changeArtwork = page.locator(".change-artwork-button");
  await expect(changeArtwork).toBeVisible();
  await changeArtwork.click();

  const picker = page.locator("dialog.image-picker-dialog[open]");
  await expect(picker).toBeVisible();
  await expect(
    picker.getByRole("button", { name: /Search providers/i }),
  ).toBeVisible();
  await expect(
    picker.getByRole("button", { name: /Upload file/i }),
  ).toBeVisible();
  await expect(
    picker.getByRole("button", { name: /Image URL/i }),
  ).toBeVisible();

  await picker.getByRole("button", { name: /Image URL/i }).click();
  await expect(picker.getByLabel(/Direct HTTPS image URL/i)).toBeVisible();
  await picker.getByRole("button", { name: "Cancel" }).click();
  await expect(picker).toBeHidden();
});

test("phones keep option rows on one line, give activity cards the full width and keep breakdowns out of rankings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await page.route("**/api/dashboard?*", async (route) => {
    const data = await (await route.fetch()).json();
    for (const kind of ["artists", "albums", "tracks"]) {
      data.rankings[kind] = data.rankings[kind].map((item) => ({
        ...item,
        actual_ms: 60000,
        estimated_ms: 180000,
      }));
    }
    await route.fulfill({ json: data });
  });
  await login(page);
  await expect(page.locator(".ranking-row").first()).toBeVisible();
  // The actual/estimated split lives in the (i) of a detail page, not in rows.
  await expect(page.locator(".ranking-row .time-composition")).toHaveCount(0);

  await page.goto("/activities");
  const card = page.locator(".artwork-work");
  await expect(card).toBeVisible();
  const [cardBox, contentBox] = await Promise.all([
    card.boundingBox(),
    card.locator(".activity-content").boundingBox(),
  ]);
  expect(contentBox.width).toBeGreaterThan(cardBox.width - 48);

  await page.goto("/rankings/artists?period=all");
  await page.locator(".ranking-row .music-item-link").first().click();
  await page.locator(".change-artwork-button").click();
  const options = page.locator(
    "dialog.image-picker-dialog[open] .segmented-option",
  );
  await expect(options).toHaveCount(3);
  const tops = await options.evaluateAll((items) =>
    items.map((item) => Math.round(item.getBoundingClientRect().top)),
  );
  expect(new Set(tops).size).toBe(1);

  await page.goto("/history?period=all&bucket=month&bucket_start=2025-03-01");
  const gap = await page
    .locator(".segment-filter > span:not([class])")
    .evaluate((span) => {
      const [label, value] = span.children;
      return (
        value.getBoundingClientRect().left - label.getBoundingClientRect().right
      );
    });
  expect(gap).toBeGreaterThanOrEqual(6);
});

test("history active chips align above filters, period summary is human-readable, and Back returns from drill-down", async ({
  page,
}) => {
  await login(page, "/history?period=30d");
  const summary = page.locator(".history-filter-disclosure > summary");
  await expect(summary).toContainText("Last 30 days");

  await page.goto("/history?period=custom&from=2025-01-01&to=2025-12-31");
  await expect(summary).toContainText("2025");
  await expect(summary).not.toContainText("All time");
  await expect(summary).not.toContainText("custom");

  await page.goto("/history?period=all&year=2025&month=3&weekday=monday");
  await expect(summary).toContainText("March 2025");
  await expect(summary).toContainText("Monday");
  await expect(summary).not.toContainText("All time");

  const archive = await (
    await page.request.get("/api/dashboard?period=all")
  ).json();
  const track = archive.rankings.tracks[0];
  const artist = archive.rankings.artists[0];

  // Direct URL with track + bucket: chips sit on one row above Filters with equal compact height, and Back falls back to /music/tracks/{id}.
  await page.goto(
    `/history?period=all&track=${encodeURIComponent(track.id)}&bucket=month&bucket_start=2025-03-01`,
  );
  const chipsRow = page.locator(".history-active-chips");
  const trackChip = chipsRow.locator(".track-scope-chip");
  const segmentChip = chipsRow.locator(".segment-filter");
  await expect(trackChip).toBeVisible();
  await expect(segmentChip).toBeVisible();

  const [chipsBox, disclosureBox, trackBox, segmentBox] = await Promise.all([
    chipsRow.boundingBox(),
    page.locator(".history-filter-disclosure").boundingBox(),
    trackChip.boundingBox(),
    segmentChip.boundingBox(),
  ]);
  expect(chipsBox.y + chipsBox.height).toBeLessThanOrEqual(
    disclosureBox.y + 1,
  );
  expect(Math.abs(trackBox.y - segmentBox.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(trackBox.height - segmentBox.height)).toBeLessThanOrEqual(2);
  expect(segmentBox.height).toBeLessThanOrEqual(52);

  const segmentClearBox = await segmentChip
    .locator(".track-scope-clear")
    .boundingBox();
  expect(segmentClearBox.width).toBeCloseTo(28, 0);
  expect(segmentClearBox.height).toBeCloseTo(28, 0);

  const backButton = page
    .locator(".history-heading")
    .getByRole("button", { name: "Back", exact: true });
  await expect(backButton).toBeVisible();
  await backButton.click();
  await expect(page).toHaveURL(new RegExp(`/music/tracks/${track.id}`));

  // Clicking a chart segment on an artist page navigates to history with Back returning to the artist page.
  await page.goto(`/music/artists/${artist.id}?period=all`);
  await expect(page.locator(".chart-segment:visible").first()).toBeVisible();
  await page.locator(".chart-segment:visible").first().click();
  await expect(page).toHaveURL(/\/history/);
  await expect(backButton).toBeVisible();
  await backButton.click();
  await expect(page).toHaveURL(new RegExp(`/music/artists/${artist.id}`));
});
