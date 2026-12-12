import { useState } from "react";
import { api } from "./api";
import type { ReviewPage as ReviewData } from "./api";
import type { Preferences } from "./generated";
import { useLoad } from "./load";
import { Link } from "./navigation";
import { musicLink } from "./selection";
import {
  Cover,
  date,
  duration,
  ErrorText,
  formatSources,
  Heading,
  Icon,
  lookupRecord,
  number,
  SegmentedControl,
} from "./ui";
import { SkeletonCardList, SkeletonList, SkeletonText } from "./skeleton";

const DEVICES: Record<string, string> = {
  ios: "iPhone / iPad",
  android: "Android",
  windows: "Windows",
  osx: "Mac",
  macos: "Mac",
  linux: "Linux",
  web_player: "Web player",
  not_applicable: "Spotify Connect device",
};

/** Spotify's platform string, readable: "Android OS 8.0.0 API 26 (samsung,
 * SM-A520F)" becomes "Android · samsung SM-A520F". */
export function deviceLabel(platform: string): string {
  const raw = platform.trim();
  const known = lookupRecord(DEVICES, raw.toLowerCase());
  if (known) return known;
  const android = /^android os[^(]*\(([^)]*)\)/i.exec(raw);
  if (android) return `Android · ${android[1].replace(/,\s*/g, " ")}`;
  const ios = /^ios [\d.]+ \(([^)]*)\)/i.exec(raw);
  if (ios) return `iOS · ${ios[1]}`;
  const partner = /^partner\s+(.*)$/i.exec(raw);
  const text = (partner ? partner[1] : raw)
    .split(";")
    .filter(Boolean)
    .join(" ")
    .replace(/_/g, " ");
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

const ENDINGS: Record<string, string> = {
  trackdone: "Played to the end",
  endplay: "Playback stopped",
  fwdbtn: "Skipped forward",
  backbtn: "Went back",
  clickrow: "Another track chosen",
  remote: "Changed from another device",
  logout: "Logged out",
  playbtn: "Paused",
  "unexpected-exit": "App closed",
  "unexpected-exit-while-paused": "App closed while paused",
};

/** Short plays differ by fractions of a second; m:ss would show them all as 0:00. */
function preciseDuration(ms: number | null): string {
  if (ms == null || ms >= 60_000) return duration(ms);
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

function endLabel(reason: string): string {
  return (
    lookupRecord(ENDINGS, reason) || `Ended: ${reason.replace(/[_-]/g, " ")}`
  );
}

function Trash({
  preferences,
  version,
  busy,
  restore,
}: {
  preferences: Preferences;
  version: number;
  busy: boolean;
  restore: (id: string) => void;
}) {
  const [page, setPage] = useState(0);
  const result = useLoad(
    () => api.reviewTrash(page),
    `trash:${page}:${version}`,
    true,
    undefined,
    true,
  );
  return (
    <section aria-label="Recoverable listens">
      <h2>Trash</h2>
      <p className="subtle">
        Records removed during duplicate review. Restoring a decision returns
        all of its records to review, including records on other pages. Original
        source records stay saved.
      </p>
      <ErrorText>{result.error}</ErrorText>
      {!result.data && !result.error && (
        <SkeletonList count={3} label="Loading trash…" />
      )}
      {result.data && (
        <>
          <p className="subtle">
            {number.format(result.data.total)}{" "}
            {result.data.total === 1 ? "record" : "records"} in trash
          </p>
          {!result.data.items.length && (
            <div className="panel empty">
              <Icon>delete_outline</Icon>
              <h2>
                {result.data.total
                  ? "No records on this page"
                  : "Trash is empty"}
              </h2>
              <p>
                {result.data.total
                  ? "Go back to see the remaining records."
                  : "Removed duplicates will appear here for recovery."}
              </p>
            </div>
          )}
          {result.data.items.map((item) => (
            <article className="panel trash-record" key={item.id}>
              <Cover url={item.cover_url} />
              <div className="review-identity">
                <Link to={musicLink("tracks", item.track_id)}>
                  {item.title}
                </Link>
                <small>
                  {item.artists.map((a) => a.name).join(", ")} ·{" "}
                  {item.album || "Unknown album"}
                </small>
                <small>
                  {date(item.played_at_ms, {
                    ...preferences,
                    timezone: item.timezone,
                  })}{" "}
                  · {formatSources(item.sources)}
                </small>
              </div>
              <div>
                <strong>{duration(item.listened_ms)}</strong>
                <small>Removed {date(item.trashed_at_ms, preferences)}</small>
              </div>
              <button
                type="button"
                className="secondary"
                disabled={busy || !item.decision_id}
                onClick={() => item.decision_id && restore(item.decision_id)}
              >
                <Icon>restore_from_trash</Icon>Restore decision
              </button>
            </article>
          ))}
          {(page > 0 || result.data.total > 50) && (
            <div className="pagination">
              <button
                type="button"
                className="secondary"
                disabled={busy || page === 0}
                onClick={() => setPage((p) => p - 1)}
              >
                Previous trash records
              </button>
              <span>Page {page + 1}</span>
              <button
                type="button"
                className="secondary"
                disabled={busy || (page + 1) * 50 >= result.data.total}
                onClick={() => setPage((p) => p + 1)}
              >
                Next trash records
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Comparison({
  group,
  preferences,
  busy,
  decide,
}: {
  group: ReviewData["groups"][number];
  preferences: Preferences;
  busy: boolean;
  decide: (keep: string | null) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <article className="panel review-comparison">
      <header>
        <div>
          <h2>{group.items[0]?.title}</h2>
          <p>
            {group.items.length > 1
              ? "Compare the source and playback time, then choose what to keep."
              : "Flagged as a possible duplicate, but no other record looks like this listen. Keep it to confirm it is distinct."}
          </p>
        </div>
        <span className="subtle">
          {group.items.length} {group.items.length === 1 ? "record" : "records"}
        </span>
      </header>
      <div className="review-records">
        {group.items.map((item) => (
          <label
            className={`review-record ${selected === item.id ? "selected" : ""}`}
            key={item.id}
          >
            <span className="review-select">
              {group.items.length > 1 && (
                <input
                  type="radio"
                  name={`keep-${group.id}`}
                  aria-label={`Keep ${item.sources.join(" + ")} record`}
                  checked={selected === item.id}
                  disabled={busy}
                  onChange={() => setSelected(item.id)}
                />
              )}
            </span>
            <Cover url={item.cover_url} />
            <span className="review-identity">
              <Link to={musicLink("tracks", item.track_id)}>{item.title}</Link>
              <small>{item.artists.map((a) => a.name).join(", ")}</small>
              <small>{item.album || "Unknown album"}</small>
            </span>
            <span className="review-evidence">
              <strong>
                {date(item.played_at_ms, {
                  ...preferences,
                  timezone: item.timezone,
                })}
              </strong>
              <small>
                <Icon>devices</Icon>
                {item.playback?.device
                  ? deviceLabel(item.playback.device)
                  : "Device not reported"}
                {item.playback?.offline ? " · offline" : ""}
              </small>
              <small>{formatSources(item.sources)}</small>
            </span>
            <span className="review-duration">
              {item.duration_kind === "estimated" ? "≈ " : ""}
              {preciseDuration(item.listened_ms)}
              <small>
                {item.duration_kind === "actual"
                  ? "Actual playback"
                  : item.duration_kind === "estimated"
                    ? "Estimated"
                    : "No duration"}
                {item.counted ? "" : " · under 30 s"}
              </small>
              {item.playback?.reason_end && (
                <small>{endLabel(item.playback.reason_end)}</small>
              )}
            </span>
          </label>
        ))}
      </div>
      <div className="review-actions">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void decide(null)}
        >
          <Icon>done_all</Icon>
          {group.items.length > 1
            ? "Keep all as separate listens"
            : "Keep as listen"}
        </button>
        {group.items.length > 1 && (
          <button
            type="button"
            className="primary"
            disabled={busy || !selected}
            onClick={() => void decide(selected)}
          >
            <Icon>check</Icon>Keep selected · move {group.items.length - 1} to
            trash
          </button>
        )}
      </div>
    </article>
  );
}

export function ReviewPage({
  preferences,
  refresh,
}: {
  preferences: Preferences;
  refresh: () => Promise<void>;
}) {
  const [page, setPage] = useState(0);
  const [view, setView] = useState<"comparisons" | "trash">("comparisons");
  const [decisionsPage, setDecisionsPage] = useState(0);
  const [version, setVersion] = useState(0);
  const [autoVersion, setAutoVersion] = useState(0);
  const [resolvedIds, setResolvedIds] = useState<Set<string>>(new Set());
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const result = useLoad(
    () => api.review(page, decisionsPage),
    `review:${page}:${decisionsPage}:${version}`,
    true,
    undefined,
    true,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const automatic = useLoad(
    () => api.automaticReview(),
    `automatic:${autoVersion}`,
    true,
  );

  const visibleGroups = (result.data?.groups || []).filter(
    (g) => !resolvedIds.has(g.id),
  );
  const resolvedItemsCount = (result.data?.groups || [])
    .filter((g) => resolvedIds.has(g.id))
    .reduce((sum, g) => sum + g.items.length, 0);
  const currentTotal = Math.max(
    0,
    (result.data?.total ?? 0) - resolvedItemsCount,
  );

  async function decideOne(
    group: ReviewData["groups"][number],
    keep: string | null,
  ) {
    setDecidingId(group.id);
    setError("");
    setMessage("");
    try {
      await api.decideReview(
        group.items.map((i) => i.id),
        group.items.map((i) => i.revision),
        keep,
      );
      setResolvedIds((prev) => new Set(prev).add(group.id));
      setMessage(
        keep
          ? "Selected record kept. The other records are in trash; Undo restores them."
          : "Records marked reviewed and kept as separate listens.",
      );
      void refresh();
      if (visibleGroups.length <= 1) {
        setVersion((v) => v + 1);
        setAutoVersion((v) => v + 1);
        setResolvedIds(new Set());
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDecidingId(null);
    }
  }

  async function action(run: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await run();
      setMessage(message);
      setResolvedIds(new Set());
      setVersion((v) => v + 1);
      setAutoVersion((v) => v + 1);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Heading title="Review possible duplicates">
        Some records were flagged because they might describe a listen already
        in the archive. Resolve the clear cases automatically, then compare the
        rest. Nothing is deleted: removed records go to trash, and you can undo
        each decision below.
      </Heading>
      <div className="review-toolbar review-controls">
        <Link
          className="button secondary"
          to="/history?status=review&period=all"
        >
          <Icon>arrow_back</Icon>Flagged history
        </Link>
        <SegmentedControl
          className="review-views"
          data-view={view}
          ariaLabel="Review views"
          value={view}
          onChange={(val) => setView(val as "comparisons" | "trash")}
          options={[
            {
              value: "comparisons",
              label: "Comparisons",
              icon: "compare_arrows",
            },
            {
              value: "trash",
              label: "Trash",
              icon: "delete_outline",
            },
          ]}
        />
        <button
          type="button"
          className="secondary icon-button"
          aria-label="Refresh review"
          disabled={busy || !!decidingId}
          onClick={() => {
            setError("");
            setResolvedIds(new Set());
            setVersion((v) => v + 1);
            setAutoVersion((v) => v + 1);
          }}
        >
          <Icon>refresh</Icon>
        </button>
        {view === "comparisons" && result.data && (
          <strong className="review-count">
            {number.format(currentTotal)}{" "}
            {currentTotal === 1 ? "record" : "records"} to review
          </strong>
        )}
      </div>
      {message && (
        <p className="review-feedback" role="status">
          <Icon>check_circle</Icon>
          {message}
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      <div key={view} className="review-view-content">
        {view === "trash" ? (
          <Trash
            preferences={preferences}
            version={version}
            busy={busy || !!decidingId}
            restore={(id) =>
              void action(
                () => api.undoReview(id),
                "Decision restored. All associated records are back in the review list.",
              )
            }
          />
        ) : (
          <>
            <ErrorText>{result.error}</ErrorText>
            <details
              className="panel automatic-review"
              role="region"
              aria-label="Automatic duplicate review"
            >
              <summary>
                <h2>Resolve duplicates automatically</h2>
                <span
                  className="automatic-preview-count"
                  role="status"
                  aria-busy={!automatic.data && !automatic.error}
                >
                  {automatic.error ? (
                    "Preview unavailable"
                  ) : automatic.data ? (
                    automatic.data.groups === 0 ? (
                      "Nothing to resolve"
                    ) : (
                      `${number.format(automatic.data.groups)} ${automatic.data.groups === 1 ? "group" : "groups"} to resolve`
                    )
                  ) : (
                    <>
                      <span className="visually-hidden">
                        Checking automatic matches…
                      </span>
                      <SkeletonText widths={[100]} />
                    </>
                  )}
                </span>
                <Icon>expand_more</Icon>
              </summary>
              <div className="automatic-review-body">
                <ul>
                  <li>
                    <strong>
                      Same Spotify playback logged more than once.
                    </strong>{" "}
                    Export rows for one track that end in the same second
                    overlap, so they are one listen: the row with the longest
                    playback is kept. Rows from an offline session share the
                    time the device synced and are separate plays, so they are
                    all kept.
                  </li>
                  <li>
                    <strong>Same listen from two sources.</strong> Isolated
                    pairs starting less than one second apart, with the same
                    Spotify track or exactly matching title, album and artists.
                    Actual playback time wins over an estimate.
                  </li>
                  <li>
                    <strong>No duplicate candidate.</strong> A flagged record
                    with no other flagged record nearby that could be the same
                    listen is kept as it is; only the review flag is cleared.
                    Nothing moves to trash.
                  </li>
                </ul>
                <p>
                  Ambiguous groups, such as online and offline rows mixed
                  together or missing device details, stay for manual review.
                  Removed records move to trash, every original stays saved, and
                  Undo below restores the whole batch.
                </p>
                <ErrorText>{automatic.error}</ErrorText>
                {automatic.data ? (
                  <div className="review-actions">
                    <span role="status">
                      <strong>
                        {number.format(automatic.data.groups)}{" "}
                        {automatic.data.groups === 1 ? "group" : "groups"}
                      </strong>{" "}
                      · {number.format(automatic.data.trash)} to trash ·{" "}
                      {number.format(
                        automatic.data.records - automatic.data.trash,
                      )}{" "}
                      kept · {number.format(automatic.data.remaining)} remain
                      for manual review
                    </span>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !!decidingId || !automatic.data.groups}
                      onClick={() =>
                        void action(
                          () =>
                            api.executeAutomaticReview(automatic.data!.token),
                          "Duplicates resolved automatically. Undo below restores the entire batch.",
                        )
                      }
                    >
                      <Icon>done_all</Icon>Resolve{" "}
                      {number.format(automatic.data.groups)}{" "}
                      {automatic.data.groups === 1 ? "group" : "groups"}{" "}
                      automatically
                    </button>
                  </div>
                ) : (
                  !automatic.error && (
                    <SkeletonList
                      count={1}
                      label="Checking automatic matches…"
                    />
                  )
                )}
              </div>
            </details>
            {!result.data && !result.error && (
              <SkeletonCardList count={3} label="Loading comparisons…" />
            )}
            {visibleGroups.map((group) => (
              <Comparison
                key={`${group.id}:${group.items.map((i) => i.revision).join(":")}`}
                group={group}
                preferences={preferences}
                busy={busy || decidingId === group.id}
                decide={(keep) => decideOne(group, keep)}
              />
            ))}
            {result.data && !visibleGroups.length && (
              <div className="panel empty">
                <Icon>task_alt</Icon>
                <h2>
                  {currentTotal
                    ? "No more records on this page"
                    : "All caught up"}
                </h2>
                <p>
                  {currentTotal
                    ? "Go back to review the remaining records."
                    : "There are no flagged records to review."}
                </p>
              </div>
            )}
            {result.data && (page > 0 || result.data.total > 50) && (
              <div className="pagination">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || page === 0}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Previous records
                </button>
                <span>Page {page + 1}</span>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || (page + 1) * 50 >= result.data.total}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next records
                </button>
              </div>
            )}
            {!!result.data &&
              (result.data.decisions_total > 0 || decisionsPage > 0) && (
                <details className="panel review-decisions">
                  <summary>
                    <span>Review decisions · Undo</span>
                    <Icon>expand_more</Icon>
                  </summary>
                  <div>
                    {result.data.recent.map((decision) => (
                      <div className="review-decision" key={decision.id}>
                        <span>
                          <strong>
                            {decision.removed
                              ? `${decision.removed} moved to trash`
                              : `${decision.count} kept separately`}
                          </strong>
                          <small>{date(decision.at_ms, preferences)}</small>
                        </span>
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() =>
                            void action(
                              () => api.undoReview(decision.id),
                              "Decision undone. The records are back in the review list.",
                            )
                          }
                        >
                          <Icon>undo</Icon>Undo
                        </button>
                      </div>
                    ))}
                    {(result.data.decisions_total > 20 ||
                      decisionsPage > 0) && (
                      <div className="pagination">
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy || decisionsPage === 0}
                          onClick={() => setDecisionsPage((p) => p - 1)}
                        >
                          Newer decisions
                        </button>
                        <span>Page {decisionsPage + 1}</span>
                        <button
                          type="button"
                          className="secondary"
                          disabled={
                            busy ||
                            (decisionsPage + 1) * 20 >=
                              result.data.decisions_total
                          }
                          onClick={() => setDecisionsPage((p) => p + 1)}
                        >
                          Older decisions
                        </button>
                      </div>
                    )}
                  </div>
                </details>
              )}
          </>
        )}
      </div>
    </>
  );
}
