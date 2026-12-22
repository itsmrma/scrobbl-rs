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
 * copyright-safe SVG artwork seam (ticket #338) is live: covers, image
 * picker candidates, custom uploads, credits, and the unavailable-artwork
 * view all resolve locally. The deterministic synthetic archive (ticket
 * #337) and the sandboxed demo flows (tickets #339–#349) replace the
 * remaining placeholders progressively; until then every mutation simply
 * echoes a valid empty result.
 */
import type {
  ImageCredit,
  Listen,
  Preferences,
  SpotifyStatus,
} from "../../frontend/src/generated";
import {
  decideReviewFlow,
  executeAutomaticReviewFlow,
  previewAutomaticReview,
  reviewCount,
  reviewPage,
  reviewTrashPage,
  undoReviewFlow,
} from "./duplicates.ts";
import {
  acknowledgeAllDemoActivities,
  acknowledgeDemoActivity,
  cancelDemoActivity,
  deleteAllDemoImports,
  deleteDemoImportFile,
  demoActivitiesList,
  demoActivityDetail,
  demoImportLimits,
  demoImportsList,
  demoListenBrainzOriginals,
  queueSimulatedArtworkBackfill,
  queueSimulatedCalendarJob,
  queueSimulatedImport,
} from "./imports-activities.ts";
import {
  createDemoBackup,
  createDemoExport,
  demoBackupAction,
  demoRecoveryOverview,
  uploadDemoBackup,
} from "./recovery.ts";
import {
  cancelDemoSpotifyConnect,
  demoNowPlayingFor,
  demoSpotifyConnectStatus,
  demoSpotifyStatusFor,
  disconnectDemoSpotify,
  runDemoSpotifySync,
  saveDemoSpotifyCredentials,
  saveDemoSpotifyIntervals,
  startDemoSpotifyConnect,
} from "./live-spotify.ts";
import {
  ARTWORK_TEMPLATES,
  defaultTemplateIndex,
  encodeUploadedImage,
  entityArtworkDataUrl,
  entityArtworkSvg,
  placeholderDataUrl,
  placeholderSvg,
  proceduralCredit,
  validateUploadFile,
} from "./artwork.ts";
import {
  clearEntityArtwork,
  getArtworkSettings,
  getCustomUpload,
  getTemplateSelection,
  hasEntityArtwork,
  saveArtworkSettings,
  setCustomUpload,
  setTemplateSelection,
} from "./artwork-store.ts";
import { CATALOG } from "./catalog.ts";
import { generateArchive, type DemoArchive } from "./archive.ts";
import {
  changeNameGroup as changeNameGroupFlow,
  consultationScope,
  detailsFor,
  editEntity,
  entityCalendarFor,
  entityMilestonesFor,
  musicFor,
  nameGroupPage,
} from "./curation.ts";
import {
  analyticsCall,
  calendarFor,
  chartFor,
  dashboardFor,
  discoveryRatioFor,
  milestonesFor,
  onThisDayFor,
  periodComparisonFor,
  patternsFor,
  topRatedFor,
} from "./analytics.ts";
import {
  parseLayoutTemplate,
  readDashboardLayout,
  saveDashboardLayout as saveDashboardLayoutToOverlay,
} from "./layout-store.ts";
import { choicesFor, historyFor, searchFor } from "./search-history.ts";
import { createMcpDemoServer, type McpDemoServer } from "./mcp.ts";
import { rankingPage } from "./rankings.ts";
import {
  clearOverlay,
  loadOverlay,
  saveOverlay,
  type DemoOverlay,
  type DemoStorageAdapter,
} from "./overlay.ts";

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
  const session = demoEngine();
  return demoSpotifyStatusFor(session.overlay, reviewCount(session.overlay));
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

// ---------------------------------------------------------------------------
// Demo session engine (ticket #337). The deterministic base archive is built
// lazily from the compact overlay (seed + anchor timestamp + user mutations)
// and never serialized back: only the overlay itself is persisted. Storage
// unavailability degrades the whole session to in-memory state without
// throwing. Downstream demo tickets (#339-#349) build consultation endpoints
// on top of `demoEngine()`; this ticket wires the boot-critical hooks only
// (session, account, preferences, application info, archive reset).
// ---------------------------------------------------------------------------

interface DemoEngineSession {
  overlay: DemoOverlay;
  /** null when localStorage is unavailable (in-memory demo session). */
  storage: DemoStorageAdapter | null;
  archive: DemoArchive;
  startedAtMs: number;
  /** Serialized archive size, computed once on first application() call. */
  archiveBytes: number | null;
}

let engineSession: DemoEngineSession | null = null;

function demoEngine(): DemoEngineSession {
  if (engineSession) return engineSession;
  const { overlay, persisted, storage } = loadOverlay();
  // Pin the fresh seed + anchor so relative windows stay stable per visitor
  // until Reset demo; persistence failures simply keep it in-memory.
  if (!persisted && storage) saveOverlay(overlay, storage);
  engineSession = {
    overlay,
    storage,
    archive: generateArchive({
      seed: overlay.seed,
      anchorMs: overlay.anchorMs,
      timezone: overlay.timezone,
      weekStart: overlay.weekStart,
    }),
    startedAtMs: Date.now(),
    archiveBytes: null,
  };
  return engineSession;
}

function demoPreferencesFor(session: DemoEngineSession): Preferences {
  const merged = demoPreferences();
  const saved = session.overlay.preferences;
  if (!saved) return merged;
  if (saved.name !== undefined) merged.name = saved.name;
  if (saved.initial_period !== undefined) {
    merged.initial_period = saved.initial_period;
  }
  if (saved.selected_period !== undefined) {
    merged.selected_period = saved.selected_period;
  }
  if (saved.selected_from !== undefined) {
    merged.selected_from = saved.selected_from;
  }
  if (saved.selected_to !== undefined) merged.selected_to = saved.selected_to;
  if (saved.hour_format !== undefined) merged.hour_format = saved.hour_format;
  if (saved.timezone !== undefined) merged.timezone = saved.timezone;
  if (saved.week_start !== undefined) merged.week_start = saved.week_start;
  return merged;
}

// ---------------------------------------------------------------------------
// Artwork seam: locally resolved, copyright-safe placeholders (tickets
// #335/#336/#338). The demo never issues HTTP requests for artwork: every
// /api/v1/artwork/{kind}/{id} path resolves synchronously to a data URL
// backed by the minimal SVG template set (./artwork.ts) and the compact
// overlay store (./artwork-store.ts). Cover, the artwork lightbox, download
// anchors, and image credit lookups all work offline with zero 404s.
// ---------------------------------------------------------------------------

const ARTWORK_PATH = /^\/api\/v1\/artwork\/(artists|albums|tracks)\/([^/?#]+)$/;

const DEMO_PROVIDER_ID = "scrobbl_demo";
const DEMO_PROVIDER_LABEL = "scrobbl.rs demo";

/**
 * Two pre-seeded unavailable artwork entries for the Unavailable artwork
 * view (spec #334). Fictional entities keep the demo copyright-safe; the
 * synthetic archive (ticket #337) may re-key them onto its catalog. An
 * entry leaves the list once curation gives it artwork (and returns when
 * that artwork is cleared).
 */
const UNAVAILABLE_ARTWORK_SEED = [
  {
    kind: "artists",
    id: "hollow-signal",
    name: "Hollow Signal",
    subtitle: "2 albums · 9 tracks",
    last_checked_at_ms: Date.UTC(2026, 11, 1),
  },
  {
    kind: "albums",
    id: "paper-lanterns",
    name: "Paper Lanterns",
    subtitle: "Hollow Signal",
    last_checked_at_ms: Date.UTC(2026, 11, 3),
  },
];

/** Splits an artwork path into its kind and decoded id, or null. */
function parseArtworkPath(path: string): { kind: string; id: string } | null {
  const clean = path.split("?")[0];
  const match = ARTWORK_PATH.exec(clean);
  if (!match) return null;
  let id = match[2];
  try {
    id = decodeURIComponent(match[2]);
  } catch {
    // Keep the raw segment when percent-decoding fails.
  }
  return { kind: match[1], id };
}

/** The ?template= selection of a picker candidate URL, when valid. */
function templateParam(url: string): number | null {
  const queryIndex = url.indexOf("?");
  if (queryIndex < 0) return null;
  const raw = new URLSearchParams(url.slice(queryIndex + 1)).get("template");
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return value < ARTWORK_TEMPLATES.length ? value : null;
}

/** The entity's selected template, or its deterministic default. */
function selectedTemplate(kind: string, id: string): number {
  const stored = getTemplateSelection(kind, id);
  if (
    stored !== null &&
    Number.isInteger(stored) &&
    stored >= 0 &&
    stored < ARTWORK_TEMPLATES.length
  )
    return stored;
  return defaultTemplateIndex(kind, id);
}

/** The synchronous cover source: custom upload, else the chosen template. */
function resolveEntityArtwork(kind: string, id: string): string {
  const custom = getCustomUpload(kind, id);
  if (custom) return custom;
  return entityArtworkDataUrl(kind, id, selectedTemplate(kind, id));
}

/** The picker-facing URL that selects one template candidate. */
function templateCandidateUrl(
  kind: string,
  id: string,
  template: number,
): string {
  return `/api/v1/artwork/${kind}/${encodeURIComponent(id)}?template=${template}`;
}

/** The entity's current artwork URL, as the image picker understands it. */
function currentImageUrl(kind: string, id: string): string {
  const custom = getCustomUpload(kind, id);
  if (custom) return custom;
  return templateCandidateUrl(kind, id, selectedTemplate(kind, id));
}

/** The credit of the currently displayed artwork, when it has provenance. */
function currentCredit(kind: string, id: string): ImageCredit | null {
  if (getCustomUpload(kind, id)) return null;
  return proceduralCredit(kind, id, selectedTemplate(kind, id));
}

/** Decodes a stored data URL back into a Blob for download anchors. */
function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const mime = match[1] || "application/octet-stream";
  try {
    if (match[2]) {
      const binary = atob(match[3]);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1)
        bytes[index] = binary.charCodeAt(index);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(match[3])], { type: mime });
  } catch {
    return null;
  }
}

export function resolveArtworkSource(path: string): string | null {
  const target = parseArtworkPath(path);
  return target ? resolveEntityArtwork(target.kind, target.id) : null;
}

export function artworkPreviewUrl(url: string): string {
  const target = parseArtworkPath(url);
  if (target) {
    const template = templateParam(url);
    if (template !== null)
      return entityArtworkDataUrl(target.kind, target.id, template);
    return resolveEntityArtwork(target.kind, target.id);
  }
  // External URLs are never fetched in the demo: show a local placeholder.
  return placeholderDataUrl();
}

export async function downloadArtwork(path: string): Promise<Blob> {
  const target = parseArtworkPath(path);
  if (target) {
    const custom = getCustomUpload(target.kind, target.id);
    if (custom) {
      const blob = dataUrlToBlob(custom);
      if (blob) return blob;
    }
    const template =
      templateParam(path) ?? selectedTemplate(target.kind, target.id);
    return new Blob([entityArtworkSvg(target.kind, target.id, template)], {
      type: "image/svg+xml",
    });
  }
  return new Blob([placeholderSvg()], { type: "image/svg+xml" });
}

// The field is declared explicitly instead of as a constructor parameter
// property: Node's strip-only type stripping (used by demo/tests) rejects
// parameter properties, and this form keeps the production contract intact.
export class ArtworkRetry extends Error {
  readonly delayMs: number;
  constructor(delayMs: number) {
    super("Artwork temporarily unavailable");
    this.delayMs = delayMs;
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
// Sandboxed MCP server simulation (ticket #347): the privacy-gated settings
// and scoped token flow run entirely client-side on the shared demo overlay
// (./mcp.ts), mirroring the real server's contract errors.
// ---------------------------------------------------------------------------

function mcpServer(): McpDemoServer {
  const session = demoEngine();
  return createMcpDemoServer({
    overlay: session.overlay,
    storage: session.storage,
  });
}

/**
 * MCP contract errors (privacy gate, validation) reject exactly like the
 * HTTP boundary would: the real client throws `Error(data.error)`.
 */
function mcpResult<T>(run: () => T): Promise<T> {
  try {
    return Promise.resolve(run());
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}

// ---------------------------------------------------------------------------
// The API boundary. The object literal is contextually typed against the
// production contract, so TypeScript rejects any missing method or
// incompatible signature before the demo build ever runs.
// ---------------------------------------------------------------------------

export const api: (typeof import("../../frontend/src/api"))["api"] = {
  account: () => {
    const account = demoEngine().overlay.account;
    if (!account) return Promise.resolve(INITIAL_ACCOUNT);
    return Promise.resolve(demoAccount(account.name, account.email));
  },
  saveAccount: (name, email) => {
    const session = demoEngine();
    session.overlay.account = { name, email };
    saveOverlay(session.overlay, session.storage);
    return Promise.resolve(demoAccount(name, email));
  },
  uploadAvatar: () => Promise.resolve(INITIAL_ACCOUNT),
  removeAvatar: () => Promise.resolve(INITIAL_ACCOUNT),
  changePassword: () => Promise.resolve(undefined),
  application: () => {
    const session = demoEngine();
    if (session.archiveBytes === null) {
      // One-off honest size report for Settings; cached for the session.
      session.archiveBytes = JSON.stringify(session.archive.listens).length;
    }
    return Promise.resolve({
      boot_id: "demo",
      version: "demo",
      revision: "demo",
      started_at_ms: session.startedAtMs,
      schema: null,
      archive_bytes: session.archiveBytes,
      artwork_bytes: 0,
      listens_bytes: 0,
      backups_bytes: 0,
      total_storage_bytes: session.archiveBytes,
      listens: session.archive.totals.records,
      tracks: CATALOG.tracks.length,
      artists: CATALOG.artists.length,
      albums: CATALOG.albums.length,
      images: 0,
      first_listen_ms: session.archive.firstListenMs,
      license: "GPL-3.0-or-later",
      repository: "https://github.com/itsmrma/scrobbl-rs",
    });
  },
  // Overview consultation & analytics (ticket #339): the deterministic
  // archive answers through ./analytics.ts behind a mutation-invalidated
  // read cache; contract errors reject exactly like the HTTP boundary.
  onThisDay: () =>
    analyticsCall(() => onThisDayFor(demoEngine().archive, Date.now())),
  topRated: () =>
    analyticsCall(() => {
      const session = demoEngine();
      return topRatedFor(session.archive, session.overlay.ratings);
    }),
  updateStatus: () => Promise.resolve(demoUpdateStatus()),
  checkUpdate: () => Promise.resolve(demoUpdateStatus()),
  controlApplication: () => Promise.resolve(undefined),
  listeningPatterns: (params) =>
    analyticsCall(() => patternsFor(demoEngine().archive, params, Date.now())),
  reviewTrash: (page = 0) =>
    analyticsCall(() => reviewTrashPage(demoEngine().overlay, page)),
  automaticReview: () =>
    analyticsCall(() => previewAutomaticReview(demoEngine().overlay)),
  executeAutomaticReview: (token) =>
    analyticsCall(() => {
      const session = demoEngine();
      return executeAutomaticReviewFlow(session.overlay, session.storage, token);
    }),
  review: (page = 0, decisionsPage = 0) =>
    analyticsCall(() => reviewPage(demoEngine().overlay, page, decisionsPage)),
  decideReview: (ids, revisions, keep_id) =>
    analyticsCall(() => {
      const session = demoEngine();
      return decideReviewFlow(
        session.overlay,
        session.storage,
        ids,
        revisions,
        keep_id,
      );
    }),
  undoReview: (id) =>
    analyticsCall(() => {
      const session = demoEngine();
      undoReviewFlow(session.overlay, session.storage, id);
    }),
  // Reversible name grouping (ticket #342): the group inspector and the
  // separate/rejoin flow run on ./curation.ts over the demo overlay; source
  // entries and listens are never merged or deleted.
  nameGroup: (kind, id, q, page) =>
    analyticsCall(() =>
      nameGroupPage(
        demoEngine().archive,
        kind,
        id,
        q,
        page,
        demoEngine().overlay,
      ),
    ),
  changeNameGroup: (kind, id, action, member_ids) =>
    analyticsCall(() => {
      const session = demoEngine();
      return changeNameGroupFlow(
        session.overlay,
        session.storage,
        kind,
        id,
        action,
        member_ids,
      );
    }),
  listenBrainzLimits: () => Promise.resolve(demoImportLimits()),
  listenBrainzOriginals: (id, offset) =>
    analyticsCall(() =>
      demoListenBrainzOriginals(demoEngine().overlay, id, offset),
    ),
  importListenBrainz: (form) =>
    analyticsCall(() => {
      const session = demoEngine();
      const file = form.get("file");
      const name =
        file && typeof (file as { name?: unknown }).name === "string"
          ? String((file as { name: string }).name)
          : "listenbrainz-upload.jsonl";
      const res = queueSimulatedImport(
        session.overlay,
        session.storage,
        "listenbrainz_import",
        name,
      );
      return { jobs: [res.jobId] };
    }),
  fetchListenBrainz: (form) =>
    analyticsCall(() => {
      const session = demoEngine();
      const label = `listenbrainz-${(form.username || "sora").trim()}-${form.from || "all"}.jsonl`;
      const res = queueSimulatedImport(
        session.overlay,
        session.storage,
        "listenbrainz_fetch",
        label,
      );
      return { jobs: [res.jobId] };
    }),
  // Library details & edits (ticket #342): local name corrections and
  // personal ratings layer over the deterministic catalog through ./curation.ts
  // and persist in the demo overlay; the original source names stay recoverable.
  libraryDetails: (kind, id) =>
    analyticsCall(() => detailsFor(demoEngine().overlay, kind, id)),
  editMusic: (kind, id, form) =>
    analyticsCall(() => {
      const session = demoEngine();
      editEntity(session.overlay, session.storage, kind, id, form);
    }),
  uploadArtwork: (kind, id, file) => {
    if (kind !== "artists" && kind !== "albums")
      return Promise.reject(
        new Error("Custom images are available for artists and albums."),
      );
    const error = validateUploadFile(file);
    if (error) return Promise.reject(new Error(error));
    // Resize client-side, then store the compact data URL synchronously so
    // the artwork-updated revision bump re-resolves the cover immediately.
    return encodeUploadedImage(file).then((dataUrl) => {
      setCustomUpload(kind, id, dataUrl);
    });
  },
  artworkCandidates: (kind, id, q) =>
    Promise.resolve({
      target_kind: kind,
      target_id: id,
      target_name: "",
      default_query: "",
      query: q?.trim() ?? "",
      current_image_url: currentImageUrl(kind, id),
      current_provider: getCustomUpload(kind, id) ? "custom" : DEMO_PROVIDER_ID,
      candidates: ARTWORK_TEMPLATES.map((template, index) => ({
        id: template.id,
        title: template.title,
        subtitle: template.subtitle,
        provider: DEMO_PROVIDER_ID,
        provider_label: DEMO_PROVIDER_LABEL,
        preview_url: templateCandidateUrl(kind, id, index),
        image_url: templateCandidateUrl(kind, id, index),
        source_url: "",
        credit: proceduralCredit(kind, id, index),
      })),
      warnings: [
        "Live image providers are unavailable in the demo — the three built-in copyright-safe SVG placeholders are the only candidates.",
      ],
    }),
  artworkSettings: () => Promise.resolve(getArtworkSettings()),
  artworkCredit: (url) => {
    const target = parseArtworkPath(url);
    return Promise.resolve(
      target ? currentCredit(target.kind, target.id) : null,
    );
  },
  saveArtworkSettings: (settings) =>
    Promise.resolve(saveArtworkSettings(settings.providers)),
  backfillArtwork: () =>
    analyticsCall(() => {
      const session = demoEngine();
      return queueSimulatedArtworkBackfill(session.overlay, session.storage);
    }),
  unavailableArtwork: (params) => {
    const pending = UNAVAILABLE_ARTWORK_SEED.filter(
      (item) => !hasEntityArtwork(item.kind, item.id),
    );
    const kind = params?.kind;
    const filtered =
      kind === "artists" || kind === "albums"
        ? pending.filter((item) => item.kind === kind)
        : pending;
    const page = Math.max(1, Math.floor(params?.page ?? 1));
    const pageSize = Math.min(
      100,
      Math.max(1, Math.floor(params?.page_size ?? 24)),
    );
    const start = (page - 1) * pageSize;
    return Promise.resolve({
      total: filtered.length,
      page,
      page_size: pageSize,
      counts: {
        artists: pending.filter((item) => item.kind === "artists").length,
        albums: pending.filter((item) => item.kind === "albums").length,
      },
      items: filtered
        .slice(start, start + pageSize)
        .map((item) => ({ ...item })),
    });
  },
  artworkUrl: (kind, id, url, credit) => {
    void credit; // The demo regenerates procedural credits deterministically.
    if (kind !== "artists" && kind !== "albums")
      return Promise.reject(
        new Error("Custom images are available for artists and albums."),
      );
    if (url === null) {
      clearEntityArtwork(kind, id);
      return Promise.resolve(undefined);
    }
    const target = parseArtworkPath(url);
    const template = templateParam(url);
    if (target && template !== null) {
      setTemplateSelection(target.kind, target.id, template);
      return Promise.resolve(undefined);
    }
    return Promise.reject(
      new Error(
        "The demo cannot download images from external URLs. Upload a local file or pick a built-in placeholder.",
      ),
    );
  },
  session: () => Promise.resolve(demoSession()),
  login: () => Promise.resolve({ csrf: "" }),
  setUsername: () => Promise.resolve(undefined),
  // The demo stays signed in: rejecting triggers the non-locking toast in
  // account-settings.tsx without stranding the visitor on a login wall.
  logout: () =>
    Promise.reject(
      new Error("Demo mode stays signed in — use Reset demo to start fresh."),
    ),
  preferences: () => Promise.resolve(demoPreferencesFor(demoEngine())),
  savePreferences: (form) => {
    const session = demoEngine();
    const next = form.preferences;
    session.overlay.preferences = {
      name: next.name,
      initial_period: next.initial_period,
      selected_period: next.selected_period,
      selected_from: next.selected_from,
      selected_to: next.selected_to,
      hour_format: next.hour_format,
      timezone: next.timezone,
      week_start: next.week_start,
    };
    let job_id: string | null = null;
    if (
      next.timezone !== session.overlay.timezone ||
      next.week_start !== session.overlay.weekStart
    ) {
      // Keep the in-memory archive consistent with the new assigned calendar
      // (regeneration is ~80 ms and preserves seed + anchor).
      session.overlay.timezone = next.timezone;
      session.overlay.weekStart = next.week_start;
      session.archive = generateArchive({
        seed: session.overlay.seed,
        anchorMs: session.overlay.anchorMs,
        timezone: session.overlay.timezone,
        weekStart: session.overlay.weekStart,
      });
      session.archiveBytes = null;
      if (form.calendar_scope === "all") {
        job_id = queueSimulatedCalendarJob(
          session.overlay,
          session.storage,
          next.timezone,
          next.week_start,
        );
      }
    }
    saveOverlay(session.overlay, session.storage);
    return Promise.resolve({ preferences: next, job_id });
  },
  saveSelectedPeriod: (period, from, to) => {
    const session = demoEngine();
    session.overlay.preferences = {
      ...session.overlay.preferences,
      selected_period: period,
      selected_from: from || null,
      selected_to: to || null,
    };
    saveOverlay(session.overlay, session.storage);
    return Promise.resolve(demoPreferencesFor(session));
  },
  // The 6-column Overview layout persists in the demo overlay with the same
  // factory defaults, validation, and optimistic concurrency as the server
  // (ADR-0002/ADR-0006, ./layout-store.ts).
  dashboardLayout: (template) =>
    analyticsCall(() => {
      const session = demoEngine();
      return readDashboardLayout(
        session.overlay,
        parseLayoutTemplate(template),
      );
    }),
  saveDashboardLayout: (layout, template) =>
    analyticsCall(() => {
      const session = demoEngine();
      return saveDashboardLayoutToOverlay(
        session.overlay,
        session.storage,
        layout,
        parseLayoutTemplate(template),
      );
    }),
  dashboard: (params) =>
    analyticsCall(() => dashboardFor(demoEngine().archive, params, Date.now())),
  // Library search, entity choices, and Listening History filtering
  // (ticket #341): the deterministic archive answers through
  // ./search-history.ts behind the same async boundary as the analytics.
  history: (params) =>
    analyticsCall(() => {
      const session = demoEngine();
      return historyFor(
        session.archive,
        params,
        session.overlay.localNames,
        Date.now(),
      );
    }),
  choices: (kind, q) =>
    analyticsCall(() => {
      const session = demoEngine();
      return choicesFor(session.archive, kind, q, session.overlay.localNames);
    }),
  search: (kind, q) =>
    analyticsCall(() => {
      const session = demoEngine();
      return searchFor(session.archive, kind, q, session.overlay.localNames);
    }),
  rankings: (kind, params) => {
    // The rankings engine throws the production BadRequest messages; reject
    // exactly like the HTTP boundary would (the client throws Error(error)).
    try {
      return Promise.resolve(rankingPage(demoEngine().archive, kind, params));
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  },
  // Music pages (ticket #342): entity-scoped totals and the period rank
  // badge come from ./curation.ts, which resolves name-group cards jointly.
  music: (kind, id, musicParams) =>
    analyticsCall(() =>
      musicFor(
        demoEngine().archive,
        kind,
        id,
        musicParams,
        demoEngine().overlay,
        Date.now(),
      ),
    ),
  chart: (params) =>
    analyticsCall(() => chartFor(demoEngine().archive, params, Date.now())),
  discoveryRatio: (params) =>
    analyticsCall(() =>
      discoveryRatioFor(demoEngine().archive, params, Date.now()),
    ),
  // Calendar and milestones are entity-scoped consultation endpoints (the
  // Music pages pass artist/album/track or kind/id scope): with a scope the
  // engine narrows the archive view to the name-group card via
  // ./curation.ts; without one the global analytics path is unchanged.
  calendar: (params) =>
    analyticsCall(() => {
      const session = demoEngine();
      const scope = consultationScope(session.overlay, params);
      return scope
        ? entityCalendarFor(
            session.archive,
            scope,
            params,
            session.overlay,
            Date.now(),
          )
        : calendarFor(session.archive, params, Date.now());
    }),
  milestones: (params) =>
    analyticsCall(() => {
      const session = demoEngine();
      const scope = consultationScope(session.overlay, params);
      return scope
        ? entityMilestonesFor(session.archive, scope, session.overlay, Date.now())
        : milestonesFor(session.archive, params, Date.now());
    }),
  periodComparison: (params) =>
    analyticsCall(() =>
      periodComparisonFor(demoEngine().archive, params, Date.now()),
    ),
  // The demo archive is already open: no boot status to wait for.
  bootStatus: () => Promise.resolve(null),
  spotify: () => Promise.resolve(demoSpotifyStatus()),
  saveSpotifyIntervals: (intervals) =>
    analyticsCall(() => {
      const session = demoEngine();
      return saveDemoSpotifyIntervals(
        session.overlay,
        session.storage,
        intervals,
      );
    }),
  nowPlaying: () =>
    Promise.resolve(demoNowPlayingFor(demoEngine().overlay, Date.now())),
  credentials: () =>
    analyticsCall(() => {
      const session = demoEngine();
      saveDemoSpotifyCredentials(session.overlay, session.storage);
    }),
  connect: () =>
    analyticsCall(() => {
      const session = demoEngine();
      return startDemoSpotifyConnect(session.overlay, session.storage);
    }),
  connectStatus: () =>
    analyticsCall(() => {
      const session = demoEngine();
      return demoSpotifyConnectStatus(session.overlay, session.storage);
    }),
  cancelConnect: () =>
    analyticsCall(() => {
      const session = demoEngine();
      cancelDemoSpotifyConnect(session.overlay, session.storage);
    }),
  sync: () =>
    analyticsCall(() => {
      const session = demoEngine();
      return runDemoSpotifySync(session.overlay, session.storage);
    }),
  retrySpotifyNow: () =>
    analyticsCall(() => {
      const session = demoEngine();
      const res = runDemoSpotifySync(session.overlay, session.storage);
      return {
        status: "ok",
        message: `Synced ${res.added} simulated listen${res.added === 1 ? "" : "s"}.`,
      };
    }),
  disconnect: () =>
    analyticsCall(() => {
      const session = demoEngine();
      disconnectDemoSpotify(session.overlay, session.storage);
    }),
  importLimits: () => {
    const limits = demoImportLimits();
    return Promise.resolve({
      upload_bytes: limits.upload_bytes,
      expanded_bytes: limits.expanded_bytes,
      member_bytes: limits.expanded_bytes,
      row_bytes: limits.row_bytes,
      files: limits.members,
    });
  },
  imports: () => analyticsCall(() => demoImportsList(demoEngine().overlay)),
  deleteImportFile: (file_id) =>
    analyticsCall(() => {
      const session = demoEngine();
      return deleteDemoImportFile(session.overlay, session.storage, file_id);
    }),
  deleteAllImports: () =>
    analyticsCall(() => {
      const session = demoEngine();
      return deleteAllDemoImports(session.overlay, session.storage);
    }),
  // Archive-level reset: wipes the demo overlay namespace (seed, anchor,
  // mutations) so the next access boots a fresh deterministic archive. The
  // full "Reset demo" chrome (app preference keys + reload) lands with #349.
  resetArchive: () => {
    clearOverlay(engineSession ? engineSession.storage : undefined);
    engineSession = null;
    return Promise.resolve({ ok: true });
  },
  importSpotify: (form) =>
    analyticsCall(() => {
      const session = demoEngine();
      const file = form.get("file");
      const name =
        file && typeof (file as { name?: unknown }).name === "string"
          ? String((file as { name: string }).name)
          : "Streaming_History_Audio_Demo.json";
      const res = queueSimulatedImport(
        session.overlay,
        session.storage,
        "spotify_import",
        name,
      );
      return { job_id: res.jobId };
    }),
  activities: (page = 0, kind = "") =>
    analyticsCall(() => demoActivitiesList(demoEngine().overlay, page, kind)),
  activity: (id) =>
    analyticsCall(() => demoActivityDetail(demoEngine().overlay, id)),
  activityAction: (id, action) =>
    analyticsCall(() => {
      if (action === "cancel") {
        const session = demoEngine();
        cancelDemoActivity(session.overlay, session.storage, id);
      }
    }),
  acknowledgeActivity: (id) =>
    analyticsCall(() => {
      const session = demoEngine();
      return acknowledgeDemoActivity(session.overlay, session.storage, id);
    }),
  acknowledgeAllActivities: () =>
    analyticsCall(() => {
      const session = demoEngine();
      return acknowledgeAllDemoActivities(session.overlay, session.storage);
    }),
  recovery: () =>
    analyticsCall(() => demoRecoveryOverview(demoEngine().overlay)),
  createBackup: () =>
    analyticsCall(() => {
      const session = demoEngine();
      createDemoBackup(session.overlay, session.storage);
    }),
  exportArchive: (format) =>
    analyticsCall(() => {
      const session = demoEngine();
      createDemoExport(session.overlay, session.storage, format);
    }),
  backupAction: (id, action) =>
    analyticsCall(() => {
      const session = demoEngine();
      demoBackupAction(session.overlay, session.storage, id, action);
    }),
  uploadBackup: (file) =>
    analyticsCall(() => {
      const session = demoEngine();
      uploadDemoBackup(session.overlay, session.storage, file.size);
    }),
  restoreBackup: () => Promise.resolve(undefined),
  resumeRecovery: () => Promise.resolve(undefined),
  mcpSettings: () => mcpResult(() => mcpServer().settings()),
  saveMcpSettings: (form) => mcpResult(() => mcpServer().save(form)),
  mcpTokens: () => mcpResult(() => mcpServer().tokens()),
  createMcpToken: (form) => mcpResult(() => mcpServer().create(form)),
  revokeMcpToken: (id) => mcpResult(() => mcpServer().revoke(id)),
};
