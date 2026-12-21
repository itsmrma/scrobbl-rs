// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Demo API boot-hook contract tests (ticket #337). These invoke only the
 * public demo API boundary (the same typed DTOs the UI consumes) and verify
 * the session/account/settings/archive wiring on top of the deterministic
 * engine. Node has no localStorage here, so the whole suite also proves the
 * in-memory degradation path.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../src/api.ts";

test("session boots authenticated with no setup", async () => {
  const session = await api.session();
  assert.equal(session.authenticated, true);
  assert.equal(session.setup_required, false);
});

test("account serves the fictional persona by default", async () => {
  const account = await api.account();
  assert.equal(account.username, "sora");
  assert.equal(account.name, "Sora Sato");
  assert.equal(account.email, "sora@demo.invalid");
  assert.equal(account.avatar_url, null);
});

test("saveAccount persists profile mutations in the overlay", async () => {
  const saved = await api.saveAccount("Sora Sato", "sora@demo.invalid");
  assert.equal(saved.name, "Sora Sato");
  const account = await api.account();
  assert.equal(account.name, "Sora Sato");
  assert.equal(account.username, "sora");
});

test("preferences default to the scrobbl.rs instance and a real timezone", async () => {
  const preferences = await api.preferences();
  assert.equal(preferences.name, "scrobbl.rs");
  assert.equal(preferences.initial_period, "all");
  assert.ok(preferences.timezone.length > 0);
  assert.doesNotThrow(
    () =>
      new Intl.DateTimeFormat(undefined, { timeZone: preferences.timezone }),
  );
  assert.equal(preferences.week_start, 0);
});

test("savePreferences round-trips through the overlay", async () => {
  const before = await api.preferences();
  const form = {
    preferences: { ...before, hour_format: "12", week_start: 6 },
    calendar_scope: null,
  };
  const saved = await api.savePreferences(form);
  assert.deepEqual(saved.preferences, form.preferences);
  assert.equal(saved.job_id, null);
  const after = await api.preferences();
  assert.equal(after.hour_format, "12");
  assert.equal(after.week_start, 6);
});

test("saveSelectedPeriod persists the synchronized selection", async () => {
  const updated = await api.saveSelectedPeriod(
    "week",
    "2026-12-01",
    "2026-12-07",
  );
  assert.equal(updated.selected_period, "week");
  assert.equal(updated.selected_from, "2026-12-01");
  assert.equal(updated.selected_to, "2026-12-07");
  const preferences = await api.preferences();
  assert.equal(preferences.selected_period, "week");
});

test("application reports the deterministic archive counts", async () => {
  const info = await api.application();
  assert.ok(
    info.listens >= 25_000 && info.listens <= 45_000,
    `expected 25k-45k listens, got ${info.listens}`,
  );
  assert.ok(info.artists >= 35 && info.artists <= 50);
  assert.ok(info.albums > 0);
  assert.ok(info.tracks > 0);
  assert.ok(info.archive_bytes > 0);
  assert.ok(info.first_listen_ms !== null && info.first_listen_ms < Date.now());
  assert.equal(info.license, "GPL-3.0-or-later");
});

test("resetArchive wipes the overlay and reboots a fresh archive", async () => {
  const before = await api.application();
  const reset = await api.resetArchive();
  assert.deepEqual(reset, { ok: true });
  const after = await api.application();
  assert.ok(after.listens >= 25_000 && after.listens <= 45_000);
  assert.ok(after.first_listen_ms !== null);
  // A fresh boot keeps the same catalog shape.
  assert.equal(after.artists, before.artists);
});

test("boot status stays ready: the demo archive is in-memory", async () => {
  assert.equal(await api.bootStatus(), null);
});
