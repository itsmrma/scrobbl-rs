// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Reset demo key-clearing contract tests (ticket #349): clearDemoState wipes
 * exactly the demo overlay key, the artwork curation key, and the browser UI
 * preference keys listed by the ticket — never unrelated keys — and follows
 * the module's defensive storage contract (never throws, degrades to a no-op
 * when storage is unavailable).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEMO_ARTWORK_KEY,
  DEMO_OVERLAY_KEY,
  DEMO_UI_PREFERENCE_KEYS,
  clearDemoState,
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

/** The exact browser UI preference keys the ticket lists for Reset demo. */
const TICKET_UI_KEYS = [
  "scrobbl:theme",
  "scrobbl-theme",
  "scrobbl:accent",
  "scrobbl:sidebar-collapsed",
  "scrobbl:sidebar-width",
  "scrobbl:ranking-view",
  "scrobbl:ranking-view-artists",
  "scrobbl:ranking-view-albums",
  "scrobbl:ranking-view-tracks",
  "scrobbl:page-size",
  "scrobbl:selected-period",
];

test("wipes the demo overlay, artwork curation, and UI preference keys", () => {
  const storage = new MemoryStorage({
    [DEMO_OVERLAY_KEY]: "{}",
    [DEMO_ARTWORK_KEY]: "{}",
  });
  for (const key of DEMO_UI_PREFERENCE_KEYS) storage.setItem(key, '"x"');
  clearDemoState(storage);
  const wiped = [
    DEMO_OVERLAY_KEY,
    DEMO_ARTWORK_KEY,
    ...DEMO_UI_PREFERENCE_KEYS,
  ];
  for (const key of wiped) {
    assert.equal(storage.getItem(key), null, `${key} must be wiped`);
  }
});

test("covers every browser UI preference key the ticket lists", () => {
  for (const key of TICKET_UI_KEYS) {
    assert.ok(DEMO_UI_PREFERENCE_KEYS.includes(key), `${key} must be listed`);
  }
  // The artwork overlay key mirrors the private storage key of
  // demo/src/artwork-store.ts and must stay pinned for the reset.
  assert.equal(DEMO_ARTWORK_KEY, "scrobbl:demo:artwork:v1");
});

test("leaves unrelated storage keys untouched", () => {
  const storage = new MemoryStorage({
    "other-app:theme": "dark",
    theme: "light",
    [DEMO_OVERLAY_KEY]: "{}",
  });
  clearDemoState(storage);
  assert.equal(storage.getItem("other-app:theme"), "dark");
  assert.equal(storage.getItem("theme"), "light");
  assert.equal(storage.getItem(DEMO_OVERLAY_KEY), null);
});

test("never throws when storage access is blocked", () => {
  assert.doesNotThrow(() => clearDemoState(new BlockedStorage()));
});

test("is a no-op when storage is unavailable or explicitly null", () => {
  // Node exposes no localStorage by default, so the default adapter
  // resolution degrades to a no-op without throwing.
  assert.doesNotThrow(() => clearDemoState());
  assert.doesNotThrow(() => clearDemoState(null));
});
