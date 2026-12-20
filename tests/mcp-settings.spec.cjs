const { test, expect } = require("@playwright/test");

test("MCP settings enforces privacy consent modal, token reveal/revoke, disable, and mobile layout", async ({
  page,
}) => {
  const settings = {
    enabled: false,
    privacy_accepted: false,
    privacy_accepted_at_ms: null,
    privacy_version: "2026-12",
    endpoint_url: "http://127.0.0.1:3210/mcp",
    active_tokens: 0,
    tool_count: 23,
    read_tool_count: 20,
    write_tool_count: 3,
    resource_count: 5,
    prompt_count: 4,
  };
  const tokens = [];

  await page.route("**/api/session", (route) =>
    route.fulfill({
      status: 200,
      json: {
        authenticated: true,
        setup_required: false,
        csrf: "test-csrf",
        username_required: true,
        username: "owner",
      },
    }),
  );
  await page.route("**/api/v1/preferences", (route) =>
    route.fulfill({
      status: 200,
      json: {
        name: "scrobbl.rs",
        initial_period: "all",
        selected_period: "all",
        selected_from: null,
        selected_to: null,
        hour_format: "24",
        timezone: "UTC",
        week_start: 0,
        version: 1,
      },
    }),
  );
  await page.route("**/api/spotify/status", (route) =>
    route.fulfill({
      status: 200,
      json: {
        configured: false,
        connected: false,
        credentials_from_env: false,
        redirect_uri: "http://127.0.0.1:3210/auth/spotify/callback",
        sync_seconds: 120,
        now_playing_seconds: 30,
        connection: "disconnected",
        collection: "paused",
        last_attempt_ms: null,
        last_sync_ms: null,
        last_added: null,
        verified_at_ms: null,
        last_error: null,
        now_playing_error: null,
        now_playing_timing: null,
        coverage_warning: null,
        retry_at_ms: null,
        rate_limit_reason: null,
        review_count: 0,
      },
    }),
  );
  await page.route("**/api/v1/activities**", (route) =>
    route.fulfill({ status: 200, json: [] }),
  );
  await page.route("**/api/v1/mcp/settings", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      if (body.accept_privacy) {
        settings.privacy_accepted = true;
        settings.privacy_accepted_at_ms = Date.now();
      }
      settings.enabled = Boolean(body.enabled);
    }
    return route.fulfill({ status: 200, json: settings });
  });
  await page.route("**/api/v1/mcp/tokens", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      const summary = {
        id: "tok-1",
        name: body.name,
        prefix: "scrobbl_mcp_deadbeef",
        scope: body.scope,
        created_at_ms: Date.now(),
        last_used_at_ms: null,
        expires_at_ms: null,
        expired: false,
      };
      tokens.push(summary);
      settings.active_tokens = tokens.length;
      return route.fulfill({
        status: 200,
        json: {
          token: "scrobbl_mcp_deadbeef" + "0".repeat(56),
          summary,
        },
      });
    }
    return route.fulfill({ status: 200, json: { tokens } });
  });
  await page.route("**/api/v1/mcp/tokens/*", (route) => {
    tokens.length = 0;
    settings.active_tokens = 0;
    return route.fulfill({ status: 200, json: { revoked: true } });
  });

  await page.goto("/settings/mcp");
  await expect(page.getByRole("heading", { name: "MCP server" })).toBeVisible();
  await expect(page.getByText("Disabled", { exact: true })).toBeVisible();

  // Clicking Enable opens privacy notice modal with confirm disabled until checkbox is checked.
  await page.getByRole("button", { name: "Enable MCP server" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const acceptBtn = dialog.getByRole("button", {
    name: /Accept & enable MCP server/i,
  });
  await expect(acceptBtn).toBeDisabled();

  await dialog.getByRole("checkbox").check();
  await expect(acceptBtn).toBeEnabled();
  await acceptBtn.click();

  await expect(page.getByText("Enabled", { exact: true })).toBeVisible();
  await expect(page.getByText("http://127.0.0.1:3210/mcp", { exact: true })).toBeVisible();

  // Create a read-only token and verify one-time secret reveal.
  await page.getByLabel("Token name").fill("Claude Code laptop");
  await page.getByRole("button", { name: "Create token" }).click();
  await expect(
    page.getByText(/Save your new token “Claude Code laptop” now/i),
  ).toBeVisible();
  await expect(page.getByText(/scrobbl_mcp_deadbeef00000000/)).toBeVisible();

  // Revoke the token.
  await page.getByRole("button", { name: "Revoke" }).click();
  await expect(
    page.getByText("No MCP access tokens created yet."),
  ).toBeVisible();

  // Disable MCP server.
  await page.getByRole("button", { name: "Disable MCP server" }).click();
  await expect(page.getByText("Disabled", { exact: true })).toBeVisible();

  // Mobile viewport check: zero horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
