const { test, expect } = require("@playwright/test");

const preferences = {
  name: "Compliance test archive",
  initial_period: "all",
  hour_format: "24",
  timezone: "UTC",
  week_start: 1,
  version: 1,
};

const spotify = {
  configured: false,
  connected: false,
  connection: "disconnected",
  collection: "paused",
  imports: [],
  sync_seconds: 60,
  now_playing_seconds: 30,
  review_count: 0,
};

async function mockAuthenticatedApp(page) {
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses = {
      "/api/session": { authenticated: true, csrf: "test" },
      "/api/v1/preferences": preferences,
      "/api/spotify/status": spotify,
      "/api/v1/account": {
        username: "owner",
        name: "Owner",
        email: "owner@example.com",
        avatar_url: null,
      },
      "/api/v1/activities": [],
      "/api/v1/recovery": {
        assets: [],
        paused: false,
        restart_required: false,
      },
      "/api/v1/review": {
        total: 0,
        groups: [],
        recent: [],
        decisions_total: 0,
      },
      "/api/dashboard": {
        period: "all",
        range_label: "All time",
        totals: { listens: 0, artists: 0, albums: 0, tracks: 0 },
        recent_listens: [],
        top_artists: [],
        top_albums: [],
        top_tracks: [],
        activity: [],
      },
    };
    return route.fulfill({
      status: path in responses ? 200 : 200,
      json: responses[path] ?? {},
    });
  });
}

function parseSeconds(val) {
  if (!val) return 0;
  if (val.endsWith("ms")) return parseFloat(val) / 1000;
  if (val.endsWith("s")) return parseFloat(val);
  return parseFloat(val);
}

test("prefers-reduced-motion: reduce stops skeleton/dot animations and slows spinners", async ({
  page,
}) => {
  await mockAuthenticatedApp(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/dashboard");
  await expect(page.locator("#main")).toBeVisible();

  const metrics = await page.evaluate(() => {
    const container = document.createElement("div");
    container.innerHTML = `
      <div class="skeleton-block" style="width:100px;height:20px;"></div>
      <span class="loading-dots"><span></span><span></span><span></span></span>
      <span class="spinner-dot"></span>
      <div class="lifecycle-loader"><span class="material-icons-outlined">sync</span></div>
    `;
    document.body.appendChild(container);

    const skeleton = container.querySelector(".skeleton-block");
    const dot = container.querySelector(".loading-dots span");
    const spinner = container.querySelector(".spinner-dot");
    const lifecycleIcon = container.querySelector(
      ".lifecycle-loader .material-icons-outlined",
    );

    const skeletonStyle = getComputedStyle(skeleton);
    const dotStyle = getComputedStyle(dot);
    const spinnerStyle = getComputedStyle(spinner);
    const lifecycleStyle = getComputedStyle(lifecycleIcon);

    const result = {
      skeletonAnimName: skeletonStyle.animationName,
      dotAnimName: dotStyle.animationName,
      spinnerAnimName: spinnerStyle.animationName,
      spinnerAnimDuration: spinnerStyle.animationDuration,
      lifecycleAnimName: lifecycleStyle.animationName,
      lifecycleAnimDuration: lifecycleStyle.animationDuration,
    };

    container.remove();
    return result;
  });

  expect(metrics.skeletonAnimName).toBe("none");
  expect(metrics.dotAnimName).toBe("none");

  if (metrics.spinnerAnimName !== "none") {
    expect(parseSeconds(metrics.spinnerAnimDuration)).toBeGreaterThanOrEqual(5);
  }
  if (metrics.lifecycleAnimName !== "none") {
    expect(parseSeconds(metrics.lifecycleAnimDuration)).toBeGreaterThanOrEqual(
      5,
    );
  }
});

test("forced-colors: active preserves visible focus outlines on interactive controls", async ({
  page,
}) => {
  await mockAuthenticatedApp(page);
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/settings/general");
  await expect(page.locator("#main")).toBeVisible();

  // Trigger keyboard focus modality so :focus-visible matches on .focus()
  await page.keyboard.press("Tab");

  const results = await page.evaluate(() => {
    const container = document.createElement("div");
    container.innerHTML = `
      <a href="#test" id="fc-link">Link</a>
      <button type="button" class="btn" id="fc-btn">Button</button>
      <input type="text" id="fc-input" value="hello" />
      <button type="button" class="select-trigger" id="fc-select">Select</button>
      <div class="segmented" role="tablist">
        <button type="button" role="tab" class="segmented-option active" id="fc-tab">Tab</button>
      </div>
      <div class="review-views">
        <button type="button" id="fc-review-btn" aria-pressed="true">Review</button>
      </div>
      <input type="checkbox" id="fc-checkbox" checked />
      <input type="radio" id="fc-radio" name="fc-r" checked />
      <input type="checkbox" class="switch" id="fc-switch" checked />
    `;
    document.body.appendChild(container);

    const ids = [
      "fc-link",
      "fc-btn",
      "fc-input",
      "fc-select",
      "fc-tab",
      "fc-review-btn",
      "fc-checkbox",
      "fc-radio",
      "fc-switch",
    ];
    const out = {};
    for (const id of ids) {
      const el = container.querySelector(`#${id}`);
      el.focus();
      const s = getComputedStyle(el);
      out[id] = {
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
      };
    }
    container.remove();
    return out;
  });

  for (const [id, style] of Object.entries(results)) {
    expect(style.outlineStyle, `${id} outlineStyle`).not.toBe("none");
    expect(
      parseFloat(style.outlineWidth),
      `${id} outlineWidth`,
    ).toBeGreaterThan(0);
  }
});

test("forced-colors: active keeps custom controls, progress bars, and skeletons distinguishable", async ({
  page,
}) => {
  await mockAuthenticatedApp(page);
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/settings/general");
  await expect(page.locator("#main")).toBeVisible();

  const state = await page.evaluate(() => {
    const container = document.createElement("div");
    container.innerHTML = `
      <input type="checkbox" id="fc-cb-checked" checked />
      <input type="radio" id="fc-rad-checked" name="fc-r2" checked />
      <input type="checkbox" class="switch" id="fc-sw-off" />
      <input type="checkbox" class="switch" id="fc-sw-on" checked />
      <div class="recovery-progress-track" id="fc-track">
        <div class="recovery-progress-fill" id="fc-fill" style="width: 50%"></div>
      </div>
      <div class="progress-indeterminate" id="fc-indet"></div>
      <div class="skeleton-container" id="fc-skel-wrap">
        <div class="skeleton-block" id="fc-skel" style="width:120px;height:16px;"></div>
      </div>
    `;
    document.body.appendChild(container);

    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const cb = container.querySelector("#fc-cb-checked");
    const cbBefore = getComputedStyle(cb, "::before");
    const rad = container.querySelector("#fc-rad-checked");
    const radBefore = getComputedStyle(rad, "::before");
    const swOff = container.querySelector("#fc-sw-off");
    const swOffBefore = getComputedStyle(swOff, "::before");
    const swOn = container.querySelector("#fc-sw-on");
    const swOnBefore = getComputedStyle(swOn, "::before");
    const track = container.querySelector("#fc-track");
    const fill = container.querySelector("#fc-fill");
    const indet = container.querySelector("#fc-indet");
    const indetAfter = getComputedStyle(indet, "::after");
    const skelWrap = container.querySelector("#fc-skel-wrap");
    const skel = container.querySelector("#fc-skel");

    const out = {
      bodyBg,
      cbBg: getComputedStyle(cb).backgroundColor,
      cbCheckColor: cbBefore.borderLeftColor,
      radBg: getComputedStyle(rad).backgroundColor,
      radDotBg: radBefore.backgroundColor,
      swOffBg: getComputedStyle(swOff).backgroundColor,
      swOffThumbBg: swOffBefore.backgroundColor,
      swOnBg: getComputedStyle(swOn).backgroundColor,
      swOnThumbBg: swOnBefore.backgroundColor,
      trackBg: getComputedStyle(track).backgroundColor,
      fillBg: getComputedStyle(fill).backgroundColor,
      indetBg: getComputedStyle(indet).backgroundColor,
      indetAfterBg: indetAfter.backgroundColor,
      skelWrapAdjust: getComputedStyle(skelWrap).forcedColorAdjust,
      skelAdjust: getComputedStyle(skel).forcedColorAdjust,
      skelBg: getComputedStyle(skel).backgroundColor,
    };

    container.remove();
    return out;
  });

  expect(state.radDotBg).not.toBe("rgba(0, 0, 0, 0)");
  expect(state.radDotBg).not.toBe(state.radBg);
  expect(state.swOffThumbBg).not.toBe("rgba(0, 0, 0, 0)");
  expect(state.swOnThumbBg).not.toBe("rgba(0, 0, 0, 0)");
  expect(state.swOnThumbBg).not.toBe(state.swOnBg);
  expect(state.fillBg).not.toBe("rgba(0, 0, 0, 0)");
  expect(state.fillBg).not.toBe(state.trackBg);
  expect(state.indetAfterBg).not.toBe("rgba(0, 0, 0, 0)");
  expect(state.indetAfterBg).not.toBe(state.indetBg);
  if (state.skelWrapAdjust !== undefined) {
    expect(state.skelWrapAdjust).toBe("auto");
    expect(state.skelAdjust).toBe("none");
  }
  expect(state.skelBg).not.toBe("rgba(0, 0, 0, 0)");
  expect(state.skelBg).not.toBe(state.bodyBg);
});

test("default viewing mode preserves standard animations and transparent focus outline fallback", async ({
  page,
}) => {
  await mockAuthenticatedApp(page);
  await page.goto("/settings/general");
  await expect(page.locator("#main")).toBeVisible();
  await page.keyboard.press("Tab");

  const standard = await page.evaluate(() => {
    const container = document.createElement("div");
    container.innerHTML = `
      <button type="button" class="btn" id="std-btn">Button</button>
      <div class="skeleton-block" id="std-skel" style="width:100px;height:20px;"></div>
      <span class="loading-dots"><span></span></span>
      <span class="spinner-dot" id="std-spin"></span>
    `;
    document.body.appendChild(container);

    const btn = container.querySelector("#std-btn");
    btn.focus();
    const btnStyle = getComputedStyle(btn);
    const skelStyle = getComputedStyle(container.querySelector("#std-skel"));
    const dotStyle = getComputedStyle(
      container.querySelector(".loading-dots span"),
    );
    const spinStyle = getComputedStyle(container.querySelector("#std-spin"));

    const result = {
      btnOutlineColor: btnStyle.outlineColor,
      skelAnimName: skelStyle.animationName,
      dotAnimName: dotStyle.animationName,
      spinAnimDuration: spinStyle.animationDuration,
    };
    container.remove();
    return result;
  });

  expect(standard.btnOutlineColor).toBe("rgba(0, 0, 0, 0)");
  expect(standard.skelAnimName).toBe("shimmer");
  expect(standard.dotAnimName).toBe("dot-hop");
  expect(parseSeconds(standard.spinAnimDuration)).toBeLessThan(1.5);
});
