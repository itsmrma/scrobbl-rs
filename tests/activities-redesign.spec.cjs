const { test, expect } = require("@playwright/test");
const password = "a local browser test password 7!";
async function login(page, path = "/") {
  const session = await (await page.request.get("/api/session")).json();
  await page.goto(path);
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
}

test("activities redesign: casing, task-relevant cards, clickability, progress bars, spacing, and read state", async ({
  page,
}) => {
  const backupFailed = {
    id: "act-backup-failed",
    created_at_ms: 1700000000000,
    kind: "recovery_backup",
    state: "failed",
    filename: null,
    attempt: 1,
    processed: 1,
    added: 0,
    reconciled: 0,
    duplicates: 0,
    invalid: 0,
    skipped: 0,
    ambiguous: 0,
    retry_at_ms: null,
    error_code: "Backup failed due to storage error.",
    expected_rows: 4,
    phase: "creating_backup",
    outcome: "error",
    inventory_complete: false,
    originals: 0,
    variants: 0,
    below_threshold: 0,
    target_timezone: null,
    target_week_start: null,
    acknowledged_at_ms: null,
  };

  const calendarRunning = {
    id: "act-calendar-running",
    created_at_ms: 1700000001000,
    kind: "calendar",
    state: "running",
    filename: null,
    attempt: 1,
    processed: 40,
    added: 0,
    reconciled: 0,
    duplicates: 0,
    invalid: 0,
    skipped: 0,
    ambiguous: 0,
    retry_at_ms: null,
    error_code: null,
    expected_rows: 100,
    phase: "processing",
    outcome: null,
    inventory_complete: false,
    originals: 0,
    variants: 0,
    below_threshold: 0,
    target_timezone: "Europe/Rome",
    target_week_start: 0,
    acknowledged_at_ms: null,
  };

  const exportIndeterminate = {
    id: "act-export-indeterminate",
    created_at_ms: 1700000002000,
    kind: "recovery_export",
    state: "running",
    filename: null,
    attempt: 1,
    processed: 0,
    added: 0,
    reconciled: 0,
    duplicates: 0,
    invalid: 0,
    skipped: 0,
    ambiguous: 0,
    retry_at_ms: null,
    error_code: null,
    expected_rows: null,
    phase: "freezing_archive",
    outcome: null,
    inventory_complete: false,
    originals: 0,
    variants: 0,
    below_threshold: 0,
    target_timezone: null,
    target_week_start: null,
    acknowledged_at_ms: null,
  };

  const collectionRun = {
    id: "act-collection-1",
    created_at_ms: 1700000003000,
    kind: "spotify_collection",
    state: "completed",
    filename: null,
    attempt: 1,
    processed: 12,
    added: 5,
    reconciled: 0,
    duplicates: 7,
    invalid: 0,
    skipped: 0,
    ambiguous: 0,
    retry_at_ms: null,
    error_code: null,
    expected_rows: 12,
    phase: "finished",
    outcome: "complete",
    inventory_complete: true,
    originals: 5,
    variants: 0,
    below_threshold: 0,
    target_timezone: null,
    target_week_start: null,
    acknowledged_at_ms: null,
  };

  let jobs = [
    backupFailed,
    calendarRunning,
    exportIndeterminate,
    collectionRun,
  ];
  let cancelledId = null;
  let acknowledgedCalls = [];

  await page.route("**/api/v1/activities", (route) =>
    route.fulfill({ json: jobs }),
  );
  await page.route("**/api/v1/activities/*/cancel", (route) => {
    const url = new URL(route.request().url());
    cancelledId = url.pathname.split("/")[4];
    jobs = jobs.map((j) =>
      j.id === cancelledId ? { ...j, state: "cancelled" } : j,
    );
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/v1/activities/*/acknowledge", (route) => {
    const url = new URL(route.request().url());
    const id = url.pathname.split("/")[4];
    acknowledgedCalls.push(id);
    jobs = jobs.map((j) =>
      j.id === id ? { ...j, acknowledged_at_ms: Date.now() } : j,
    );
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/v1/activities/acknowledge-all", (route) => {
    jobs = jobs.map((j) =>
      j.state === "failed" || j.outcome === "partial"
        ? { ...j, acknowledged_at_ms: Date.now() }
        : j,
    );
    return route.fulfill({ json: { ok: true, acknowledged: 1 } });
  });
  await page.route("**/api/v1/activities/*", (route) => {
    const url = new URL(route.request().url());
    const id = url.pathname.split("/").pop();
    const activity = jobs.find((j) => j.id === id) || backupFailed;
    return route.fulfill({
      json: {
        source_parameters: null,
        issues: [],
        activity,
        members: [],
      },
    });
  });

  await login(page, "/activities");

  // 1. Attention dot & popover warning visible for unread failure
  await expect(page.locator(".activity-attention")).toBeVisible();
  await page.locator(".activity-trigger").click();
  await expect(
    page.getByRole("link", { name: "Review failed activities" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // 2. Proper casing & task-relevant cards (no listen-import counters, no '..')
  const backupCard = page
    .locator(".activity-row")
    .filter({ hasText: "Archive backup" });
  await expect(backupCard).toBeVisible();
  await expect(backupCard.getByText("Creating backup")).toBeVisible();
  await expect(backupCard.getByText("Needs attention")).toBeVisible();
  await expect(backupCard.getByText("1 of 4 steps completed")).toBeVisible();
  await expect(backupCard.getByText("new listens")).toHaveCount(0);
  await expect(backupCard.getByText(/\.\./)).toHaveCount(0);

  // 3. Determinate vs animated indeterminate progress bars
  const calendarCard = page
    .locator(".activity-row")
    .filter({ hasText: "Recalculate assigned calendar" });
  await expect(calendarCard.locator("progress")).toHaveAttribute("value", "40");
  await expect(calendarCard.locator("progress")).toHaveAttribute("max", "100");
  await expect(
    calendarCard.getByText("40 of 100 listens recalculated"),
  ).toBeVisible();

  const exportCard = page
    .locator(".activity-row")
    .filter({ hasText: "Archive export" });
  await expect(exportCard.locator(".progress-indeterminate")).toBeVisible();
  await expect(exportCard.getByRole("progressbar")).not.toHaveAttribute(
    "value",
  );
  await expect(
    exportCard.getByText("Freezing archive snapshot…"),
  ).toBeVisible();

  // 4. Spotify background collection summary spacing
  const summaryStrong = page
    .locator(".collection-runs > summary strong")
    .boundingBox();
  const summarySmall = page
    .locator(".collection-runs > summary small")
    .boundingBox();
  const [strongBox, smallBox] = await Promise.all([
    summaryStrong,
    summarySmall,
  ]);
  expect(strongBox).toBeTruthy();
  expect(smallBox).toBeTruthy();
  expect(
    smallBox.x >= strongBox.x + strongBox.width + 4 ||
      smallBox.y >= strongBox.y + strongBox.height,
  ).toBeTruthy();

  // 5. Inline Cancel button executes without navigating away
  await exportCard
    .getByRole("button", { name: "Cancel Archive export" })
    .click();
  expect(cancelledId).toBe("act-export-indeterminate");
  await expect(page).toHaveURL(/\/activities$/);

  // 6. Clicking the card body / trailing arrow opens the detail report & auto-acknowledges
  await backupCard.locator(".activity-open").click({ force: true });
  await expect(page).toHaveURL(/\/activities\/act-backup-failed$/);
  await expect(
    page.getByRole("heading", { name: "Archive backup" }),
  ).toBeVisible();
  const detailPanel = page.locator(".activity-detail");
  await expect(detailPanel.getByText("Detailed counts")).toHaveCount(0);
  await expect(detailPanel.getByText("New listens")).toHaveCount(0);
  await expect(
    detailPanel.getByRole("list", { name: "Operation steps" }),
  ).toBeVisible();
  await expect(detailPanel.getByText("Sanitize & validate")).toBeVisible();

  // Heading-to-error spacing in About this activity
  const h3Box = await page.locator(".activity-context h3").boundingBox();
  const errBox = await page
    .locator(".activity-context .form-error")
    .boundingBox();
  expect(h3Box).toBeTruthy();
  expect(errBox).toBeTruthy();
  expect(errBox.y - (h3Box.y + h3Box.height)).toBeGreaterThanOrEqual(6);

  // Auto-acknowledge cleared unread attention dot while keeping failed activity in history
  await expect
    .poll(() => acknowledgedCalls.includes("act-backup-failed"))
    .toBe(true);
  await expect(page.locator(".activity-attention")).toHaveCount(0);
  await page.getByRole("link", { name: "All activities", exact: true }).click();
  await expect(
    page.locator(".activities-summary").getByText("0", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".activity-row").filter({ hasText: "Archive backup" }),
  ).toBeVisible();
});
