// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Sandboxed Data & Recovery flows for the client-side demo (ticket #346).
 *
 * Manages simulated backups and JSON/CSV exports in the compact demo overlay.
 * Every operation completes locally with zero network requests and zero real
 * server file storage.
 */
import type { Asset } from "../../frontend/src/generated";
import { saveOverlay, type DemoOverlay, type DemoStorageAdapter } from "./overlay.ts";

export interface DemoRecoveryState {
  assets: Asset[];
  nextSeq: number;
}

export function freshRecoveryState(anchorMs: number): DemoRecoveryState {
  const day = 24 * 3_600_000;
  return {
    assets: [
      {
        id: "bkp-seed-1",
        job_id: "job-bkp-seed-1",
        kind: "backup",
        format: "sqlite",
        state: "ready",
        created_at_ms: anchorMs - 7 * day,
        size_bytes: 4_820_480,
        manifest_json: JSON.stringify({
          schema: 1,
          listens: 36_000,
          demo: true,
        }),
        verified_at_ms: anchorMs - 7 * day + 4_000,
        verification_error: null,
        error: null,
        job_state: "completed",
        job_phase: "completed",
        job_processed: 36_000,
        job_expected: 36_000,
        job_detail: "Restore verified",
        job_percent: 100,
      },
    ],
    nextSeq: 2,
  };
}

function ensureRecoveryState(overlay: DemoOverlay): DemoRecoveryState {
  if (!overlay.recovery) {
    overlay.recovery = freshRecoveryState(
      overlay.anchorMs,
    ) as unknown as DemoOverlay["recovery"];
  }
  return overlay.recovery as unknown as DemoRecoveryState;
}

export function demoRecoveryOverview(overlay: DemoOverlay): {
  assets: Asset[];
  paused: boolean;
  restart_required: boolean;
  active_jobs: [];
} {
  const state = ensureRecoveryState(overlay);
  return {
    assets: [...state.assets].sort((a, b) => b.created_at_ms - a.created_at_ms),
    paused: false,
    restart_required: false,
    active_jobs: [],
  };
}

export function createDemoBackup(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  nowMs = Date.now(),
): Asset {
  const state = ensureRecoveryState(overlay);
  const seq = state.nextSeq;
  state.nextSeq += 1;
  const asset: Asset = {
    id: `bkp-demo-${seq}`,
    job_id: `job-bkp-demo-${seq}`,
    kind: "backup",
    format: "sqlite",
    state: "ready",
    created_at_ms: nowMs,
    size_bytes: 4_915_200,
    manifest_json: JSON.stringify({ schema: 1, listens: 36_000, demo: true }),
    verified_at_ms: nowMs + 1000,
    verification_error: null,
    error: null,
    job_state: "completed",
    job_phase: "completed",
    job_processed: 36_000,
    job_expected: 36_000,
    job_detail: "Backup created locally",
    job_percent: 100,
  };
  state.assets.push(asset);
  saveOverlay(overlay, storage);
  return asset;
}

export function createDemoExport(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  format: string,
  nowMs = Date.now(),
): Asset {
  const state = ensureRecoveryState(overlay);
  const seq = state.nextSeq;
  state.nextSeq += 1;
  const normalizedFormat = format.toLowerCase() === "csv" ? "csv" : "json";
  const asset: Asset = {
    id: `exp-demo-${seq}`,
    job_id: `job-exp-demo-${seq}`,
    kind: "export",
    format: normalizedFormat,
    state: "ready",
    created_at_ms: nowMs,
    size_bytes: normalizedFormat === "csv" ? 2_140_000 : 5_480_000,
    manifest_json: JSON.stringify({
      schema: 1,
      format: normalizedFormat,
      demo: true,
    }),
    verified_at_ms: nowMs,
    verification_error: null,
    error: null,
    job_state: "completed",
    job_phase: "completed",
    job_processed: 36_000,
    job_expected: 36_000,
    job_detail: `${normalizedFormat.toUpperCase()} export ready`,
    job_percent: 100,
  };
  state.assets.push(asset);
  saveOverlay(overlay, storage);
  return asset;
}

export function demoBackupAction(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  id: string,
  action: string,
  nowMs = Date.now(),
): void {
  const state = ensureRecoveryState(overlay);
  if (action === "delete") {
    state.assets = state.assets.filter((a) => a.id !== id);
    saveOverlay(overlay, storage);
    return;
  }
  const found = state.assets.find((a) => a.id === id);
  if (found && action === "verify") {
    found.verified_at_ms = nowMs;
    found.verification_error = null;
    found.job_detail = "Restore verified";
    saveOverlay(overlay, storage);
  }
}

export function uploadDemoBackup(
  overlay: DemoOverlay,
  storage: DemoStorageAdapter | null,
  sizeBytes: number,
  nowMs = Date.now(),
): Asset {
  const state = ensureRecoveryState(overlay);
  const seq = state.nextSeq;
  state.nextSeq += 1;
  const asset: Asset = {
    id: `bkp-up-${seq}`,
    job_id: `job-bkp-up-${seq}`,
    kind: "backup",
    format: "sqlite",
    state: "ready",
    created_at_ms: nowMs,
    size_bytes: Math.max(0, sizeBytes),
    manifest_json: JSON.stringify({ schema: 1, uploaded: true, demo: true }),
    verified_at_ms: nowMs,
    verification_error: null,
    error: null,
    job_state: "completed",
    job_phase: "completed",
    job_processed: 1,
    job_expected: 1,
    job_detail: "Restore verified",
    job_percent: 100,
  };
  state.assets.push(asset);
  saveOverlay(overlay, storage);
  return asset;
}
