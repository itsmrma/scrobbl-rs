const { test, expect } = require("@playwright/test");

// Observable behaviour of the /demo/ shell served by the Worker itself
// (ticket #336 tracer bullet): the real frontend compiled against the demo
// API stub, booted directly into Overview under hash routing, with the
// scoped /demo/* CSP active while the global /* policy stays strict.

// Representative hash routes under /demo/ and the breadcrumb they render.
const ROUTES = [
  ["/demo/#/dashboard", "Overview"],
  ["/demo/#/history", "Listening history"],
  ["/demo/#/rankings/artists", "Rankings"],
  ["/demo/#/activities", "Activities"],
  ["/demo/#/import", "Import history"],
  ["/demo/#/search", "Search"],
];

// The exact global policy the /* rule in public/_headers serves.
const GLOBAL_CSP =
  "default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function watchConsole(page) {
  const problems = [];
  page.on("console", (m) => {
    if (
      m.type() === "error" ||
      /content security policy|refused to/i.test(m.text())
    ) {
      problems.push(m.text());
    }
  });
  page.on("pageerror", (e) => problems.push(String(e)));
  return problems;
}

function watchNetwork(page, baseURL) {
  const problems = { foreign: [], serverError: [] };
  const origin = new URL(baseURL).origin;
  page.on("request", (r) => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== origin) {
      problems.foreign.push(r.url());
    }
  });
  page.on("response", (r) => {
    if (r.status() >= 400) {
      problems.serverError.push(`${r.status()} ${r.url()}`);
    }
  });
  return problems;
}

test("/demo/ boots directly into the authenticated Overview shell", async ({ page }) => {
  const res = await page.goto("/demo/");
  expect(res.status()).toBe(200);
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("link", { name: "Overview" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator(".topbar-breadcrumb")).toHaveText("Overview");
  await expect(page).toHaveTitle("Overview · scrobbl.rs");
  await expect(
    page.getByRole("contentinfo").getByRole("link", { name: "Licenses" }),
  ).toHaveAttribute("href", "/demo/third-party-notices.txt");
});

test("hash-route deep links and hard reloads never fall through to the 404 page", async ({ page }) => {
  for (const [route, breadcrumb] of ROUTES) {
    // Same-document hash navigations return no response; full navigations
    // to the shared /demo/ document must never fail.
    const res = await page.goto(route);
    expect(res === null || res.status() < 400, route).toBe(true);
    await expect(page.locator(".topbar-breadcrumb")).toHaveText(breadcrumb);
    // A hard reload of the hash route re-serves the same document — HTTP
    // 200, or 304 when the browser revalidates its unchanged cached copy —
    // and boots back into the same screen. Never the 404 page.
    const reloaded = await page.reload();
    expect([200, 304], `${route} after reload`).toContain(reloaded.status());
    await expect(page.locator(".topbar-breadcrumb")).toHaveText(breadcrumb);
  }
});

test("scoped /demo/* CSP is active while the global /* policy stays strict", async ({ request }) => {
  const demoHeaders = (await request.get("/demo/")).headers();
  const csp = demoHeaders["content-security-policy"];
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("style-src 'self' 'unsafe-inline'");
  expect(csp).toContain("img-src 'self' data: blob:");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("base-uri 'none'");
  expect(csp).toContain("form-action 'none'");
  // Detaching the inherited CSP must not strip the other global headers.
  expect(demoHeaders["x-content-type-options"]).toBe("nosniff");
  expect(demoHeaders["x-frame-options"]).toBe("DENY");
  expect(demoHeaders["referrer-policy"]).toBe("no-referrer");
  expect(demoHeaders["strict-transport-security"]).toContain("max-age=31536000");

  for (const path of ["/", "/privacy", "/no-such-page"]) {
    const global = (await request.get(path)).headers()[
      "content-security-policy"
    ];
    expect(global, path).toBe(GLOBAL_CSP);
    expect(global, path).not.toContain("unsafe-inline");
  }
});

test("demo runtime is clean: no console errors, CSP violations, HTTP >= 400, or third-party requests", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const problems = watchConsole(page);
  const network = watchNetwork(page, baseURL);
  await page.goto("/demo/");
  await expect(page.locator(".topbar-breadcrumb")).toHaveText("Overview");
  await page.waitForLoadState("networkidle");
  for (const [route] of ROUTES) {
    await page.goto(route);
    await page.waitForLoadState("networkidle");
  }
  expect(network.foreign).toEqual([]);
  expect(network.serverError).toEqual([]);
  expect(problems).toEqual([]);
});

test("the Licenses link serves the bundled third-party notices", async ({ page, request }) => {
  await page.goto("/demo/");
  const link = page
    .getByRole("contentinfo")
    .getByRole("link", { name: "Licenses" });
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  expect(href).toBe("/demo/third-party-notices.txt");
  const res = await request.get(href);
  expect(res.status()).toBe(200);
  const body = await res.text();
  expect(body).toContain("GPL-3.0-or-later");
  expect(body).toContain("react");
  expect(body).toContain("MIT");
});

test("unknown site paths still answer 404 with the branded not-found page", async ({ page }) => {
  const res = await page.goto("/no-such-page");
  expect(res.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to home" })).toHaveAttribute(
    "href",
    "/",
  );
});

test("/demo/ serves dedicated SEO metadata for crawlers", async ({ request }) => {
  // Crawlers read the served document before any JavaScript runs, so the
  // assertions run against the raw HTML, not the booted DOM.
  const res = await request.get("/demo/");
  expect(res.status()).toBe(200);
  const html = await res.text();
  expect(html).toContain("<title>scrobbl.rs — Interactive demo</title>");
  expect(html).toMatch(/<meta\s+name="description"\s+content="[^"]+"/);
  expect(html).toMatch(
    /<link\s+rel="canonical"\s+href="https:\/\/scrobblrs\.benassimatteo\.dev\/demo\/"\s*\/?>/,
  );
  expect(html).toMatch(
    /property="og:url"\s+content="https:\/\/scrobblrs\.benassimatteo\.dev\/demo\/"/,
  );
  expect(html).toMatch(
    /property="og:image"\s+content="https:\/\/scrobblrs\.benassimatteo\.dev\/social\.jpg"/,
  );
  expect(html).toMatch(/name="twitter:card"\s+content="summary_large_image"/);
  expect(html).toMatch(/property="og:title"\s+content="[^"]*Interactive demo[^"]*"/);
});

// The compact top-bar Demo popover (ticket #349): visible pill, accessible
// popover menu, Reset demo key wipe + clean reload, and the landing-page link.

const DEMO_STATUS_COPY = "Interactive demo · changes stay in your browser";
const DEMO_OVERLAY_KEY = "scrobbl.demo.overlay.v1";

test("the Demo pill is visible at 1280px and 320px with a >= 44px touch target and zero horizontal overflow", async ({
  page,
}) => {
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/demo/");
    await expect(page.locator(".topbar-breadcrumb")).toHaveText("Overview");
    const trigger = page.getByRole("button", { name: "Demo", exact: true });
    await expect(trigger).toBeVisible();
    const box = await trigger.boundingBox();
    expect(box.width, `pill width at ${width}px`).toBeGreaterThanOrEqual(44);
    expect(box.height, `pill height at ${width}px`).toBeGreaterThanOrEqual(44);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow, `Expected no horizontal overflow at ${width}px`).toBe(
      false,
    );
  }
});

test("the Demo popover opens by click and keyboard and dismisses on Escape and outside click", async ({
  page,
}) => {
  await page.goto("/demo/");
  await expect(page.locator(".topbar-breadcrumb")).toHaveText("Overview");
  const trigger = page.getByRole("button", { name: "Demo", exact: true });
  const menu = page.locator("#demo-menu");

  await trigger.click();
  await expect(menu).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(menu).toContainText(DEMO_STATUS_COPY);
  await expect(
    menu.getByRole("button", { name: "Reset demo" }),
  ).toBeVisible();
  await expect(
    menu.getByRole("link", { name: "Back to scrobbl.rs" }),
  ).toHaveAttribute("href", "/");

  // Outside click dismisses the popover (native light dismiss).
  await page.locator(".topbar-breadcrumb").click();
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  // Keyboard reachability: Enter opens, Escape dismisses with focus restored
  // to the trigger, and Space activates it again.
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.keyboard.press(" ");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // On a 320px phone the open panel must stay fully inside the viewport.
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/demo/");
  await expect(page.locator(".topbar-breadcrumb")).toHaveText("Overview");
  await trigger.click();
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("Reset demo wipes demo and browser preference keys and reloads into the fresh factory Overview", async ({
  page,
}) => {
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/demo/");
    await expect(page.locator(".topbar-breadcrumb")).toHaveText("Overview");
    // The demo overlay is seeded on first boot; capture its seed.
    const seedBefore = await page.evaluate((key) => {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw).seed : null;
    }, DEMO_OVERLAY_KEY);
    expect(seedBefore).not.toBe(null);
    // Mutate browser UI preferences away from their factory defaults.
    await page.evaluate(() => {
      localStorage.setItem("scrobbl:theme", JSON.stringify("light"));
      localStorage.setItem("scrobbl:accent", JSON.stringify("#ff0000"));
    });

    await page.getByRole("button", { name: "Demo", exact: true }).click();
    await page.getByRole("button", { name: "Reset demo" }).click();

    // The wipe reseeds the archive: the reload lands on a fresh overlay
    // whose seed differs from the pre-reset one.
    await page.waitForFunction(
      ({ key, oldSeed }) => {
        const raw = localStorage.getItem(key);
        return raw !== null && JSON.parse(raw).seed !== oldSeed;
      },
      { key: DEMO_OVERLAY_KEY, oldSeed: seedBefore },
      { timeout: 20_000 },
    );
    await expect(page.locator(".topbar-breadcrumb")).toHaveText("Overview");
    expect(await page.evaluate(() => location.hash)).toBe("#/dashboard");
    // The wiped preference keys come back with their factory defaults once
    // the shell remounts (auto theme, default lime accent).
    await page.waitForFunction(
      () =>
        JSON.parse(localStorage.getItem("scrobbl:theme") || "null") ===
          "auto" &&
        JSON.parse(localStorage.getItem("scrobbl:accent") || "null") ===
          "#c9ee8b",
      undefined,
      { timeout: 20_000 },
    );
  }
});

test("Back to scrobbl.rs leaves the demo for the public landing page", async ({
  page,
  baseURL,
}) => {
  await page.goto("/demo/");
  await expect(page.locator(".topbar-breadcrumb")).toHaveText("Overview");
  await page.getByRole("button", { name: "Demo", exact: true }).click();
  await page
    .getByRole("link", { name: "Back to scrobbl.rs" })
    .click();
  await expect(page).toHaveURL(new URL("/", baseURL).href);
  await expect(
    page.getByRole("heading", { level: 1 }),
  ).toContainText("Your listening history, kept on your server");
});