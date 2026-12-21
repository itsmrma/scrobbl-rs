// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Demo API implementation (ticket #336).
 *
 * The demo Vite build aliases `frontend/src/api.ts` to this module, so the
 * real frontend boots against an in-memory demo session instead of the
 * self-hosted HTTP backend. Every export mirrors the exact exported contract
 * of the production API boundary — `demo/src/api-contract.ts` enforces that
 * at compile time — and every DTO is a Rust-owned browser type from
 * `frontend/src/generated.ts` (ADR-0009).
 *
 * The stub answers every endpoint with an authenticated demo session and
 * valid empty/minimal DTOs, so `/demo/` boots directly into the Overview
 * shell with zero network requests (no 404s, no third-party calls). The
 * deterministic synthetic archive (ticket #337), the SVG artwork templates
 * (ticket #338), and the sandboxed demo flows (tickets #339–#349) replace
 * these placeholders progressively; until then every mutation simply echoes
 * a valid empty result.
 */
import type {
  ImageCredit,
  Listen,
  Preferences,
  SpotifyStatus,
  Totals,
} from "../../frontend/src/generated";

// ---------------------------------------------------------------------------
// Types owned by the production API boundary, mirrored here so the demo
// module exports the exact same surface. The parity gate in
// ./api-contract.ts rejects any drift between the two definitions.
// ---------------------------------------------------------------------------

export interface BootStatus {
  ready?: boolean;
  stage?: string;
  detail?: string;
  error?: string | null;
}

export type ApplicationInfo = {
  boot_id: string;
  version: string;
  revision: string;
  started_at_ms: number;
  schema: number | null;
  archive_bytes: number;
  artwork_bytes: number;
  listens_bytes: number;
  backups_bytes: number;
  total_storage_bytes: number;
  listens: number;
  tracks: number;
  artists: number;
  albums: number;
  images: number;
  first_listen_ms: number | null;
  license: string;
  repository: string;
};

export type Session = {
  authenticated: boolean;
  setup_required: boolean;
  csrf: string | null;
  username_required?: boolean;
  username_setup_required?: boolean;
  username?: string;
};

export type AccountProfile = {
  username: string | null;
  name: string;
  email?: string;
  avatar_url: string | null;
  avatar_source?: "custom" | "gravatar" | "none";
};

export type ConnectOutcome = {
  outcome: "pending" | "processing" | "connected" | "error";
  message: string | null;
};

/** Spotify export details, when every export variant of the listen agrees. */
export type PlaybackContext = {
  device: string | null;
  offline: boolean | null;
  skipped: boolean | null;
  reason_start: string | null;
  reason_end: string | null;
};

export type ReviewRecord = Listen & {
  revision: number;
  playback?: PlaybackContext;
};

export type ReviewPage = {
  total: number;
  page: number;
  decisions_total: number;
  groups: { id: string; items: ReviewRecord[] }[];
  recent: { id: string; at_ms: number; count: number; removed: number }[];
};

export type ListenBrainzOriginalsPage = {
  total: number;
  files: { file_id: string; name: string }[];
  rows: {
    member: string;
    row_number: number;
    outcome: string;
    reason: string | null;
    raw: unknown;
  }[];
};

export type ArtworkCandidate = {
  id: string;
  title: string;
  subtitle: string;
  provider: string;
  provider_label: string;
  preview_url: string;
  image_url: string;
  source_url: string;
  credit: ImageCredit;
};

export type ArtworkCandidatesResponse = {
  target_kind: string;
  target_id: string;
  target_name: string;
  default_query: string;
  query: string;
  current_image_url?: string | null;
  current_provider?: string | null;
  candidates: ArtworkCandidate[];
  warnings: string[];
};

// ---------------------------------------------------------------------------
// Demo session, profile, and preferences
// ---------------------------------------------------------------------------

const DEMO_TIMEZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();

function demoSession(): Session {
  return {
    authenticated: true,
    setup_required: false,
    csrf: null,
  };
}

function demoAccount(name: string, email?: string): AccountProfile {
  return {
    username: "sora",
    name,
    email,
    avatar_url: null,
    avatar_source: "none",
  };
}

const INITIAL_ACCOUNT = demoAccount("Sora Sato", "sora@demo.invalid");

function demoPreferences(): Preferences {
  return {
    name: "scrobbl.rs",
    initial_period: "all",
    selected_period: "all",
    selected_from: null,
    selected_to: null,
    hour_format: "24",
    timezone: DEMO_TIMEZONE,
    week_start: 0,
    version: 1,
  };
}

function demoSpotifyStatus(): SpotifyStatus {
  return {
    configured: false,
    connected: false,
    credentials_from_env: false,
    redirect_uri: "",
    sync_seconds: 900,
    now_playing_seconds: 30,
    connection: "",
    collection: "",
    last_attempt_ms: null,
    last_sync_ms: null,
    last_added: null,
    verified_at_ms: null,
    last_error: null,
    now_playing_error: null,
    now_playing_timing: null,
    coverage_warning: null,
    retry_at_ms: null,
    rate_limit_reason: null,
    review_count: 0,
  };
}

function demoUpdateStatus() {
  return {
    current_version: "demo",
    latest_version: null,
    update_available: false,
    release_url: null,
    checked_at_ms: null,
    error: null,
  };
}

function emptyTotals(): Totals {
  return {
    records: 0,
    listens: 0,
    tracks: 0,
    actual_ms: 0,
    estimated_ms: 0,
    unknown_durations: 0,
  };
}

// ---------------------------------------------------------------------------
// Artwork seam: locally resolved placeholders, never HTTP (ticket #335/#336).
// The full copyright-safe SVG template set lands with ticket #338; this
// minimal brand-motif placeholder keeps every Cover free of 404s meanwhile.
// ---------------------------------------------------------------------------

const PLACEHOLDER_ARTWORK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">' +
  '<rect width="512" height="512" fill="#1c1f27"/>' +
  '<circle cx="256" cy="256" r="120" fill="none" stroke="#c9ee8b" stroke-width="20"/>' +
  '<circle cx="256" cy="256" r="36" fill="#c9ee8b"/>' +
  "</svg>";

function placeholderArtworkDataUrl(): string {
  return `data:image/svg+xml,${encodeURIComponent(PLACEHOLDER_ARTWORK_SVG)}`;
}

export function resolveArtworkSource(path: string): string | null {
  return path.startsWith("/api/v1/artwork/")
    ? placeholderArtworkDataUrl()
    : null;
}

export function artworkPreviewUrl(url: string): string {
  void url; // The demo has no server-rendered previews; show the placeholder.
  return placeholderArtworkDataUrl();
}

export async function downloadArtwork(path: string): Promise<Blob> {
  void path;
  return new Blob([PLACEHOLDER_ARTWORK_SVG], { type: "image/svg+xml" });
}

export class ArtworkRetry extends Error {
  constructor(public readonly delayMs: number) {
    super("Artwork temporarily unavailable");
  }
}

/**
 * Server-only download URLs never exist in the demo: hand the browser a
 * small locally generated file so download anchors never navigate to
 * /api/... URLs. Real local generators land with tickets #345/#346.
 */
export function downloadServerFile(href: string): boolean {
  const blob = new Blob([`scrobbl.rs demo placeholder for ${href}\n`], {
    type: "text/plain",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "scrobbl-rs-demo-file.txt";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return true;
}

/** The demo bundles its third-party notices next to the demo entry. */
export function licensesUrl(): string {
  return `${import.meta.env.BASE_URL}third-party-notices.txt`;
}

/**
 * The demo issues no HTTP requests, so there is no CSRF token to keep. The
 * cache-clear event still mirrors the production boundary behavior.
 */
export function setCsrf(value: string | null) {
  if (value === null) window.dispatchEvent(new Event("read-cache-cleared"));
}

// ---------------------------------------------------------------------------
// The API boundary. The object literal is contextually typed against the
// production contract, so TypeScript rejects any missing method or
// incompatible signature before the demo build ever runs.
// ---------------------------------------------------------------------------

export const api: (typeof import("../../frontend/src/api"))["api"] = {
  account: () => Promise.resolve(INITIAL_ACCOUNT),
  saveAccount: (name, email) => Promise.resolve(demoAccount(name, email)),
  uploadAvatar: () => Promise.resolve(INITIAL_ACCOUNT),
  removeAvatar: () => Promise.resolve(INITIAL_ACCOUNT),
  changePassword: () => Promise.resolve(undefined),
  application: () =>
    Promise.resolve({
      boot_id: "demo",
      version: "demo",
      revision: "demo",
      started_at_ms: Date.now(),
      schema: null,
      archive_bytes: 0,
      artwork_bytes: 0,
      listens_bytes: 0,
      backups_bytes: 0,
      total_storage_bytes: 0,
      listens: 0,
      tracks: 0,
      artists: 0,
      albums: 0,
      images: 0,
      first_listen_ms: null,
      license: "GPL-3.0-or-later",
      repository: "https://github.com/itsmrma/scrobbl-rs",
    }),
  onThisDay: () =>
    Promise.resolve({
      month_day: new Date().toISOString().slice(5, 10),
      today: new Date().toISOString().slice(0, 10),
      timezone: DEMO_TIMEZONE,
      years: [],
    }),
  topRated: () => Promise.resolve({ artists: [], albums: [], tracks: [] }),
  updateStatus: () => Promise.resolve(demoUpdateStatus()),
  checkUpdate: () => Promise.resolve(demoUpdateStatus()),
  controlApplication: () => Promise.resolve(undefined),
  listeningPatterns: () =>
    Promise.resolve({ total: 0, series: {}, coverage: {} }),
  reviewTrash: () => Promise.resolve({ total: 0, items: [] }),
  automaticReview: () =>
    Promise.resolve({
      token: "",
      groups: 0,
      records: 0,
      trash: 0,
      separate: 0,
      lonely: 0,
      remaining: 0,
    }),
  executeAutomaticReview: () => Promise.resolve({ removed: 0 }),
  review: () =>
    Promise.resolve({
      total: 0,
      page: 0,
      decisions_total: 0,
      groups: [],
      recent: [],
    }),
  decideReview: () => Promise.resolve({ decision_id: "", removed: 0 }),
  undoReview: () => Promise.resolve(undefined),
  nameGroup: () =>
    Promise.resolve({ members: [], total: 0, page: 0, can_rejoin: false }),
  changeNameGroup: () => Promise.resolve({ group_id: "" }),
  listenBrainzLimits: () =>
    Promise.resolve({
      upload_bytes: 0,
      expanded_bytes: 0,
      members: 0,
      row_bytes: 0,
    }),
  listenBrainzOriginals: () =>
    Promise.resolve({ total: 0, files: [], rows: [] }),
  importListenBrainz: () => Promise.resolve({ jobs: [] }),
  fetchListenBrainz: () => Promise.resolve({ jobs: [] }),
  libraryDetails: () =>
    Promise.resolve({
      name: "",
      original_name: "",
      rating: null,
      custom_image: false,
      spotify_url: null,
      image_credit: null,
    }),
  editMusic: () => Promise.resolve(undefined),
  uploadArtwork: () => Promise.resolve(undefined),
  artworkCandidates: (kind, id, q) =>
    Promise.resolve({
      target_kind: kind,
      target_id: id,
      target_name: "",
      default_query: "",
      query: q?.trim() ?? "",
      current_image_url: null,
      current_provider: null,
      candidates: [],
      warnings: [],
    }),
  artworkSettings: () =>
    Promise.resolve({
      providers: [
        { provider: "deezer", enabled: true },
        { provider: "itunes", enabled: true },
        { provider: "cover_art_archive", enabled: true },
        { provider: "wikimedia", enabled: true },
      ],
      version: 1,
    }),
  artworkCredit: () => Promise.resolve(null),
  saveArtworkSettings: (settings) => Promise.resolve(settings),
  backfillArtwork: () =>
    Promise.resolve({
      ok: true,
      queued: 0,
      queued_albums: 0,
      queued_artists: 0,
    }),
  unavailableArtwork: () =>
    Promise.resolve({
      total: 0,
      page: 0,
      page_size: 50,
      counts: { artists: 0, albums: 0 },
      items: [],
    }),
  artworkUrl: () => Promise.resolve(undefined),
  session: () => Promise.resolve(demoSession()),
  login: () => Promise.resolve({ csrf: "" }),
  setUsername: () => Promise.resolve(undefined),
  // The demo stays signed in: every fresh session is authenticated, so
  // Sign out simply returns to the shell (the polite toast lands with #348).
  logout: () => Promise.resolve(undefined),
  preferences: () => Promise.resolve(demoPreferences()),
  savePreferences: (form) =>
    Promise.resolve({ preferences: form.preferences, job_id: null }),
  saveSelectedPeriod: (period, from, to) =>
    Promise.resolve({
      ...demoPreferences(),
      selected_period: period,
      selected_from: from || null,
      selected_to: to || null,
    }),
  dashboardLayout: () =>
    Promise.resolve({
      version: 1,
      widgets: [
        { id: "totals", type: "totals", colSpan: 6 },
        { id: "top_artists", type: "top_artists", colSpan: 2 },
        { id: "top_albums", type: "top_albums", colSpan: 2 },
        { id: "top_tracks", type: "top_tracks", colSpan: 2 },
        { id: "activity_chart", type: "activity_chart", colSpan: 6 },
        { id: "listening_patterns", type: "listening_patterns", colSpan: 3 },
        { id: "recent_listens", type: "recent_listens", colSpan: 3 },
      ],
    }),
  saveDashboardLayout: (layout) => Promise.resolve(layout),
  dashboard: () =>
    Promise.resolve({
      totals: emptyTotals(),
      rankings: { artists: [], albums: [], tracks: [] },
      recent: [],
      timezone: DEMO_TIMEZONE,
    }),
  history: () =>
    Promise.resolve({
      items: [],
      total: 0,
      page: 0,
      page_size: 50,
      timezone: DEMO_TIMEZONE,
    }),
  choices: () => Promise.resolve([]),
  search: () => Promise.resolve([]),
  rankings: () =>
    Promise.resolve({ items: [], total: 0, page: 0, page_size: 50 }),
  music: (kind, id) =>
    Promise.resolve({
      id,
      name: "",
      kind:
        kind === "artists" ? "Artist" : kind === "albums" ? "Album" : "Track",
      cover_url: null,
      album_id: null,
      album: null,
      artists: [],
      totals: emptyTotals(),
      rank: null,
    }),
  chart: () =>
    Promise.resolve({
      grain: "day",
      buckets: [],
      mixed_week_starts: false,
      partial: false,
    }),
  discoveryRatio: () =>
    Promise.resolve({
      discoveries: 0,
      repeats: 0,
      total: 0,
      discovery_percent: 0,
    }),
  calendar: () =>
    Promise.resolve({
      days: [],
      min_date: null,
      max_date: null,
      total_listens: 0,
      years: [],
    }),
  milestones: () =>
    Promise.resolve({
      total_listens: 0,
      first_listen: null,
      last_listen: null,
      thresholds: [],
      longest_streak: { days: 0, start_date: null, end_date: null },
      current_streak: { days: 0, start_date: null, end_date: null },
    }),
  periodComparison: () =>
    Promise.resolve({
      comparable: false,
      reason: null,
      current_from: null,
      current_to: null,
      previous_from: null,
      previous_to: null,
      current: null,
      previous: null,
      deltas: null,
    }),
  // The demo archive is already open: no boot status to wait for.
  bootStatus: () => Promise.resolve(null),
  spotify: () => Promise.resolve(demoSpotifyStatus()),
  saveSpotifyIntervals: (intervals) => Promise.resolve(intervals),
  nowPlaying: () => Promise.resolve(null),
  credentials: () => Promise.resolve(undefined),
  connect: () => Promise.resolve({ url: "", attempt: "" }),
  connectStatus: () => Promise.resolve({ outcome: "pending", message: null }),
  cancelConnect: () => Promise.resolve(undefined),
  sync: () =>
    Promise.resolve({
      originals: 0,
      variants: 0,
      added: 0,
      reconciled: 0,
      duplicates: 0,
      skipped: 0,
      invalid: 0,
      ambiguous: 0,
      errors: [],
    }),
  retrySpotifyNow: () => Promise.resolve({ status: "ok", message: "" }),
  disconnect: () => Promise.resolve(undefined),
  importLimits: () =>
    Promise.resolve({
      upload_bytes: 0,
      expanded_bytes: 0,
      member_bytes: 0,
      row_bytes: 0,
      files: 0,
    }),
  imports: () => Promise.resolve([]),
  deleteImportFile: () => Promise.resolve({ removed: 0 }),
  deleteAllImports: () => Promise.resolve({ removed: 0 }),
  resetArchive: () => Promise.resolve({ ok: true }),
  importSpotify: () => Promise.resolve({ job_id: "" }),
  activities: () => Promise.resolve([]),
  activity: (id) =>
    Promise.resolve({
      source_parameters: {},
      issues: [],
      activity: {
        id,
        created_at_ms: 0,
        kind: "",
        state: "completed",
        filename: null,
        attempt: 1,
        processed: 0,
        added: 0,
        reconciled: 0,
        duplicates: 0,
        invalid: 0,
        skipped: 0,
        ambiguous: 0,
        retry_at_ms: null,
        error_code: null,
        expected_rows: null,
        phase: "",
        outcome: null,
        inventory_complete: true,
        originals: 0,
        variants: 0,
        below_threshold: 0,
        target_timezone: null,
        target_week_start: null,
        acknowledged_at_ms: null,
      },
      members: [],
    }),
  activityAction: () => Promise.resolve(undefined),
  acknowledgeActivity: () => Promise.resolve({ ok: true }),
  acknowledgeAllActivities: () =>
    Promise.resolve({ ok: true, acknowledged: 0 }),
  recovery: () =>
    Promise.resolve({
      assets: [],
      paused: false,
      restart_required: false,
      active_jobs: [],
    }),
  createBackup: () => Promise.resolve(undefined),
  exportArchive: () => Promise.resolve(undefined),
  backupAction: () => Promise.resolve(undefined),
  uploadBackup: () => Promise.resolve(undefined),
  restoreBackup: () => Promise.resolve(undefined),
  resumeRecovery: () => Promise.resolve(undefined),
  mcpSettings: () =>
    Promise.resolve({
      enabled: false,
      privacy_accepted: false,
      privacy_accepted_at_ms: null,
      privacy_version: "2026-12",
      endpoint_url: "",
      active_tokens: 0,
      tool_count: 0,
      read_tool_count: 0,
      write_tool_count: 0,
      resource_count: 0,
      prompt_count: 0,
    }),
  saveMcpSettings: (form) =>
    Promise.resolve({
      enabled: form.enabled,
      privacy_accepted: form.accept_privacy,
      privacy_accepted_at_ms: form.accept_privacy ? Date.now() : null,
      privacy_version: "2026-12",
      endpoint_url: "",
      active_tokens: 0,
      tool_count: 0,
      read_tool_count: 0,
      write_tool_count: 0,
      resource_count: 0,
      prompt_count: 0,
    }),
  mcpTokens: () => Promise.resolve({ tokens: [] }),
  createMcpToken: (form) =>
    Promise.resolve({
      token: "",
      summary: {
        id: "",
        name: form.name,
        prefix: "",
        scope: form.scope,
        created_at_ms: Date.now(),
        last_used_at_ms: null,
        expires_at_ms: null,
        expired: false,
      },
    }),
  revokeMcpToken: () => Promise.resolve({ revoked: true }),
};
