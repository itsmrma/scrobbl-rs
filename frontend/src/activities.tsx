import { Select } from "./select";
import type { ArtworkActivity } from "./artwork-activity";
import { triggerArtworkBackfill } from "./artwork-activity";
import { api } from "./api";
import type {
  Activity,
  ActivityDetail,
  Preferences,
  UnavailableArtworkItem,
  UnavailableArtworkPage,
} from "./generated";
import {
  date,
  ErrorText,
  Heading,
  Icon,
  lookupRecord,
  Modal,
  number,
  SegmentedControl,
  useToast,
} from "./ui";
import { ImagePickerModal } from "./image-picker";
import { Link } from "./navigation";
import { WEEKDAYS } from "./preferences";
import { useLoad } from "./load";
import { useEffect, useRef, useState } from "react";
import { ListenBrainzOriginals } from "./listenbrainz";
import { SkeletonCardList } from "./skeleton";
const JOB_MESSAGES: Record<string, string> = {
  artwork_provider_wait:
    "Some images are waiting for a provider that asked for a pause. Other images continue, and the waiting ones retry by themselves.",
  artwork_paused:
    "Downloads are paused. Saved images and progress are kept, including after an application restart.",
  artwork_pacing:
    "Waiting briefly between background images. Each source also has its own request limits.",
  artwork_capacity_wait: "Waiting for another artwork download to finish.",
  coverage_uncertain_use_official_zip:
    "Coverage is uncertain. Saved listens are retained. Upload the official ListenBrainz ZIP to complete this interval safely.",
  partial_import_review_report:
    "Import finished with rejected rows or unreadable parts. Valid rows are saved; review the report and originals below.",
  listenbrainz_username_not_found:
    "This public ListenBrainz username was not found. Check the name and start another fetch.",
  listenbrainz_rate_wait:
    "Waiting for ListenBrainz rate limits. This activity will resume automatically.",
  listenbrainz_network_wait:
    "ListenBrainz could not be reached. Saved progress is safe; retrying automatically.",
  listenbrainz_service_wait:
    "ListenBrainz is temporarily unavailable or limiting requests. Waiting before retrying.",
  invalid_archive_or_configured_limit_review_original:
    "The archive is unreadable, has an account conflict or exceeds a configured limit. Saved rows and the original file are retained. Review the files and retry.",
  listenbrainz_processing_failed_saved_rows_retained:
    "Processing stopped. Confirm server storage is available and retry. Confirmed rows remain saved.",
  malformed_page:
    "ListenBrainz returned a malformed page. Saved rows remain; retry or upload the official ZIP.",
  nonadvancing_or_unsorted_page:
    "ListenBrainz pagination did not advance safely. Saved rows remain; use the official ZIP for complete coverage.",
  model_disk_full:
    "Not enough free disk space for this model. Free space on the server and retry the download.",
  model_checksum_mismatch:
    "The downloaded file failed SHA-256 verification and was removed. Retry the download.",
  model_source_rejected:
    "The model source refused the download. Check server connectivity and retry.",
  model_download_failed:
    "The model download failed. Check server storage and connectivity, then retry.",
  model_download_retry:
    "The model download was interrupted. It resumes with the bytes already saved.",
  model_cancelled: "The model download was cancelled.",
  model_unavailable: "This model is no longer in the curated catalog.",
  calendar_recalculation_failed:
    "Calendar recalculation failed. The previous calendar is still active. Check server storage and retry.",
};

const trimTrailingPeriods = (value: string) => value.replace(/\.+$/, "");

const sentenceCase = (value: string) => {
  const spaced = value.replaceAll("_", " ").trim();
  if (!spaced) return "Server activity";
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

const jobMessage = (code: string) =>
  lookupRecord(JOB_MESSAGES, code) ??
  `Activity reported: ${trimTrailingPeriods(code)}. Saved rows are retained; retry or use the official ZIP.`;
function SourceInterval({ params }: { params: unknown }) {
  if (params && typeof params === "object" && "account" in params) {
    return (
      <p>
        Source account:{" "}
        {typeof params.account === "string" ? params.account : "unknown"}.
        Changed payloads without a verified playback identifier stay separate.
        Matches requiring an account assumption are flagged for review.
      </p>
    );
  }
  if (
    !params ||
    typeof params !== "object" ||
    !("start" in params) ||
    !("end" in params) ||
    !("timezone" in params) ||
    !("username" in params) ||
    typeof params.start !== "number" ||
    typeof params.end !== "number"
  )
    return null;
  return (
    <p>
      Public account: {String(params.username)} · saved interval:{" "}
      {new Date(params.start * 1000).toISOString()} through{" "}
      {new Date(params.end * 1000 - 1).toISOString()} · selected calendar:{" "}
      {String(params.timezone)}. This interval stays fixed on retry.
    </p>
  );
}
const PROVIDER_NAMES: Record<string, string> = {
  deezer: "Deezer",
  itunes: "Apple iTunes",
  cover_art_archive: "MusicBrainz → Cover Art Archive",
  wikimedia: "MusicBrainz → Wikimedia Commons",
};
function ArtworkProviderStatus({ params }: { params: unknown }) {
  if (!params || typeof params !== "object" || !("current_provider" in params))
    return null;
  const provider = params.current_provider;
  if (typeof provider !== "string") return null;
  return (
    <p>Currently using: {lookupRecord(PROVIDER_NAMES, provider) ?? provider}</p>
  );
}
export type ActivityFamily =
  | "import"
  | "artwork"
  | "recovery"
  | "calendar"
  | "model_download";
export const activityFamily = (kind: string): ActivityFamily => {
  if (kind === "artwork") return "artwork";
  if (kind === "calendar") return "calendar";
  if (kind === "model_download") return "model_download";
  if (kind.startsWith("recovery_")) return "recovery";
  return "import";
};
export const isActive = (job: Activity) =>
  ["queued", "running", "waiting"].includes(job.state);
export const needsAttention = (job: Activity) =>
  (job.state === "failed" || job.outcome === "partial") &&
  job.acknowledged_at_ms == null;
const bytes = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value >= 1024 * 1024 * 1024)
    return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(0)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${number.format(value)} B`;
};
const ACTIVITY_TITLES: Record<string, string> = {
  spotify_import: "Spotify import",
  spotify_collection: "Spotify background collection",
  listenbrainz_file: "ListenBrainz file import",
  listenbrainz_fetch: "ListenBrainz public fetch",
  calendar: "Recalculate assigned calendar",
  artwork: "Artwork downloads",
  model_download: "AI model download",
  recovery_backup: "Archive backup",
  recovery_export: "Archive export",
  recovery_verify: "Backup verification",
  recovery_inspect: "Backup inspection",
  recovery_restore: "Prepare archive restore",
};
const activityName = (job: Activity) => {
  if (job.kind === "calendar") return "Recalculate assigned calendar";
  if (job.filename) return job.filename;
  return lookupRecord(ACTIVITY_TITLES, job.kind) ?? sentenceCase(job.kind);
};
const STATE_LABELS: Record<string, string> = {
  queued: "Queued",
  running: "In progress",
  waiting: "Waiting to retry",
  completed: "Complete",
  failed: "Needs attention",
  cancelled: "Cancelled",
};
const stateLabel = (job: Activity) => {
  if (job.error_code === "artwork_paused") return "Paused";
  if (job.state === "completed") {
    if (job.outcome === "partial") return "Partially complete — review report";
    if (job.outcome === "no_music") return "No music found";
    return "Complete";
  }
  return lookupRecord(STATE_LABELS, job.state) ?? sentenceCase(job.state);
};
const ARTWORK_WAIT_PHASES: Record<string, string> = {
  artwork_provider_wait: "Waiting for an image provider",
  artwork_paused: "Paused",
  artwork_pacing: "Background download pacing",
  artwork_capacity_wait: "Waiting for the download slot",
};
const PHASE_LABELS: Record<string, string> = {
  receiving: "Receiving your files",
  inventory: "Finding files in the archive",
  counting: "Counting source rows across all files",
  processing: "Adding source rows to your archive",
  fetching: "Fetching listens from ListenBrainz",
  finished: "Report saved",
  queued: "Waiting for the server to start",
  preparing: "Preparing",
  artwork: "Saving missing album and artist images",
  downloading: "Downloading the model file",
  verifying: "Verifying the model checksum",
  creating_backup: "Creating backup",
  checking_backup: "Checking backup integrity",
  freezing_archive: "Freezing archive snapshot",
  writing_export: "Writing export file",
  isolated_restore: "Running isolated restore trial",
  inspecting_backup: "Inspecting backup package",
  validating_backup: "Validating backup package",
  preparing_access: "Preparing access credentials",
  publishing: "Publishing output",
};
export const phaseLabel = (job: Activity) => {
  if (job.kind === "artwork" && job.state === "waiting" && job.error_code) {
    return (
      lookupRecord(ARTWORK_WAIT_PHASES, job.error_code) ??
      "Waiting to resume artwork"
    );
  }
  return (
    lookupRecord(PHASE_LABELS, job.phase) ??
    (job.phase ? sentenceCase(job.phase) : "Server activity")
  );
};
export function StateBadge({ job }: { job: Activity }) {
  return (
    <span className={`state-badge ${job.state}`}>
      <Icon>
        {job.state === "completed"
          ? "check_circle"
          : job.state === "failed"
            ? "error_outline"
            : job.state === "cancelled"
              ? "cancel"
              : "schedule"}
      </Icon>
      {stateLabel(job)}
    </span>
  );
}
function progressText(
  job: Activity,
  family: ActivityFamily,
  eta: string,
): string {
  const preparingSpotify =
    job.kind === "spotify_import" &&
    ["receiving", "inventory", "counting"].includes(job.phase);
  if (preparingSpotify) {
    return "Total available after all files are counted";
  }
  if (family === "artwork") {
    return `${number.format(job.processed)} of ${number.format(job.expected_rows || 0)} images checked${eta}`;
  }
  if (family === "model_download") {
    if (job.expected_rows !== null) {
      return `${bytes(job.processed)} of ${bytes(job.expected_rows)} downloaded${eta}`;
    }
    return isActive(job)
      ? `${bytes(job.processed)} downloaded · ${phaseLabel(job)}…`
      : `${bytes(job.processed)} downloaded`;
  }
  if (family === "recovery") {
    if (job.expected_rows !== null) {
      return `${number.format(job.processed)} of ${number.format(job.expected_rows)} steps completed`;
    }
    return isActive(job) ? `${phaseLabel(job)}…` : phaseLabel(job);
  }
  if (family === "calendar") {
    if (job.expected_rows !== null) {
      return `${number.format(job.processed)} of ${number.format(job.expected_rows)} listens recalculated`;
    }
    return isActive(job)
      ? `${phaseLabel(job)}…`
      : `${number.format(job.processed)} listens recalculated`;
  }
  if (job.expected_rows !== null) {
    return `${number.format(job.processed)} of ${number.format(job.expected_rows)} processed`;
  }
  if (job.kind === "spotify_import") {
    return `${number.format(job.processed)} source rows processed · total unavailable: some files could not be counted`;
  }
  return isActive(job)
    ? `${phaseLabel(job)}… (${number.format(job.processed)} processed)`
    : `${number.format(job.processed)} source rows processed`;
}

export function Progress({ job }: { job: Activity }) {
  const sample = useRef({ processed: job.processed, at: Date.now(), rate: 0 });
  const [eta, setEta] = useState("");
  useEffect(() => {
    const now = Date.now();
    const elapsed = (now - sample.current.at) / 1000;
    if (job.processed > sample.current.processed && elapsed >= 1) {
      const instantRate = (job.processed - sample.current.processed) / elapsed;
      sample.current = {
        processed: job.processed,
        at: now,
        rate: sample.current.rate
          ? sample.current.rate * 0.65 + instantRate * 0.35
          : instantRate,
      };
    }
    if (!isActive(job) || job.kind !== "artwork" || !sample.current.rate) {
      setEta("");
      return;
    }
    const seconds = Math.ceil(
      Math.max(0, (job.expected_rows || 0) - job.processed) /
        sample.current.rate,
    );
    const minutes = Math.ceil(seconds / 60);
    setEta(
      minutes < 60
        ? ` · about ${minutes} min remaining`
        : ` · about ${Math.floor(minutes / 60)}h ${minutes % 60}m remaining`,
    );
  }, [job.kind, job.expected_rows, job.processed, job.state]);
  const family = activityFamily(job.kind);
  const preparingSpotify =
    job.kind === "spotify_import" &&
    ["receiving", "inventory", "counting"].includes(job.phase);
  const hasKnownTotal = job.expected_rows !== null && !preparingSpotify;
  const text = progressText(job, family, eta);
  return (
    <div className="activity-progress">
      {isActive(job) &&
        (hasKnownTotal ? (
          <progress
            aria-label={`${activityName(job)} progress`}
            max={Math.max(1, job.expected_rows || 0)}
            value={Math.min(job.processed, Math.max(1, job.expected_rows || 0))}
          />
        ) : (
          <div
            className="progress-indeterminate"
            role="progressbar"
            aria-label={`${activityName(job)} progress`}
            aria-valuetext={phaseLabel(job)}
          />
        ))}
      <small>{text}</small>
    </div>
  );
}
export function SidebarActivity({ job }: { job: Activity }) {
  return (
    <Link to={"/activities/" + job.id} className="sidebar-job">
      <span className="sidebar-job-heading">
        <Icon>{job.state === "waiting" ? "schedule" : "sync"}</Icon>
        <strong>{activityName(job)}</strong>
        <Icon>chevron_right</Icon>
      </span>
      <small>{phaseLabel(job)}</small>
      <Progress job={job} />
    </Link>
  );
}
export function ActivityMenu({
  jobs,
  work,
  error,
  loading,
}: {
  jobs: Activity[];
  work: ArtworkActivity;
  error: string;
  loading: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const active = jobs.filter(isActive);
  const count = active.length + (work.pending > 0 ? 1 : 0);
  const failures = jobs.some(needsAttention);

  function updatePosition() {
    if (!trigger.current || !panel.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const menuWidth = Math.min(380, window.innerWidth - 28);
    const triggerRightOffset = window.innerWidth - rect.right;
    const right = Math.max(
      14,
      Math.min(triggerRightOffset, window.innerWidth - menuWidth - 14),
    );
    const top = Math.max(rect.bottom + 8, 68);
    panel.current.style.right = `${right}px`;
    panel.current.style.top = `${top}px`;
    panel.current.style.maxHeight = `${Math.max(140, window.innerHeight - top - 16)}px`;
  }

  useEffect(() => {
    if (!open) return;
    const onResize = () => updatePosition();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="icon-button activity-trigger"
        aria-label={`Activities: ${count} active`}
        aria-expanded={open}
        popoverTarget="activity-menu"
        onClick={(event) => {
          event.currentTarget.focus();
          updatePosition();
        }}
      >
        <Icon>{count ? "sync" : "pending_actions"}</Icon>
        {count > 0 && (
          <span className="activity-trigger-count" aria-hidden="true">
            {count}
          </span>
        )}
        {(error || failures) && (
          <span
            className="activity-attention"
            aria-label="Activities need attention"
          />
        )}
      </button>
      <div
        popover="auto"
        id="activity-menu"
        ref={panel}
        className="activity-menu"
        role="region"
        aria-label="Current activities"
        onToggle={(event) => {
          const isOpen = event.newState === "open";
          setOpen(isOpen);
          if (isOpen) updatePosition();
        }}
        onClick={(event) => {
          if ((event.target as Element).closest("a"))
            panel.current?.hidePopover();
        }}
      >
        <div className="activity-menu-heading">
          <div className="activity-menu-title-group">
            <h2>Activities</h2>
            <p className="subtle activity-menu-status" role="status">
              {loading
                ? "Loading activities…"
                : count
                  ? `${count} in progress`
                  : "No activities running"}
            </p>
          </div>
          <Link to="/activities" className="activity-menu-view-all">
            View all<Icon>arrow_forward</Icon>
          </Link>
        </div>
        <ErrorText>{error}</ErrorText>
        <div className="activity-menu-list">
          {work.total > 0 && <ArtworkWork work={work} compact />}
          {active.map((job) => (
            <SidebarActivity key={job.id} job={job} />
          ))}
        </div>
        {failures && (
          <Link to="/activities" className="warning">
            Review failed activities<Icon>chevron_right</Icon>
          </Link>
        )}
        {!count && !loading && (
          <p className="activity-menu-empty">
            Open all activities for reports and completed work.
          </p>
        )}
      </div>
    </>
  );
}
type UnavailableFilter = "all" | "albums" | "artists";
const UNAVAILABLE_PAGE_SIZE = 20;

function UnavailableArtworkModal({
  jobId,
  onClose,
  onResolved,
}: {
  jobId?: string;
  onClose: () => void;
  onResolved?: () => void;
}) {
  const [kind, setKind] = useState<UnavailableFilter>("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<UnavailableArtworkPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [pickerTarget, setPickerTarget] =
    useState<UnavailableArtworkItem | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api
      .unavailableArtwork({
        kind,
        job_id: jobId,
        page,
        page_size: UNAVAILABLE_PAGE_SIZE,
      })
      .then((res) => {
        if (!active) return;
        if (page > 1 && res.items.length === 0 && res.total > 0) {
          setPage((p) => Math.max(1, p - 1));
          return;
        }
        setData(res);
      })
      .catch((e) => {
        if (!active) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [kind, jobId, page, reloadTick]);

  const artistsCount = data?.counts.artists ?? 0;
  const albumsCount = data?.counts.albums ?? 0;
  const allCount = artistsCount + albumsCount;
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / UNAVAILABLE_PAGE_SIZE));

  return (
    <>
      <Modal
        title="Unavailable artwork"
        close={onClose}
        className="unavailable-artwork-dialog"
      >
        <div className="modal-body unavailable-artwork-modal">
          <p className="subtle">
            Artists and albums without cached artwork. Choose{" "}
            <strong>Change artwork</strong> to search providers, upload a file,
            or save an image link.
          </p>
          <SegmentedControl
            value={kind}
            onChange={(next) => {
              setKind(next);
              setPage(1);
            }}
            ariaLabel="Filter unavailable artwork by type"
            options={[
              {
                value: "all",
                label: `All (${number.format(allCount)})`,
                shortLabel: `All (${number.format(allCount)})`,
              },
              {
                value: "albums",
                label: `Albums (${number.format(albumsCount)})`,
                shortLabel: `Albums (${number.format(albumsCount)})`,
              },
              {
                value: "artists",
                label: `Artists (${number.format(artistsCount)})`,
                shortLabel: `Artists (${number.format(artistsCount)})`,
              },
            ]}
          />
          <ErrorText>{error}</ErrorText>
          {loading && !data ? (
            <SkeletonCardList count={3} label="Loading unavailable artwork" />
          ) : !data || data.items.length === 0 ? (
            <p className="subtle">No unavailable artwork remaining.</p>
          ) : (
            <ul className="unavailable-artwork-list">
              {data.items.map((item) => (
                <li
                  key={`${item.kind}:${item.id}`}
                  className="unavailable-artwork-row"
                >
                  <div className="unavailable-artwork-meta">
                    <span className="unavailable-artwork-kind">
                      {item.kind === "artists" ? "Artist" : "Album"}
                    </span>
                    <div className="unavailable-artwork-text">
                      <Link
                        to={`/music/${item.kind}/${encodeURIComponent(item.id)}`}
                        className="unavailable-artwork-name"
                        onClick={onClose}
                      >
                        {item.name}
                      </Link>
                      {item.subtitle && (
                        <span className="unavailable-artwork-subtitle">
                          {item.subtitle}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary secondary button"
                    onClick={() => setPickerTarget(item)}
                  >
                    <Icon>image</Icon>
                    Change artwork
                  </button>
                </li>
              ))}
            </ul>
          )}
          {total > UNAVAILABLE_PAGE_SIZE && (
            <div className="unavailable-artwork-pagination">
              <span className="subtle">
                Page {number.format(page)} of {number.format(totalPages)}
              </span>
              <div className="connection-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={loading || page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={loading || page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          )}
          <div className="modal-footer">
            <span className="subtle">
              {number.format(total)}{" "}
              {total === 1 ? "item" : "items"} in this view
            </span>
            <button type="button" className="secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </Modal>
      {pickerTarget && (
        <ImagePickerModal
          kind={pickerTarget.kind === "artists" ? "artists" : "albums"}
          id={pickerTarget.id}
          entityName={pickerTarget.name}
          onClose={() => setPickerTarget(null)}
          onSaved={() => {
            const resolved = pickerTarget;
            setData((prev) => {
              if (!prev) return prev;
              const nextItems = prev.items.filter(
                (it) => !(it.kind === resolved.kind && it.id === resolved.id),
              );
              const nextCounts = {
                artists:
                  resolved.kind === "artists"
                    ? Math.max(0, prev.counts.artists - 1)
                    : prev.counts.artists,
                albums:
                  resolved.kind === "albums"
                    ? Math.max(0, prev.counts.albums - 1)
                    : prev.counts.albums,
              };
              const nextTotal =
                kind === "artists"
                  ? nextCounts.artists
                  : kind === "albums"
                    ? nextCounts.albums
                    : nextCounts.artists + nextCounts.albums;
              return {
                ...prev,
                items: nextItems,
                counts: nextCounts,
                total: nextTotal,
              };
            });
            setReloadTick((t) => t + 1);
            onResolved?.();
          }}
        />
      )}
    </>
  );
}

export function ArtworkWork({
  work,
  compact = false,
  onRefresh,
}: {
  work: ArtworkActivity;
  compact?: boolean;
  onRefresh?: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [unavailableCount, setUnavailableCount] = useState(0);
  const [unavailableTick, setUnavailableTick] = useState(0);
  const toast = useToast();

  const serverSync = work.serverSync;

  useEffect(() => {
    if (compact) return;
    const onChanged = () => setUnavailableTick((t) => t + 1);
    window.addEventListener("artwork-updated", onChanged);
    window.addEventListener("artwork-cache-changed", onChanged);
    return () => {
      window.removeEventListener("artwork-updated", onChanged);
      window.removeEventListener("artwork-cache-changed", onChanged);
    };
  }, [compact]);

  useEffect(() => {
    if (compact) return;
    let active = true;
    api
      .unavailableArtwork({ page_size: 1 })
      .then((res) => {
        if (active) setUnavailableCount(res.total);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    compact,
    work.failed,
    work.loaded,
    serverSync?.processed,
    unavailableTick,
  ]);

  if (compact && !work.total && !serverSync) return null;

  const hasUnavailable = work.failed > 0 || unavailableCount > 0;

  const handleBackfill = async () => {
    setBusy(true);
    try {
      await triggerArtworkBackfill(toast, onRefresh);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(msg, true);
    } finally {
      setBusy(false);
    }
  };

  const progress =
    work.total > 0 ? (
      <div className="activity-progress">
        {work.pending > 0 && (
          <progress
            aria-label="Artwork download progress"
            value={work.loaded + work.failed}
            max={work.total}
          />
        )}
        <small>
          {number.format(work.loaded)} saved · {number.format(work.pending)}{" "}
          remaining
          {work.deferred > 0
            ? ` (${number.format(work.deferred)} queued behind library sync)`
            : ""}
          {work.failed > 0
            ? " · " + number.format(work.failed) + " could not load"
            : ""}
        </small>
      </div>
    ) : null;

  return compact ? (
    <Link to="/activities" className="sidebar-job artwork-work">
      <span className="sidebar-job-heading">
        <Icon>
          {work.pending || serverSync ? "downloading" : "photo_library"}
        </Icon>
        <strong>
          {work.pending || serverSync
            ? "Downloading artwork"
            : "Artwork downloads"}
        </strong>
        <Icon>chevron_right</Icon>
      </span>
      {serverSync && !serverSync.paused && work.deferred > 0 && (
        <small>Browse fetches yielded to library sync</small>
      )}
      {progress}
    </Link>
  ) : (
    <article
      className="activity-row panel artwork-work"
      aria-label="Artwork downloads"
    >
      <div className="activity-symbol">
        <Icon>
          {work.pending || serverSync ? "downloading" : "photo_library"}
        </Icon>
      </div>
      <div className="activity-content">
        <div className="activity-row-heading">
          <strong>
            {work.pending || serverSync
              ? "Downloading artwork"
              : "Artwork downloads"}
          </strong>
          <span className="state-badge">
            {serverSync
              ? serverSync.paused
                ? "Library sync paused"
                : "Library sync active"
              : work.pending
                ? "In progress"
                : hasUnavailable
                  ? "Finished with unavailable images"
                  : "Complete"}
          </span>
        </div>
        <p>
          Artwork is saved locally and reused across your archive. You can also
          pick or upload custom images on any artist, album, or track page.
        </p>
        {serverSync && !serverSync.paused && (
          <div className="artwork-coordination-banner" role="status">
            <Icon>bolt</Icon>
            <span>
              <strong>Coordinated background queue:</strong> Library artwork
              sync is running
              {serverSync.expected
                ? ` (${number.format(serverSync.processed)} of ${number.format(serverSync.expected)})`
                : ""}
              . Browse-time fetches yield automatically to avoid provider rate
              limits.
            </span>
          </div>
        )}
        {progress}
        <div className="activity-actions">
          <button
            type="button"
            className="btn btn-secondary secondary button"
            disabled={busy}
            onClick={handleBackfill}
          >
            <Icon>refresh</Icon>
            {busy ? "Refreshing…" : "Refresh missing artwork"}
          </button>
          {hasUnavailable && (
            <button
              type="button"
              className="btn btn-secondary secondary button"
              onClick={() => setShowUnavailable(true)}
            >
              <Icon>broken_image</Icon>
              View unavailable images
              {unavailableCount > 0
                ? ` (${number.format(unavailableCount)})`
                : ""}
            </button>
          )}
          <Link to="/settings/images" className="btn btn-ghost button">
            <Icon>tune</Icon>Provider order
          </Link>
        </div>
      </div>
      {showUnavailable && (
        <UnavailableArtworkModal
          onClose={() => setShowUnavailable(false)}
          onResolved={() => {
            setUnavailableCount((c) => Math.max(0, c - 1));
            setUnavailableTick((t) => t + 1);
            void onRefresh?.();
          }}
        />
      )}
    </article>
  );
}
function ArtworkSchedule({ job }: { job: Activity }) {
  const remaining = Math.max(0, (job.expected_rows || 0) - job.processed);
  if (!remaining) return null;
  return (
    <p className="artwork-estimate">
      {number.format(remaining)} images remain
      {job.error_code === "artwork_paused" ? " after you resume" : ""}.{" "}
      Completion time depends on matching images and each source's request
      limits. Unavailable images are retried while other eligible images
      continue.
    </p>
  );
}
export function Activities({
  loading,
  jobs,
  artworkWork,
  error,
  path,
  preferences,
  refresh,
}: {
  loading: boolean;
  jobs: Activity[];
  artworkWork: ArtworkActivity;
  error: string;
  path: string;
  preferences: Preferences;
  refresh: () => Promise<void>;
}) {
  const id = path.startsWith("/activities/")
    ? path.slice("/activities/".length)
    : "";
  const [listPage, setListPage] = useState(0);
  const [kind, setKind] = useState("");
  const history = useLoad<Activity[]>(
    () => api.activities(listPage, kind),
    `${listPage}:${kind}`,
    !id && (!!listPage || !!kind),
    3000,
  );
  const visibleJobs = listPage || kind ? history.data || [] : jobs;
  const listLoading =
    listPage || kind ? history.loading && !history.data : loading;
  const listError = listPage || kind ? history.error : error;
  const collectionRuns = visibleJobs.filter(
    (j) =>
      j.kind === "spotify_collection" &&
      j.state === "completed" &&
      j.outcome !== "partial" &&
      !j.error_code,
  );
  const separateJobs = visibleJobs.filter((j) => !collectionRuns.includes(j));
  const [issuesPage, setIssuesPage] = useState(0);
  const detail = useLoad<ActivityDetail>(
    () => api.activity(id, issuesPage),
    `${id}:${issuesPage}`,
    !!id,
    2000,
  );
  const toast = useToast();
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showJobUnavailable, setShowJobUnavailable] = useState(false);
  const [jobUnavailableCount, setJobUnavailableCount] = useState<number | null>(
    null,
  );
  const [jobUnavailableTick, setJobUnavailableTick] = useState(0);
  const handleBackfill = async () => {
    setBusy(true);
    setActionError("");
    try {
      await triggerArtworkBackfill(toast, refresh);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setActionError(msg);
      toast(msg, true);
    } finally {
      setBusy(false);
    }
  };
  const acknowledgedIds = useRef<Set<string>>(new Set());
  useEffect(() => {
    setActionError("");
    setIssuesPage(0);
  }, [id]);
  const job = detail.data?.activity;
  useEffect(() => {
    setShowJobUnavailable(false);
    setJobUnavailableCount(null);
  }, [id]);
  useEffect(() => {
    if (job?.kind !== "artwork") return;
    const onChanged = () => setJobUnavailableTick((t) => t + 1);
    window.addEventListener("artwork-updated", onChanged);
    window.addEventListener("artwork-cache-changed", onChanged);
    return () => {
      window.removeEventListener("artwork-updated", onChanged);
      window.removeEventListener("artwork-cache-changed", onChanged);
    };
  }, [job?.kind]);
  useEffect(() => {
    if (!job || job.kind !== "artwork") {
      setJobUnavailableCount(null);
      return;
    }
    let active = true;
    api
      .unavailableArtwork({ job_id: job.id, page_size: 1 })
      .then((res) => {
        if (active) setJobUnavailableCount(res.total);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [job?.id, job?.kind, job?.skipped, jobUnavailableTick]);
  useEffect(() => {
    if (!job || !needsAttention(job) || acknowledgedIds.current.has(job.id)) {
      return;
    }
    acknowledgedIds.current.add(job.id);
    void api
      .acknowledgeActivity(job.id)
      .then(async () => {
        await refresh();
      })
      .catch(() => {
        acknowledgedIds.current.delete(job.id);
      });
  }, [job, refresh, detail]);
  const family = job ? activityFamily(job.kind) : "import";
  const DIAGNOSTIC_LABELS: Record<string, string> = {
    originals: "New original observations",
    variants: "New original variants",
    below_threshold: "Below-threshold music rows",
    added: "New listens",
    reconciled: "Reconciliations",
    duplicates: "Known source rows",
    invalid: "Invalid source rows",
    skipped: "Non-musical source rows",
    ambiguous: "Ambiguous matches",
  };
  const activityIcon = (kind: string) => {
    if (kind === "artwork") return "photo_library";
    if (kind === "calendar") return "calendar_month";
    if (kind === "spotify_collection") return "sync";
    if (kind === "model_download") return "download";
    if (kind === "recovery_backup") return "backup";
    if (kind === "recovery_export") return "file_download";
    if (kind === "recovery_verify" || kind === "recovery_inspect")
      return "verified";
    if (kind === "recovery_restore") return "restore";
    return "file_upload";
  };
  const unreadAttentionCount = jobs.filter(needsAttention).length;
  return (
    <>
      {!id && (
        <Heading title="Activities">
          Your imports, collection and calendar updates. Follow the progress or
          open a saved report.
        </Heading>
      )}
      <ErrorText>{error}</ErrorText>
      {id ? (
        <>
          <Link to="/activities" className="back-link button secondary">
            <Icon>arrow_back</Icon>All activities
          </Link>
          <ErrorText>{detail.error}</ErrorText>
          <ErrorText>{actionError}</ErrorText>
          {!detail.data && !detail.error && (
            <SkeletonCardList count={2} label="Loading activity report…" />
          )}
          {job && (
            <article className="panel padded activity-detail">
              <header className="activity-detail-heading">
                <div>
                  <div className="activity-report-title">
                    <h1>{activityName(job)}</h1>
                    <span role="status">
                      <StateBadge job={job} />
                    </span>
                  </div>
                </div>
              </header>
              <div className="activity-detail-status" role="status">
                <span>
                  {phaseLabel(job)} · Attempt {job.attempt}
                  {job.created_at_ms
                    ? ` · ${date(job.created_at_ms, preferences)}`
                    : ""}
                </span>
              </div>
              {job.kind === "artwork" && (
                <ArtworkProviderStatus
                  params={detail.data?.source_parameters}
                />
              )}
              <Progress job={job} />
              {family === "artwork" ? (
                <div className="activity-results">
                  <div>
                    <strong>{number.format(job.added)}</strong>
                    <span>Images saved</span>
                  </div>
                  <div>
                    <strong>{number.format(job.duplicates)}</strong>
                    <span>Already cached</span>
                  </div>
                  <div>
                    <strong>{number.format(job.skipped)}</strong>
                    <span>No image available</span>
                  </div>
                  <div>
                    <strong>
                      {number.format(
                        Math.max(0, (job.expected_rows || 0) - job.processed),
                      )}
                    </strong>
                    <span>Remaining</span>
                  </div>
                </div>
              ) : family === "calendar" ? (
                <div className="activity-results">
                  <div>
                    <strong>{number.format(job.processed)}</strong>
                    <span>Listens recalculated</span>
                  </div>
                  <div>
                    <strong>
                      {number.format(job.expected_rows ?? job.processed)}
                    </strong>
                    <span>Total listens</span>
                  </div>
                  <div>
                    <strong>{job.target_timezone || "Current"}</strong>
                    <span>Target timezone</span>
                  </div>
                  <div>
                    <strong>
                      {WEEKDAYS.at(job.target_week_start || 0) ?? "Monday"}
                    </strong>
                    <span>Week starts</span>
                  </div>
                </div>
              ) : family === "recovery" ? (
                <div className="activity-results">
                  <div>
                    <strong>{activityName(job)}</strong>
                    <span>Activity</span>
                  </div>
                  <div>
                    <strong>{stateLabel(job)}</strong>
                    <span>Status</span>
                  </div>
                  <div>
                    <strong>
                      {job.expected_rows !== null
                        ? `${number.format(job.processed)} of ${number.format(job.expected_rows)}`
                        : number.format(job.processed)}
                    </strong>
                    <span>Steps completed</span>
                  </div>
                  <div>
                    <strong>{number.format(job.attempt)}</strong>
                    <span>Attempt</span>
                  </div>
                </div>
              ) : family === "model_download" ? (
                <div className="activity-results">
                  <div>
                    <strong>{bytes(job.processed)}</strong>
                    <span>Downloaded</span>
                  </div>
                  <div>
                    <strong>
                      {job.expected_rows !== null
                        ? bytes(job.expected_rows)
                        : "Unknown"}
                    </strong>
                    <span>Model size</span>
                  </div>
                  <div>
                    <strong>{stateLabel(job)}</strong>
                    <span>Status</span>
                  </div>
                  <div>
                    <strong>{number.format(job.attempt)}</strong>
                    <span>Attempt</span>
                  </div>
                </div>
              ) : (
                <div className="activity-results">
                  <div>
                    <strong>{number.format(job.added)}</strong>
                    <span>New listens</span>
                  </div>
                  <div>
                    <strong>{number.format(job.duplicates)}</strong>
                    <span>Already present</span>
                  </div>
                  <div>
                    <strong>{number.format(job.reconciled)}</strong>
                    <span>Reconciled</span>
                  </div>
                  <div>
                    <strong>{number.format(job.invalid)}</strong>
                    <span>Invalid source rows</span>
                  </div>
                </div>
              )}
              {job.kind === "artwork" && (
                <>
                  <p>
                    Missing images are checked in the background using your
                    enabled providers. MusicBrainz and linked public sources
                    work independently of Spotify. No Spotify API requests are
                    made to retrieve images. Request limits and retry times are
                    respected separately for each source. You can close the
                    browser. Saved images, progress and your pause choice
                    survive application restarts.
                  </p>
                  <ArtworkSchedule job={job} />
                </>
              )}
              {job.state === "cancelled" && (
                <p className="subtle">
                  Cancellation requested. Any current file or network step
                  finishes safely before cleanup; saved progress and completed
                  copies are kept.
                </p>
              )}
              {job.target_timezone && (
                <p>
                  Requested calendar: {job.target_timezone} · week starts{" "}
                  {WEEKDAYS.at(job.target_week_start || 0) ?? "Monday"}
                </p>
              )}
              {!!(
                detail.data?.source_parameters ||
                job.kind === "spotify_import" ||
                job.error_code ||
                job.retry_at_ms
              ) && (
                <section className="activity-context">
                  <h3>About this activity</h3>
                  <SourceInterval params={detail.data?.source_parameters} />
                  {job.kind === "spotify_import" && (
                    <p>
                      {job.inventory_complete
                        ? "Inventory complete"
                        : "Inventory not yet complete"}
                      . Saved rows remain available after errors or
                      cancellation. Row counts and original counts are not
                      totals of new listens.
                    </p>
                  )}
                  {job.error_code && (
                    <p
                      className={
                        job.kind === "artwork" ? "subtle" : "form-error"
                      }
                    >
                      {job.error_code === "calendar_recalculation_failed" ||
                      job.kind.startsWith("listenbrainz_") ||
                      job.kind === "artwork" ||
                      job.kind === "model_download"
                        ? jobMessage(job.error_code)
                        : family === "recovery"
                          ? `${trimTrailingPeriods(job.error_code)}.`
                          : `Activity reported: ${trimTrailingPeriods(job.error_code)}.`}
                    </p>
                  )}
                  {job.retry_at_ms && (
                    <p>Next attempt: {date(job.retry_at_ms, preferences)}</p>
                  )}
                </section>
              )}
              {family === "import" && (
                <details className="activity-diagnostics">
                  <summary>Detailed counts</summary>
                  <dl className="diagnostics">
                    {(
                      [
                        "originals",
                        "variants",
                        "below_threshold",
                        "added",
                        "reconciled",
                        "duplicates",
                        "invalid",
                        "skipped",
                        "ambiguous",
                      ] as const
                    ).map((key) => (
                      <div key={key}>
                        <dt>
                          {lookupRecord(DIAGNOSTIC_LABELS, key) ?? key}
                        </dt>
                        <dd>{job[key]}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
              {(isActive(job) ||
                [
                  "calendar",
                  "spotify_import",
                  "listenbrainz_file",
                  "listenbrainz_fetch",
                  "artwork",
                  "model_download",
                ].includes(job.kind)) && (
                <div className="connection-actions">
                  {(isActive(job)
                    ? job.kind === "artwork"
                      ? [
                          job.error_code === "artwork_paused"
                            ? "resume"
                            : "pause",
                          "cancel",
                        ]
                      : ["cancel"]
                    : ["failed", "cancelled"].includes(job.state) ||
                        (job.outcome === "partial" &&
                          job.kind !== "listenbrainz_fetch")
                      ? ["retry"]
                      : []
                  ).map((action) => (
                    <button
                      key={action}
                      className="secondary"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setActionError("");
                        try {
                          await api.activityAction(job.id, action);
                          if (action === "cancel") void refresh();
                          else await refresh();
                          toast(
                            action === "pause"
                              ? "Artwork downloads paused. Saved progress is kept."
                              : action === "resume"
                                ? "Artwork downloads resumed from saved progress."
                                : action === "cancel"
                                  ? "Cancellation requested. Confirmed changes remain saved."
                                  : "Activity queued again. Confirmed rows will not be repeated.",
                          );
                        } catch (e) {
                          setActionError(
                            e instanceof Error ? e.message : String(e),
                          );
                          toast(
                            e instanceof Error ? e.message : String(e),
                            true,
                          );
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      {action === "pause"
                        ? "Pause downloads"
                        : action === "resume"
                          ? "Resume downloads"
                          : action === "cancel"
                            ? job.kind === "artwork"
                              ? "Cancel downloads"
                              : job.kind === "calendar"
                                ? "Cancel recalculation"
                                : job.kind === "spotify_import" ||
                                    job.kind.startsWith("listenbrainz_")
                                  ? "Cancel import"
                                  : "Cancel activity"
                            : job.kind === "artwork"
                              ? "Resume downloads"
                              : job.kind === "calendar"
                                ? "Retry recalculation"
                                : job.kind === "model_download"
                                  ? "Retry download"
                                  : "Retry import"}
                    </button>
                  ))}
                  {job.kind === "artwork" && !isActive(job) && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={handleBackfill}
                    >
                      Refresh missing artwork
                    </button>
                  )}
                  {job.kind === "artwork" &&
                    (job.skipped > 0 || (jobUnavailableCount ?? 0) > 0) && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setShowJobUnavailable(true)}
                      >
                        View unavailable images
                        {jobUnavailableCount !== null &&
                        jobUnavailableCount > 0
                          ? ` (${number.format(jobUnavailableCount)})`
                          : ""}
                      </button>
                    )}
                </div>
              )}
              {showJobUnavailable && job.kind === "artwork" && (
                <UnavailableArtworkModal
                  jobId={job.id}
                  onClose={() => setShowJobUnavailable(false)}
                  onResolved={() => {
                    setJobUnavailableCount((c) =>
                      c !== null ? Math.max(0, c - 1) : null,
                    );
                    setJobUnavailableTick((t) => t + 1);
                    void refresh();
                  }}
                />
              )}
              {detail.data && detail.data.issues?.length > 0 && (
                <div>
                  <h3>Invalid source rows (page {issuesPage + 1})</h3>
                  <div className="connection-actions">
                    <button
                      className="secondary"
                      disabled={issuesPage === 0}
                      onClick={() => setIssuesPage((p) => p - 1)}
                    >
                      Previous errors
                    </button>
                    <button
                      className="secondary"
                      disabled={(issuesPage + 1) * 100 >= job.invalid}
                      onClick={() => setIssuesPage((p) => p + 1)}
                    >
                      Next errors
                    </button>
                  </div>
                  {detail.data.issues.map((issue) => (
                    <p key={`${issue.member}:${issue.row_number}`}>
                      {issue.member}, row {issue.row_number}: {issue.reason}
                    </p>
                  ))}
                </div>
              )}
              {family === "import" &&
                detail.data &&
                detail.data.members.length > 0 && (
                  <section className="activity-files">
                    <h3>Files in this activity</h3>
                    <p>
                      Files discovered:{" "}
                      {
                        detail.data.members.filter(
                          (m) => m.kind !== "directory",
                        ).length
                      }
                      . Processed:{" "}
                      {
                        detail.data.members.filter((m) =>
                          ["completed", "partial"].includes(m.state),
                        ).length
                      }
                      . Excluded:{" "}
                      {
                        detail.data.members.filter(
                          (m) =>
                            m.state === "excluded" && m.kind !== "directory",
                        ).length
                      }
                      . Failed:{" "}
                      {
                        detail.data.members.filter((m) => m.state === "failed")
                          .length
                      }
                      . Still to process:{" "}
                      {
                        detail.data.members.filter((m) =>
                          ["pending", "received", "processing"].includes(
                            m.state,
                          ),
                        ).length
                      }
                      .
                    </p>
                  </section>
                )}
              {family === "import" &&
                detail.data?.members.map((member, index) => (
                  <div className="job" key={`${index}:${member.member}`}>
                    <strong>{member.member}</strong>
                    <span>
                      {member.kind} · {member.state} · {member.processed}{" "}
                      processed
                      {member.expected_rows === null
                        ? " · total unknown"
                        : ` of ${member.expected_rows}`}
                    </span>
                    <p>
                      {member.originals} new originals | {member.variants} new
                      variants | {member.duplicates} known rows | {member.added}{" "}
                      new listens | {member.reconciled} reconciled |{" "}
                      {member.invalid} invalid | {member.skipped} non-music |{" "}
                      {member.below_threshold} below threshold
                    </p>
                    {member.error_code && (
                      <p className="form-error">{member.error_code}</p>
                    )}
                  </div>
                ))}
              {job.kind.startsWith("listenbrainz_") && (
                <ListenBrainzOriginals key={job.id} id={job.id} />
              )}
            </article>
          )}
        </>
      ) : (
        <div className="activities-panel">
          <div className="activities-summary" hidden={loading}>
            <div>
              <Icon>pending_actions</Icon>
              <strong>
                {jobs.filter(isActive).length +
                  (artworkWork.pending > 0 ? 1 : 0)}
              </strong>
              <span>In progress</span>
            </div>
            <div>
              <Icon>error_outline</Icon>
              <strong>{unreadAttentionCount}</strong>
              <span>To review</span>
            </div>
            <p>
              From the latest {jobs.length} activities. Open a report for saved
              results and recovery actions.
            </p>
          </div>
          <ArtworkWork work={artworkWork} onRefresh={refresh} />
          <div className="activities-toolbar">
            <h2>Activity history</h2>
            <div className="activities-toolbar-actions">
              {unreadAttentionCount > 0 && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setActionError("");
                    try {
                      await api.acknowledgeAllActivities();
                      await refresh();
                      toast("All failed activities marked as read.");
                    } catch (e) {
                      const msg = e instanceof Error ? e.message : String(e);
                      setActionError(msg);
                      toast(msg, true);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Mark all as read
                </button>
              )}
              <label>
                <span className="visually-hidden">Activity type</span>
                <Select
                  aria-label="Activity type"
                  value={kind}
                  onChange={(value) => {
                    setKind(value);
                    setListPage(0);
                  }}
                >
                  <option value="">All activities</option>
                  <option value="spotify_import">Spotify imports</option>
                  <option value="spotify_collection">Spotify collection</option>
                  <option value="listenbrainz_file">
                    ListenBrainz file imports
                  </option>
                  <option value="listenbrainz_fetch">
                    ListenBrainz public fetches
                  </option>
                  <option value="calendar">Calendar</option>
                  <option value="artwork">Artwork downloads</option>
                  <option value="recovery_backup">Archive backups</option>
                  <option value="recovery_export">Archive exports</option>
                  <option value="recovery_verify">Backup verifications</option>
                  <option value="recovery_restore">Archive restores</option>
                  <option value="model_download">AI model downloads</option>
                </Select>
              </label>
            </div>
          </div>
          <ErrorText>{history.error}</ErrorText>
          {listLoading ? (
            <SkeletonCardList count={3} label="Loading activities…" />
          ) : visibleJobs.length ? (
            <div className="activities-list">
              {separateJobs.map((job) => {
                const rowFamily = activityFamily(job.kind);
                return (
                  <article
                    className={
                      "activity-row panel " + (isActive(job) ? "is-active" : "")
                    }
                    key={job.id}
                  >
                    <div className="activity-symbol">
                      <Icon>{activityIcon(job.kind)}</Icon>
                    </div>
                    <div className="activity-content">
                      <div className="activity-row-heading">
                        <Link
                          to={`/activities/${job.id}`}
                          className="activity-row-link"
                        >
                          <strong>{activityName(job)}</strong>
                        </Link>
                        <StateBadge job={job} />
                      </div>
                      <p>{phaseLabel(job)}</p>
                      <Progress job={job} />
                      {!isActive(job) && rowFamily === "artwork" && (
                        <small>
                          {number.format(job.added)} images saved ·{" "}
                          {number.format(job.duplicates)} already cached ·{" "}
                          {number.format(job.skipped)} unavailable
                        </small>
                      )}
                      {!isActive(job) && rowFamily === "import" && (
                        <small>
                          {number.format(job.added)} new listens ·{" "}
                          {number.format(job.duplicates)} already present ·{" "}
                          {number.format(job.invalid)} invalid rows
                        </small>
                      )}
                      {job.error_code && (
                        <p className="form-error">
                          {job.kind === "artwork" ||
                          job.kind.startsWith("listenbrainz_") ||
                          job.kind === "model_download" ||
                          job.error_code === "calendar_recalculation_failed"
                            ? jobMessage(job.error_code)
                            : `${trimTrailingPeriods(job.error_code)}. Open the report for details and available actions.`}
                        </p>
                      )}
                      {job.retry_at_ms && (
                        <p>Next attempt: {date(job.retry_at_ms, preferences)}</p>
                      )}
                    </div>
                    <div className="activity-row-actions">
                      {isActive(job) && (
                        <button
                          className="secondary icon-button activity-cancel"
                          aria-label={`Cancel ${activityName(job)}`}
                          title="Cancel activity"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setActionError("");
                            try {
                              await api.activityAction(job.id, "cancel");
                              await refresh();
                              toast(
                                "Cancellation requested. Saved progress is kept; the current step stops at a safe boundary.",
                              );
                            } catch (error) {
                              toast(
                                error instanceof Error
                                  ? error.message
                                  : String(error),
                                true,
                              );
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          <Icon>close</Icon>
                        </button>
                      )}
                      <span className="activity-open" aria-hidden="true">
                        <Icon>arrow_forward</Icon>
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            !listError && (
              <div className="empty activity-empty">
                <Icon>task_alt</Icon>
                <h2>
                  {artworkWork.total
                    ? "No other activities"
                    : "No activities to show"}
                </h2>
                <p>
                  Imports, collection and calendar changes leave a saved report
                  here. You can leave the page while the server works.
                </p>
                <Link to="/import" className="button secondary">
                  Import listening history
                </Link>
                <Link to="/settings/data">
                  Earlier import reports in Data &amp; recovery
                </Link>
              </div>
            )
          )}
          {!!collectionRuns.length && (
            <details className="panel collection-runs">
              <summary>
                <Icon>sync</Icon>
                <span>
                  <strong>Spotify background collection</strong>
                  <small>
                    {collectionRuns.length} completed runs on this page ·{" "}
                    {number.format(
                      collectionRuns.reduce((sum, j) => sum + j.added, 0),
                    )}{" "}
                    new listens
                  </small>
                </span>
                <Icon>expand_more</Icon>
              </summary>
              <div>
                {collectionRuns.map((job) => (
                  <Link
                    key={job.id}
                    to={`/activities/${job.id}`}
                    className="collection-run"
                  >
                    <time
                      dateTime={
                        job.created_at_ms
                          ? new Date(job.created_at_ms).toISOString()
                          : undefined
                      }
                    >
                      {job.created_at_ms
                        ? date(job.created_at_ms, preferences)
                        : "Open collection report"}
                    </time>
                    <span>
                      {number.format(job.added)} new listens ·{" "}
                      {number.format(job.processed)} processed
                    </span>
                    <Icon>chevron_right</Icon>
                  </Link>
                ))}
              </div>
            </details>
          )}
          <div className="connection-actions">
            <button
              className="secondary"
              disabled={listPage === 0}
              onClick={() => setListPage((p) => p - 1)}
            >
              Previous activities
            </button>
            <span>Page {listPage + 1}</span>
            <button
              className="secondary"
              disabled={visibleJobs.length < 100}
              onClick={() => setListPage((p) => p + 1)}
            >
              Next activities
            </button>
          </div>
        </div>
      )}
    </>
  );
}
