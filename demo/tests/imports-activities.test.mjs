// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
import assert from "node:assert/strict";
import test from "node:test";
import { freshOverlay, loadOverlay } from "../src/overlay.ts";
import {
  acknowledgeAllDemoActivities,
  acknowledgeDemoActivity,
  deleteAllDemoImports,
  deleteDemoImportFile,
  demoActivitiesList,
  demoActivityDetail,
  demoImportsList,
  demoListenBrainzOriginals,
  queueSimulatedArtworkBackfill,
  queueSimulatedCalendarJob,
  queueSimulatedImport,
} from "../src/imports-activities.ts";

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

const ANCHOR = Date.UTC(2026, 6, 15, 12, 0, 0);

test("seeds 3 completed historical import activities and files", () => {
  const overlay = freshOverlay(ANCHOR);
  assert.equal(demoActivitiesList(overlay).length, 3);
  assert.equal(demoImportsList(overlay).length, 3);
  const detail = demoActivityDetail(overlay, "act-seed-1");
  assert.equal(detail.activity.state, "completed");
  assert.equal(detail.members.length, 1);
});

test("re-importing the same filename reports duplicates (idempotent)", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  const first = queueSimulatedImport(
    overlay,
    storage,
    "spotify_import",
    "fresh-history.json",
    ANCHOR + 1000,
  );
  assert.equal(first.added, 20);
  assert.equal(first.duplicates, 0);

  const second = queueSimulatedImport(
    overlay,
    storage,
    "spotify_import",
    "fresh-history.json",
    ANCHOR + 2000,
  );
  assert.equal(second.added, 0);
  assert.equal(second.duplicates, 20);

  const reloaded = loadOverlay(storage, ANCHOR).overlay;
  assert.equal(demoImportsList(reloaded).length, 5);
});

test("supports delete import, delete all, backfill, calendar job, ack, and LB originals", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  const imp = queueSimulatedImport(
    overlay,
    storage,
    "listenbrainz_import",
    "lb.jsonl",
    ANCHOR + 3000,
  );
  const originals = demoListenBrainzOriginals(overlay, imp.jobId, 0);
  assert.equal(originals.rows.length, 2);

  const bf = queueSimulatedArtworkBackfill(overlay, storage, ANCHOR + 4000);
  assert.equal(bf.ok, true);
  assert.ok(bf.queued > 0);

  const calId = queueSimulatedCalendarJob(
    overlay,
    storage,
    "Europe/Rome",
    0,
    ANCHOR + 5000,
  );
  assert.ok(calId.startsWith("act-cal-"));

  assert.equal(acknowledgeDemoActivity(overlay, storage, calId).ok, true);
  assert.equal(acknowledgeAllDemoActivities(overlay, storage).ok, true);
  assert.equal(deleteDemoImportFile(overlay, storage, imp.fileId).removed, 20);
  assert.ok(deleteAllDemoImports(overlay, storage).removed > 0);
  assert.equal(demoImportsList(overlay).length, 0);
});
