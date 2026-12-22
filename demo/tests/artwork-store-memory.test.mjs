// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
//
// Artwork overlay store behaviour when localStorage is unavailable (private
// browsing, sandboxed frames): every curation operation must still work for
// the current visit, purely in memory, without throwing (ticket #338).
//
// Runs on the Node test runner, where globalThis.localStorage is undefined.
// The mock-storage counterpart lives in artwork-curation.test.mjs; Node runs
// each test file in its own process, so the sticky memory fallback here can
// never leak into the persisted-state suite.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearEntityArtwork,
  getArtworkSettings,
  getCustomUpload,
  getTemplateSelection,
  hasEntityArtwork,
  saveArtworkSettings,
  setCustomUpload,
  setTemplateSelection,
} from "../src/artwork-store.ts";

test("the store degrades to memory when localStorage is unavailable", () => {
  assert.equal(typeof globalThis.localStorage, "undefined");

  setTemplateSelection("artists", "memory-artist", 2);
  assert.equal(getTemplateSelection("artists", "memory-artist"), 2);
  assert.equal(hasEntityArtwork("artists", "memory-artist"), true);

  setCustomUpload("albums", "memory-album", "data:image/png;base64,AAAA");
  assert.equal(
    getCustomUpload("albums", "memory-album"),
    "data:image/png;base64,AAAA",
  );

  clearEntityArtwork("artists", "memory-artist");
  assert.equal(getTemplateSelection("artists", "memory-artist"), null);
  assert.equal(hasEntityArtwork("artists", "memory-artist"), false);
});

test("a template selection and a custom upload never coexist for one entity", () => {
  setTemplateSelection("albums", "swap-album", 1);
  setCustomUpload("albums", "swap-album", "data:image/jpeg;base64,BBBBB");
  assert.equal(getTemplateSelection("albums", "swap-album"), null);
  assert.equal(
    getCustomUpload("albums", "swap-album"),
    "data:image/jpeg;base64,BBBBB",
  );

  setTemplateSelection("albums", "swap-album", 0);
  assert.equal(getCustomUpload("albums", "swap-album"), null);
});

test("entities are isolated from each other", () => {
  setTemplateSelection("artists", "iso-a", 1);
  assert.equal(getTemplateSelection("artists", "iso-b"), null);
  assert.equal(hasEntityArtwork("artists", "iso-b"), false);
  // The same id under a different kind is a different entity.
  assert.equal(getTemplateSelection("albums", "iso-a"), null);
});

test("provider settings default to four enabled providers and persist in memory", () => {
  const initial = getArtworkSettings();
  assert.equal(initial.version, 1);
  assert.deepEqual(
    initial.providers.map((item) => item.provider),
    ["deezer", "itunes", "cover_art_archive", "wikimedia"],
  );
  assert.ok(initial.providers.every((item) => item.enabled));

  const saved = saveArtworkSettings([
    { provider: "itunes", enabled: false },
    { provider: "deezer", enabled: true },
    { provider: "cover_art_archive", enabled: true },
    { provider: "wikimedia", enabled: true },
  ]);
  assert.equal(saved.version, 2);
  assert.deepEqual(
    saved.providers.map((item) => item.provider),
    ["itunes", "deezer", "cover_art_archive", "wikimedia"],
  );
  assert.equal(saved.providers[0].enabled, false);
  assert.deepEqual(getArtworkSettings(), saved);
});

test("returned settings are copies, not shared state", () => {
  const before = getArtworkSettings();
  const first = getArtworkSettings();
  first.version = 99;
  for (const item of first.providers) item.enabled = !item.enabled;
  const second = getArtworkSettings();
  assert.equal(second.version, before.version);
  assert.deepEqual(second.providers, before.providers);
});
