// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
import assert from "node:assert/strict";
import test from "node:test";
import { freshOverlay, loadOverlay } from "../src/overlay.ts";
import {
  cancelDemoSpotifyConnect,
  demoNowPlayingFor,
  demoSpotifyConnectStatus,
  demoSpotifyStatusFor,
  disconnectDemoSpotify,
  runDemoSpotifySync,
  saveDemoSpotifyIntervals,
  startDemoSpotifyConnect,
} from "../src/live-spotify.ts";

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

const ANCHOR = Date.UTC(2026, 6, 15, 12, 0, 0);

test("starts healthy connected with live rotating Now Playing and no external Spotify URL", () => {
  const overlay = freshOverlay(ANCHOR);
  const status = demoSpotifyStatusFor(overlay, 4);
  assert.equal(status.connected, true);
  assert.equal(status.configured, true);
  assert.equal(status.review_count, 4);

  const np1 = demoNowPlayingFor(overlay, ANCHOR + 5_000);
  const np2 = demoNowPlayingFor(overlay, ANCHOR + 25_000);
  assert.ok(np1 && np2);
  assert.equal(np1.spotify_url, "");
  assert.ok((np1.cover_url ?? "").startsWith("/api/v1/artwork/albums/"));
  assert.equal(np2.progress_ms - np1.progress_ms, 20_000);
});

test("manual sync appends 1-3 fresh listens and persists across reload", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  const res = runDemoSpotifySync(overlay, storage, ANCHOR + 60_000);
  assert.ok(res.added >= 1 && res.added <= 3);
  const reloaded = loadOverlay(storage, ANCHOR).overlay;
  const status = demoSpotifyStatusFor(reloaded, 0);
  assert.equal(status.last_added, res.added);
  assert.equal(status.last_sync_ms, ANCHOR + 60_000);
});

test("disconnect pauses Now Playing and local reconnect restores it", () => {
  const storage = memoryStorage();
  const overlay = freshOverlay(ANCHOR);
  saveDemoSpotifyIntervals(overlay, storage, {
    sync_seconds: 300,
    now_playing_seconds: 15,
  });
  disconnectDemoSpotify(overlay, storage);
  assert.equal(demoSpotifyStatusFor(overlay, 0).connected, false);
  assert.equal(demoNowPlayingFor(overlay, ANCHOR + 5_000), null);
  assert.throws(() => runDemoSpotifySync(overlay, storage), /Connect Spotify/);

  const start = startDemoSpotifyConnect(overlay, storage, ANCHOR + 10_000);
  assert.equal(start.url, "");
  assert.ok(start.attempt.length > 0);
  const done = demoSpotifyConnectStatus(overlay, storage, ANCHOR + 12_000);
  assert.equal(done.outcome, "connected");
  assert.equal(demoSpotifyStatusFor(overlay, 0).connected, true);
  assert.ok(demoNowPlayingFor(overlay, ANCHOR + 15_000));
  cancelDemoSpotifyConnect(overlay, storage);
});
