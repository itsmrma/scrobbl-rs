const { settleDisclosure } = require("./controls.cjs");
const { test: base, expect } = require("@playwright/test");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const net = require("node:net");

// Keep this scenario's sign-in outside the shared server's real login rate limit.
const test = base.extend({
  providerApp: async ({ browser }, use) => {
    const directory = await mkdtemp(join(tmpdir(), "scrobbl-image-providers-"));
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
        windowsHide: true,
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
    child.stdout.on("data", (data) => (logs += data));
    child.stderr.on("data", (data) => (logs += data));
    const context = await browser.newContext({ baseURL });
    try {
      await expect
        .poll(
          async () => {
            if (child.exitCode !== null) throw new Error(logs);
            try {
              return (await context.request.get("/api/session")).status();
            } catch {
              return 0;
            }
          },
          { timeout: 20000 },
        )
        .toBe(200);
      await use({ page: await context.newPage(), baseURL });
    } finally {
      await context.close().catch(() => {});
      if (child.exitCode === null) {
        const stopped = once(child, "exit");
        child.kill("SIGINT");
        await stopped;
      }
      await rm(directory, { recursive: true, force: true });
    }
  },
});

const password = "a local browser test password 7!";
async function login(page, path = "/settings/general") {
  await page.goto(path);
  const session = await (await page.request.get("/api/session")).json();
  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill(password);
  if (session.setup_required)
    await page.getByLabel("Confirm password").fill(password);
  await page
    .getByRole("button", {
      name: session.setup_required ? "Create your archive" : "Sign in",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("heading", { name: "Settings & connections." }),
  ).toBeVisible();
}

test("image providers save instance order, handle conflicts and fit mobile settings", async ({
  providerApp: { page, baseURL },
  browser,
}) => {
  await login(page, "/settings/images");
  const save = page.getByRole("button", {
    name: "Save image providers",
    exact: true,
  });
  await expect(
    page.getByRole("heading", { name: "Image providers", exact: true }),
  ).toBeVisible();
  await expect(save).toBeDisabled();
  await page
    .getByRole("button", {
      name: "Move Wikimedia Commons up",
      exact: true,
    })
    .click();
  await page
    .getByRole("checkbox", { name: "Apple iTunes", exact: true })
    .uncheck();
  await page.route("**/api/v1/artwork-providers", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 500,
          json: { error: "Provider save failed; retry." },
        })
      : route.continue(),
  );
  await save.click();
  await expect(page.getByRole("alert").first()).toContainText(
    "Provider save failed",
  );
  await expect(
    page.getByRole("checkbox", {
      name: "Apple iTunes",
      exact: true,
    }),
  ).not.toBeChecked();
  await page.unroute("**/api/v1/artwork-providers");
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(page.locator(".artwork-provider").nth(2)).toContainText(
    "Wikimedia Commons",
  );
  await expect(
    page.getByRole("checkbox", {
      name: "Apple iTunes",
      exact: true,
    }),
  ).not.toBeChecked();
  const other = await browser.newContext({ baseURL });
  const second = await other.newPage();
  await login(second, "/settings/images");
  await expect(second.locator(".artwork-provider").nth(2)).toContainText(
    "Wikimedia Commons",
  );
  await second
    .getByRole("checkbox", {
      name: "Cover Art Archive",
      exact: true,
    })
    .uncheck();
  await second
    .getByRole("button", { name: "Save image providers", exact: true })
    .click();
  await expect(
    second.getByRole("button", { name: "Save image providers", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("checkbox", {
      name: "Cover Art Archive",
      exact: true,
    })
    .uncheck();
  await save.click();
  await expect(page.getByRole("alert").first()).toContainText(
    "changed in another session",
  );
  await page.getByRole("button", { name: "Reload saved settings" }).click();
  await expect(save).toBeDisabled();
  await expect(
    page.getByRole("checkbox", {
      name: "Cover Art Archive",
      exact: true,
    }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: "Spotify", exact: true }),
  ).toHaveCount(0);
  const infoTrigger = page
    .locator(".artwork-provider")
    .first()
    .locator("summary, button.provider-info-trigger");
  await infoTrigger.click();
  const infoDisclosure = page.locator(
    "dialog[open], .artwork-provider details",
  );
  await settleDisclosure(infoDisclosure);
  await expect(
    page.getByRole("link", { name: "Deezer API", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: "docs/screenshots/image-providers-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByLabel("Settings section", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".artwork-provider").first()).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    animations: "disabled",
    path: "docs/screenshots/image-providers-mobile.png",
    fullPage: true,
  });
  // The license modal blocks the provider list below: dismiss it first.
  if (await page.locator("dialog[open]").count()) {
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  }
  // Restore defaults for the other browser scenarios sharing this isolated server.
  await page
    .getByRole("button", {
      name: "Move Cover Art Archive up",
      exact: true,
    })
    .click();
  await page
    .getByRole("checkbox", { name: "Apple iTunes", exact: true })
    .check();
  await page
    .getByRole("checkbox", {
      name: "Cover Art Archive",
      exact: true,
    })
    .check();
  await save.click();
  await expect(save).toBeDisabled();
  await other.close();
});

test("unavailable artwork list in Activities opens picker, uploads image, and updates counts", async ({
  providerApp: { page },
}) => {
  await login(page, "/settings/general");

  let items = [
    {
      kind: "albums",
      id: "alb-unavailable-1",
      name: "Missing Album Cover",
      subtitle: "Missing Artist",
      last_checked_at_ms: 1700000000000,
    },
    {
      kind: "artists",
      id: "art-unavailable-1",
      name: "Missing Artist",
      subtitle: "1 album · 2 tracks",
      last_checked_at_ms: 1700000000000,
    },
  ];

  await page.route("**/api/v1/artwork/unavailable*", (route) => {
    const url = new URL(route.request().url());
    const kind = url.searchParams.get("kind");
    const artistsCount = items.filter((it) => it.kind === "artists").length;
    const albumsCount = items.filter((it) => it.kind === "albums").length;
    const filtered =
      kind === "artists" || kind === "albums"
        ? items.filter((it) => it.kind === kind)
        : items;
    return route.fulfill({
      status: 200,
      json: {
        total: filtered.length,
        page: 1,
        page_size: 20,
        counts: { artists: artistsCount, albums: albumsCount },
        items: filtered,
      },
    });
  });

  await page.route("**/api/v1/artwork/**/candidates*", (route) =>
    route.fulfill({
      status: 200,
      json: {
        target_kind: "albums",
        target_id: "alb-unavailable-1",
        target_name: "Missing Album Cover",
        query: "Missing Album Cover",
        current_image_url: null,
        candidates: [],
        warnings: [],
      },
    }),
  );

  await page.route("**/api/v1/artwork/**/upload", (route) => {
    const url = route.request().url();
    items = items.filter(
      (it) => !url.includes(`/artwork/${it.kind}/${it.id}/upload`),
    );
    return route.fulfill({
      status: 200,
      json: { saved: true },
    });
  });

  await page.goto("/activities");
  const artworkCard = page.getByRole("article", { name: "Artwork downloads" });
  await expect(artworkCard).toContainText("Finished with unavailable images");
  const viewUnavailableLink = artworkCard.getByRole("link", {
    name: /View unavailable images/,
  });
  await expect(viewUnavailableLink).toContainText("2");
  await viewUnavailableLink.click();

  await expect(page).toHaveURL(/\/activities\/unavailable-artwork$/);
  await expect(page.locator("dialog.unavailable-artwork-dialog")).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("heading", { name: "Unavailable artwork" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Missing Album Cover" }),
  ).toHaveAttribute("href", "/music/albums/alb-unavailable-1");
  await expect(page.locator(".unavailable-artwork-grid")).toContainText(
    "Missing Artist",
  );

  await page.getByRole("button", { name: "Albums (1)" }).click();
  await expect(
    page.getByRole("link", { name: "Missing Album Cover" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Missing Artist" })).toHaveCount(
    0,
  );

  await page.getByRole("button", { name: "Change artwork" }).click();
  const pickerDialog = page.locator("dialog.image-picker-dialog[open]");
  await expect(pickerDialog).toBeVisible();
  await pickerDialog.getByRole("button", { name: /Upload file/ }).click();

  const pngBuffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  await pickerDialog.locator('input[type="file"]').setInputFiles({
    name: "cover.png",
    mimeType: "image/png",
    buffer: pngBuffer,
  });
  await pickerDialog
    .getByRole("button", { name: "Save uploaded image" })
    .click();

  await expect(pickerDialog).toHaveCount(0);
  // Card stays visible in its "Artwork saved" confirmation state before disappearing
  const savedCard = page
    .locator(".unavailable-artwork-card[data-saved='true']")
    .filter({ hasText: "Missing Album Cover" });
  await expect(savedCard).toBeVisible();
  await expect(savedCard).toContainText("Artwork saved");
  await expect(page.getByRole("button", { name: "All (1)" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Albums (0)" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Artists (1)" })).toBeVisible();

  // After the confirmation delay, the card disappears
  await expect(
    page.getByRole("link", { name: "Missing Album Cover" }),
  ).toHaveCount(0, { timeout: 6000 });
  await page.getByRole("link", { name: "Back to activities" }).click();
  await expect(page).toHaveURL(/\/activities$/);
  await expect(viewUnavailableLink).toContainText("1");
});
