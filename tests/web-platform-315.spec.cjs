const { test, expect } = require("@playwright/test");

const password = "a local browser test password 7!";

async function login(page, path = "/dashboard") {
  const session = await (await page.request.get("/api/session")).json();
  await page.goto(path);
  const usernameInput = page.getByLabel("Username", { exact: true });
  if (await usernameInput.isVisible().catch(() => false)) {
    await usernameInput.fill("owner");
    await page.getByLabel("Password", { exact: true }).fill(password);
    if (session.setup_required) {
      await page.getByLabel("Confirm password").fill(password);
    }
    await page
      .getByRole("button", {
        name: session.setup_required ? "Create your archive" : "Sign in",
        exact: true,
      })
      .click();
    await page.getByRole("navigation", { name: "Main", exact: true }).waitFor();
  }
}

test("Slice 1: Main nav, <search> landmark, button types, password toggle, activities dot, visually-hidden", async ({
  page,
}) => {
  await page.goto("/dashboard");

  // Password toggle keeps static aria-label="Show password" and toggles aria-pressed
  const toggleBtn = page.getByRole("button", { name: "Show password" });
  await expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
  await toggleBtn.click();
  await expect(
    page.getByRole("button", { name: "Show password" }),
  ).toHaveAttribute("aria-pressed", "true");

  // Login
  await login(page, "/dashboard");

  // Sidebar nav accessible name is "Main"
  const mainNav = page.getByRole("navigation", { name: "Main", exact: true });
  await expect(mainNav).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Main navigation", exact: true }),
  ).toHaveCount(0);

  // Shell buttons have explicit type="button"
  await expect(
    page.locator(".sidebar-heading button.desktop-collapse"),
  ).toHaveAttribute("type", "button");
  await expect(
    page.locator(".sidebar-heading button.mobile-close"),
  ).toHaveAttribute("type", "button");

  // .visually-hidden uses clip-path: inset(50%)
  const clipPath = await page.evaluate(() => {
    const el = document.querySelector(".visually-hidden");
    return el ? getComputedStyle(el).clipPath : null;
  });
  expect(clipPath).toBe("inset(50%)");

  // Activities attention dot is aria-hidden="true" and attention state is in button accessible name
  await page.route("**/api/v1/activities", (route) =>
    route.fulfill({
      status: 500,
      json: { error: "Test attention error" },
    }),
  );
  await page.goto("/search");
  const activityBtn = page.locator(".activity-trigger");
  await expect(activityBtn).toHaveAttribute("aria-label", /attention/i);
  await expect(activityBtn.locator(".activity-attention")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  await page.unroute("**/api/v1/activities");

  // Library search uses native <search> landmark without redundant role="search" on form
  const searchLandmark = page.locator("search");
  await expect(searchLandmark).toBeVisible();
  await expect(
    searchLandmark.locator("form.library-search-form"),
  ).not.toHaveAttribute("role", "search");
});

test("Slice 2: keyboard-safe Toasts (region, pause on hover/focus, focus restoration) and resilient CopyButton", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.copiedText = text;
        },
      },
    }),
  );

  await login(page, "/settings/general");

  // Toast region has role="region" and aria-label="Notifications"
  const toastRegion = page.getByRole("region", {
    name: "Notifications",
    exact: true,
  });
  await expect(toastRegion).toBeAttached();

  // Trigger a toast via saving instance name
  await page.clock.install();
  await page.getByLabel("Instance name").fill("Toast pause test");
  const saveBtn = page.getByRole("button", { name: "Save", exact: true });
  await saveBtn.click();
  await expect(page.locator(".toast")).toHaveCount(1);

  // Focusing inside the toast pauses both timer and .toast-time animation
  const dismissBtn = page
    .locator(".toast button[aria-label='Dismiss notification']")
    .first();
  await dismissBtn.focus();
  await expect(page.locator(".toast-time").first()).toHaveCSS(
    "animation-play-state",
    "paused",
  );
  await page.clock.runFor(6000);
  await expect(page.locator(".toast")).toHaveCount(1);

  // Blur / move focus away resumes and dismisses
  await page.getByLabel("Instance name").focus();
  await expect(page.locator(".toast-time").first()).toHaveCSS(
    "animation-play-state",
    "running",
  );
  await page.clock.runFor(5200);
  await expect(page.locator(".toast")).toHaveCount(0);

  // Hovering a toast also pauses timer and animation
  await page.getByLabel("Instance name").fill("Toast hover test");
  await saveBtn.click();
  await expect(page.locator(".toast")).toHaveCount(1);
  await page.locator(".toast").first().hover();
  await expect(page.locator(".toast-time").first()).toHaveCSS(
    "animation-play-state",
    "paused",
  );
  await page.clock.runFor(6000);
  await expect(page.locator(".toast")).toHaveCount(1);
  await page.mouse.move(0, 0);
  await page.clock.runFor(5200);
  await expect(page.locator(".toast")).toHaveCount(0);

  // Manual dismiss of a focused toast restores prior focus when no toasts remain
  const instanceInput = page.getByLabel("Instance name");
  await instanceInput.fill("Toast focus restore");
  await saveBtn.click();
  await expect(page.locator(".toast")).toHaveCount(1);
  await instanceInput.focus();
  await page
    .locator(".toast button[aria-label='Dismiss notification']")
    .first()
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect(instanceInput).toBeFocused();

  // Manual dismiss of a focused toast with another toast remaining moves focus to the next toast
  await page.getByLabel("Instance name").fill("Toast one");
  await saveBtn.click();
  await expect(page.locator(".toast")).toHaveCount(1);
  await page.clock.runFor(500);
  await page.getByLabel("Instance name").fill("Toast two");
  await saveBtn.click();
  await expect(page.locator(".toast")).toHaveCount(2);
  await page
    .locator(".toast button[aria-label='Dismiss notification']")
    .first()
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".toast")).toHaveCount(1);
  await expect(
    page.locator(".toast button[aria-label='Dismiss notification']").first(),
  ).toBeFocused();
  await page.clock.resume();

  // Resilient CopyButton: rapid repeat clicks cancel pending timer & vary live-region text with \u00A0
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
  const statusText = redirect
    .locator("..")
    .getByRole("status")
    .locator(".visually-hidden");

  await page.clock.install();
  await redirect.click();
  await expect(statusText).toHaveText("Copied");

  await page.clock.runFor(2000);
  await redirect.click();
  await expect(statusText).toHaveText("Copied\u00A0");

  // 1500ms after 2nd click (3500ms after 1st click), it must still be visible
  await page.clock.runFor(1500);
  await expect(statusText).toHaveText("Copied\u00A0");

  // 2000ms more (3500ms after 2nd click), it should have cleared
  await page.clock.runFor(2000);
  await expect(statusText).toHaveCount(0);
  await page.clock.resume();
});

test("Slice 3: Cover native button + lightbox, rating stars group, Overview catalog Add <name>, History switch", async ({
  page,
}) => {
  await login(page, "/dashboard");

  // Overview widget catalog "Add" buttons have unique accessible name starting with "Add "
  await page.getByRole("button", { name: "Customize" }).click();
  await page
    .getByRole("toolbar", { name: "Customize dashboard" })
    .getByRole("button", { name: "Add widget" })
    .click();
  const catalog = page.locator(".widget-catalog-dialog");
  await expect(catalog).toBeVisible();
  const addButtons = catalog.locator(".catalog-item-card button");
  const addCount = await addButtons.count();
  expect(addCount).toBeGreaterThan(0);
  const addLabels = [];
  for (let i = 0; i < addCount; i++) {
    const label = await addButtons.nth(i).getAttribute("aria-label");
    expect(label).toMatch(/^Add .+/);
    addLabels.push(label);
  }
  expect(new Set(addLabels).size).toBe(addLabels.length);
  await catalog.getByRole("button", { name: "Close" }).click();

  // Listening history short-listens toggle carries native switch attribute
  await page.goto("/history");
  await page.getByText("Show filters").click();
  const shortListensSwitch = page.getByRole("switch", {
    name: /Include short listens/i,
  });
  await expect(shortListensSwitch).toHaveAttribute("switch", "");

  // Seed 1 listen so we can open a music page with Cover & rating stars
  const session = await (await page.request.get("/api/session")).json();
  const rows = [
    {
      ts: "2025-01-15T12:00:00Z",
      ms_played: 180000,
      master_metadata_track_name: "Test Track",
      master_metadata_album_artist_name: "Test Artist",
      master_metadata_album_album_name: "Test Album",
      spotify_track_uri: "spotify:track:0000000000000000000001",
    },
  ];
  const upload = await page.request.post("/api/import/spotify", {
    headers: {
      "x-csrf-token": session.csrf,
      origin: new URL(page.url()).origin,
    },
    multipart: {
      files: {
        name: "slice3.json",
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
        (await (await page.request.get(`/api/v1/activities/${job_id}`)).json())
          .activity.state,
    )
    .toBe("completed");

  // Mock artwork endpoint to return a 1x1 PNG so Cover renders the zoomable button
  const png1x1 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  );
  await page.route("**/api/artwork**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: png1x1,
    }),
  );

  await page.goto("/rankings/artists");
  await page.getByRole("link", { name: "Test Artist" }).first().click();

  // Rating stars container has role="group"
  await expect(page.locator(".music-personal .rating-stars")).toHaveAttribute(
    "role",
    "group",
  );

  // Zoomable Cover renders a native <button type="button"> wrapping decorative <img alt="">
  const zoomBtn = page.getByRole("button", {
    name: "View enlarged artwork",
    exact: true,
  });
  await expect(zoomBtn).toBeVisible();
  const tagName = await zoomBtn.evaluate((el) => el.tagName);
  expect(tagName).toBe("BUTTON");
  await expect(zoomBtn).toHaveAttribute("type", "button");
  await expect(zoomBtn.locator("img")).toHaveAttribute("alt", "");

  // Opens lightbox via click
  await zoomBtn.click();
  const lightbox = page.getByRole("dialog", { name: "Enlarged artwork" });
  await expect(lightbox).toBeVisible();
  await lightbox
    .getByRole("button", { name: "Close enlarged artwork" })
    .click();
  await expect(lightbox).not.toBeVisible();

  // Opens lightbox via Enter
  await zoomBtn.focus();
  await page.keyboard.press("Enter");
  await expect(lightbox).toBeVisible();
  await lightbox
    .getByRole("button", { name: "Close enlarged artwork" })
    .click();
  await expect(lightbox).not.toBeVisible();

  // Opens lightbox via Space (native button activates on key release)
  await zoomBtn.focus();
  await page.keyboard.down("Space");
  await expect(lightbox).not.toBeVisible();
  await page.keyboard.up("Space");
  await expect(lightbox).toBeVisible();
});

test("Slice 4: duplicate tooltip Escape & full text, Ask SQL regions/caption/scalar", async ({
  page,
}) => {
  await login(page, "/dashboard");

  // Seed two identical listens 5s apart to produce a possible duplicate in /history
  const session = await (await page.request.get("/api/session")).json();
  const dupRows = [
    {
      ts: "2025-02-10T12:00:00Z",
      ms_played: 180000,
      master_metadata_track_name: "Dup Track",
      master_metadata_album_artist_name: "Dup Artist",
      master_metadata_album_album_name: "Dup Album",
      spotify_track_uri: "spotify:track:0000000000000000000002",
    },
    {
      ts: "2025-02-10T12:00:05Z",
      ms_played: 180000,
      master_metadata_track_name: "Dup Track",
      master_metadata_album_artist_name: "Dup Artist",
      master_metadata_album_album_name: "Dup Album",
      spotify_track_uri: "spotify:track:0000000000000000000002",
    },
  ];
  const upload = await page.request.post("/api/import/spotify", {
    headers: {
      "x-csrf-token": session.csrf,
      origin: new URL(page.url()).origin,
    },
    multipart: {
      files: {
        name: "dup.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(dupRows)),
      },
    },
  });
  expect(upload.ok(), await upload.text()).toBeTruthy();
  const { job_id } = await upload.json();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`/api/v1/activities/${job_id}`)).json())
          .activity.state,
    )
    .toBe("completed");

  await page.route("**/api/history?*", async (route) => {
    const data = await (await route.fetch()).json();
    if (data.items.length) {
      data.items = [{ ...data.items[0], needs_review: true }];
    }
    return route.fulfill({ json: data });
  });
  await page.goto("/history");
  const reviewLink = page
    .getByRole("link", { name: "Possible duplicate — review record" })
    .first();
  await expect(reviewLink).toBeVisible();
  await reviewLink.focus();

  // Tooltip exposes full visible text (no overriding aria-label)
  const tooltip = page
    .getByRole("tooltip", { name: "Possible duplicate · Review record" })
    .first();
  await expect(tooltip).toBeVisible();

  // Pressing Escape dismisses tooltip without moving focus
  await page.keyboard.press("Escape");
  await expect(tooltip).toBeHidden();
  await expect(reviewLink).toBeFocused();

  // Hovering also shows tooltip and Escape dismisses it without moving pointer
  await page.getByRole("heading", { name: "Listening history." }).click();
  await reviewLink.hover();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tooltip).toBeHidden();

  // Ask SQL: scalar <p> has no aria-label; table wrapper has role="region" + name & <caption>; chart has role="region"
  await page.route("**/api/v1/ask/status", (route) =>
    route.fulfill({
      status: 200,
      json: {
        enabled: true,
        provider: "local",
        active_model: "qwen",
        custom_model_path: null,
        openai_model: null,
        runtime_available: true,
        model_ready: true,
        model_loading: false,
      },
    }),
  );

  let askMode = "scalar";
  await page.route("**/api/v1/ask", (route) => {
    if (askMode === "scalar") {
      return route.fulfill({
        status: 200,
        json: {
          status: "ok",
          question: "How many plays?",
          message: null,
          runtime_available: true,
          sql: {
            sql: "SELECT COUNT(*) AS plays FROM listens",
            title: "Total plays",
            computed: "Count of plays.",
            answer_kind: "value",
            columns: [{ name: "plays", format: "integer" }],
            rows: [[42]],
            cell_links: [[null]],
            truncated: false,
            as_of_ms: Date.now(),
            history_href: null,
          },
        },
      });
    }
    return route.fulfill({
      status: 200,
      json: {
        status: "ok",
        question: "Top artists?",
        message: null,
        runtime_available: true,
        sql: {
          sql: "SELECT artist_name, COUNT(*) AS plays FROM listens GROUP BY artist_name",
          title: "Top artists",
          computed: "Top artists by plays.",
          answer_kind: "ranking",
          columns: [
            { name: "artist_name", format: "text" },
            { name: "plays", format: "integer" },
          ],
          rows: [
            ["Dup Artist", 2],
            ["Test Artist", 1],
          ],
          cell_links: [
            [null, null],
            [null, null],
          ],
          truncated: false,
          as_of_ms: Date.now(),
          history_href: null,
        },
      },
    });
  });

  await page.goto("/ask");
  await page
    .getByLabel("Your question", { exact: true })
    .fill("How many plays?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const scalarVal = page.locator(".ask-result-value");
  await expect(scalarVal).toHaveText("42");
  await expect(scalarVal).not.toHaveAttribute("aria-label");

  askMode = "ranking";
  await page.getByLabel("Your question", { exact: true }).fill("Top artists?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const chartScroll = page.locator(".chart-scroll");
  await expect(chartScroll).toHaveAttribute("role", "region");
  const tableWrap = page.locator(".ask-table-wrap");
  await expect(tableWrap).toHaveAttribute("role", "region");
  await expect(tableWrap).toHaveAttribute("aria-label", /.+/);
  await expect(
    tableWrap.locator("table > caption.visually-hidden"),
  ).toHaveCount(1);
});
