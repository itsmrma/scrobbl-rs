// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Compact overlay contract tests (ticket #337): persistence round-trips,
 * compactness, and clean degradation to in-memory state on storage errors.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEMO_OVERLAY_KEY,
  browserTimezone,
  clearOverlay,
  freshOverlay,
  loadOverlay,
  saveOverlay,
} from "../src/overlay.ts";

class MemoryStorage {
  constructor(initial = {}) {
    this.map = new Map(Object.entries(initial));
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, value);
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

class QuotaStorage extends MemoryStorage {
  setItem() {
    const error = new Error("QuotaExceededError: the quota has been exceeded");
    error.name = "QuotaExceededError";
    throw error;
  }
}

class BlockedStorage {
  getItem() {
    throw new Error("localStorage access is blocked");
  }
  setItem() {
    throw new Error("localStorage access is blocked");
  }
  removeItem() {
    throw new Error("localStorage access is blocked");
  }
}

test("round-trips seed, anchor, timezone, and user mutations", () => {
  const storage = new MemoryStorage();
  const overlay = freshOverlay(1_700_000_000_000);
  overlay.ratings["ar-BTS"] = 4.5;
  overlay.localNames["ar-Ado"] = "Ado (live)";
  overlay.account = { name: "Sora Sato", email: "sora@demo.invalid" };
  assert.equal(saveOverlay(overlay, storage), true);

  const loaded = loadOverlay(storage);
  assert.equal(loaded.persisted, true);
  assert.equal(loaded.overlay.seed, overlay.seed);
  assert.equal(loaded.overlay.anchorMs, overlay.anchorMs);
  assert.equal(loaded.overlay.timezone, overlay.timezone);
  assert.equal(loaded.overlay.ratings["ar-BTS"], 4.5);
  assert.equal(loaded.overlay.localNames["ar-Ado"], "Ado (live)");
  assert.equal(loaded.overlay.account.name, "Sora Sato");
});

test("never serializes listens: the overlay stays compact", () => {
  const overlay = freshOverlay();
  // A typical session: seed + anchor + ~10 ratings + a few name corrections.
  for (let i = 0; i < 10; i += 1) overlay.ratings[`tr-Track-${i}`] = 4;
  overlay.localNames["ar-BTS"] = "BTS (방탄소년단)";
  const serialized = JSON.stringify(overlay);
  assert.ok(!serialized.includes("played_at_ms"));
  assert.ok(!serialized.includes("listened_ms"));
  assert.ok(serialized.length < 4096, `overlay is ${serialized.length} chars`);
  // Well under the 200 KiB spec budget even with generous headroom.
  assert.ok(serialized.length < 200 * 1024);
});

test("refuses to persist oversized payloads", () => {
  const overlay = freshOverlay();
  const bulky = "x".repeat(64);
  for (let i = 0; i < 5000; i += 1) overlay.ratings[`${bulky}-${i}`] = 4;
  assert.equal(saveOverlay(overlay, new MemoryStorage()), false);
});

test("degrades to in-memory state when storage is missing", () => {
  const loaded = loadOverlay(null);
  assert.equal(loaded.persisted, false);
  assert.equal(loaded.storage, null);
  assert.ok(Number.isFinite(loaded.overlay.seed));
  assert.ok(Number.isFinite(loaded.overlay.anchorMs));
  assert.ok(loaded.overlay.timezone.length > 0);
});

test("degrades to in-memory state when storage access throws", () => {
  const loaded = loadOverlay(new BlockedStorage());
  assert.equal(loaded.persisted, false);
  assert.ok(Number.isFinite(loaded.overlay.anchorMs));
  // Saving into a blocked store must not throw either.
  assert.equal(saveOverlay(loaded.overlay, new BlockedStorage()), false);
  // ...and clearing a blocked store is a no-op.
  assert.doesNotThrow(() => clearOverlay(new BlockedStorage()));
});

test("quota-exceeded writes fail cleanly without throwing", () => {
  const storage = new QuotaStorage();
  const overlay = freshOverlay();
  assert.equal(saveOverlay(overlay, storage), false);
  // The in-memory overlay remains fully usable.
  overlay.ratings["ar-Ado"] = 5;
  assert.equal(overlay.ratings["ar-Ado"], 5);
});

test("corrupt or foreign storage content falls back to a fresh overlay", () => {
  const garbage = new MemoryStorage({ [DEMO_OVERLAY_KEY]: "{not json" });
  assert.equal(loadOverlay(garbage).persisted, false);

  const wrongVersion = new MemoryStorage({
    [DEMO_OVERLAY_KEY]: JSON.stringify({ version: 99, seed: 1 }),
  });
  assert.equal(loadOverlay(wrongVersion).persisted, false);

  const badShape = new MemoryStorage({
    [DEMO_OVERLAY_KEY]: JSON.stringify({
      version: 1,
      seed: "not-a-number",
      anchorMs: Date.now(),
    }),
  });
  const loaded = loadOverlay(badShape);
  assert.equal(loaded.persisted, false);
  assert.ok(Number.isFinite(loaded.overlay.seed));
});

test("clearOverlay wipes only the demo namespace", () => {
  const storage = new MemoryStorage({
    [DEMO_OVERLAY_KEY]: JSON.stringify(freshOverlay()),
    theme: "dark",
    accent: "#c9ee8b",
  });
  clearOverlay(storage);
  assert.equal(storage.getItem(DEMO_OVERLAY_KEY), null);
  assert.equal(storage.getItem("theme"), "dark");
  assert.equal(storage.getItem("accent"), "#c9ee8b");
});

test("browser timezone resolves to a usable IANA zone or UTC", () => {
  const timezone = browserTimezone();
  assert.ok(typeof timezone === "string" && timezone.length > 0);
  assert.doesNotThrow(
    () => new Intl.DateTimeFormat(undefined, { timeZone: timezone }),
  );
});
