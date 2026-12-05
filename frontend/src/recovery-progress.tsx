import type { Activity } from "./generated";
import { Icon, lookupRecord, number } from "./ui";
import { Link } from "./navigation";

export interface RecoveryStepSpec {
  phase: string;
  label: string;
  description: string;
}

const BACKUP_STEPS: RecoveryStepSpec[] = [
  {
    phase: "freezing_archive",
    label: "Snapshot archive",
    description: "Copy a consistent SQLite WAL snapshot of archive.db.",
  },
  {
    phase: "sanitizing_backup",
    label: "Sanitize & validate",
    description:
      "Strip local-only settings, check foreign keys, and build manifest.",
  },
  {
    phase: "packaging_backup",
    label: "Compress package",
    description:
      "Write archive.db, retained source files, and SHA-256 manifest.",
  },
  {
    phase: "checking_backup",
    label: "Verify package",
    description:
      "Validate ZIP checksums, schema version, and database integrity.",
  },
  {
    phase: "publishing",
    label: "Publish backup",
    description: "Save the verified backup archive for download.",
  },
];

const EXPORT_STEPS: RecoveryStepSpec[] = [
  {
    phase: "freezing_archive",
    label: "Snapshot archive",
    description: "Copy a consistent SQLite WAL snapshot of your listens.",
  },
  {
    phase: "writing_export",
    label: "Write export rows",
    description: "Stream matching listens into the export file.",
  },
  {
    phase: "publishing",
    label: "Publish export",
    description: "Finalize the export file for download.",
  },
];

const VERIFY_STEPS: RecoveryStepSpec[] = [
  {
    phase: "isolated_restore",
    label: "Isolated restore trial",
    description:
      "Extract ZIP and run SQLite integrity, foreign-key, and migration checks.",
  },
  {
    phase: "publishing",
    label: "Save verification",
    description: "Record the verification timestamp on the backup.",
  },
];

const INSPECT_STEPS: RecoveryStepSpec[] = [
  {
    phase: "inspecting_backup",
    label: "Inspect package",
    description:
      "Extract uploaded ZIP and verify manifest, checksums, and schema.",
  },
  {
    phase: "publishing",
    label: "Register backup",
    description: "Make the inspected backup available for restore.",
  },
];

const RESTORE_STEPS: RecoveryStepSpec[] = [
  {
    phase: "validating_backup",
    label: "Validate backup",
    description: "Extract package and verify integrity and migrations.",
  },
  {
    phase: "preparing_access",
    label: "Prepare credentials",
    description:
      "Provision fresh private access storage with the new password.",
  },
  {
    phase: "publishing",
    label: "Stage activation",
    description: "Write the restart activation marker.",
  },
];

const RECOVERY_STEPS_BY_KIND: Record<string, RecoveryStepSpec[]> = {
  recovery_backup: BACKUP_STEPS,
  recovery_export: EXPORT_STEPS,
  recovery_verify: VERIFY_STEPS,
  recovery_inspect: INSPECT_STEPS,
  recovery_restore: RESTORE_STEPS,
};

const RECOVERY_TITLES: Record<string, string> = {
  recovery_backup: "Archive backup",
  recovery_export: "Archive export",
  recovery_verify: "Backup verification",
  recovery_inspect: "Backup inspection",
  recovery_restore: "Archive restore preparation",
};

export function recoveryStepsFor(kind: string): RecoveryStepSpec[] {
  return lookupRecord(RECOVERY_STEPS_BY_KIND, kind) ?? [];
}

export function recoveryTitleFor(kind: string): string {
  return lookupRecord(RECOVERY_TITLES, kind) ?? "Recovery operation";
}

function stepIndexFor(
  steps: RecoveryStepSpec[],
  phase: string,
  processed: number,
  state: string,
): number {
  if (state === "completed" || phase === "finished") return steps.length;
  const byPhase = steps.findIndex((s) => s.phase === phase);
  if (byPhase >= 0) return byPhase;
  if (phase === "creating_backup") return 1;
  return Math.max(0, Math.min(steps.length - 1, processed));
}

export function computeRecoveryPercent(
  kind: string,
  state: string,
  phase: string,
  processed: number,
  expected: number | null,
  explicitPercent?: number | null,
): number {
  if (state === "completed" || phase === "finished") return 100;
  if (typeof explicitPercent === "number" && Number.isFinite(explicitPercent)) {
    return Math.max(0, Math.min(100, Math.round(explicitPercent)));
  }
  if (state === "queued") return 0;
  const total = expected ?? (recoveryStepsFor(kind).length || 1);
  if (total <= 0) return 0;
  return Math.max(2, Math.min(99, Math.round((processed / total) * 100)));
}

export function RecoveryStepChecklist({
  kind,
  state,
  phase,
  processed,
}: {
  kind: string;
  state: string;
  phase: string;
  processed: number;
}) {
  const steps = recoveryStepsFor(kind);
  if (steps.length === 0) return null;
  const activeIdx = stepIndexFor(steps, phase, processed, state);
  const isCompleted = state === "completed" || phase === "finished";
  const isFailed = state === "failed" || state === "cancelled";

  return (
    <ol className="recovery-step-list" aria-label="Operation steps">
      {steps.map((step, idx) => {
        const status = isCompleted
          ? "done"
          : idx < activeIdx
            ? "done"
            : idx === activeIdx
              ? isFailed
                ? "failed"
                : state === "queued"
                  ? "pending"
                  : "active"
              : "pending";
        return (
          <li
            key={step.phase}
            className={`recovery-step-item is-${status}`}
            data-step-status={status}
          >
            <span className="recovery-step-icon" aria-hidden="true">
              <Icon>
                {status === "done"
                  ? "check_circle"
                  : status === "failed"
                    ? "error_outline"
                    : status === "active"
                      ? "autorenew"
                      : "radio_button_unchecked"}
              </Icon>
            </span>
            <div className="recovery-step-body">
              <span className="recovery-step-title">
                <span className="recovery-step-num tabular-nums">
                  {idx + 1}.
                </span>{" "}
                {step.label}
              </span>
              <span className="recovery-step-desc">{step.description}</span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function RecoveryProgressPanel({
  job,
  runningJob,
  onCancel,
  cancelling = false,
  compact = false,
}: {
  job: Activity;
  runningJob?: Activity | null;
  onCancel?: () => void;
  cancelling?: boolean;
  compact?: boolean;
}) {
  const steps = recoveryStepsFor(job.kind);
  const totalSteps = job.expected_rows ?? (steps.length || 1);
  const isQueued = job.state === "queued";
  const isCompleted = job.state === "completed";
  const pct = computeRecoveryPercent(
    job.kind,
    job.state,
    job.phase,
    job.processed,
    job.expected_rows,
    job.progress_percent,
  );
  const currentStep = Math.min(
    totalSteps,
    job.processed + (isCompleted ? 0 : 1),
  );
  const waitingBehind =
    isQueued && runningJob && runningJob.id !== job.id
      ? recoveryTitleFor(runningJob.kind)
      : null;

  return (
    <div
      className={`recovery-progress-panel ${isCompleted ? "is-completed" : ""} ${isQueued ? "is-queued" : ""}`}
      role="status"
      aria-live="polite"
    >
      <div className="recovery-progress-head">
        <div className="recovery-progress-title">
          <Icon>
            {isCompleted
              ? "check_circle"
              : isQueued
                ? "schedule"
                : "downloading"}
          </Icon>
          <strong>{recoveryTitleFor(job.kind)}</strong>
          <span className="ai-badge">
            {isCompleted
              ? "Completed"
              : isQueued
                ? "Queued"
                : `Step ${number.format(currentStep)} of ${number.format(totalSteps)}`}
          </span>
        </div>
        <span className="recovery-progress-pct tabular-nums">{pct}%</span>
      </div>

      <div
        className="recovery-progress-track"
        role="progressbar"
        aria-label={`${recoveryTitleFor(job.kind)} progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <div className="recovery-progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <p className="recovery-progress-detail">
        {waitingBehind
          ? `Queued — waiting for ${waitingBehind} to finish…`
          : job.progress_detail
            ? job.progress_detail
            : isQueued
              ? "Waiting for worker to start…"
              : isCompleted
                ? "Ready for download."
                : `${number.format(job.processed)} of ${number.format(totalSteps)} steps completed`}
      </p>

      {!compact && (
        <RecoveryStepChecklist
          kind={job.kind}
          state={job.state}
          phase={job.phase}
          processed={job.processed}
        />
      )}

      <div className="recovery-progress-actions">
        <Link className="button secondary" to={`/activities/${job.id}`}>
          Operation details
        </Link>
        {onCancel && !isCompleted && (
          <button
            type="button"
            className="secondary"
            disabled={cancelling}
            onClick={onCancel}
          >
            {cancelling ? "Cancelling…" : "Cancel"}
          </button>
        )}
      </div>
    </div>
  );
}
