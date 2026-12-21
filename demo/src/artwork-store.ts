// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Demo artwork overlay persistence (ticket #338).
 *
 * Persists the compact artwork curation state — picker template selections,
 * client-resized custom upload data URLs, and image provider preferences —
 * under a dedicated demo key namespace, separate from the application's own
 * preference keys. Every access degrades gracefully: when localStorage is
 * unavailable (private browsing, sandboxed frames) or fails (quota exceeded,
 * security policy), the overlay lives in memory for the current visit
 * without throwing.
 *
 * Entity records use replacement semantics that mirror the server's artwork
 * table: a template selection and a custom upload are mutually exclusive,
 * and clearing removes the record entirely so the deterministic default
 * placeholder returns. Stored JSON is untrusted input: it is validated on
 * every read and falls back to defaults when corrupt.
 */
import type {
  ArtworkSettings,
  ProviderPreference,
} from "../../frontend/src/generated";

const STORAGE_KEY = "scrobbl:demo:artwork:v1";

type EntityArtwork = {
  /** Index of the SVG placeholder template chosen in the image picker. */
  template?: number;
  /** Compact data URL of a client-resized custom upload. */
  custom?: string;
};

type Overlay = {
  version: 1;
  entries: [string, EntityArtwork][];
  providers: ProviderPreference[];
  providerVersion: number;
};

const DEFAULT_PROVIDERS: ProviderPreference[] = [
  { provider: "deezer", enabled: true },
  { provider: "itunes", enabled: true },
  { provider: "cover_art_archive", enabled: true },
  { provider: "wikimedia", enabled: true },
];

const KNOWN_PROVIDERS = new Set(
  DEFAULT_PROVIDERS.map((item) => item.provider as string),
);

/** Set once storage is unavailable or broken; keeps the visit in memory. */
let memoryFallback: Overlay | null = null;

function freshOverlay(): Overlay {
  return {
    version: 1,
    entries: [],
    providers: DEFAULT_PROVIDERS.map((item) => ({ ...item })),
    providerVersion: 1,
  };
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Sandboxed frames throw SecurityError on any access.
    return null;
  }
}

function defaultProviders(): ProviderPreference[] {
  return DEFAULT_PROVIDERS.map((item) => ({ ...item }));
}

/**
 * Validates persisted provider preferences: known ids only, duplicates
 * dropped, order preserved. Returns null when nothing usable remains.
 */
function normalizeProviders(value: unknown): ProviderPreference[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const providers: ProviderPreference[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const provider = record.provider;
    if (
      typeof provider !== "string" ||
      !KNOWN_PROVIDERS.has(provider) ||
      seen.has(provider)
    )
      continue;
    seen.add(provider);
    providers.push({
      provider: provider as ProviderPreference["provider"],
      enabled: record.enabled === true,
    });
  }
  return providers.length > 0 ? providers : null;
}

function parseOverlay(raw: string): Overlay | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.entries)) return null;
  const entries: [string, EntityArtwork][] = [];
  for (const item of record.entries) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const key = item[0];
    const value = item[1];
    if (typeof key !== "string" || !key.includes("/")) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const fields = value as Record<string, unknown>;
    const entry: EntityArtwork = {};
    if (
      typeof fields.template === "number" &&
      Number.isInteger(fields.template) &&
      fields.template >= 0
    )
      entry.template = fields.template;
    if (
      typeof fields.custom === "string" &&
      fields.custom.startsWith("data:image/")
    )
      entry.custom = fields.custom;
    if (entry.template === undefined && entry.custom === undefined) continue;
    entries.push([key, entry]);
  }
  return {
    version: 1,
    entries,
    providers: normalizeProviders(record.providers) ?? defaultProviders(),
    providerVersion:
      typeof record.providerVersion === "number" &&
      Number.isInteger(record.providerVersion) &&
      record.providerVersion >= 1
        ? record.providerVersion
        : 1,
  };
}

function load(): Overlay {
  if (memoryFallback) return memoryFallback;
  const store = safeStorage();
  if (!store) {
    memoryFallback = freshOverlay();
    return memoryFallback;
  }
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = parseOverlay(raw);
      if (parsed) return parsed;
      // Corrupt state: start from defaults; the next commit repairs storage.
    }
  } catch {
    memoryFallback = freshOverlay();
    return memoryFallback;
  }
  return freshOverlay();
}

function commit(overlay: Overlay): void {
  const store = safeStorage();
  if (!store) {
    memoryFallback = overlay;
    return;
  }
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(overlay));
  } catch {
    // Quota exceeded or blocked: keep the session state in memory.
    memoryFallback = overlay;
  }
}

function entryKey(kind: string, id: string): string {
  return `${kind}/${id}`;
}

function findEntry(overlay: Overlay, key: string): EntityArtwork | undefined {
  for (let index = overlay.entries.length - 1; index >= 0; index -= 1) {
    const pair = overlay.entries[index];
    if (pair[0] === key) return pair[1];
  }
  return undefined;
}

/** Replaces the whole record: selection and upload never coexist (server mirror). */
function replaceEntry(kind: string, id: string, entry: EntityArtwork): void {
  const overlay = load();
  const key = entryKey(kind, id);
  overlay.entries = overlay.entries.filter((pair) => pair[0] !== key);
  overlay.entries.push([key, entry]);
  commit(overlay);
}

export function getTemplateSelection(kind: string, id: string): number | null {
  const entry = findEntry(load(), entryKey(kind, id));
  return entry && typeof entry.template === "number" ? entry.template : null;
}

export function setTemplateSelection(
  kind: string,
  id: string,
  template: number,
): void {
  replaceEntry(kind, id, { template });
}

export function getCustomUpload(kind: string, id: string): string | null {
  const entry = findEntry(load(), entryKey(kind, id));
  return entry && typeof entry.custom === "string" ? entry.custom : null;
}

export function setCustomUpload(
  kind: string,
  id: string,
  dataUrl: string,
): void {
  replaceEntry(kind, id, { custom: dataUrl });
}

export function clearEntityArtwork(kind: string, id: string): void {
  const overlay = load();
  const key = entryKey(kind, id);
  const next = overlay.entries.filter((pair) => pair[0] !== key);
  if (next.length === overlay.entries.length) return;
  overlay.entries = next;
  commit(overlay);
}

export function hasEntityArtwork(kind: string, id: string): boolean {
  return findEntry(load(), entryKey(kind, id)) !== undefined;
}

export function getArtworkSettings(): ArtworkSettings {
  const overlay = load();
  return {
    providers: overlay.providers.map((item) => ({ ...item })),
    version: overlay.providerVersion,
  };
}

export function saveArtworkSettings(
  providers: ProviderPreference[],
): ArtworkSettings {
  const overlay = load();
  overlay.providers = normalizeProviders(providers) ?? overlay.providers;
  overlay.providerVersion += 1;
  commit(overlay);
  return getArtworkSettings();
}
