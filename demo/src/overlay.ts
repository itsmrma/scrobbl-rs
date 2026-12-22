// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Compact `localStorage` overlay for the demo (ticket #337).
 *
 * The overlay persists ONLY the seed, the session anchor timestamp, and user
 * mutations (account/profile, preferences, personal ratings, local name
 * corrections, sandboxed MCP state). The ~36,000 base listens are never
 * serialized: they are rebuilt deterministically in memory from the seed +
 * anchor on every boot (spec #334, "Compact Persistence & In-Memory Query
 * Engine").
 *
 * Storage access is fully defensive: blocked or unavailable `localStorage`
 * (strict private browsing, quota exceeded) degrades the demo to in-memory
 * state for the current visit without ever throwing an uncaught exception.
 */
import type { McpScope } from "../../frontend/src/generated";

/** Dedicated demo key namespace; Reset demo wipes exactly this key. */
export const DEMO_OVERLAY_KEY = "scrobbl.demo.overlay.v1";

/** Guard against runaway persistence; a typical session stays under 1 KiB. */
const MAX_OVERLAY_CHARS = 256_000;

export interface DemoOverlayAccount {
  name: string;
  email?: string;
}

export interface DemoOverlayPreferences {
  name?: string;
  initial_period?: string;
  selected_period?: string;
  selected_from?: string | null;
  selected_to?: string | null;
  hour_format?: string;
  timezone?: string;
  week_start?: number;
}

/**
 * Persisted MCP token row (ticket #347): the summary fields of the real
 * `mcp_tokens` table. The plaintext secret is never stored — it is shown
 * once by the demo module and then unrecoverable, like the real server.
 */
export interface DemoOverlayMcpToken {
  id: string;
  name: string;
  prefix: string;
  scope: McpScope;
  created_at_ms: number;
  last_used_at_ms: number | null;
  expires_at_ms: number | null;
}

/** Sandboxed MCP server state (ticket #347), disabled until consent. */
export interface DemoOverlayMcp {
  /** Raw enable flag; effective enablement also requires privacy consent. */
  enabled: boolean;
  /** Consent timestamp; null until the privacy notice is accepted. */
  privacy_accepted_at_ms: number | null;
  /** Token summaries; newest first is applied at read time, not here. */
  tokens: DemoOverlayMcpToken[];
}

export interface DemoOverlay {
  version: 1;
  /** PRNG seed for the deterministic base archive. */
  seed: number;
  /** Session-start anchor: the 4-year window ends here until Reset demo. */
  anchorMs: number;
  /** Assigned-calendar timezone captured at first boot (fallback "UTC"). */
  timezone: string;
  /** Assigned-calendar week start (0 = Monday, matching the Rust calendar). */
  weekStart: number;
  account: DemoOverlayAccount | null;
  preferences: DemoOverlayPreferences | null;
  /** User-set personal ratings layered over the deterministic seed ratings. */
  ratings: Record<string, number>;
  /** User local name corrections layered over the catalog names. */
  localNames: Record<string, string>;
  /**
   * Name-group overrides (ticket #342): "kind:entityId" -> manual group id
   * for source entries separated from their default name group. An absent
   * entry means the entity stays in its default group, so Rejoin simply
   * deletes the entry. Overlays persisted before the slice fall back to an
   * empty record.
   */
  nameGroups: Record<string, string>;
  /** Sandboxed MCP server settings and simulated token summaries. */
  mcp: DemoOverlayMcp;
  /**
   * Saved dashboard layouts keyed by template (ticket #339). Entries are raw
   * JSON: ./layout-store.ts owns the schema and validates them at read time.
   * Overlays persisted before the slice fall back to an empty record.
   */
  layouts: Record<string, unknown>;
  /**
   * Duplicate review queue, decisions, and Trash state (ticket #343).
   * Optional so pre-#343 overlays seed cleanly on first access.
   */
  review?: {
    resolvedGroups: string[];
    decisions: {
      id: string;
      at_ms: number;
      group_id: string;
      item_ids: string[];
      keep_id: string | null;
      trashed_ids: string[];
      count: number;
      removed: number;
    }[];
    trash: {
      id: string;
      decision_id: string | null;
      trashed_at_ms: number;
    }[];
    revisions: Record<string, number>;
    nextDecisionSeq: number;
  };
  /** Simulated Spotify connection & Now Playing state (ticket #344). */
  spotify?: {
    configured: boolean;
    connected: boolean;
    sync_seconds: number;
    now_playing_seconds: number;
    last_attempt_ms: number | null;
    last_sync_ms: number | null;
    last_added: number | null;
    verified_at_ms: number | null;
    sync_count: number;
    appended_listens: number;
    connect_attempt: string | null;
    connect_started_ms: number | null;
  };
  /** Simulated imports & Activities feed (ticket #345). */
  imports?: {
    files: unknown[];
    activities: unknown[];
    seenFilenames: string[];
    nextSeq: number;
  };
  /** Simulated Data & Recovery assets (ticket #346). */
  recovery?: {
    assets: unknown[];
    nextSeq: number;
  };
}

/** Minimal storage surface so tests can inject failing/quota-limited stubs. */
export interface DemoStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * The browser's `localStorage`, or `null` when it is missing or access throws
 * (sandboxed frames, disabled storage). Access itself is guarded because some
 * browsers throw on property access, not only on use.
 */
export function browserStorage(): DemoStorageAdapter | null {
  try {
    const candidate: DemoStorageAdapter | undefined = globalThis.localStorage;
    if (!candidate) return null;
    return candidate;
  } catch {
    return null;
  }
}

/** 32-bit seed from the platform CSPRNG, falling back to Math.random. */
export function newSeed(): number {
  try {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
      const buffer = new Uint32Array(1);
      cryptoApi.getRandomValues(buffer);
      return buffer[0] >>> 0;
    }
  } catch {
    // Fall through to Math.random below.
  }
  return (Math.random() * 0x1_0000_0000) >>> 0;
}

export function freshOverlay(nowMs?: number): DemoOverlay {
  return {
    version: 1,
    seed: newSeed(),
    anchorMs: nowMs ?? Date.now(),
    timezone: browserTimezone(),
    weekStart: 0,
    account: null,
    preferences: null,
    ratings: {},
    localNames: {},
    nameGroups: {},
    mcp: { enabled: false, privacy_accepted_at_ms: null, tokens: [] },
    layouts: {},
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numericRecord(value: unknown): Record<string, number> | null {
  if (!isRecord(value)) return null;
  const result: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "number" || !Number.isFinite(item)) return null;
    result[key] = item;
  }
  return result;
}

function stringRecord(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") return null;
    result[key] = item;
  }
  return result;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validates one persisted token row; malformed rows are dropped. */
function sanitizeMcpToken(value: unknown): DemoOverlayMcpToken | null {
  if (!isRecord(value)) return null;
  const { id, name, prefix, scope, created_at_ms } = value;
  if (typeof id !== "string" || id.length === 0) return null;
  if (typeof name !== "string") return null;
  if (typeof prefix !== "string") return null;
  if (scope !== "read" && scope !== "read_write") return null;
  if (!finiteNumber(created_at_ms)) return null;
  const lastUsed = value.last_used_at_ms;
  if (lastUsed !== null && lastUsed !== undefined && !finiteNumber(lastUsed))
    return null;
  const expires = value.expires_at_ms;
  if (expires !== null && expires !== undefined && !finiteNumber(expires))
    return null;
  return {
    id,
    name,
    prefix,
    scope,
    created_at_ms,
    last_used_at_ms: finiteNumber(lastUsed) ? lastUsed : null,
    expires_at_ms: finiteNumber(expires) ? expires : null,
  };
}

/**
 * Validates the MCP slice. Overlays persisted before ticket #347 carry no
 * slice at all: they fall back to the disabled-by-default state instead of
 * being rejected, and malformed token rows are dropped individually.
 */
function sanitizeMcp(value: unknown): DemoOverlayMcp {
  const fresh: DemoOverlayMcp = {
    enabled: false,
    privacy_accepted_at_ms: null,
    tokens: [],
  };
  if (!isRecord(value)) return fresh;
  const acceptedAt = value.privacy_accepted_at_ms;
  const tokens: DemoOverlayMcpToken[] = [];
  if (Array.isArray(value.tokens)) {
    for (const item of value.tokens) {
      const token = sanitizeMcpToken(item);
      if (token) tokens.push(token);
    }
  }
  return {
    enabled: value.enabled === true,
    privacy_accepted_at_ms: finiteNumber(acceptedAt) ? acceptedAt : null,
    tokens,
  };
}

/**
 * Validate and repair a parsed overlay. Anything structurally wrong yields a
 * fresh in-memory overlay so a corrupt key can never brick the demo.
 */
function sanitizeOverlay(parsed: unknown): DemoOverlay | null {
  if (!isRecord(parsed) || parsed.version !== 1) return null;
  const { seed, anchorMs, timezone, weekStart } = parsed;
  if (typeof seed !== "number" || !Number.isFinite(seed)) return null;
  if (typeof anchorMs !== "number" || !Number.isFinite(anchorMs)) return null;
  const ratings = numericRecord(parsed.ratings);
  if (!ratings) return null;
  const localNames = stringRecord(parsed.localNames);
  if (!localNames) return null;
  const account = isRecord(parsed.account)
    ? {
        name:
          typeof parsed.account.name === "string" ? parsed.account.name : "",
        email:
          typeof parsed.account.email === "string"
            ? parsed.account.email
            : undefined,
      }
    : null;
  const preferences = isRecord(parsed.preferences)
    ? (parsed.preferences as DemoOverlayPreferences)
    : null;
  return {
    version: 1,
    seed: seed >>> 0,
    anchorMs,
    timezone:
      typeof timezone === "string" && timezone.length > 0
        ? timezone
        : browserTimezone(),
    weekStart:
      typeof weekStart === "number" &&
      Number.isInteger(weekStart) &&
      weekStart >= 0 &&
      weekStart <= 6
        ? weekStart
        : 0,
    account,
    preferences,
    ratings,
    localNames,
    // Pre-#342 overlays carry no name-group slice: empty record instead.
    nameGroups: stringRecord(parsed.nameGroups) ?? {},
    mcp: sanitizeMcp(parsed.mcp),
    layouts: isRecord(parsed.layouts) ? parsed.layouts : {},
    review: isRecord(parsed.review)
      ? (parsed.review as DemoOverlay["review"])
      : undefined,
    spotify: isRecord(parsed.spotify)
      ? (parsed.spotify as DemoOverlay["spotify"])
      : undefined,
    imports: isRecord(parsed.imports)
      ? (parsed.imports as DemoOverlay["imports"])
      : undefined,
    recovery: isRecord(parsed.recovery)
      ? (parsed.recovery as DemoOverlay["recovery"])
      : undefined,
  };
}

export interface LoadOverlayResult {
  overlay: DemoOverlay;
  /** True when the overlay was read from persistent storage. */
  persisted: boolean;
  /** Which adapter was used (null when storage is unavailable). */
  storage: DemoStorageAdapter | null;
}

/**
 * Load the overlay, degrading to a fresh in-memory overlay when storage is
 * unavailable, empty, or corrupt. Never throws.
 */
export function loadOverlay(
  storage?: DemoStorageAdapter | null,
  nowMs?: number,
): LoadOverlayResult {
  const adapter = storage === undefined ? browserStorage() : storage;
  if (adapter) {
    try {
      const raw = adapter.getItem(DEMO_OVERLAY_KEY);
      if (raw !== null && raw !== undefined && raw !== "") {
        const sanitized = sanitizeOverlay(JSON.parse(raw));
        if (sanitized)
          return { overlay: sanitized, persisted: true, storage: adapter };
      }
    } catch {
      // Corrupt JSON or blocked storage: fall through to a fresh overlay.
    }
  }
  return { overlay: freshOverlay(nowMs), persisted: false, storage: adapter };
}

/**
 * Persist the overlay. Returns false (without throwing) when storage is
 * unavailable, the payload is oversized, or the write fails (quota).
 */
export function saveOverlay(
  overlay: DemoOverlay,
  storage?: DemoStorageAdapter | null,
): boolean {
  const adapter = storage === undefined ? browserStorage() : storage;
  if (!adapter) return false;
  let serialized: string;
  try {
    serialized = JSON.stringify(overlay);
  } catch {
    return false;
  }
  if (serialized.length > MAX_OVERLAY_CHARS) return false;
  try {
    adapter.setItem(DEMO_OVERLAY_KEY, serialized);
    return true;
  } catch {
    // QuotaExceededError and friends: stay in-memory for this visit.
    return false;
  }
}

/** Wipe the overlay namespace (Reset demo). Never throws. */
export function clearOverlay(storage?: DemoStorageAdapter | null): void {
  const adapter = storage === undefined ? browserStorage() : storage;
  if (!adapter) return;
  try {
    adapter.removeItem(DEMO_OVERLAY_KEY);
  } catch {
    // Nothing to clean up when storage is blocked.
  }
}

/**
 * The artwork curation overlay key. Mirrors the private STORAGE_KEY of
 * ./artwork-store.ts: Reset demo (ticket #349) wipes both demo overlays, but
 * the artwork module stays untouched, so the key is pinned here and covered
 * by demo/tests/demo-reset.test.mjs.
 */
export const DEMO_ARTWORK_KEY = "scrobbl:demo:artwork:v1";

/**
 * The browser UI preference keys Reset demo restores to defaults (ticket
 * #349). Mirrors the `scrobbl:${key}` namespace written by
 * frontend/src/preferences.ts (theme + the legacy theme key, accent),
 * main.tsx (sidebar width/collapsed state), selection.ts (page size and the
 * ranking view, including its scoped `ranking-view-${kind}` variants), and
 * shared-period.ts (shared period).
 */
export const DEMO_UI_PREFERENCE_KEYS: readonly string[] = [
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

/**
 * Reset demo (ticket #349): wipe the demo overlay, the artwork curation
 * overlay, and the browser UI preference keys so the next boot starts from
 * the factory demo. Mirrors clearOverlay's storage contract: an explicit
 * adapter (including null) overrides browserStorage(), and blocked or
 * failing storage never throws.
 */
export function clearDemoState(storage?: DemoStorageAdapter | null): void {
  const adapter = storage === undefined ? browserStorage() : storage;
  if (!adapter) return;
  const keys: readonly string[] = [
    DEMO_OVERLAY_KEY,
    DEMO_ARTWORK_KEY,
    ...DEMO_UI_PREFERENCE_KEYS,
  ];
  for (const key of keys) {
    try {
      adapter.removeItem(key);
    } catch {
      // Blocked or failing storage: the visit is in-memory anyway.
    }
  }
}
