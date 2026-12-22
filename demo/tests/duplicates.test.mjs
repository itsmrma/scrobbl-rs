// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
import assert from "node:assert/strict";
import test from "node:test";
import { freshOverlay, loadOverlay } from "../src/overlay.ts";
import {
  decideReviewFlow,
  executeAutomaticReviewFlow,
  previewAutomaticReview,
  reviewCount,
  reviewPage,
  reviewTrashPage,
  undoReviewFlow,
} from "../src/duplicates.ts";

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => {
      data.set(k, String(v));
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

const ANCHOR = Date.UTC(2026, 6, 15, 12, 0, 0);

test("seeds 4 review groups, 1 undoable decision, and 1 trashed listen", () => {
  const overlay = freshOverlay(ANCHOR);
  const page = reviewPage(overlay, 0, 0);
  assert.equal(page.total, 4);
  assert.equal(page.groups.length, 4);
  assert.equal(page.decisions_total, 1);
  assert.equal(page.recent.length, 1);
  assert.equal(reviewCount(overlay), 4);
  const trash = reviewTrashPage(overlay, 0);
  assert.equal(trash.total, 1);
  assert.equal(trash.items.length, 1);
  assert.equal(trash.items[0].decision_id, page.recent[0].id);
});

test("keeping one listen moves extras to Trash and records undoable decision", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  const group = reviewPage(overlay).groups[0];
  const result = decideReviewFlow(
    overlay,
    storage,
    group.items.map((i) => i.id),
    group.items.map((i) => i.revision),
    group.items[0].id,
    ANCHOR + 1000,
  );
  assert.equal(result.removed, 1);
  assert.equal(reviewPage(overlay).total, 3);
  assert.equal(reviewTrashPage(overlay).total, 2);
  assert.equal(reviewPage(overlay).decisions_total, 2);

  // Persists across reload
  const reloaded = loadOverlay(storage, ANCHOR).overlay;
  assert.equal(reviewPage(reloaded).total, 3);
  assert.equal(reviewTrashPage(reloaded).total, 2);
});

test("marking a group separate resolves without trashing any listens", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  const group = reviewPage(overlay).groups[1];
  const result = decideReviewFlow(
    overlay,
    storage,
    group.items.map((i) => i.id),
    group.items.map((i) => i.revision),
    null,
    ANCHOR + 2000,
  );
  assert.equal(result.removed, 0);
  assert.equal(reviewPage(overlay).total, 3);
  assert.equal(reviewTrashPage(overlay).total, 1);
});

test("rejects stale revision checks cleanly", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  const group = reviewPage(overlay).groups[0];
  assert.throws(
    () =>
      decideReviewFlow(
        overlay,
        storage,
        group.items.map((i) => i.id),
        [99, 99],
        group.items[0].id,
        ANCHOR,
      ),
    /changed/,
  );
});

test("undo restores trashed listens and reopens the group", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  const seedDecisionId = reviewPage(overlay).recent[0].id;
  undoReviewFlow(overlay, storage, seedDecisionId);
  assert.equal(reviewPage(overlay).total, 5);
  assert.equal(reviewTrashPage(overlay).total, 0);
  assert.equal(reviewPage(overlay).decisions_total, 0);
});

test("automatic review preview is non-mutating and execute applies cleanly", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  const preview = previewAutomaticReview(overlay);
  assert.ok(preview.token.length > 0);
  assert.equal(preview.groups, 4);
  assert.equal(preview.trash, 3);
  assert.equal(preview.remaining, 1);
  // Preview does not mutate
  assert.equal(reviewPage(overlay).total, 4);

  const exec = executeAutomaticReviewFlow(
    overlay,
    storage,
    preview.token,
    ANCHOR + 5000,
  );
  assert.equal(exec.removed, 3);
  assert.equal(reviewPage(overlay).total, 1);
  assert.equal(reviewTrashPage(overlay).total, 4);
});
