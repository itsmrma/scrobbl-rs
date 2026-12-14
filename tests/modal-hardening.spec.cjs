const { test, expect } = require("@playwright/test");

const password = "a local browser test password 7!";

async function login(page, path = "/dashboard") {
  const session = await (await page.request.get("/api/session")).json();
  await page.goto("/dashboard");
  if (!session.authenticated || session.setup_required) {
    await page.getByLabel("Username", { exact: true }).fill("owner");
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
    await expect(page.locator("#navigation-panel")).toBeVisible();
  }
  if (path !== "/dashboard") {
    await page.goto(path);
  }
}

test.describe("Modal hardening, scroll containment, lifecycle dialog, and mobile drawer (#314)", () => {
  test("shared Modal has unique aria-labelledby, closedby='any', drag-safe backdrop dismiss, and Cancel autoFocus on destructive modals", async ({
    page,
  }) => {
    await login(page, "/settings/application");

    await page
      .getByRole("button", { name: "Restart application", exact: true })
      .first()
      .click();

    const dialog = page.locator("dialog[open]");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("closedby", "any");

    const labelledBy = await dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(labelledBy).not.toBe("dialog-title");
    await expect(dialog.locator(`[id="${labelledBy}"]`)).toHaveText(
      /Restart application/,
    );

    const cancelButton = dialog.getByRole("button", {
      name: "Cancel",
      exact: true,
    });
    await expect(cancelButton).toBeFocused();

    const box = await dialog.boundingBox();
    expect(box).toBeTruthy();

    // Clicking inside dialog padding must not dismiss it.
    await page.mouse.click(box.x + 6, box.y + 6);
    await expect(dialog).toBeVisible();

    // Dragging from inside dialog to backdrop must not dismiss it.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(Math.max(2, box.x - 20), Math.max(2, box.y - 20));
    await page.mouse.up();
    await expect(dialog).toBeVisible();

    // Clicking directly on the backdrop outside the dialog bounding box closes it.
    await page.mouse.click(Math.max(2, box.x - 20), Math.max(2, box.y - 20));
    await expect(dialog).toBeHidden();

    // Check destructive Delete all archive data modal also focuses Cancel.
    await page.goto("/settings/data");
    await page
      .getByRole("button", { name: "Delete all archive data", exact: true })
      .click();
    const deleteDialog = page.locator("dialog[open]");
    await expect(deleteDialog).toBeVisible();
    await expect(
      deleteDialog.getByRole("button", { name: "Cancel", exact: true }),
    ).toBeFocused();
    await deleteDialog
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(deleteDialog).toBeHidden();
  });

  test("widget catalog dialog has aria-labelledby, closedby='any', and drag-safe backdrop dismiss", async ({
    page,
  }) => {
    await login(page, "/dashboard");

    await page.getByRole("button", { name: "Customize" }).click();
    await page.getByRole("button", { name: "Add widget", exact: true }).click();

    const dialog = page.locator("dialog.widget-catalog-dialog[open]");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("closedby", "any");

    const labelledBy = await dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    await expect(dialog.locator(`[id="${labelledBy}"]`)).toHaveText(
      "Add widget",
    );

    const box = await dialog.boundingBox();
    expect(box).toBeTruthy();

    // Dragging from inside dialog to backdrop must not dismiss it.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(Math.max(2, box.x - 20), Math.max(2, box.y - 20));
    await page.mouse.up();
    await expect(dialog).toBeVisible();

    // Clicking outside the dialog bounding box closes it.
    await page.mouse.click(Math.max(2, box.x - 20), Math.max(2, box.y - 20));
    await expect(dialog).toBeHidden();
  });

  test("scroll containment: dialog:modal, dialog::backdrop, and nested scroll containers have overscroll-behavior: contain", async ({
    page,
  }) => {
    await login(page, "/settings/application");

    await page
      .getByRole("button", { name: "Restart application", exact: true })
      .first()
      .click();
    const dialog = page.locator("dialog[open]");
    await expect(dialog).toBeVisible();

    const modalStyles = await dialog.evaluate((el) => {
      const own = getComputedStyle(el);
      const backdrop = getComputedStyle(el, "::backdrop");
      const sidebar = getComputedStyle(
        document.querySelector("#navigation-panel"),
      );
      return {
        dialogOverscroll: own.overscrollBehavior,
        backdropOverflow: backdrop.overflow,
        backdropOverscroll: backdrop.overscrollBehavior,
        sidebarOverscroll: sidebar.overscrollBehavior,
      };
    });

    expect(modalStyles.dialogOverscroll).toBe("contain");
    expect(modalStyles.backdropOverflow).toBe("hidden");
    expect(modalStyles.backdropOverscroll).toBe("contain");
    expect(modalStyles.sidebarOverscroll).toBe("contain");

    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();

    // Check activity popover menu and select dropdown
    await page.getByRole("button", { name: "Activities" }).click();
    const activityMenu = page.locator(".activity-menu:popover-open");
    await expect(activityMenu).toBeVisible();
    expect(
      await activityMenu.evaluate(
        (el) => getComputedStyle(el).overscrollBehavior,
      ),
    ).toBe("contain");
    await page.keyboard.press("Escape");

    // Check select dropdown on /dashboard
    await page.goto("/dashboard");
    const periodSelect = page.locator(".select-control button").first();
    await periodSelect.click();
    const selectOptions = page.locator(".select-options");
    await expect(selectOptions).toBeVisible();
    expect(
      await selectOptions.evaluate(
        (el) => getComputedStyle(el).overscrollBehavior,
      ),
    ).toBe("contain");
  });

  test("LifecycleScreen renders as a native modal <dialog> with closedby='none' that does not dismiss on Escape", async ({
    page,
  }) => {
    await login(page, "/settings/application");

    await page.route("**/api/v1/application", async (route) => {
      if (route.request().method() === "POST") {
        await route.fulfill({ json: { ok: true } });
        return;
      }
      await route.continue();
    });
    await page.route("**/api/boot-status", async (route) => {
      await route.fulfill({ json: { ready: false, stage: "restarting" } });
    });

    await page
      .getByRole("button", { name: "Restart application", exact: true })
      .first()
      .click();
    await page
      .getByRole("button", { name: "Restart now", exact: true })
      .click();

    const lifecycleDialog = page.locator("dialog.lifecycle-screen[open]");
    await expect(lifecycleDialog).toBeVisible();
    await expect(lifecycleDialog).toHaveAttribute("closedby", "none");
    expect(await lifecycleDialog.evaluate((el) => el.matches(":modal"))).toBe(
      true,
    );

    // Pressing Escape must not dismiss the active transition screen.
    await page.keyboard.press("Escape");
    await expect(lifecycleDialog).toBeVisible();
  });

  test("mobile drawer marks .main-area inert and sets role='dialog' + aria-modal='true' on mobile only", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page, "/dashboard");

    const sidebar = page.locator("#navigation-panel");
    const mainArea = page.locator(".main-area");

    // Desktop: no dialog attributes on sidebar, main-area not inert.
    await expect(sidebar).not.toHaveAttribute("role", "dialog");
    await expect(sidebar).not.toHaveAttribute("aria-modal", "true");
    await expect(mainArea).not.toHaveAttribute("inert", "");

    // Mobile: open drawer.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open navigation" }).click();

    await expect(sidebar).toHaveAttribute("role", "dialog");
    await expect(sidebar).toHaveAttribute("aria-modal", "true");
    await expect(sidebar).not.toHaveAttribute("inert", "");
    await expect(mainArea).toHaveAttribute("inert", "");

    // Close drawer: main-area is interactive again.
    await sidebar.getByRole("button", { name: "Close navigation" }).click();
    await expect(mainArea).not.toHaveAttribute("inert", "");
    await expect(sidebar).toHaveAttribute("inert", "");
  });
});
