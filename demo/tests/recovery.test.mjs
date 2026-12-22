// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
import assert from "node:assert/strict";
import test from "node:test";
import { freshOverlay, loadOverlay } from "../src/overlay.ts";
import {
  createDemoBackup,
  createDemoExport,
  demoBackupAction,
  demoRecoveryOverview,
  uploadDemoBackup,
} from "../src/recovery.ts";

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

const ANCHOR = Date.UTC(2026, 6, 15, 12, 0, 0);

test("seeds a verified backup and supports create, verify, export, upload, and delete", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  assert.equal(demoRecoveryOverview(overlay).assets.length, 1);

  const bkp = createDemoBackup(overlay, storage, ANCHOR + 1000);
  const exp = createDemoExport(overlay, storage, "csv", ANCHOR + 2000);
  const up = uploadDemoBackup(overlay, storage, 1024, ANCHOR + 3000);
  assert.equal(exp.format, "csv");
  assert.equal(demoRecoveryOverview(overlay).assets.length, 4);

  demoBackupAction(overlay, storage, bkp.id, "verify", ANCHOR + 4000);
  demoBackupAction(overlay, storage, up.id, "delete", ANCHOR + 5000);

  const reloaded = loadOverlay(storage, ANCHOR).overlay;
  assert.equal(demoRecoveryOverview(reloaded).assets.length, 3);
});
