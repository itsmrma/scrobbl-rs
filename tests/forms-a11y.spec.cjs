const { test, expect } = require("@playwright/test");

test.describe.configure({ mode: "serial" });

const PASSWORD = "a local browser test password 7!";

async function dispatchEnter(locator, init) {
  await locator.evaluate((el, eventInit) => {
    const ev = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...eventInit,
    });
    if (
      typeof eventInit.keyCode === "number" &&
      ev.keyCode !== eventInit.keyCode
    ) {
      Object.defineProperty(ev, "keyCode", { value: eventInit.keyCode });
    }
    el.dispatchEvent(ev);
  }, init);
}

async function mockAuthFlow(page, { setupRequired }) {
  let authenticated = false;
  await page.route("**/api/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/session") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          authenticated
            ? { authenticated: true, csrf: "test" }
            : {
                authenticated: false,
                setup_required: setupRequired,
                username_required: !setupRequired,
              },
        ),
      });
    }
    if (
      (path === "/api/setup" || path === "/api/login") &&
      req.method() === "POST"
    ) {
      authenticated = true;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ authenticated: true, csrf: "test" }),
      });
    }
    const responses = {
      "/api/v1/preferences": {
        name: "Test archive",
        initial_period: "all",
        hour_format: "24",
        timezone: "UTC",
        week_start: 1,
        version: 1,
      },
      "/api/spotify/status": {
        configured: false,
        connected: false,
        connection: "disconnected",
        collection: "paused",
        imports: [],
        sync_seconds: 60,
        now_playing_seconds: 30,
        review_count: 0,
      },
      "/api/v1/account": {
        username: "owner",
        name: "Owner",
        email: "owner@example.com",
        avatar_url: null,
      },
      "/api/v1/activities": [],
      "/api/v1/application/update": { status: "idle" },
      "/api/v1/dashboard": { version: 1, widgets: [] },
      "/api/v1/dashboard/layout": { version: 1, widgets: [] },
      "/api/dashboard": {
        totals: {
          records: 0,
          listens: 0,
          tracks: 0,
          actual_ms: 0,
          estimated_ms: 0,
          unknown_durations: 0,
        },
        rankings: { artists: [], albums: [], tracks: [] },
        recent: [],
        timezone: "UTC",
      },
      "/api/v1/consultation/activity": {
        grain: "day",
        buckets: [],
        mixed_week_starts: false,
      },
      "/api/v1/consultation/patterns": {
        total: 0,
        series: {},
        coverage: {},
      },
      "/api/v1/consultation/discovery-ratio": {
        discoveries: 0,
        repeats: 0,
        total: 0,
        discovery_percent: 0,
      },
      "/api/v1/review": { total: 0, groups: [], recent: [] },
      "/api/v1/totals": { listens: 0, artists: 0, albums: 0, tracks: 0, minutes: 0 },
      "/api/v1/now-playing": { active: false },
      "/api/v1/mcp/settings": {
        enabled: false,
        privacy_accepted: true,
        privacy_accepted_at_ms: Date.now(),
        privacy_version: "2026-12",
        endpoint_url: "http://127.0.0.1:3210/mcp",
        active_tokens: 0,
        tool_count: 23,
        read_tool_count: 20,
        write_tool_count: 3,
        resource_count: 5,
        prompt_count: 4,
      },
      "/api/v1/mcp/tokens": {
        tokens: [],
      },
    };
    const body = Object.hasOwn(responses, path) ? responses[path] : {};
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
}

test("IME-safe Enter handling and setup form attributes", async ({ page }) => {
  await mockAuthFlow(page, { setupRequired: true });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Make this space yours" }),
  ).toBeVisible();

  const setupUser = page.getByLabel("Username", { exact: true });
  await expect(setupUser).toHaveAttribute("id", "auth-username");
  await expect(setupUser).toHaveAttribute("name", "username");
  await expect(setupUser).toHaveAttribute("autocomplete", "username");
  await expect(setupUser).toHaveAttribute("autocorrect", "off");
  await expect(setupUser).toHaveAttribute("autocapitalize", "none");
  await expect(setupUser).toHaveAttribute("spellcheck", "false");
  await expect(setupUser).toHaveAttribute("enterkeyhint", "next");
  await expect(page.locator('label[for="auth-username"]')).toBeVisible();

  const setupPass = page.getByLabel("Password", { exact: true });
  await expect(setupPass).toHaveAttribute("id", "auth-password");
  await expect(setupPass).toHaveAttribute("name", "password");
  await expect(setupPass).toHaveAttribute("autocomplete", "new-password");
  await expect(setupPass).toHaveAttribute("enterkeyhint", "next");
  await expect(page.locator('label[for="auth-password"]')).toBeVisible();

  const setupConfirm = page.getByLabel("Confirm password");
  await expect(setupConfirm).toHaveAttribute("id", "auth-password-confirm");
  await expect(setupConfirm).toHaveAttribute("name", "passwordConfirmation");
  await expect(setupConfirm).toHaveAttribute("autocomplete", "new-password");
  await expect(setupConfirm).toHaveAttribute("enterkeyhint", "done");
  await expect(
    page.locator('label[for="auth-password-confirm"]'),
  ).toBeVisible();

  await setupUser.fill("owner");
  await setupPass.fill(PASSWORD);
  await setupConfirm.fill(PASSWORD);

  let loginRequests = 0;
  page.on("request", (req) => {
    if (req.url().includes("/api/setup") || req.url().includes("/api/login")) {
      loginRequests += 1;
    }
  });

  const confirmInput = page.getByLabel("Confirm password");
  await confirmInput.focus();

  // Synthetic Enter with isComposing: true must NOT submit
  await dispatchEnter(confirmInput, { isComposing: true, keyCode: 13 });
  await page.waitForTimeout(150);
  expect(loginRequests).toBe(0);

  // Synthetic Enter with keyCode: 229 (Safari compositionend/keydown bug) must NOT submit
  await dispatchEnter(confirmInput, { isComposing: false, keyCode: 229 });
  await page.waitForTimeout(150);
  expect(loginRequests).toBe(0);

  // Normal Enter submits and creates the owner archive
  await confirmInput.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Your listening, at a glance." }),
  ).toBeVisible();
  expect(loginRequests).toBe(1);

  // Now test searchable Select combobox (Time zone in Settings -> General)
  await page.goto("/settings/general");
  const tzInput = page.getByRole("combobox", { name: "Time zone" });
  await expect(tzInput).toBeVisible();
  await tzInput.click();
  await tzInput.fill("Asia/To");
  await expect(tzInput).toHaveAttribute("aria-expanded", "true");

  // Synthetic Enter with isComposing: true must NOT select an option or close
  await dispatchEnter(tzInput, { isComposing: true, keyCode: 13 });
  await expect(tzInput).toHaveValue("Asia/To");
  await expect(tzInput).toHaveAttribute("aria-expanded", "true");

  // Synthetic Enter with keyCode: 229 must NOT select an option or close
  await dispatchEnter(tzInput, { isComposing: false, keyCode: 229 });
  await expect(tzInput).toHaveValue("Asia/To");
  await expect(tzInput).toHaveAttribute("aria-expanded", "true");

  // Normal Enter selects the active option
  await tzInput.press("Enter");
  await expect(tzInput).toHaveValue("Asia/Tokyo");
  await expect(tzInput).toHaveAttribute("aria-expanded", "false");
});

test("stable id, name, htmlFor, autocomplete, autocorrect, and enterKeyHint attributes", async ({
  page,
}) => {
  await mockAuthFlow(page, { setupRequired: false });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Welcome back" }),
  ).toBeVisible();
  const loginUser = page.getByLabel("Username", { exact: true });
  await expect(loginUser).toHaveAttribute("id", "auth-username");
  await expect(loginUser).toHaveAttribute("name", "username");
  await expect(loginUser).toHaveAttribute("autocomplete", "username");
  await expect(loginUser).toHaveAttribute("enterkeyhint", "next");
  const loginPass = page.getByLabel("Password", { exact: true });
  await expect(loginPass).toHaveAttribute("id", "auth-password");
  await expect(loginPass).toHaveAttribute("name", "password");
  await expect(loginPass).toHaveAttribute("autocomplete", "current-password");
  await expect(loginPass).toHaveAttribute("enterkeyhint", "done");

  await loginUser.fill("owner");
  await loginPass.fill(PASSWORD);
  await loginPass.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Your listening, at a glance." }),
  ).toBeVisible();

  // Account settings attributes
  await page.goto("/settings/account");
  const acctUser = page.getByLabel("Username", { exact: true });
  await expect(acctUser).toHaveAttribute("id", "account-username");
  await expect(acctUser).toHaveAttribute("name", "username");
  await expect(acctUser).toHaveAttribute("autocomplete", "username");
  await expect(acctUser).toHaveAttribute("autocorrect", "off");
  await expect(acctUser).toHaveAttribute("autocapitalize", "none");
  await expect(acctUser).toHaveAttribute("spellcheck", "false");
  await expect(page.locator('label[for="account-username"]')).toBeVisible();

  const acctName = page.getByLabel("Display name");
  await expect(acctName).toHaveAttribute("id", "account-name");
  await expect(acctName).toHaveAttribute("name", "name");
  await expect(acctName).toHaveAttribute("autocomplete", "name");
  await expect(acctName).toHaveAttribute("enterkeyhint", "next");
  await expect(page.locator('label[for="account-name"]')).toBeVisible();

  const acctEmail = page.getByLabel(/Email/);
  await expect(acctEmail).toHaveAttribute("id", "account-email");
  await expect(acctEmail).toHaveAttribute("name", "email");
  await expect(acctEmail).toHaveAttribute("autocomplete", "email");
  await expect(acctEmail).toHaveAttribute("autocorrect", "off");
  await expect(acctEmail).toHaveAttribute("autocapitalize", "none");
  await expect(acctEmail).toHaveAttribute("spellcheck", "false");
  await expect(acctEmail).toHaveAttribute("enterkeyhint", "done");
  await expect(page.locator('label[for="account-email"]')).toBeVisible();

  const acctCurrent = page.getByLabel("Current password");
  await expect(acctCurrent).toHaveAttribute("id", "account-current-password");
  await expect(acctCurrent).toHaveAttribute("name", "currentPassword");
  await expect(acctCurrent).toHaveAttribute("autocomplete", "current-password");
  await expect(acctCurrent).toHaveAttribute("enterkeyhint", "next");
  await expect(
    page.locator('label[for="account-current-password"]'),
  ).toBeVisible();

  const acctNew = page.getByLabel("New password", { exact: true });
  await expect(acctNew).toHaveAttribute("id", "account-new-password");
  await expect(acctNew).toHaveAttribute("name", "newPassword");
  await expect(acctNew).toHaveAttribute("autocomplete", "new-password");
  await expect(acctNew).toHaveAttribute("enterkeyhint", "next");
  await expect(page.locator('label[for="account-new-password"]')).toBeVisible();

  const acctConfirm = page.getByLabel("Confirm new password");
  await expect(acctConfirm).toHaveAttribute("id", "account-confirm-password");
  await expect(acctConfirm).toHaveAttribute("name", "confirmPassword");
  await expect(acctConfirm).toHaveAttribute("autocomplete", "new-password");
  await expect(acctConfirm).toHaveAttribute("enterkeyhint", "done");
  await expect(
    page.locator('label[for="account-confirm-password"]'),
  ).toBeVisible();

  // Library search input attributes
  await page.goto("/search");
  const searchInput = page.locator("#library-query");
  await expect(searchInput).toHaveAttribute("name", "q");
  await expect(searchInput).toHaveAttribute("enterkeyhint", "search");
  await expect(searchInput).toHaveAttribute("autocorrect", "off");
  await expect(searchInput).toHaveAttribute("autocapitalize", "none");
  await expect(searchInput).toHaveAttribute("spellcheck", "false");
  await expect(page.locator('label[for="library-query"]')).toBeAttached();

  // MCP token name keeps autocomplete="off"
  await page.goto("/settings/mcp");
  const tokenNameInput = page.getByLabel("Token name");
  await expect(tokenNameInput).toHaveAttribute("autocomplete", "off");
});

test("post-interaction validation syncs :user-invalid, aria-invalid, aria-describedby, and focus routing", async ({
  page,
}) => {
  await mockAuthFlow(page, { setupRequired: false });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Welcome back" }),
  ).toBeVisible();

  const loginUser = page.getByLabel("Username", { exact: true });
  const loginPass = page.getByLabel("Password", { exact: true });

  // Initial load: aria-invalid="false" and no field errors
  await expect(loginUser).toHaveAttribute("aria-invalid", "false");
  await expect(loginPass).toHaveAttribute("aria-invalid", "false");
  await expect(page.locator(".field-error")).toHaveCount(0);
  expect(await loginUser.evaluate((el) => el.matches(":user-invalid"))).toBe(
    false,
  );

  // Failed submit with empty fields: sets aria-invalid="true", links error, and focuses first invalid field
  await loginPass.focus();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(loginUser).toHaveAttribute("aria-invalid", "true");
  await expect(loginPass).toHaveAttribute("aria-invalid", "true");
  await expect(loginUser).toBeFocused();
  const userDescribedBy = await loginUser.getAttribute("aria-describedby");
  expect(userDescribedBy).toContain("auth-username-error");
  await expect(page.locator("#auth-username-error")).toBeVisible();

  // Valid input clears the error immediately
  await loginUser.fill("owner");
  await expect(loginUser).toHaveAttribute("aria-invalid", "false");
  await expect(page.locator("#auth-username-error")).toHaveCount(0);

  // Sign in to test Account settings forms
  await loginPass.fill(PASSWORD);
  await loginPass.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Your listening, at a glance." }),
  ).toBeVisible();

  await page.goto("/settings/account");
  const emailInput = page.getByLabel(/Email/);
  await expect(emailInput).toHaveAttribute("aria-invalid", "false");

  // Interaction: type invalid email and blur -> :user-invalid + aria-invalid="true" + aria-describedby
  await emailInput.fill("not-an-email");
  await emailInput.blur();
  expect(await emailInput.evaluate((el) => el.matches(":user-invalid"))).toBe(
    true,
  );
  await expect(emailInput).toHaveAttribute("aria-invalid", "true");
  const emailDescribedBy = await emailInput.getAttribute("aria-describedby");
  expect(emailDescribedBy).toContain("account-email-error");
  await expect(page.locator("#account-email-error")).toBeVisible();

  // Valid input clears error
  await emailInput.fill("owner@example.com");
  await expect(emailInput).toHaveAttribute("aria-invalid", "false");
  await expect(page.locator("#account-email-error")).toHaveCount(0);

  // Password & access form: failed submit focuses first invalid field (Current password)
  const currentPass = page.getByLabel("Current password");
  const newPass = page.getByLabel("New password", { exact: true });
  await expect(currentPass).toHaveAttribute("aria-invalid", "false");
  await newPass.fill("another browser test password 9!");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(currentPass).toHaveAttribute("aria-invalid", "true");
  await expect(currentPass).toBeFocused();
});
