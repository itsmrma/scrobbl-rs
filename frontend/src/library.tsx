import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import type {
  Activity,
  ActivityDetail,
  ActivityMember,
  ImportLimits,
  NowPlaying,
  Preferences,
  SpotifyStatus,
} from "./generated";
import { api } from "./api";
import {
  Cover,
  duration,
  ErrorText,
  Heading,
  Icon,
  number,
  useToast,
} from "./ui";
import { useLoad } from "./load";
import { Link } from "./navigation";
import { musicLink } from "./selection";
import { ListenBrainzImport } from "./listenbrainz";
import { phaseLabel, Progress, StateBadge } from "./activities";
import { triggerArtworkBackfill } from "./artwork-activity";
import { isBool, useBrowserPreference } from "./preferences";
import {
  MusicPageSkeleton,
  SkeletonBlock,
  SkeletonList,
  SkeletonPlayback,
} from "./skeleton";

export const NowContext = createContext<{
  data: NowPlaying | null;
  error: string;
  loading: boolean;
}>({
  data: null,
  error: "",
  loading: true,
});
export function useNowPlaying() {
  return useContext(NowContext);
}
export function NowPlayingProvider({
  status,
  statusError,
  children,
}: {
  status: SpotifyStatus | null;
  statusError: string;
  children: ReactNode;
}) {
  const [artRev, setArtRev] = useState(0);
  useEffect(() => {
    const bump = () => setArtRev((v) => v + 1);
    window.addEventListener("artwork-updated", bump);
    return () => window.removeEventListener("artwork-updated", bump);
  }, []);
  const enabled =
    !!status?.connected && (status?.now_playing_seconds ?? 30) > 0;
  const { data, error, loading } = useLoad<NowPlaying | null>(
    api.nowPlaying,
    `now:${enabled}:${artRev}`,
    enabled,
    (status?.now_playing_seconds || 30) * 1000,
    true,
  );
  return (
    <NowContext
      value={{
        data: status?.connected ? data : null,
        error: statusError || (status?.connected ? error : ""),
        loading: !status ? !statusError : status.connected && loading && !data,
      }}
    >
      {children}
    </NowContext>
  );
}
export function NowPlayingPage() {
  const { data, error, loading } = useContext(NowContext);
  return (
    <>
      <Link className="back-link" to="/dashboard">
        <Icon>arrow_back</Icon>Overview
      </Link>
      <ErrorText>{error}</ErrorText>
      {loading ? (
        <MusicPageSkeleton label="Loading now playing…" />
      ) : data ? (
        <>
          <div className="music-heading">
            <Cover url={data.cover_url} large hero />
            <Heading title={data.title}>
              Track by {data.artists.map((artist) => artist.name).join(", ")}
            </Heading>
            <div className="music-personal">
              <a
                className="spotify-attribution"
                href={data.spotify_url}
                target="_blank"
                rel="noreferrer"
              >
                View on Spotify<Icon>open_in_new</Icon>
              </a>
            </div>
          </div>
          <article className="panel padded">
            <h2>Playing now</h2>
            <p>{data.album || "Album not reported"}</p>
            {data.track_id ? (
              <Link
                className="button secondary"
                to={musicLink("tracks", data.track_id)}
              >
                Open track history<Icon>arrow_forward</Icon>
              </Link>
            ) : (
              <p>
                This track has not been collected in your archive yet. Its
                listening history will appear after collection.
              </p>
            )}
          </article>
        </>
      ) : (
        !error && (
          <Heading title="Nothing playing">
            Start a track on Spotify to see it here.
          </Heading>
        )
      )}
    </>
  );
}
export function Now({
  status,
  paused = false,
}: {
  status: SpotifyStatus | null;
  paused?: boolean;
}) {
  const { data, error, loading } = useContext(NowContext);
  const [expanded, setExpanded] = useState(false);
  const [mobileMinimized, setMobileMinimized] = useBrowserPreference(
    "now-playing-minimized",
    false,
    isBool,
  );
  const [clock, setClock] = useState(Date.now());
  const titleText = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const mobile = matchMedia("(max-width: 600px)");
    const resetDesktopState = () => {
      if (!mobile.matches) setMobileMinimized(false);
    };
    mobile.addEventListener("change", resetDesktopState);
    return () => mobile.removeEventListener("change", resetDesktopState);
  }, []);
  useLayoutEffect(() => {
    const text = titleText.current;
    const container = text?.parentElement;
    if (!text || !container) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    const update = () => {
      animation?.cancel();
      const distance = text.scrollWidth - container.clientWidth;
      if (reduced.matches || !container.clientWidth || distance < 1) return;
      const end = `translateX(-${distance}px)`;
      animation = text.animate(
        [
          { transform: "translateX(0)", offset: 0 },
          { transform: "translateX(0)", offset: 0.1 },
          { transform: end, offset: 0.45 },
          { transform: end, offset: 0.55 },
          { transform: "translateX(0)", offset: 0.9 },
          { transform: "translateX(0)", offset: 1 },
        ],
        {
          duration: Math.max(5000, Math.min(30000, 2000 + distance * 80)),
          iterations: Infinity,
          easing: "linear",
        },
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(text);
    observer.observe(container);
    reduced.addEventListener("change", update);
    update();
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", update);
      animation?.cancel();
    };
  }, [data?.title]);
  useEffect(() => {
    if (!data || paused) return;
    setClock(Date.now());
    const timer = setInterval(() => {
      if (!document.hidden) setClock(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [data, paused]);
  const progress =
    data?.progress_ms == null
      ? null
      : Math.min(
          data.duration_ms ?? Infinity,
          data.progress_ms + Math.max(0, clock - data.response_received_at_ms),
        );
  if (loading) return <SkeletonPlayback />;
  return (
    <div
      className={`sidebar-now ${data ? "is-playing" : "is-idle"} ${expanded && data?.cover_url ? "artwork-expanded" : ""} ${mobileMinimized ? "mobile-minimized" : ""}`}
      aria-label="Now playing"
    >
      <button
        type="button"
        className="now-section-toggle"
        aria-label={
          mobileMinimized ? "Expand now playing" : "Collapse now playing"
        }
        aria-expanded={!mobileMinimized}
        onClick={() => setMobileMinimized(!mobileMinimized)}
      >
        <Icon>{mobileMinimized ? "expand_more" : "expand_less"}</Icon>
      </button>
      <div
        className={`now-details${mobileMinimized ? " mobile-minimized" : ""}`}
      >
        <Cover url={data?.cover_url} />
        {data?.cover_url && (
          <button
            type="button"
            className="icon-button now-expand-toggle nav-copy"
            aria-label={
              expanded
                ? "Collapse now playing artwork"
                : "Expand now playing artwork"
            }
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <Icon>{expanded ? "expand_more" : "expand_less"}</Icon>
          </button>
        )}
        <div
          className="now-artwork-expansion nav-copy"
          aria-hidden={!expanded || !data?.cover_url}
          inert={!expanded || !data?.cover_url}
        >
          <div>{data?.cover_url && <Cover url={data.cover_url} large />}</div>
        </div>
        <div className="nav-copy playback-copy">
          <small>
            {error
              ? "Playback unavailable"
              : data
                ? "Listening on Spotify"
                : "Now playing"}
          </small>
          {data ? (
            <>
              <Link
                className="playback-title"
                to={
                  data.track_id
                    ? musicLink("tracks", data.track_id)
                    : "/music/now-playing"
                }
              >
                <span
                  className="playback-title-text"
                  ref={titleText}
                  title={data.title}
                >
                  {data.title}
                </span>
              </Link>
              <span>{data.artists.map((a) => a.name).join(", ")}</span>
            </>
          ) : (
            <span>
              {status?.connected
                ? "Nothing playing"
                : "Connect Spotify in Settings"}
            </span>
          )}
        </div>
        {data && (
          <div className="sidebar-playback nav-copy">
            {progress !== null && data.duration_ms && (
              <progress
                aria-label="Playback progress"
                value={progress}
                max={data.duration_ms}
              />
            )}
            <div className="playback-time">
              <span>{duration(progress)}</span>
              <Icon>graphic_eq</Icon>
              <span>{duration(data.duration_ms)}</span>
            </div>
          </div>
        )}
      </div>
      <span className="collapsed-label">
        {data
          ? `${data.title} · ${data.artists.map((a) => a.name).join(", ")}`
          : "Nothing playing"}
      </span>
    </div>
  );
}

export type SyncStatus = "active" | "syncing" | "error" | "idle";

export function getSyncStatus(
  status: SpotifyStatus | null,
  nowError: string,
  isPlaying: boolean,
): { status: SyncStatus; label: string; tooltip: string } {
  if (
    status?.last_error ||
    status?.now_playing_error ||
    (nowError && status?.connected) ||
    status?.connection === "action_required"
  ) {
    return {
      status: "error",
      label: "Sync error",
      tooltip:
        status?.last_error ||
        status?.now_playing_error ||
        nowError ||
        "Spotify needs your attention",
    };
  }
  if (status?.retry_at_ms && status.retry_at_ms > Date.now()) {
    return {
      status: "syncing",
      label: "Waiting",
      tooltip: "Requests temporarily paused by Spotify",
    };
  }
  if (status?.connected) {
    if (isPlaying) {
      return {
        status: "active",
        label: "Live",
        tooltip: "Playing and tracked on Spotify",
      };
    }
    return {
      status: "active",
      label: "Ready",
      tooltip: "Connected to Spotify, waiting for playback",
    };
  }
  return {
    status: "idle",
    label: "Not connected",
    tooltip: "Spotify not connected",
  };
}

export function NowPlayingWidget({ status }: { status: SpotifyStatus | null }) {
  const { data, error, loading } = useContext(NowContext);
  const [clock, setClock] = useState(Date.now());

  useEffect(() => {
    if (!data) return;
    setClock(Date.now());
    const timer = setInterval(() => {
      if (!document.hidden) setClock(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [data]);

  const isPlaying = data != null;
  const sync = getSyncStatus(status, error, isPlaying);

  const progress =
    data?.progress_ms == null
      ? null
      : Math.min(
          data.duration_ms ?? Infinity,
          data.progress_ms + Math.max(0, clock - data.response_received_at_ms),
        );

  return (
    <article
      className={`panel padded widget-now-playing ${isPlaying ? "is-playing" : "is-resting"}`}
      aria-label="Now playing"
    >
      <div className="panel-title">
        <h2>Now playing</h2>
        <div className="panel-actions">
          <div
            className={`sync-status-badge status-${sync.status}`}
            title={sync.tooltip}
            aria-label={`Sync status: ${sync.label}`}
          >
            <span className="sync-status-dot" aria-hidden="true" />
            <span className="sync-status-text">{sync.label}</span>
          </div>
          {data?.spotify_url && (
            <a
              href={data.spotify_url}
              target="_blank"
              rel="noreferrer"
              className="icon-button now-external-link"
              title="Open on Spotify"
              aria-label="Open on Spotify"
            >
              <Icon>open_in_new</Icon>
            </a>
          )}
        </div>
      </div>

      {loading && !data && status?.connected ? (
        <div className="now-playing-skeleton">
          <SkeletonBlock width={104} height={104} borderRadius={8} />
          <div className="now-playing-skeleton-meta">
            <SkeletonBlock width="70%" height={16} borderRadius={4} />
            <SkeletonBlock width="45%" height={14} borderRadius={4} />
            <SkeletonBlock width="90%" height={8} borderRadius={4} />
          </div>
        </div>
      ) : data ? (
        <div className="now-playing-active">
          <div className="now-playing-cover-wrap">
            <Cover url={data.cover_url} large />
          </div>
          <div className="now-playing-meta">
            <Link
              className="now-playing-title"
              to={
                data.track_id
                  ? musicLink("tracks", data.track_id)
                  : "/music/now-playing"
              }
              aria-label={data.title}
            >
              <span title={data.title}>{data.title}</span>
            </Link>
            <div className="now-playing-artists">
              {data.artists.map((artist, idx) => (
                <span key={artist.id || artist.name}>
                  {idx > 0 && ", "}
                  {artist.id ? (
                    <Link to={musicLink("artists", artist.id)}>
                      {artist.name}
                    </Link>
                  ) : (
                    artist.name
                  )}
                </span>
              ))}
            </div>
            {data.album && (
              <div className="now-playing-album" title={data.album}>
                {data.album}
              </div>
            )}
          </div>
          <div className="now-playing-progress-wrap">
            <progress
              className="now-playing-progress-bar"
              aria-label="Playback progress"
              value={progress ?? 0}
              max={data.duration_ms ?? 100}
            />
            <div className="now-playing-timestamps">
              <span>{duration(progress)}</span>
              <span>{duration(data.duration_ms)}</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="now-playing-resting">
          <div className="now-playing-resting-icon" aria-hidden="true">
            <Icon>music_note</Icon>
          </div>
          <div className="now-playing-resting-content">
            <p className="now-playing-resting-title">No recent playback</p>
            <p className="now-playing-resting-subtitle">
              {status?.connected
                ? "Play a track on Spotify to follow it live."
                : "Connect Spotify to see live playback."}
            </p>
          </div>
        </div>
      )}
    </article>
  );
}

const memberParts = (name: string) => {
  const match = /^(?:\d+: )?(.+?) \/ \[(\d+)\] (.*)$/.exec(name);
  if (!match) return { archive: "", order: Infinity, path: name, file: name };
  const path = match[3];
  return {
    archive: match[1],
    order: Number(match[2]),
    path,
    file: path.replace(/\/$/, "").split("/").pop() || path,
  };
};

function ImportResult({
  job,
  members,
}: {
  job: Activity;
  members?: ActivityMember[];
}) {
  const parsed = (members || [])
    .map((member) => ({ member, ...memberParts(member.member) }))
    .sort((a, b) => a.order - b.order);
  const included = parsed.filter((m) => m.member.state !== "excluded");
  const excluded = parsed.filter((m) => m.member.state === "excluded");
  const archives = [...new Set(parsed.map((m) => m.archive).filter(Boolean))];
  const stats: [string, number][] = [
    ["Added", job.added],
    ["Already present", job.duplicates],
    ["Reconciled", job.reconciled],
    ["New originals", job.originals],
    ["New variants", job.variants],
    ["Non-music skipped", job.skipped],
    ["Below threshold", job.below_threshold],
    ["Invalid", job.invalid],
  ];
  return (
    <section id="import-result" className="import-result" role="status">
      <div className="import-result-heading">
        <h3>
          {job.outcome === "complete"
            ? "Import complete"
            : job.outcome === "no_music"
              ? "No music found"
              : `Import ${job.outcome || job.state}`}
        </h3>
        <StateBadge job={job} />
      </div>
      <p className="import-result-phase">{phaseLabel(job)}</p>
      <Progress job={job} />
      <dl className="activity-results import-stats">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{number.format(value)}</dd>
          </div>
        ))}
      </dl>
      <p className="import-result-note">
        Row and original counts describe source coverage; they are not a sum of
        new listens.
      </p>
      {job.ambiguous > 0 && (
        <p className="warning">
          {job.ambiguous} ambiguous matches were kept separate.
        </p>
      )}
      {included.length > 0 && (
        <div className="import-files">
          <h4>
            Files
            {archives.length === 1 && <small>{archives[0]}</small>}
          </h4>
          <ul>
            {included.map(({ member, file, path, archive }) => (
              <li key={member.member} title={path}>
                <div className="import-file-main">
                  <strong>{file}</strong>
                  <small>
                    {number.format(member.processed)} /{" "}
                    {member.expected_rows === null
                      ? "unknown"
                      : number.format(member.expected_rows)}{" "}
                    rows
                    {archives.length > 1 && archive ? ` · ${archive}` : ""}
                  </small>
                  {member.error_code && (
                    <p className="form-error">{member.error_code}</p>
                  )}
                </div>
                <span
                  className={`state-badge ${
                    member.state === "completed"
                      ? "completed"
                      : member.state === "failed"
                        ? "failed"
                        : member.state === "processing"
                          ? "waiting"
                          : ""
                  }`}
                >
                  {member.state}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {excluded.length > 0 && (
        <details className="import-excluded">
          <summary>
            {excluded.length} {excluded.length === 1 ? "item" : "items"} left
            out
          </summary>
          <ul>
            {excluded.map(({ member, path }) => (
              <li key={member.member}>
                <span>{path}</span>
                <small>{member.kind}</small>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="import-result-actions">
        <Link className="button secondary" to={`/activities/${job.id}`}>
          Open full saved report and retry controls
        </Link>
        <Link className="button primary" to="/dashboard">
          Explore your archive
        </Link>
      </div>
    </section>
  );
}

export function ImportPage({
  refresh,
  visible,
  preferences,
}: {
  refresh: () => Promise<void>;
  visible: boolean;
  preferences: Preferences;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState("");
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const limits = useLoad<ImportLimits>(api.importLimits, "limits", visible);
  const report = useLoad<ActivityDetail>(
    () => api.activity(jobId),
    `${jobId}:${version}`,
    !!jobId,
    1000,
  );
  const toast = useToast();
  const job = report.data?.activity;
  const lastState = useRef("");
  function selectFiles(selection: File[]) {
    if (busy) return;
    if (selection.some((file) => !/\.(zip|json)$/i.test(file.name))) {
      setError(
        "Choose a Spotify history ZIP or JSON files. Other file types cannot be imported.",
      );
      return;
    }
    if (
      limits.data &&
      selection.reduce((size, file) => size + file.size, 0) >
        limits.data.upload_bytes
    ) {
      setError(
        "This selection exceeds the server upload limit. Choose fewer files or a smaller ZIP.",
      );
      return;
    }
    setFiles(selection);
    setError("");
  }
  useEffect(() => {
    if (!job) return;
    const state = `${job.id}:${job.state}:${job.outcome}`;
    if (lastState.current === state) return;
    lastState.current = state;
    if (["completed", "failed"].includes(job.state)) {
      toast(
        job.outcome === "complete"
          ? "Import complete. Report saved in Activities."
          : `Import ${job.outcome || job.state}. Open the saved report for details.`,
        job.outcome === "error",
      );
      void refresh();
    }
  }, [job?.id, job?.state, job?.outcome]);
  return (
    <>
      <Heading title="Import your listening history">
        Add your Spotify Extended Streaming History or ListenBrainz archive.
      </Heading>
      <div className="two-column">
        <article className="panel padded">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              setJobId("");
              try {
                const form = new FormData();
                if (files) for (const file of files) form.append("files", file);
                const result = await api.importSpotify(form);
                setJobId(result.job_id);
                setVersion((v) => v + 1);
                toast(
                  "Files received. Processing continues on the server; you can close this page.",
                );
                await refresh();
              } catch (e) {
                const message = `${e instanceof Error ? e.message : e} Check Activities: a lost connection does not prove processing failed. Sending the complete upload again is safe.`;
                setError(message);
                toast(message, true);
                await refresh();
              } finally {
                setBusy(false);
              }
            }}
          >
            <div
              id="spotify-dropzone"
              className={`upload-dropzone ${dragging ? "dragging" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                if (!busy) {
                  e.dataTransfer.dropEffect = "copy";
                  setDragging(true);
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                  setDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                selectFiles(Array.from(e.dataTransfer.files));
              }}
              aria-busy={busy}
            >
              <Icon>upload_file</Icon>
              <h2>Drop your Spotify history here</h2>
              <p>
                One ZIP, or several JSON files. Your files stay on your server.
              </p>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => input.current?.click()}
              >
                <Icon>folder_open</Icon>Choose files
              </button>
              <input
                ref={input}
                id="import-files"
                className="visually-hidden"
                tabIndex={-1}
                aria-label="History ZIP or JSON files"
                type="file"
                accept=".zip,.json,application/json,application/zip"
                multiple
                disabled={busy}
                onChange={(e) => selectFiles(Array.from(e.target.files || []))}
              />
            </div>
            {files.length > 0 && (
              <div className="upload-selection" role="status">
                <strong>
                  {files.length} {files.length === 1 ? "file" : "files"} ready ·{" "}
                  {number.format(
                    Math.ceil(
                      files.reduce((size, file) => size + file.size, 0) / 1024,
                    ),
                  )}{" "}
                  KB
                </strong>
                <ul>
                  {files.map((file, i) => (
                    <li key={`${file.name}:${i}`}>
                      <Icon>description</Icon>
                      <span>{file.name}</span>
                      <small>
                        {number.format(Math.ceil(file.size / 1024))} KB
                      </small>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    setFiles([]);
                    if (input.current) input.current.value = "";
                  }}
                >
                  Clear selection
                </button>
              </div>
            )}
            {limits.data ? (
              <details className="upload-limits">
                <summary>Which files can I upload?</summary>
                <p>
                  Choose the ZIP from Spotify, or the JSON history files inside
                  it. You can upload up to {number.format(limits.data.files)}{" "}
                  files together, totalling{" "}
                  {number.format(
                    Math.floor(limits.data.upload_bytes / 1024 / 1024),
                  )}{" "}
                  MB. Leave ZIP files zipped — we open them for you.
                </p>
                <p>
                  For large archives, the files inside the ZIP can total up to{" "}
                  {number.format(
                    Math.floor(limits.data.expanded_bytes / 1024 / 1024),
                  )}{" "}
                  MB, with no single file larger than{" "}
                  {number.format(
                    Math.floor(limits.data.member_bytes / 1024 / 1024),
                  )}{" "}
                  MB. If your selection is too large, upload fewer files at a
                  time.
                </p>
              </details>
            ) : (
              !limits.error && (
                <SkeletonList count={1} label="Checking upload availability…" />
              )
            )}
            <ErrorText>{limits.error}</ErrorText>
            <button
              type="submit"
              className="primary"
              disabled={busy || !files?.length || !limits.data}
            >
              {busy
                ? "Receiving files... Keep this page open"
                : "Import listening history"}
            </button>
          </form>
          <ErrorText>{error || report.error}</ErrorText>
          {jobId && !report.data && !report.error && (
            <SkeletonList count={2} label="Loading import report…" />
          )}
          {job && <ImportResult job={job} members={report.data?.members} />}
        </article>
        <aside className="panel padded import-notes">
          <h2>Keep your originals</h2>
          <ul>
            <li>
              Upload the whole ZIP. There is no need to extract or split it.
            </li>
            <li>
              Keep this page open until receipt is confirmed. After that,
              processing continues with the page closed and survives server
              restarts.
            </li>
            <li>
              Reports stay in <Link to="/activities">Activities</Link>.
              Reimporting the same data, even renamed or reformatted, never
              multiplies listens.
            </li>
            <li>
              Raw JSON is discarded and source files are released after a
              successful import, so keep your own ZIP for future reimports.
            </li>
            <li>
              Podcasts and audiobooks are excluded. Music played under 30
              seconds is kept but stays out of listening statistics.
            </li>
          </ul>
        </aside>
      </div>
      <ListenBrainzImport
        refresh={refresh}
        visible={visible}
        preferences={preferences}
      />
    </>
  );
}

export function LibraryToolsMenu() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const close = () => menu.current?.hidePopover();

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      const el = menu.current;
      if (!rect || !el) return;
      el.style.top = `${Math.round(rect.bottom + 8)}px`;
      el.style.right = `${Math.max(12, Math.round(innerWidth - rect.right))}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  const handleRefreshArtwork = async () => {
    close();
    setBusy(true);
    try {
      await triggerArtworkBackfill(toast);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(msg, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="library-tools-wrapper">
      <button
        type="button"
        ref={trigger}
        id="library-tools-trigger"
        className="icon-button library-tools-trigger"
        aria-label="Library tools"
        title="Library tools"
        popoverTarget="library-tools-menu"
        aria-expanded={open}
        onClick={(event) => event.currentTarget.focus()}
      >
        <Icon>more_vert</Icon>
      </button>
      <div
        popover="auto"
        id="library-tools-menu"
        className="library-tools-menu panel"
        ref={menu}
        onToggle={(e) => setOpen(e.newState === "open")}
      >
        <div className="menu-heading">
          <strong>Library tools</strong>
        </div>
        <nav aria-label="Library tools">
          <button
            type="button"
            className="menu-item button-flat"
            disabled={busy}
            onClick={handleRefreshArtwork}
          >
            <Icon>photo_library</Icon>
            <span>Refresh missing artwork</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
