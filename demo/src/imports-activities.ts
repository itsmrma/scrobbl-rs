// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Simulated Spotify & ListenBrainz imports and the Activities job feed
 * for the client-side demo (ticket #345).
 *
 * Pre-seeds 3 completed historical import activities and imported file
 * inventory rows. Uploading any filename runs a simulated job that adds ~20
 * deterministic synthetic listens; re-uploading the same filename reports
 * duplicates (idempotency demonstration) without storing real file contents.
 */
import type {
  Activity,
  ActivityDetail,
  ImportFile,
  Limits,
} from "../../frontend/src/generated";
import type { ListenBrainzOriginalsPage } from "./api";
import { saveOverlay, type DemoOverlay, type DemoStorageAdapter } from "./overlay.ts";

export interface DemoImportState {
  files: ImportFile[];
  activities: Activity[];
  seenFilenames: string[];
  nextSeq: number;
}

const DEMO_LIMITS: Limits = {
  upload_bytes: 50 * 1024 * 1024,
  expanded_bytes: 200 * 1024 * 1024,
  members: 100,
  row_bytes: 1024 * 1024,
};

export function demoImportLimits(): Limits {
  return { ...DEMO_LIMITS };
}

function makeActivity(input: {
  id: string;
  created_at_ms: number;
  kind: string;
  state?: string;
  filename: string | null;
  processed: number;
  added: number;
  duplicates: number;
  below_threshold?: number;
  invalid?: number;
  target_timezone?: string | null;
  target_week_start?: number | null;
}): Activity {
  const state = input.state ?? "completed";
  return {
    id: input.id,
    created_at_ms: input.created_at_ms,
    kind: input.kind,
    state,
    filename: input.filename,
    attempt: 1,
    processed: input.processed,
    added: input.added,
    reconciled: 0,
    duplicates: input.duplicates,
    invalid: input.invalid ?? 0,
    skipped: 0,
    ambiguous: 0,
    retry_at_ms: null,
    error_code: null,
    expected_rows: input.processed,
    phase: state === "completed" ? "completed" : state,
    outcome: state === "completed" ? "completed" : null,
    inventory_complete: true,
    originals: input.processed,
    variants: 0,
    below_threshold: input.below_threshold ?? 0,
    target_timezone: input.target_timezone ?? null,
    target_week_start: input.target_week_start ?? null,
    acknowledged_at_ms: state === "completed" ? input.created_at_ms + 3000 : null,
    progress_percent: state === "completed" ? 100 : 60,
  };
}

export function freshImportState(anchorMs: number): DemoImportState {
  const day = 24 * 3_600_000;
  const seedFiles: ImportFile[] = [
    {
      file_id: "imp-seed-1",
      filename: "Streaming_History_Audio_2023-2024.json",
      job_id: "act-seed-1",
      created_at_ms: anchorMs - 90 * day,
      state: "completed",
      outcome: "completed",
      error_code: null,
      size_bytes: 1_842_310,
      received_at_ms: anchorMs - 90 * day,
      listens: 12_480,
      added: 12_110,
      duplicates: 290,
      invalid: 12,
      skipped: 68,
    },
    {
      file_id: "imp-seed-2",
      filename: "Streaming_History_Audio_2024-2026.json",
      job_id: "act-seed-2",
      created_at_ms: anchorMs - 45 * day,
      state: "completed",
      outcome: "completed",
      error_code: null,
      size_bytes: 2_315_900,
      received_at_ms: anchorMs - 45 * day,
      listens: 16_204,
      added: 15_840,
      duplicates: 312,
      invalid: 8,
      skipped: 44,
    },
    {
      file_id: "imp-seed-3",
      filename: "listenbrainz-export-sora.jsonl",
      job_id: "act-seed-3",
      created_at_ms: anchorMs - 14 * day,
      state: "completed",
      outcome: "completed",
      error_code: null,
      size_bytes: 612_480,
      received_at_ms: anchorMs - 14 * day,
      listens: 4_120,
      added: 3_760,
      duplicates: 340,
      invalid: 4,
      skipped: 16,
    },
  ];

  const seedActivities: Activity[] = [
    makeActivity({
      id: "act-seed-1",
      created_at_ms: anchorMs - 90 * day,
      kind: "spotify_import",
      filename: seedFiles[0].filename,
      processed: 12_480,
      added: 12_110,
      duplicates: 290,
      below_threshold: 68,
      invalid: 12,
    }),
    makeActivity({
      id: "act-seed-2",
      created_at_ms: anchorMs - 45 * day,
      kind: "spotify_import",
      filename: seedFiles[1].filename,
      processed: 16_204,
      added: 15_840,
      duplicates: 312,
      below_threshold: 44,
      invalid: 8,
    }),
    makeActivity({
      id: "act-seed-3",
      created_at_ms: anchorMs - 14 * day,
      kind: "listenbrainz_import",
      filename: seedFiles[2].filename,
      processed: 4_120,
      added: 3_760,
      duplicates: 340,
      below_threshold: 16,
      invalid: 4,
    }),
  ];

  return {
    files: seedFiles,
    activities: seedActivities,
    seenFilenames: seedFiles.map((f) => f.filename),
    nextSeq: 4,
  };
}

function ensureImportState(overlay: DemoOverlay): DemoImportState {
  if (!overlay.imports) {
    overlay.imports = freshImportState(
      overlay.anchorMs,
    ) as unknown as DemoOverlay["imports"];
  }
  return overlay.imports as unknown as DemoImportState;
}

export function demoImportsList(overlay: DemoOverlay): ImportFile[] {
  const state = ensureImportState(overlay);
  return [...state.files].sort((a, b) => b.created_at_ms - a.created_at_ms);
}

export function demoActivitiesList(
  overlay: DemoOverlay,
  page = 0,
  kind = "",
): Activity[] {
  const state = ensureImportState(overlay);
  const filtered = kind
    ? state.activities.filter((a) => a.kind === kind)
    : state.activities;
  const sorted = [...filtered].sort((a, b) => b.created_at_ms - a.created_at_ms);
  const safePage = Number.isInteger(page) && page >= 0 ? page : 0;
  return sorted.slice(safePage * 20, safePage * 20 + 20);
}

export function demoActivityDetail(
  overlay: DemoOverlay,
  id: string,
): ActivityDetail {
  const state = ensureImportState(overlay);
  const found =
    state.activities.find((a) => a.id === id) ?? state.activities[0];
  if (!found) {
    throw new Error("Activity not found.");
  }
  return {
    source_parameters: null,
    issues: [],
    activity: found,
    members: found.filename
      ? [
          {
            member: found.filename,
            kind: found.kind,
            state: found.state,
            expected_rows: found.expected_rows,
            processed: found.processed,
            originals: found.originals,
            variants: found.variants,
            duplicates: found.duplicates,
            added: found.added,
            reconciled: found.reconciled,
            invalid: found.invalid,
            skipped: found.skipped,
            below_threshold: found.below_threshold,
            error_code: null,
          },
        ]
      : [],
  };
}

export function queueSimulatedImport(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  kind: "spotify_import" | "listenbrainz_import" | "listenbrainz_fetch",
  filename: string,
  nowMs = Date.now(),
): { jobId: string; fileId: string; added: number; duplicates: number } {
  const state = ensureImportState(overlay);
  const normalized = filename.trim() || "demo-import.json";
  const alreadySeen = state.seenFilenames.includes(normalized);
  const added = alreadySeen ? 0 : 20;
  const duplicates = alreadySeen ? 20 : 0;
  const seq = state.nextSeq;
  state.nextSeq += 1;

  const jobId = `act-demo-${seq}`;
  const fileId = `imp-demo-${seq}`;
  if (!alreadySeen) state.seenFilenames.push(normalized);

  state.files.push({
    file_id: fileId,
    filename: normalized,
    job_id: jobId,
    created_at_ms: nowMs,
    state: "completed",
    outcome: "completed",
    error_code: null,
    size_bytes: 4096,
    received_at_ms: nowMs,
    listens: 20,
    added,
    duplicates,
    invalid: 0,
    skipped: 0,
  });

  state.activities.push(
    makeActivity({
      id: jobId,
      created_at_ms: nowMs,
      kind,
      filename: normalized,
      processed: 20,
      added,
      duplicates,
    }),
  );

  saveOverlay(overlay, storage);
  return { jobId, fileId, added, duplicates };
}

export function queueSimulatedCalendarJob(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  timezone: string,
  weekStart: number,
  nowMs = Date.now(),
): string {
  const state = ensureImportState(overlay);
  const jobId = `act-cal-${state.nextSeq}`;
  state.nextSeq += 1;
  state.activities.push(
    makeActivity({
      id: jobId,
      created_at_ms: nowMs,
      kind: "calendar_recalculate",
      filename: null,
      processed: 36_000,
      added: 0,
      duplicates: 0,
      target_timezone: timezone,
      target_week_start: weekStart,
    }),
  );
  saveOverlay(overlay, storage);
  return jobId;
}

export function queueSimulatedArtworkBackfill(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  nowMs = Date.now(),
): { ok: boolean; queued: number; queued_albums: number; queued_artists: number } {
  const state = ensureImportState(overlay);
  const jobId = `act-art-${state.nextSeq}`;
  state.nextSeq += 1;
  state.activities.push(
    makeActivity({
      id: jobId,
      created_at_ms: nowMs,
      kind: "artwork_backfill",
      filename: null,
      processed: 12,
      added: 10,
      duplicates: 2,
    }),
  );
  saveOverlay(overlay, storage);
  return { ok: true, queued: 12, queued_albums: 8, queued_artists: 4 };
}

export function deleteDemoImportFile(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  fileId: string,
): { removed: number } {
  const state = ensureImportState(overlay);
  const idx = state.files.findIndex((f) => f.file_id === fileId);
  if (idx === -1) return { removed: 0 };
  const [removed] = state.files.splice(idx, 1);
  state.seenFilenames = state.seenFilenames.filter((n) => n !== removed.filename);
  saveOverlay(overlay, storage);
  return { removed: removed.added };
}

export function deleteAllDemoImports(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
): { removed: number } {
  const state = ensureImportState(overlay);
  const removed = state.files.reduce((sum, f) => sum + f.added, 0);
  state.files = [];
  state.seenFilenames = [];
  saveOverlay(overlay, storage);
  return { removed };
}

export function acknowledgeDemoActivity(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  id: string,
  nowMs = Date.now(),
): { ok: boolean } {
  const state = ensureImportState(overlay);
  const found = state.activities.find((a) => a.id === id);
  if (found) {
    found.acknowledged_at_ms = nowMs;
    saveOverlay(overlay, storage);
  }
  return { ok: true };
}

export function acknowledgeAllDemoActivities(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  nowMs = Date.now(),
): { ok: boolean; acknowledged: number } {
  const state = ensureImportState(overlay);
  let acknowledged = 0;
  for (const act of state.activities) {
    if (act.acknowledged_at_ms === null) {
      act.acknowledged_at_ms = nowMs;
      acknowledged += 1;
    }
  }
  saveOverlay(overlay, storage);
  return { ok: true, acknowledged };
}

export function demoListenBrainzOriginals(
  overlay: DemoOverlay,
  id: string,
  offset = 0,
): ListenBrainzOriginalsPage {
  const state = ensureImportState(overlay);
  const act = state.activities.find((a) => a.id === id);
  const member = act?.filename ?? "listenbrainz-export-sora.jsonl";
  const rows = [
    {
      member,
      row_number: offset + 1,
      outcome: "added",
      reason: null,
      raw: { artist: "BTS", track: "Dynamite", album: "Dynamite" },
    },
    {
      member,
      row_number: offset + 2,
      outcome: "added",
      reason: null,
      raw: { artist: "Ado", track: "Usseewa", album: "Kyougen" },
    },
  ];
  return {
    total: rows.length,
    files: [{ file_id: act?.id ?? "imp-seed-3", name: member }],
    rows,
  };
}

export function cancelDemoActivity(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  id: string,
): void {
  const state = ensureImportState(overlay);
  const found = state.activities.find((a) => a.id === id);
  if (found && (found.state === "queued" || found.state === "running")) {
    found.state = "cancelled";
    found.phase = "cancelled";
    found.outcome = "cancelled";
    saveOverlay(overlay, storage);
  }
}
