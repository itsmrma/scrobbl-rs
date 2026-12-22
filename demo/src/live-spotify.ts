// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Live ticking Now Playing playback rotation and sandboxed Spotify Connections
 * for the client-side demo (ticket #344).
 *
 * Zero outbound network requests are ever made:
 * - Now Playing cycles deterministically through the 42-artist catalog with
 *   real-time advancing `progress_ms`, SVG placeholder cover URLs, and valid
 *   internal track/artist links (`spotify_url: ""` so no broken external URLs).
 * - Spotify Connections starts in a healthy connected state; manual sync
 *   appends 1–3 fresh listens to the demo overlay and updates timestamps;
 *   interval edits, credentials, disconnect, and simulated local reconnect all
 *   persist in the compact demo overlay.
 */
import type {
  NowPlaying,
  SpotifyIntervals,
  SpotifyStatus,
} from "../../frontend/src/generated";
import { CATALOG } from "./catalog.ts";
import { saveOverlay, type DemoOverlay, type DemoStorageAdapter } from "./overlay.ts";

export interface DemoSpotifyState {
  configured: boolean;
  connected: boolean;
  sync_seconds: number;
  now_playing_seconds: number;
  last_attempt_ms: number | null;
  last_sync_ms: number | null;
  last_added: number | null;
  verified_at_ms: number | null;
  sync_count: number;
  /** Number of simulated listens appended via "Verify & sync now". */
  appended_listens: number;
  connect_attempt: string | null;
  connect_started_ms: number | null;
}

const ROTATION_TRACKS = CATALOG.artists.flatMap((artist) => {
  const firstAlbum = CATALOG.albumsByArtist.get(artist.id)?.[0];
  if (!firstAlbum) return [];
  const firstTrack = CATALOG.tracksByAlbum.get(firstAlbum.id)?.[0];
  if (!firstTrack) return [];
  return [
    {
      track_id: firstTrack.id,
      title: firstTrack.name,
      album: firstAlbum.name,
      album_id: firstAlbum.id,
      artists: [{ id: artist.id, name: artist.name }],
      duration_ms: firstTrack.durationMs,
    },
  ];
});

export function freshSpotifyState(anchorMs: number): DemoSpotifyState {
  return {
    configured: true,
    connected: true,
    sync_seconds: 900,
    now_playing_seconds: 30,
    last_attempt_ms: anchorMs - 12 * 60_000,
    last_sync_ms: anchorMs - 12 * 60_000,
    last_added: 2,
    verified_at_ms: anchorMs - 12 * 60_000,
    sync_count: 1,
    appended_listens: 0,
    connect_attempt: null,
    connect_started_ms: null,
  };
}

function ensureSpotifyState(overlay: DemoOverlay): DemoSpotifyState {
  if (!overlay.spotify) {
    overlay.spotify = freshSpotifyState(overlay.anchorMs);
  }
  return overlay.spotify;
}

export function demoSpotifyStatusFor(
  overlay: DemoOverlay,
  reviewCount: number,
): SpotifyStatus {
  const state = ensureSpotifyState(overlay);
  return {
    configured: state.configured,
    connected: state.connected,
    credentials_from_env: false,
    redirect_uri: "https://scrobblrs.benassimatteo.dev/demo/#/settings/connections",
    sync_seconds: state.sync_seconds,
    now_playing_seconds: state.now_playing_seconds,
    connection: state.connected
      ? "connected"
      : state.configured
        ? "disconnected"
        : "unconfigured",
    collection: state.connected ? "idle" : "paused",
    last_attempt_ms: state.last_attempt_ms,
    last_sync_ms: state.last_sync_ms,
    last_added: state.last_added,
    verified_at_ms: state.verified_at_ms,
    last_error: null,
    now_playing_error: null,
    now_playing_timing: state.connected
      ? {
          source_timestamp_ms: state.last_sync_ms,
          requested_at_ms: state.last_attempt_ms ?? overlay.anchorMs,
          source_requested_at_ms: state.last_attempt_ms ?? overlay.anchorMs,
          response_received_at_ms: state.last_attempt_ms ?? overlay.anchorMs,
        }
      : null,
    coverage_warning: null,
    retry_at_ms: null,
    rate_limit_reason: null,
    review_count: reviewCount,
  };
}

/**
 * Deterministic client-side Now Playing rotation driven by `nowMs - anchorMs`.
 * Returns `null` when Spotify is disconnected so disconnecting pauses playback.
 */
export function demoNowPlayingFor(
  overlay: DemoOverlay,
  nowMs = Date.now(),
): NowPlaying | null {
  const state = ensureSpotifyState(overlay);
  if (!state.connected || ROTATION_TRACKS.length === 0) return null;

  const totalCycleMs = ROTATION_TRACKS.reduce(
    (sum, t) => sum + t.duration_ms,
    0,
  );
  const elapsed = Math.max(0, Math.floor(nowMs - overlay.anchorMs)) % totalCycleMs;

  let cursor = elapsed;
  let active = ROTATION_TRACKS.at(0);
  if (!active) return null;
  for (const track of ROTATION_TRACKS) {
    if (cursor < track.duration_ms) {
      active = track;
      break;
    }
    cursor -= track.duration_ms;
  }

  return {
    track_id: active.track_id,
    title: active.title,
    artists: active.artists,
    album: active.album,
    cover_url: `/api/v1/artwork/albums/${encodeURIComponent(active.album_id)}`,
    spotify_url: "",
    duration_ms: active.duration_ms,
    progress_ms: cursor,
    observed_at_ms: nowMs,
    source_timestamp_ms: nowMs,
    requested_at_ms: nowMs,
    source_requested_at_ms: nowMs,
    response_received_at_ms: nowMs,
    served_at_ms: nowMs,
  };
}

export function saveDemoSpotifyIntervals(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  intervals: SpotifyIntervals,
): SpotifyIntervals {
  const state = ensureSpotifyState(overlay);
  const sync_seconds = Math.max(60, Math.min(86_400, Math.round(intervals.sync_seconds)));
  const now_playing_seconds = Math.max(
    10,
    Math.min(3600, Math.round(intervals.now_playing_seconds)),
  );
  state.sync_seconds = sync_seconds;
  state.now_playing_seconds = now_playing_seconds;
  saveOverlay(overlay, storage);
  return { sync_seconds, now_playing_seconds };
}

export function saveDemoSpotifyCredentials(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
): void {
  const state = ensureSpotifyState(overlay);
  state.configured = true;
  saveOverlay(overlay, storage);
}

export function startDemoSpotifyConnect(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  nowMs = Date.now(),
): { url: string; attempt: string } {
  const state = ensureSpotifyState(overlay);
  const attempt = `demo-oauth-${state.sync_count + 1}-${Math.floor(nowMs / 1000)}`;
  state.connect_attempt = attempt;
  state.connect_started_ms = nowMs;
  state.configured = true;
  saveOverlay(overlay, storage);
  return { url: "", attempt };
}

export function demoSpotifyConnectStatus(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  nowMs = Date.now(),
): { outcome: "pending" | "processing" | "connected" | "error"; message: string | null } {
  const state = ensureSpotifyState(overlay);
  if (!state.connect_attempt) {
    return {
      outcome: state.connected ? "connected" : "pending",
      message: null,
    };
  }
  state.connected = true;
  state.verified_at_ms = nowMs;
  state.connect_attempt = null;
  state.connect_started_ms = null;
  saveOverlay(overlay, storage);
  return {
    outcome: "connected",
    message: "Connected to the simulated Spotify demo account.",
  };
}

export function cancelDemoSpotifyConnect(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
): void {
  const state = ensureSpotifyState(overlay);
  state.connect_attempt = null;
  state.connect_started_ms = null;
  saveOverlay(overlay, storage);
}

export function disconnectDemoSpotify(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
): void {
  const state = ensureSpotifyState(overlay);
  state.connected = false;
  state.connect_attempt = null;
  state.connect_started_ms = null;
  saveOverlay(overlay, storage);
}

export function runDemoSpotifySync(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  nowMs = Date.now(),
): {
  originals: number;
  variants: number;
  added: number;
  reconciled: number;
  duplicates: number;
  skipped: number;
  invalid: number;
  ambiguous: number;
  errors: string[];
} {
  const state = ensureSpotifyState(overlay);
  if (!state.connected) {
    throw new Error("Connect Spotify before running a sync.");
  }
  const added = 1 + (state.sync_count % 3); // 1–3 fresh listens per manual sync
  state.sync_count += 1;
  state.appended_listens += added;
  state.last_attempt_ms = nowMs;
  state.last_sync_ms = nowMs;
  state.verified_at_ms = nowMs;
  state.last_added = added;
  saveOverlay(overlay, storage);
  return {
    originals: added,
    variants: 0,
    added,
    reconciled: 0,
    duplicates: 0,
    skipped: 0,
    invalid: 0,
    ambiguous: 0,
    errors: [],
  };
}
