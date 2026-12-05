import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { triggerArtworkBackfill } from "./artwork-activity";
import type {
  Preferences,
  UnavailableArtworkItem,
  UnavailableArtworkPage as UnavailableArtworkPageData,
} from "./generated";
import { ImagePickerModal } from "./image-picker";
import { Link, useSearch } from "./navigation";
import { SkeletonCardList } from "./skeleton";
import {
  date,
  ErrorText,
  Heading,
  Icon,
  number,
  SegmentedControl,
  useToast,
} from "./ui";

type UnavailableFilter = "all" | "albums" | "artists";
const UNAVAILABLE_PAGE_SIZE = 24;

type SavedEntry = {
  savedAt: number;
  fading: boolean;
};

function itemKey(kind: string, id: string): string {
  return `${kind}:${id}`;
}

export function UnavailableArtworkPage({
  preferences,
  refresh,
}: {
  preferences: Preferences;
  refresh: () => Promise<void>;
}) {
  const search = useSearch();
  const jobId = new URLSearchParams(search).get("job") || undefined;

  const [kind, setKind] = useState<UnavailableFilter>("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<UnavailableArtworkPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [pickerTarget, setPickerTarget] =
    useState<UnavailableArtworkItem | null>(null);
  const [savedItems, setSavedItems] = useState<Record<string, SavedEntry>>({});
  const [sessionSavedCount, setSessionSavedCount] = useState(0);
  const timersRef = useRef<Map<string, number[]>>(new Map());
  const toast = useToast();

  useEffect(() => {
    setPage(1);
  }, [jobId]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const handles of timers.values()) {
        for (const handle of handles) window.clearTimeout(handle);
      }
      timers.clear();
    };
  }, []);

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

  const handleBackfill = async () => {
    setBackfillBusy(true);
    try {
      await triggerArtworkBackfill(toast, refresh);
      setReloadTick((t) => t + 1);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBackfillBusy(false);
    }
  };

  function handleResolved(resolved: UnavailableArtworkItem) {
    const key = itemKey(resolved.kind, resolved.id);
    const existingTimers = timersRef.current.get(key);
    if (existingTimers) {
      for (const handle of existingTimers) window.clearTimeout(handle);
    }

    setSavedItems((prev) => ({
      ...prev,
      [key]: { savedAt: Date.now(), fading: false },
    }));
    setSessionSavedCount((c) => c + 1);
    setData((prev) => {
      if (!prev) return prev;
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
        counts: nextCounts,
        total: nextTotal,
      };
    });
    void refresh();

    const fadeTimer = window.setTimeout(() => {
      setSavedItems((prev) =>
        Object.hasOwn(prev, key)
          ? { ...prev, [key]: { ...prev[key], fading: true } }
          : prev,
      );
    }, 2200);

    const removeTimer = window.setTimeout(() => {
      timersRef.current.delete(key);
      setSavedItems((prev) => {
        if (!Object.hasOwn(prev, key)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setData((prev) => {
        if (!prev) return prev;
        const nextItems = prev.items.filter(
          (it) => itemKey(it.kind, it.id) !== key,
        );
        if (nextItems.length === 0 && prev.total > 0) {
          setReloadTick((t) => t + 1);
        }
        return {
          ...prev,
          items: nextItems,
        };
      });
    }, 2550);

    timersRef.current.set(key, [fadeTimer, removeTimer]);
  }

  const artistsCount = data?.counts.artists ?? 0;
  const albumsCount = data?.counts.albums ?? 0;
  const allCount = artistsCount + albumsCount;
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / UNAVAILABLE_PAGE_SIZE));

  return (
    <div className="unavailable-artwork-page">
      <div className="unavailable-artwork-nav">
        <Link
          to={
            jobId ? `/activities/${encodeURIComponent(jobId)}` : "/activities"
          }
          className="back-link button secondary"
        >
          <Icon>arrow_back</Icon>
          {jobId ? "Back to activity report" : "Back to activities"}
        </Link>
        {jobId && (
          <Link
            to="/activities/unavailable-artwork"
            className="button secondary"
          >
            Show all unavailable
          </Link>
        )}
      </div>

      <Heading title="Unavailable artwork">
        Artists and albums without cached artwork. Choose Change artwork to
        search providers, upload a file, or save an image link.
      </Heading>

      <div className="unavailable-artwork-toolbar panel padded">
        <div className="unavailable-artwork-toolbar-left">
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
          {sessionSavedCount > 0 && (
            <span
              className="unavailable-artwork-session-badge"
              role="status"
              aria-live="polite"
            >
              <Icon>check_circle</Icon>
              {number.format(sessionSavedCount)} saved in this session
            </span>
          )}
        </div>

        <div className="unavailable-artwork-toolbar-actions">
          <button
            type="button"
            className="secondary"
            disabled={backfillBusy}
            onClick={handleBackfill}
          >
            <Icon>refresh</Icon>
            {backfillBusy ? "Refreshing…" : "Refresh missing artwork"}
          </button>
          <Link to="/settings/images" className="button secondary">
            <Icon>tune</Icon>Provider order
          </Link>
        </div>
      </div>

      <ErrorText>{error}</ErrorText>

      {loading && !data ? (
        <SkeletonCardList count={6} label="Loading unavailable artwork" />
      ) : !data || data.items.length === 0 ? (
        <div className="panel padded unavailable-artwork-empty">
          <Icon>check_circle</Icon>
          <h2>No unavailable artwork remaining</h2>
          <p className="subtle">
            Every eligible artist and album in this view now has cached artwork.
          </p>
        </div>
      ) : (
        <div className="unavailable-artwork-grid">
          {data.items.map((item) => {
            const key = itemKey(item.kind, item.id);
            const saved = Object.hasOwn(savedItems, key)
              ? savedItems[key]
              : undefined;
            const isSaved = Boolean(saved);
            const isFading = Boolean(saved?.fading);
            return (
              <article
                key={key}
                className={`panel unavailable-artwork-card${isSaved ? " is-saved" : ""}${isFading ? " is-fading" : ""}`}
                data-saved={isSaved ? "true" : undefined}
              >
                <div className="unavailable-artwork-card-top">
                  <div className="unavailable-artwork-thumb">
                    {saved ? (
                      <img
                        src={`/api/v1/artwork/${item.kind}/${encodeURIComponent(item.id)}?v=${saved.savedAt}`}
                        alt=""
                      />
                    ) : (
                      <Icon>
                        {item.kind === "artists" ? "person" : "album"}
                      </Icon>
                    )}
                  </div>
                  <div className="unavailable-artwork-info">
                    <div className="unavailable-artwork-badges">
                      <span className="unavailable-artwork-kind">
                        {item.kind === "artists" ? "Artist" : "Album"}
                      </span>
                      {isSaved && (
                        <span
                          className="unavailable-artwork-saved-badge"
                          role="status"
                        >
                          <Icon>check_circle</Icon>
                          Artwork saved
                        </span>
                      )}
                    </div>
                    <Link
                      to={`/music/${item.kind}/${encodeURIComponent(item.id)}`}
                      className="unavailable-artwork-name"
                    >
                      {item.name}
                    </Link>
                    {item.subtitle && (
                      <span className="unavailable-artwork-subtitle">
                        {item.subtitle}
                      </span>
                    )}
                    {item.last_checked_at_ms && (
                      <span className="unavailable-artwork-checked">
                        Last checked:{" "}
                        {date(item.last_checked_at_ms, preferences)}
                      </span>
                    )}
                  </div>
                </div>
                <div className="unavailable-artwork-card-actions">
                  {isSaved ? (
                    <button type="button" className="secondary" disabled>
                      <Icon>check</Icon>
                      Saved
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setPickerTarget(item)}
                    >
                      <Icon>image</Icon>
                      Change artwork
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {total > UNAVAILABLE_PAGE_SIZE && (
        <div className="unavailable-artwork-pagination panel padded">
          <span className="subtle">
            Page {number.format(page)} of {number.format(totalPages)} ·{" "}
            {number.format(total)} {total === 1 ? "item" : "items"} remaining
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

      {pickerTarget && (
        <ImagePickerModal
          kind={pickerTarget.kind === "artists" ? "artists" : "albums"}
          id={pickerTarget.id}
          entityName={pickerTarget.name}
          onClose={() => setPickerTarget(null)}
          onSaved={() => handleResolved(pickerTarget)}
        />
      )}
    </div>
  );
}
