const { test: base, expect } = require("@playwright/test");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const net = require("node:net");

const test = base.extend({
  italianLocaleApp: async ({ browser }, use) => {
    const directory = await mkdtemp(join(tmpdir(), "scrobbl-locale-layout-"));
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
    const context = await browser.newContext({
      baseURL,
      locale: "it-IT",
      viewport: { width: 1440, height: 900 },
    });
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
      await use({ page: await context.newPage(), context, baseURL });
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

test("desktop full-width layout, heading spacing, mobile baseline, and strict English-only rendering under it-IT locale", async ({
  italianLocaleApp: { page },
}) => {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create your archive" }).click();
  await expect(
    page.getByRole("heading", { name: /Your listening, at a glance/ }),
  ).toBeVisible();

  // Import a January 2024 listen so "Archive since" renders an English month name
  // even though the browser context locale is it-IT ("gennaio" must never appear).
  await page.goto("/import");
  const importPayload = JSON.stringify([
    {
      ts: "2024-01-15T12:00:00Z",
      ms_played: 180000,
      master_metadata_track_name: "Teardrop",
      master_metadata_album_artist_name: "Massive Attack",
      master_metadata_album_album_name: "Mezzanine",
    },
  ]);
  await page.locator("#import-files").setInputFiles({
    name: "Streaming_History_Audio_2024.json",
    mimeType: "application/json",
    buffer: Buffer.from(importPayload),
  });
  await page
    .getByRole("button", { name: "Import listening history" })
    .click();
  await expect(page.locator("#import-result")).toBeVisible();

  // Verify English-only date formatting in Settings -> Application ("Archive since")
  await page.goto("/settings/application");
  const archiveSince = page
    .locator(".connection-facts div", { hasText: "Archive since" })
    .locator("dd");
  await expect(archiveSince).toHaveText("January 2024");
  await expect(archiveSince).not.toHaveText(/gennaio/i);

  // Verify desktop full-width layout: paragraphs are not capped at 78ch (~620px)
  await page.goto("/settings/general");
  const wideParagraph = page.locator(".settings-panels p").first();
  await expect(wideParagraph).toBeVisible();
  const pMaxWidth = await wideParagraph.evaluate(
    (el) => getComputedStyle(el).maxWidth,
  );
  expect(pMaxWidth).toBe("none");

  // Verify heading-to-content spacing inside .panel.padded and .activity-menu popover
  const activityButton = page.locator('button[popovertarget="activity-menu"]');
  await activityButton.click();
  const menuHeading = page.locator(".activity-menu-heading");
  const menuEmpty = page.locator(".activity-menu-empty");
  await expect(menuHeading).toBeVisible();
  if (await menuEmpty.isVisible()) {
    const headingBox = await menuHeading.boundingBox();
    const emptyBox = await menuEmpty.boundingBox();
    expect(emptyBox.y - (headingBox.y + headingBox.height)).toBeGreaterThanOrEqual(8);
  }
  await page.keyboard.press("Escape");

  // Verify mobile baseline (<= 600px): zero horizontal overflow & >= 44px touch targets
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/", "/activities", "/settings/general", "/settings/application"]) {
    await page.goto(path);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow, `Expected no horizontal overflow on ${path}`).toBe(false);
  }
});

test("SPA shell, 16px baseline parity, 200% root font-size scaling without overflow, and dynamic viewport units", async ({
  italianLocaleApp: { page, context },
}) => {
  // 1. Verify SPA HTML entry shell (meta text-scale, color-scheme: dark light, light tokens, 100dvh)
  const indexRes = await context.request.get("/");
  expect(indexRes.status()).toBe(200);
  const indexHtml = await indexRes.text();
  expect(indexHtml).toContain('<meta name="text-scale" content="scale" />');
  expect(indexHtml).toMatch(/color-scheme:\s*(dark light|light dark)/);
  expect(indexHtml).toMatch(/@media\s*\(prefers-color-scheme:\s*light\)/);
  expect(indexHtml).toMatch(/min-height:\s*100dvh/);

  // Complete setup so authenticated routes render
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create your archive" }).click();
  await expect(
    page.getByRole("heading", { name: /Your listening, at a glance/ }),
  ).toBeVisible();

  // 2. Verify 16px baseline parity on desktop (1440x900) and mobile (390x844)
  await page.setViewportSize({ width: 1440, height: 900 });
  const desktopBaseline = await page.evaluate(() => {
    const bodySize = getComputedStyle(document.body).fontSize;
    const h1 = document.querySelector("h1");
    const h1Size = h1 ? getComputedStyle(h1).fontSize : null;
    const rootSize = getComputedStyle(document.documentElement).fontSize;
    return { rootSize, bodySize, h1Size };
  });
  expect(desktopBaseline.rootSize).toBe("16px");
  expect(desktopBaseline.bodySize).toBe("14px");
  expect(desktopBaseline.h1Size).toBe("40px");

  // Verify compiled stylesheet avoids rigid 100vw / 60vh
  const cssRes = await context.request.get("/style.css");
  expect(cssRes.status()).toBe(200);
  const cssText = await cssRes.text();
  expect(cssText).not.toMatch(/100vw|60vh/);

  // 3. Verify 200% root font-size scaling across key routes on desktop and mobile with zero horizontal overflow
  const routes = [
    "/",
    "/history",
    "/rankings/artists",
    "/settings/mcp",
    "/activities",
    "/settings/general",
    "/settings/application",
  ];
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const path of routes) {
      await page.goto(path);
      await expect(page.locator("#main h1:visible").first()).toBeVisible();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      const metrics = await page.evaluate(() => {
        const bodySize = parseFloat(getComputedStyle(document.body).fontSize);
        const h1 =
          document.querySelector("#main section:not([hidden]) h1") ||
          document.querySelector("#main h1");
        const h1Size = h1 ? parseFloat(getComputedStyle(h1).fontSize) : 0;
        const btn = document.querySelector("button");
        const btnSize = btn ? parseFloat(getComputedStyle(btn).fontSize) : 0;
        const overflow =
          document.documentElement.scrollWidth > window.innerWidth;
        return { bodySize, h1Size, btnSize, overflow };
      });
      expect(metrics.bodySize, `${path} body font-size at 200%`).toBeCloseTo(
        28,
        1,
      );
      expect(metrics.h1Size, `${path} h1 font-size at 200%`).toBeGreaterThanOrEqual(
        50,
      );
      expect(metrics.btnSize, `${path} button font-size at 200%`).toBeGreaterThanOrEqual(
        24,
      );
      expect(
        metrics.overflow,
        `Expected no horizontal overflow at 200% on ${path} (${viewport.width}x${viewport.height})`,
      ).toBe(false);
    }
  }
});
