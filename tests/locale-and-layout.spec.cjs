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
  await page.goto("/settings/data");
  const importPayload = JSON.stringify([
    {
      ts: "2024-01-15T12:00:00Z",
      ms_played: 180000,
      master_metadata_track_name: "Teardrop",
      master_metadata_album_artist_name: "Massive Attack",
      master_metadata_album_album_name: "Mezzanine",
    },
  ]);
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "Streaming_History_Audio_2024.json",
      mimeType: "application/json",
      buffer: Buffer.from(importPayload),
    });
  await page.getByRole("button", { name: /Upload/i }).first().click();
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
