// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Overview 6-column modular layout persistence for the demo (ticket #339).
 *
 * Mirrors `src/dashboard_layout.rs` entirely client-side: the same factory
 * defaults (ADR-0002, refined by ADR-0006 to omit Now Playing from the
 * Overview), the same widget catalog and per-template allow-lists, the same
 * validation rules (unique ids/types, spans 2/3/4/6, locked period overrides),
 * and the same optimistic-concurrency version check on save. Layouts live in
 * the demo overlay under `layouts` (one entry per template key) and degrade to
 * in-memory state when storage is unavailable, exactly like ./overlay.ts.
 *
 * One deliberate deviation from the server: the real server trusts its SQLite
 * `settings` row and surfaces a corrupt stored layout as an error, while the
 * demo overlay is user-editable localStorage. A corrupt or foreign stored
 * entry therefore falls back to the factory default instead of breaking the
 * Overview.
 */
import type {
  DashboardLayout,
  HeaderSize,
  WidgetConfig,
} from "../../frontend/src/generated";
import {
  saveOverlay,
  type DemoOverlay,
  type DemoStorageAdapter,
} from "./overlay.ts";

/** The only column spans the 6-column grid accepts (ADR-0002). */
export const ALLOWED_SPANS = [2, 3, 4, 6] as const;

/** The full widget catalog (ADR-0002); templates narrow it further. */
export const VALID_WIDGET_TYPES = [
  "totals",
  "unified_rankings",
  "activity_chart",
  "recent_listens",
  "top_artists",
  "top_albums",
  "top_tracks",
  "now_playing",
  "listening_patterns",
  "discovery_ratio",
  "history",
  "listening_calendar",
  "listening_milestones",
  "on_this_day",
  "top_rated",
  "period_comparison",
] as const;

/**
 * Valid locked-widget period overrides: the built-in periods only. Custom
 * ranges cannot be locked (the real `PERIODS` list excludes `custom`).
 */
export const LAYOUT_PERIODS = [
  "all",
  "today",
  "yesterday",
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "90d",
  "180d",
  "365d",
] as const;

const MAX_WIDGETS = 32;
const MAX_WIDGET_ID_CHARS = 64;
const HEADER_SIZES = ["small", "medium", "large", "xlarge"] as const;

export type LayoutTemplate = "home" | "artist" | "album" | "track";

function isHeaderSize(value: unknown): value is HeaderSize {
  return (
    typeof value === "string" && HEADER_SIZES.includes(value as HeaderSize)
  );
}

/**
 * Parses the `template` query parameter. Missing, empty, and `home` all mean
 * the Overview template; anything else outside the four keys is an error.
 */
export function parseLayoutTemplate(value?: string | null): LayoutTemplate {
  if (value === undefined || value === "" || value === "home") return "home";
  if (value === "artist") return "artist";
  if (value === "album") return "album";
  if (value === "track") return "track";
  throw new Error(
    `Invalid template parameter '${value}'. Expected 'home', 'artist', 'album', or 'track'.`,
  );
}

function widget(
  id: string,
  type: string,
  colSpan: (typeof ALLOWED_SPANS)[number],
): WidgetConfig {
  return { id, type, colSpan };
}

/**
 * The deterministic factory layouts (ADR-0002/ADR-0006). The Overview omits
 * Now Playing: the sidebar card already shows live playback. Every call
 * returns fresh objects so callers can never mutate a shared default.
 */
export function defaultDashboardLayout(
  template: LayoutTemplate,
): DashboardLayout {
  const widgets: WidgetConfig[] =
    template === "artist"
      ? [
          widget("totals", "totals", 6),
          widget("activity_chart", "activity_chart", 6),
          widget("listening_patterns", "listening_patterns", 6),
          widget("top_albums", "top_albums", 3),
          widget("top_tracks", "top_tracks", 3),
          widget("history", "history", 6),
        ]
      : template === "album"
        ? [
            widget("totals", "totals", 6),
            widget("activity_chart", "activity_chart", 6),
            widget("listening_patterns", "listening_patterns", 6),
            widget("top_tracks", "top_tracks", 6),
            widget("history", "history", 6),
          ]
        : template === "track"
          ? [
              widget("totals", "totals", 6),
              widget("activity_chart", "activity_chart", 6),
              widget("listening_patterns", "listening_patterns", 6),
              widget("history", "history", 6),
            ]
          : [
              widget("totals", "totals", 6),
              widget("top_artists", "top_artists", 2),
              widget("top_albums", "top_albums", 2),
              widget("top_tracks", "top_tracks", 2),
              widget("activity_chart", "activity_chart", 6),
              widget("listening_patterns", "listening_patterns", 3),
              widget("recent_listens", "recent_listens", 3),
            ];
  return { version: 0, widgets };
}

function isMusicTemplate(template: LayoutTemplate): boolean {
  return template !== "home";
}

/** The per-template widget allow-list (the real `is_widget_allowed`). */
export function isWidgetAllowedForTemplate(
  widgetType: string,
  template: LayoutTemplate,
): boolean {
  if (template === "artist") {
    return (
      widgetType === "totals" ||
      widgetType === "activity_chart" ||
      widgetType === "listening_patterns" ||
      widgetType === "recent_listens" ||
      widgetType === "history" ||
      widgetType === "top_albums" ||
      widgetType === "top_tracks" ||
      widgetType === "discovery_ratio" ||
      widgetType === "listening_calendar" ||
      widgetType === "listening_milestones"
    );
  }
  if (template === "album") {
    return (
      widgetType === "totals" ||
      widgetType === "activity_chart" ||
      widgetType === "listening_patterns" ||
      widgetType === "recent_listens" ||
      widgetType === "history" ||
      widgetType === "top_tracks" ||
      widgetType === "discovery_ratio" ||
      widgetType === "listening_calendar" ||
      widgetType === "listening_milestones"
    );
  }
  if (template === "track") {
    return (
      widgetType === "totals" ||
      widgetType === "activity_chart" ||
      widgetType === "listening_patterns" ||
      widgetType === "recent_listens" ||
      widgetType === "history" ||
      widgetType === "listening_calendar" ||
      widgetType === "listening_milestones"
    );
  }
  // Home accepts the whole catalog except the history widget.
  return widgetType !== "history";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validWidgetId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_WIDGET_ID_CHARS) return false;
  for (const char of value) {
    const lower = char.toLowerCase();
    const isAsciiLetter = lower >= "a" && lower <= "z";
    const isDigit = char >= "0" && char <= "9";
    if (!isAsciiLetter && !isDigit && char !== "_" && char !== "-")
      return false;
  }
  return true;
}

/**
 * Validates one layout against its template and returns the first violation
 * message, or null when the layout is valid. The check order mirrors the
 * server so error messages stay identical.
 */
function layoutValidationError(
  layout: unknown,
  template: LayoutTemplate,
): string | null {
  if (!isRecord(layout)) return "Invalid dashboard layout.";
  const { version, widgets, headerSize } = layout;
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 0 ||
    !Number.isFinite(version)
  ) {
    return "Invalid dashboard layout version.";
  }
  if (!Array.isArray(widgets)) return "Invalid dashboard layout widgets.";
  if (isMusicTemplate(template)) {
    if (widgets.length > MAX_WIDGETS)
      return "Layout must contain at most 32 widgets.";
  } else if (widgets.length === 0 || widgets.length > MAX_WIDGETS) {
    return "Dashboard layout must contain between 1 and 32 widgets.";
  }
  if (headerSize !== undefined && headerSize !== null) {
    if (!isMusicTemplate(template))
      return "Header size is only available on music page templates.";
    if (!isHeaderSize(headerSize)) return "Invalid header size.";
  }

  const seenIds = new Set<string>();
  const seenTypes = new Set<string>();
  for (const raw of widgets) {
    if (!isRecord(raw)) return "Invalid dashboard layout widget.";
    const { id, type, colSpan, periodOverride } = raw;
    if (typeof id !== "string" || typeof type !== "string")
      return "Invalid dashboard layout widget.";
    if (seenIds.has(id)) return `Duplicate widget ID '${id}'.`;
    if (seenTypes.has(type)) return `Duplicate widget type '${type}'.`;
    if (!validWidgetId(id)) return "Invalid widget ID.";
    if (
      !VALID_WIDGET_TYPES.includes(type as (typeof VALID_WIDGET_TYPES)[number])
    )
      return `Unknown widget type '${type}'.`;
    if (!isWidgetAllowedForTemplate(type, template))
      return `Widget type '${type}' is not supported on ${
        template.charAt(0).toUpperCase() + template.slice(1)
      } template.`;
    if (
      typeof colSpan !== "number" ||
      !ALLOWED_SPANS.includes(colSpan as (typeof ALLOWED_SPANS)[number])
    )
      return `Invalid column span ${String(colSpan)}. Must be 2, 3, 4, or 6.`;
    if (type === "listening_milestones" && periodOverride != null)
      return "Listening milestones does not support period override.";
    if (type === "on_this_day" && periodOverride != null)
      return "On this day does not support period override.";
    if (periodOverride !== undefined && periodOverride !== null) {
      if (
        typeof periodOverride !== "string" ||
        !LAYOUT_PERIODS.includes(
          periodOverride as (typeof LAYOUT_PERIODS)[number],
        )
      )
        return "Invalid period override.";
    }
    seenIds.add(id);
    seenTypes.add(type);
  }
  return null;
}

/** Rebuilds one widget as a canonical DTO object (drops unknown fields). */
function canonicalWidget(raw: Record<string, unknown>): WidgetConfig {
  const config: WidgetConfig = {
    id: raw.id as string,
    type: raw.type as string,
    colSpan: raw.colSpan as 2 | 3 | 4 | 6,
  };
  const override = raw.periodOverride;
  if (typeof override === "string") config.periodOverride = override;
  return config;
}

/** Rebuilds a stored layout as a canonical DTO object. */
function canonicalLayout(
  raw: Record<string, unknown>,
  template: LayoutTemplate,
): DashboardLayout {
  const layout: DashboardLayout = {
    version: raw.version as number,
    widgets: (raw.widgets as Record<string, unknown>[]).map(canonicalWidget),
  };
  if (isMusicTemplate(template) && isHeaderSize(raw.headerSize)) {
    // Medium is the default: it is normalized away, never stored.
    if (raw.headerSize !== "medium") layout.headerSize = raw.headerSize;
  }
  return layout;
}

/**
 * Throws the same contract error the real endpoint would answer with on an
 * invalid layout body.
 */
export function validateDashboardLayout(
  layout: DashboardLayout,
  template: LayoutTemplate,
): void {
  const problem = layoutValidationError(layout, template);
  if (problem !== null) throw new Error(problem);
}

function storedLayoutEntry(
  overlay: DemoOverlay,
  template: LayoutTemplate,
): Record<string, unknown> | null {
  // Prototype-safe read: only own keys of the JSON-loaded record count.
  if (!Object.hasOwn(overlay.layouts, template)) return null;
  const entry = overlay.layouts[template];
  return isRecord(entry) ? entry : null;
}

/**
 * The effective layout for a template: the validated stored entry, or the
 * factory default when nothing valid is persisted.
 */
export function readDashboardLayout(
  overlay: DemoOverlay,
  template: LayoutTemplate,
): DashboardLayout {
  const entry = storedLayoutEntry(overlay, template);
  if (entry !== null && layoutValidationError(entry, template) === null) {
    return canonicalLayout(entry, template);
  }
  return defaultDashboardLayout(template);
}

/**
 * Validates, version-checks, persists, and returns the saved layout. The
 * stored version always increments by one, mirroring the server's optimistic
 * concurrency: a stale save rejects with the reload-before-saving conflict.
 */
export function saveDashboardLayout(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  layout: DashboardLayout,
  template: LayoutTemplate,
): DashboardLayout {
  validateDashboardLayout(layout, template);
  const current = readDashboardLayout(overlay, template);
  if (current.version !== layout.version) {
    throw new Error(
      "Dashboard layout changed in another session. Reload before saving.",
    );
  }
  const stored: Record<string, unknown> = {
    version: current.version + 1,
    widgets: layout.widgets.map((config) => ({
      id: config.id,
      type: config.type,
      colSpan: config.colSpan,
      ...(config.periodOverride !== undefined && config.periodOverride !== null
        ? { periodOverride: config.periodOverride }
        : {}),
    })),
  };
  if (isMusicTemplate(template)) {
    const size = layout.headerSize ?? "medium";
    if (size !== "medium") stored.headerSize = size;
  }
  overlay.layouts[template] = stored;
  saveOverlay(overlay, storage);
  return canonicalLayout(stored, template);
}
