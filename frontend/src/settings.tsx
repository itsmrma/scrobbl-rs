import { ArtworkProviderSettings } from "./artwork-settings";
import { AccountSettings, ApplicationSettings } from "./account-settings";
import { McpSettingsSection } from "./mcp-settings";
import { Select } from "./select";
import { SpotifyNotice } from "./spotify-status";
import { useEffect, useState } from "react";
import type { CalendarScope, Preferences, SpotifyStatus } from "./generated";
import { api } from "./api";
import {
  CopyButton,
  date,
  ErrorText,
  Heading,
  Icon,
  Modal,
  number,
  useToast,
} from "./ui";
import { SpotifyConnectButton } from "./spotify-connect";
import { defaultAccent, ink, isHex, periods, WEEKDAYS } from "./preferences";
import type { useAppearance } from "./preferences";
import { Link, navigate } from "./navigation";
import { Recovery } from "./recovery";
import { ImportFiles } from "./import-files";
import { SkeletonCard } from "./skeleton";

const TIMEZONES = Intl.supportedValuesOf("timeZone");

export function General({
  preferences,
  saved,
}: {
  preferences: Preferences;
  saved: (p: Preferences) => void;
}) {
  const [draft, setDraft] = useState(preferences),
    [baseline, setBaseline] = useState(preferences),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false),
    [scope, setScope] = useState<CalendarScope | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useEffect(() => {
    if (!dirty) {
      setDraft(preferences);
      setBaseline(preferences);
    }
  }, [preferences]);
  const toast = useToast();
  const update = <K extends keyof Preferences>(key: K, value: Preferences[K]) =>
    setDraft((p) => ({ ...p, [key]: value }));
  async function save(calendar_scope: CalendarScope | null) {
    setBusy(true);
    setError("");
    try {
      const result = await api.savePreferences({
        preferences: draft,
        calendar_scope,
      });
      setDraft(result.preferences);
      setBaseline(result.preferences);
      saved(result.preferences);
      setConfirm(false);
      if (result.job_id) {
        window.dispatchEvent(new Event("activities-wake"));
      }
      toast(
        result.job_id
          ? "Preferences saved. The calendar change is queued; follow its progress in Activities."
          : "Preferences saved.",
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast(message, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="panel padded settings-form">
      <h2>General</h2>
      <p>
        These preferences belong to this instance and are shared across
        browsers.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (
            draft.timezone !== baseline.timezone ||
            draft.week_start !== baseline.week_start
          ) {
            setScope(null);
            setConfirm(true);
          } else void save(null);
        }}
      >
        <label>
          Instance name
          <input
            value={draft.name}
            maxLength={80}
            required
            onChange={(e) => update("name", e.target.value)}
          />
        </label>
        <div className="form-grid">
          <label>
            Initial dashboard period
            <Select
              aria-label="Initial dashboard period"
              value={draft.initial_period}
              onChange={(value) => update("initial_period", value)}
            >
              {periods.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Time format
            <Select
              aria-label="Time format"
              value={draft.hour_format}
              onChange={(value) => update("hour_format", value)}
            >
              <option value="24">24-hour</option>
              <option value="12">12-hour</option>
            </Select>
          </label>
          <label>
            Time zone
            <Select
              searchable
              aria-label="Time zone"
              value={draft.timezone}
              onChange={(value) => update("timezone", value)}
            >
              <option value="UTC">UTC</option>
              {TIMEZONES.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Week starts on
            <Select
              aria-label="Week starts on"
              value={draft.week_start}
              onChange={(value) => update("week_start", Number(value))}
            >
              {WEEKDAYS.map((day, i) => (
                <option key={day} value={i}>
                  {day}
                </option>
              ))}
            </Select>
          </label>
        </div>
        <p>
          Changing the calendar requires a choice before it takes effect.
          Changing the clock format only changes how times are displayed.
        </p>
        <ErrorText>{error}</ErrorText>
        {preferences.version !== baseline.version && dirty && (
          <p className="warning">
            Settings changed while you were editing. Your input is kept.{" "}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setDraft(preferences);
                setBaseline(preferences);
              }}
            >
              Reload settings
            </button>
          </p>
        )}
        <button type="submit" className="primary" disabled={busy || !dirty}>
          {busy && (
            <span className="spinner-dot spinner-sm" aria-hidden="true" />
          )}
          {busy ? "Saving…" : "Save"}
        </button>
      </form>
      {confirm && (
        <Modal
          title="Apply calendar change"
          close={() => {
            if (!busy) setConfirm(false);
          }}
        >
          <p>
            Choose how {draft.timezone} and the new week start apply. Original
            timestamps and source observations stay intact.
          </p>
          <fieldset>
            <legend>Calendar scope</legend>
            <label className="radio">
              <input
                type="radio"
                name="scope"
                checked={scope === "future"}
                onChange={() => setScope("future")}
              />
              Only listens collected or imported from now on
            </label>
            <p>
              Existing listens keep their assigned calendar. An old January
              listen imported for the first time after Rome → UTC uses UTC; a
              January listen already in the archive keeps Rome. Reimporting that
              existing listen does not change its calendar.
            </p>
            <label className="radio">
              <input
                type="radio"
                name="scope"
                checked={scope === "all"}
                onChange={() => setScope("all")}
              />
              The whole listening history
            </label>
            <p>
              A persistent activity recalculates the entire archive. The new
              calendar becomes active together when the recalculation completes.
              The listen count stays the same.
            </p>
          </fieldset>
          <ErrorText>{error}</ErrorText>
          <div className="connection-actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setConfirm(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || !scope}
              onClick={() => void save(scope)}
            >
              {busy && (
                <span className="spinner-dot spinner-sm" aria-hidden="true" />
              )}
              {busy ? "Saving…" : "Apply calendar"}
            </button>
          </div>
        </Modal>
      )}
    </article>
  );
}
export function Appearance({
  appearance,
}: {
  appearance: ReturnType<typeof useAppearance>;
}) {
  const { theme, setTheme, accent, setAccent } = appearance;
  const [hex, setHex] = useState(accent);
  useEffect(() => setHex(accent), [accent]);
  const palette = [
    defaultAccent,
    "#91c9f7",
    "#c5a3ee",
    "#f7b68b",
    "#f099ad",
    "#64d9c3",
  ];
  return (
    <>
      <article className="panel padded settings-form">
        <h2>Appearance</h2>
        <p>
          Saved immediately in this browser. Other browsers keep their own
          appearance.
        </p>
        <label>
          Theme
          <Select
            aria-label="Theme"
            id="theme"
            value={theme}
            onChange={(value) => setTheme(value)}
          >
            <option value="auto">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </Select>
        </label>
        <fieldset>
          <legend>Accent colour</legend>
          <div className="palette">
            {palette.map((color) => (
              <button
                type="button"
                key={color}
                className="swatch"
                style={{ background: color, color: ink(color) }}
                aria-label={`Use ${color}`}
                aria-pressed={accent === color}
                onClick={() => setAccent(color)}
              >
                {accent === color && <Icon>check</Icon>}
              </button>
            ))}
          </div>
          <div className="connection-actions">
            <label>
              Pick a colour
              <input
                type="color"
                value={accent}
                onChange={(e) => setAccent(e.target.value)}
              />
            </label>
            <label>
              HEX colour
              <input
                value={hex}
                maxLength={7}
                aria-invalid={!isHex(hex)}
                onChange={(e) => {
                  setHex(e.target.value);
                  if (isHex(e.target.value)) setAccent(e.target.value);
                }}
              />
            </label>
          </div>
          {!isHex(hex) && (
            <p className="form-error">
              Enter a six-digit HEX colour, for example #c9ee8b.
            </p>
          )}
          <button
            type="button"
            className="secondary"
            onClick={() => setAccent(defaultAccent)}
          >
            Reset accent
          </button>
        </fieldset>
        <div className="previews">
          {["light", "dark"].map((mode) => (
            <div className={`preview ${mode}`} key={mode}>
              <strong>{mode === "light" ? "Light" : "Dark"} preview</strong>
              <p>Your listening archive</p>
              <span style={{ background: accent, color: ink(accent) }}>
                Selected action
              </span>
              <p className="preview-error">An error remains recognisable.</p>
            </div>
          ))}
        </div>
      </article>
      <MusicTemplatesSettings />
    </>
  );
}

export function MusicTemplatesSettings() {
  const [template, setTemplate] = useState<"artist" | "album" | "track">(
    "artist",
  );
  const [artists, setArtists] = useState<{ id: string; name: string }[]>([]);
  const [albums, setAlbums] = useState<{ id: string; name: string }[]>([]);
  const [tracks, setTracks] = useState<{ id: string; name: string }[]>([]);
  const [selectedArtist, setSelectedArtist] = useState<string>("");
  const [selectedAlbum, setSelectedAlbum] = useState<string>("");
  const [selectedTrack, setSelectedTrack] = useState<string>("");
  const [loadingArtists, setLoadingArtists] = useState(true);
  const [loadingAlbums, setLoadingAlbums] = useState(true);
  const [loadingTracks, setLoadingTracks] = useState(true);

  useEffect(() => {
    const params = new URLSearchParams();
    params.set("period", "all");
    params.set("page", "1");
    params.set("page_size", "25");

    api
      .rankings("artists", params)
      .then((data) => {
        const items = data.items.map((a: any) => ({ id: a.id, name: a.name }));
        setArtists(items);
        if (items.length > 0) {
          setSelectedArtist(items[0].id);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingArtists(false));

    api
      .rankings("albums", params)
      .then((data) => {
        const items = data.items.map((a: any) => ({ id: a.id, name: a.name }));
        setAlbums(items);
        if (items.length > 0) {
          setSelectedAlbum(items[0].id);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingAlbums(false));

    api
      .rankings("tracks", params)
      .then((data) => {
        const items = data.items.map((t: any) => ({ id: t.id, name: t.name }));
        setTracks(items);
        if (items.length > 0) {
          setSelectedTrack(items[0].id);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingTracks(false));
  }, []);

  const handleCustomize = () => {
    if (template === "artist") {
      if (selectedArtist) {
        navigate(
          `/music/artists/${encodeURIComponent(selectedArtist)}?edit=template`,
        );
      } else {
        navigate(`/music/artists/preview?edit=template`);
      }
    } else if (template === "album") {
      if (selectedAlbum) {
        navigate(
          `/music/albums/${encodeURIComponent(selectedAlbum)}?edit=template`,
        );
      } else {
        navigate(`/music/albums/preview?edit=template`);
      }
    } else {
      if (selectedTrack) {
        navigate(
          `/music/tracks/${encodeURIComponent(selectedTrack)}?edit=template`,
        );
      } else {
        navigate(`/music/tracks/preview?edit=template`);
      }
    }
  };

  return (
    <article className="panel padded settings-form">
      <h2>Music page templates</h2>
      <p>
        Customize the layout and widgets shared by the music pages. Changes to a
        template apply to every page of that type.
      </p>
      <div className="form-grid">
        <label>
          Page type
          <Select
            aria-label="Page type"
            value={template}
            onChange={(val) => setTemplate(val as "artist" | "album" | "track")}
          >
            <option value="artist">Artist page</option>
            <option value="album">Album page</option>
            <option value="track">Track page</option>
          </Select>
        </label>
        {template === "artist" && (
          <label>
            Preview artist
            {artists.length > 0 ? (
              <Select
                aria-label="Preview artist"
                value={selectedArtist}
                onChange={(val) => setSelectedArtist(val)}
              >
                {artists.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="empty-preview-notice field-hint">
                {loadingArtists
                  ? "Loading artists…"
                  : "No artists in the archive. An empty preview will be used."}
              </span>
            )}
          </label>
        )}
        {template === "album" && (
          <label>
            Preview album
            {albums.length > 0 ? (
              <Select
                aria-label="Preview album"
                value={selectedAlbum}
                onChange={(val) => setSelectedAlbum(val)}
              >
                {albums.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="empty-preview-notice field-hint">
                {loadingAlbums
                  ? "Loading albums…"
                  : "No albums in the archive. An empty preview will be used."}
              </span>
            )}
          </label>
        )}
        {template === "track" && (
          <label>
            Preview track
            {tracks.length > 0 ? (
              <Select
                aria-label="Preview track"
                value={selectedTrack}
                onChange={(val) => setSelectedTrack(val)}
              >
                {tracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="empty-preview-notice field-hint">
                {loadingTracks
                  ? "Loading tracks…"
                  : "No tracks in the archive. An empty preview will be used."}
              </span>
            )}
          </label>
        )}
      </div>
      <div className="connection-actions">
        <button
          type="button"
          className="button secondary"
          onClick={handleCustomize}
        >
          <Icon>tune</Icon>{" "}
          {template === "artist"
            ? "Customize artist template"
            : template === "album"
              ? "Customize album template"
              : "Customize track template"}
        </button>
      </div>
    </article>
  );
}
export function HttpsGuideModal({ close }: { close: () => void }) {
  return (
    <Modal title="HTTPS and domain setup guide" close={close}>
      <div className="guide https-guide-dialog">
        <p>
          Use a trusted HTTPS name reachable over LAN or VPN. Keep scrobbl.rs
          private; this setup does not require router port forwarding. Local use
          on 127.0.0.1 can continue with its loopback callback.
        </p>
        <details open>
          <summary>
            <span>Use a free DuckDNS name</span>
            <Icon>expand_more</Icon>
          </summary>
          <ol>
            <li>
              Register a free name at{" "}
              <a
                href="https://www.duckdns.org/"
                target="_blank"
                rel="noreferrer"
              >
                DuckDNS
              </a>
              .
            </li>
            <li>
              In your certificate manager, use the DuckDNS DNS integration and
              token for a Let’s Encrypt DNS-01 challenge. Keep the token in that
              manager, with persistent certificate/account data and automatic
              renewal.
            </li>
            <li>
              Resolve that exact hostname to your reverse proxy’s private LAN
              address. Configure a local DNS record in your router, DNS resolver
              or VPN DNS settings. Use whichever service manages DNS on your
              network; all clients must resolve the name to that reachable
              private address.
            </li>
          </ol>
        </details>
        <details open>
          <summary>
            <span>Use your own domain</span>
            <Icon>expand_more</Icon>
          </summary>
          <ol>
            <li>
              Choose a subdomain you control and resolve it to your proxy’s
              private address on LAN/VPN.
            </li>
            <li>
              Use a trusted certificate you already manage, or DNS-01 through
              your authoritative DNS provider. Its integration and credentials
              may differ from your registrar; automation depends on the
              provider.
            </li>
            <li>
              Enable automatic renewal and persist the certificate manager’s
              data. Keep DNS credentials there.
            </li>
          </ol>
        </details>
        <h3>Reverse proxy: the data you need</h3>
        <ol>
          <li>
            Choose the external HTTPS origin, including any nonstandard port.
            The proxy must listen on that private reachable port and serve a
            trusted certificate for the name.
          </li>
          <li>
            Set its upstream to scrobbl.rs’s internal HTTP address and port.
            Ensure the proxy can reach the app across their private/container
            network.
          </li>
          <li>
            Forward the full path and query and preserve the external Host
            header, including any nonstandard port. scrobbl.rs ignores Forwarded
            and X-Forwarded-* headers. Restrict its upstream port to the proxy’s
            private network; there is no trusted forwarding-header list to
            configure.
          </li>
          <li>
            Set SCROBBL_EXTERNAL_ORIGIN to that exact HTTPS origin and restart
            the app. SCROBBL_BIND and SCROBBL_PORT control the internal HTTP
            listener (0.0.0.0:3210 inside Docker). Open the HTTPS name in your
            browser and sign in there before connecting Spotify.
          </li>
          <li>
            Copy the exact redirect URI displayed below into Spotify. Match
            scheme, hostname, port and callback path. Do not change the host in
            the middle of an authorization attempt.
          </li>
          <li>
            Verify private DNS, certificate trust/chain, callback return to the
            same authenticated session and automatic certificate renewal. After
            an interrupted authorization, start Connect Spotify again.
          </li>
        </ol>
        <p>
          If the browser reports a certificate error, fix DNS, the hostname and
          full certificate chain before signing in. A 403 from the app usually
          means the proxy changed Host or the browser uses a different origin. A
          missing OAuth session means you must sign in at the configured HTTPS
          name and start again. For failed renewals, check the certificate
          manager’s DNS permissions, logs and persistent storage. Never bypass a
          certificate error. DNS tokens belong only in the certificate manager.
        </p>
        <div className="form-actions modal-actions">
          <button type="button" className="button secondary" onClick={close}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
function RefreshIntervals({
  status,
  refresh,
}: {
  status: SpotifyStatus;
  refresh: () => Promise<void>;
}) {
  const incoming = {
    sync: String(status.sync_seconds),
    now: String(status.now_playing_seconds),
  };
  const [draft, setDraft] = useState(incoming);
  const [baseline, setBaseline] = useState(incoming);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();
  const dirty = draft.sync !== baseline.sync || draft.now !== baseline.now;
  useEffect(() => {
    if (!dirty) {
      setDraft(incoming);
      setBaseline(incoming);
    }
  }, [status.sync_seconds, status.now_playing_seconds]);
  return (
    <form
      className="settings-form refresh-intervals"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
          const result = await api.saveSpotifyIntervals({
            sync_seconds: Number(draft.sync),
            now_playing_seconds: Number(draft.now),
          });
          const saved = {
            sync: String(result.sync_seconds),
            now: String(result.now_playing_seconds),
          };
          setDraft(saved);
          setBaseline(saved);
          await refresh();
          toast(
            "Spotify intervals saved. Changes apply without restarting the server.",
          );
        } catch (error) {
          setError(error instanceof Error ? error.message : String(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>Refresh intervals</h3>
      <p>
        Shared by every browser and applied without restarting. Listens come
        from collection; now playing only feeds the live card.
      </p>
      <div className="interval-fields">
        <label>
          Collection interval (seconds)
          <input
            type="number"
            min="60"
            max="86400"
            step="1"
            required
            value={draft.sync}
            disabled={busy}
            onChange={(event) =>
              setDraft((value) => ({ ...value, sync: event.target.value }))
            }
          />
        </label>
        <label>
          Now playing interval (seconds)
          <input
            type="number"
            min="0"
            max="86400"
            step="1"
            required
            value={draft.now}
            disabled={busy}
            onChange={(event) =>
              setDraft((value) => ({ ...value, now: event.target.value }))
            }
          />
        </label>
        <button type="submit" className="secondary" disabled={busy || !dirty}>
          Save intervals
        </button>
      </div>
      <p className="subtle">
        Collection: 60 to 86400 seconds. Now playing: 0 turns it off, otherwise
        30 to 86400 seconds while a page is open. Spotify shares one request
        quota across your developer apps, so slower polling avoids pauses.
      </p>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export interface SpotifyConnectedCardProps {
  status: SpotifyStatus;
  preferences: Preferences;
  refresh: () => Promise<void>;
  busy: boolean;
  action: (run: () => Promise<string | void>) => Promise<void>;
  error: string;
  onOpenHttpsGuide: () => void;
}

export function SpotifyConnectedCard({
  status,
  preferences,
  refresh,
  busy,
  action,
  error,
  onOpenHttpsGuide,
}: SpotifyConnectedCardProps) {
  const [reconfigureApp, setReconfigureApp] = useState(false);
  const [client, setClient] = useState("");
  const [secret, setSecret] = useState("");
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!status.retry_at_ms || status.retry_at_ms <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [status.retry_at_ms]);

  const waiting = !!status.retry_at_ms && status.retry_at_ms > now;
  const remainingSeconds = waiting
    ? Math.max(0, Math.ceil((status.retry_at_ms! - now) / 1000))
    : 0;
  const remainingMinutes = Math.max(1, Math.ceil(remainingSeconds / 60));
  const isQuota = status.rate_limit_reason === "QUOTA_EXCEEDED";

  const connection =
    status.connection === "action_required"
      ? "Action required — reconnect or check permissions"
      : status.connection === "verified"
        ? "Authorization verified on last request"
        : "Authorization saved — not yet verified";

  const collection =
    {
      paused: "Paused",
      waiting: isQuota
        ? "Developer quota exceeded — cooling down"
        : "Waiting for Spotify’s request limit",
      error: "Collection error — will retry",
      active: status.last_sync_ms
        ? "Active — background collection scheduled"
        : "Active — awaiting first collection",
    }[status.collection] || status.collection;

  const coolingDown = !!status.retry_at_ms && status.retry_at_ms > Date.now();
  const nextAttempt = coolingDown
    ? date(status.retry_at_ms, preferences)
    : status.connected && status.last_attempt_ms
      ? date(
          Math.max(
            Date.now(),
            status.last_attempt_ms + status.sync_seconds * 1000,
          ),
          preferences,
        )
      : "After authorization";
  const limitStatus = waiting
    ? `${isQuota ? "Developer quota exceeded" : "Request limit"} · retry ${date(status.retry_at_ms, preferences)} (${remainingMinutes} ${remainingMinutes === 1 ? "minute" : "minutes"})`
    : status.rate_limit_reason === "QUOTA_EXCEEDED"
      ? "Developer quota exceeded · waiting for Spotify"
      : status.rate_limit_reason
        ? "Request limit · waiting for Spotify"
        : "Normal";

  return (
    <div className="spotify-card spotify-operational-card">
      <header className="connection-card-header">
        <div className="connection-identity">
          <span className="connection-provider-icon">
            <Icon>headphones</Icon>
          </span>
          <div className="connection-identity-copy">
            <strong className="connection-title">Spotify</strong>
            <span className="connection-collection">{collection}</span>
          </div>
        </div>
        <span
          id="connection-badge"
          className={`connection-badge ${status.connection === "verified" ? "connection-verified" : status.connection === "action_required" ? "connection-warning" : ""}`}
        >
          <Icon>
            {status.connection === "verified"
              ? "check_circle"
              : status.connection === "action_required"
                ? "error_outline"
                : "link"}
          </Icon>
          <span className="connection-badge-copy">
            {status.connection === "verified" ? "Connected" : connection}
          </span>
        </span>
      </header>

      <SpotifyNotice status={status} preferences={preferences} />
      <ErrorText>{error}</ErrorText>

      <div className="connection-actions">
        <button
          type="button"
          className="primary"
          disabled={busy || !status.connected || coolingDown}
          onClick={() =>
            void action(async () => {
              const result = await api.sync();
              return `Connection checked and sync complete: ${result.added} new listens, ${result.reconciled} reconciled, ${result.duplicates} already present.`;
            })
          }
        >
          <Icon>sync</Icon>Verify &amp; sync now
        </button>
        {(coolingDown || status.collection === "error") && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void action(async () => {
                const result = await api.retrySpotifyNow();
                return result.message;
              })
            }
          >
            Retry collection now
          </button>
        )}
        <SpotifyConnectButton
          connected={status.connected}
          disabled={busy || !status.configured}
          refresh={refresh}
        />
      </div>

      <section className="connection-section">
        <div className="connection-section-heading">
          <h3>Collection status &amp; diagnostics</h3>
          <Link className="text-link" to="/activities">
            Collection and import reports
            <Icon>arrow_forward</Icon>
          </Link>
        </div>
        <dl className="connection-facts">
          <div>
            <dt>Last successful collection</dt>
            <dd>{date(status.last_sync_ms, preferences)}</dd>
          </div>
          <div>
            <dt>New listens in last successful collection</dt>
            <dd>
              {status.last_added === null
                ? "Not yet known"
                : status.last_added === 0
                  ? "0 — successful, no new listens"
                  : status.last_added}
            </dd>
          </div>
          <div>
            <dt>Last collection attempt</dt>
            <dd>{date(status.last_attempt_ms, preferences)}</dd>
          </div>
          <div>
            <dt>Next attempt</dt>
            <dd>{nextAttempt}</dd>
          </div>
          <div>
            <dt>Authorization last verified</dt>
            <dd>{date(status.verified_at_ms, preferences)}</dd>
          </div>
          <div>
            <dt>Request limit</dt>
            <dd>{limitStatus}</dd>
          </div>
        </dl>
        {status.coverage_warning && (
          <p className="warning">{status.coverage_warning}</p>
        )}
        {status.review_count > 0 && (
          <div className="connection-review-actions">
            <span>
              {number.format(status.review_count)} records need review
            </span>
            <Link className="button secondary" to="/review">
              <Icon>rule</Icon>Review possible duplicates
            </Link>
          </div>
        )}
        {status.now_playing_timing && (
          <details className="connection-timing">
            <summary>Last now-playing sample timing</summary>
            <p>
              Server queue{" "}
              {status.now_playing_timing.source_requested_at_ms -
                status.now_playing_timing.requested_at_ms}{" "}
              ms · Spotify request{" "}
              {status.now_playing_timing.response_received_at_ms -
                status.now_playing_timing.source_requested_at_ms}{" "}
              ms · source change{" "}
              {date(status.now_playing_timing.source_timestamp_ms, preferences)}
              . Now playing never creates listens.
            </p>
          </details>
        )}
      </section>

      <section className="connection-section">
        <RefreshIntervals status={status} refresh={refresh} />
      </section>

      <section className="connection-section">
        <h3>Setup</h3>
        <div className="application-action">
          <div>
            <h4>HTTPS and domain</h4>
            <p>
              Spotify sends you back over HTTPS. The guide covers DuckDNS or a
              domain you own.
            </p>
          </div>
          <button
            type="button"
            className="button secondary https-guide-trigger"
            onClick={onOpenHttpsGuide}
          >
            <Icon>lock</Icon>
            <span>HTTPS and domain setup guide</span>
          </button>
        </div>
        <div className="application-action">
          <div>
            <h4>Spotify app credentials</h4>
            <p>
              {status.credentials_from_env
                ? "Managed by the server environment. Change both values there and restart the server."
                : "Client ID and secret of your Spotify developer app."}
            </p>
          </div>
          {!status.credentials_from_env && (
            <button
              type="button"
              className="button secondary"
              aria-expanded={reconfigureApp}
              onClick={() => setReconfigureApp(!reconfigureApp)}
            >
              <Icon>{reconfigureApp ? "close" : "edit"}</Icon>
              <span>{reconfigureApp ? "Cancel" : "Edit app credentials"}</span>
            </button>
          )}
        </div>
        {reconfigureApp && !status.credentials_from_env && (
          <form
            className="spotify-credentials-edit"
            onSubmit={(e) => {
              e.preventDefault();
              void action(async () => {
                await api.credentials(client, secret);
                setClient("");
                setSecret("");
                setReconfigureApp(false);
                return "Spotify app saved.";
              });
            }}
          >
            <div className="form-grid">
              <label>
                Client ID
                <input
                  value={client}
                  required
                  maxLength={256}
                  autoComplete="off"
                  onChange={(e) => setClient(e.target.value)}
                />
              </label>
              <label>
                Client Secret
                <input
                  type="password"
                  value={secret}
                  required
                  maxLength={256}
                  autoComplete="off"
                  onChange={(e) => setSecret(e.target.value)}
                />
              </label>
            </div>
            <button type="submit" className="secondary" disabled={busy}>
              Save Spotify app
            </button>
          </form>
        )}
        <div className="application-action">
          <div>
            <h4>Disconnect Spotify</h4>
            <p>
              Stops collection and keeps your listening archive. You can also
              revoke access in your Spotify account’s Apps settings.
            </p>
          </div>
          <button
            type="button"
            className="secondary danger"
            disabled={busy || !status.connected}
            onClick={() =>
              void action(async () => {
                await api.disconnect();
                return "Spotify disconnected. Your listening archive is kept.";
              })
            }
          >
            <Icon>link_off</Icon>Disconnect
          </button>
        </div>
      </section>
    </div>
  );
}

export interface SpotifySetupWizardProps {
  status: SpotifyStatus;
  preferences: Preferences;
  refresh: () => Promise<void>;
  busy: boolean;
  action: (run: () => Promise<string | void>) => Promise<void>;
  error: string;
  onOpenHttpsGuide: () => void;
}

export function SpotifySetupWizard({
  status,
  preferences,
  refresh,
  busy,
  action,
  error,
  onOpenHttpsGuide,
}: SpotifySetupWizardProps) {
  const [client, setClient] = useState("");
  const [secret, setSecret] = useState("");
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!status.retry_at_ms || status.retry_at_ms <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [status.retry_at_ms]);

  const waiting = !!status.retry_at_ms && status.retry_at_ms > now;
  const remainingSeconds = waiting
    ? Math.max(0, Math.ceil((status.retry_at_ms! - now) / 1000))
    : 0;
  const remainingMinutes = Math.max(1, Math.ceil(remainingSeconds / 60));
  const isQuota = status.rate_limit_reason === "QUOTA_EXCEEDED";

  const connection = status.configured
    ? "Ready to connect"
    : "App setup needed";

  const collection =
    {
      paused: "Paused",
      waiting: "Waiting for Spotify’s request limit",
      error: "Collection error — will retry",
      active: status.last_sync_ms
        ? "Active — background collection scheduled"
        : "Active — awaiting first collection",
    }[status.collection] || status.collection;

  return (
    <div className="spotify-card spotify-setup-card">
      <header className="connection-card-header">
        <div className="connection-identity">
          <span className="connection-provider-icon">
            <Icon>headphones</Icon>
          </span>
          <div className="connection-identity-copy">
            <strong className="connection-title">Spotify</strong>
            <span className="connection-collection">{collection}</span>
          </div>
        </div>
        <span id="connection-badge" className="connection-badge">
          <Icon>link</Icon>
          <span>{connection}</span>
        </span>
      </header>

      <div className="spotify-details spotify-setup-body">
        <SpotifyNotice status={status} preferences={preferences} />

        <ol className="connection-steps" aria-label="Spotify connection steps">
          <li className="connection-step">
            <div className="step-heading">
              <span className="step-number">1</span>
              <div>
                <h3>Set up your Spotify app</h3>
                {status.configured && (
                  <span className="credentials-saved" role="status">
                    <Icon>check_circle</Icon>App credentials saved
                  </span>
                )}
                <p>
                  {status.configured
                    ? "Credentials saved. You can authorize your account in step 2 or update credentials below."
                    : "Register the redirect URI, save it in Spotify, then save your app credentials here."}
                </p>
              </div>
            </div>
            <details className="guide" open={!status.configured}>
              <summary>
                <Icon>settings</Icon>
                <span>
                  <strong>Create or configure your Spotify app</strong>
                  <small>Redirect URI and app credentials</small>
                </span>
                <Icon>expand_more</Icon>
              </summary>
              <p>
                Complete these steps in order. Keep the Developer Dashboard open
                alongside scrobbl.rs.
              </p>
              <ol>
                <li>
                  Open the{" "}
                  <a
                    href="https://developer.spotify.com/dashboard"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Spotify Developer Dashboard
                  </a>{" "}
                  and create an app for your listening archive, selecting Web
                  API.
                </li>
                <li>
                  Register this exact redirect URI:
                  <code id="redirect-uri">{status.redirect_uri}</code>
                  <CopyButton value={status.redirect_uri} disabled={busy}>
                    Copy redirect URI
                  </CopyButton>
                </li>
                <li>
                  Click <strong>Save</strong> in the Spotify Developer Dashboard
                  after adding the redirect URI. Unsaved changes cause
                  “redirect_uri: Not matching configuration”. Check app
                  eligibility and permitted users, then copy the Client ID and
                  Client Secret into the fields below.
                </li>
              </ol>
              <div className="https-guide-action-row">
                <button
                  type="button"
                  className="button secondary https-guide-trigger"
                  onClick={onOpenHttpsGuide}
                >
                  <Icon>lock</Icon>
                  <span>HTTPS and domain setup guide</span>
                </button>
              </div>
              {status.credentials_from_env ? (
                <p>
                  Spotify app credentials are managed by the server environment.
                  Change both values there and restart the server.
                </p>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void action(async () => {
                      await api.credentials(client, secret);
                      setClient("");
                      setSecret("");
                      return "Spotify app saved. Choose Connect Spotify to authorize your account.";
                    });
                  }}
                >
                  <label>
                    Client ID
                    <input
                      value={client}
                      required
                      maxLength={256}
                      autoComplete="off"
                      onChange={(e) => setClient(e.target.value)}
                    />
                  </label>
                  <label>
                    Client Secret
                    <input
                      type="password"
                      value={secret}
                      required
                      maxLength={256}
                      autoComplete="off"
                      onChange={(e) => setSecret(e.target.value)}
                    />
                  </label>
                  <p className="subtle">
                    Stored on the server. Saved credentials are never returned
                    to the browser.
                  </p>
                  <button type="submit" className="secondary" disabled={busy}>
                    Save Spotify app
                  </button>
                </form>
              )}
            </details>
          </li>
          <li className="connection-step">
            <div className="step-heading">
              <span className="step-number">2</span>
              <div>
                <h3>Authorize your account</h3>
                <p>
                  {status.configured
                    ? "Ready to connect. Spotify opens in a separate tab; this page shows the result."
                    : "Save your app credentials in step 1 to enable Connect Spotify."}
                </p>
              </div>
            </div>
            <ErrorText>{error}</ErrorText>
            <div className="connection-actions">
              <SpotifyConnectButton
                connected={status.connected}
                disabled={busy || !status.configured}
                refresh={refresh}
              />
            </div>
          </li>
        </ol>

        {/* Polling intervals directly on main surface */}
        <div className="spotify-intervals-surface">
          <RefreshIntervals status={status} refresh={refresh} />
        </div>

        <details className="connection-monitor" open={status.connected}>
          <summary>
            <span>Collection status &amp; diagnostics</span>
            <Icon>expand_more</Icon>
          </summary>
          <p>
            Authorization and collection are separate. A saved authorization is
            not a continuous health check.
          </p>
          <dl className="diagnostics">
            <div>
              <dt>Authorization last verified</dt>
              <dd>{date(status.verified_at_ms, preferences)}</dd>
            </div>
            <div>
              <dt>Last collection attempt</dt>
              <dd>{date(status.last_attempt_ms, preferences)}</dd>
            </div>
            <div>
              <dt>Last successful collection</dt>
              <dd>{date(status.last_sync_ms, preferences)}</dd>
            </div>
            <div>
              <dt>New listens in last successful collection</dt>
              <dd>
                {status.last_added === null
                  ? "Not yet known"
                  : status.last_added === 0
                    ? "0 — successful, no new listens"
                    : status.last_added}
              </dd>
            </div>
            <div>
              <dt>Collection interval</dt>
              <dd>Every {status.sync_seconds} seconds</dd>
            </div>
            <div>
              <dt>Rate limit &amp; cooldown status</dt>
              <dd>
                {waiting ? (
                  <span>
                    {isQuota
                      ? "Developer quota exceeded"
                      : "Request rate limit active"}
                    {" — retry at "}
                    {date(status.retry_at_ms, preferences)}
                    {` (${remainingMinutes} ${remainingMinutes === 1 ? "minute" : "minutes"} / ${remainingSeconds}s remaining)`}
                  </span>
                ) : status.rate_limit_reason === "QUOTA_EXCEEDED" ? (
                  "Developer quota exceeded — retry requested; waiting for Spotify’s response"
                ) : status.rate_limit_reason ? (
                  "Request rate limit — retry requested; waiting for Spotify’s response"
                ) : (
                  "Normal — no cooldown active"
                )}
              </dd>
            </div>
            <div>
              <dt>Next attempt / request limit</dt>
              <dd>
                {status.retry_at_ms && status.retry_at_ms > Date.now()
                  ? date(status.retry_at_ms, preferences)
                  : status.connected && status.last_attempt_ms
                    ? date(
                        Math.max(
                          Date.now(),
                          status.last_attempt_ms + status.sync_seconds * 1000,
                        ),
                        preferences,
                      )
                    : "After authorization"}
              </dd>
            </div>
          </dl>
          {status.now_playing_timing && (
            <details>
              <summary>Last now-playing sample timing</summary>
              <p>
                Request:{" "}
                {date(
                  status.now_playing_timing.source_requested_at_ms,
                  preferences,
                )}
                . Response:{" "}
                {date(
                  status.now_playing_timing.response_received_at_ms,
                  preferences,
                )}
                .
              </p>
              <p>
                Server queue:{" "}
                {status.now_playing_timing.source_requested_at_ms -
                  status.now_playing_timing.requested_at_ms}{" "}
                ms. Provider request:{" "}
                {status.now_playing_timing.response_received_at_ms -
                  status.now_playing_timing.source_requested_at_ms}{" "}
                ms.
              </p>
              <p>
                Source playback-state change:{" "}
                {date(
                  status.now_playing_timing.source_timestamp_ms,
                  preferences,
                )}
                . This source timestamp does not measure propagation delay. Now
                playing never creates listens.
              </p>
            </details>
          )}
        </details>

        <p>
          You can also revoke access in your Spotify account’s Apps settings.
          Disconnecting keeps the listening archive.
        </p>
      </div>
    </div>
  );
}

export function Connections({
  status,
  preferences,
  refresh,
  statusError,
}: {
  status: SpotifyStatus | null;
  preferences: Preferences;
  refresh: () => Promise<void>;
  statusError: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showHttpsGuide, setShowHttpsGuide] = useState(false);
  const toast = useToast();

  async function action(run: () => Promise<string | void>) {
    setBusy(true);
    setError("");
    try {
      const message = await run();
      await refresh();
      if (message) toast(message);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast(message, true);
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  if (!status)
    return (
      <>
        <ErrorText>{statusError}</ErrorText>
        {!statusError && <SkeletonCard label="Loading connection status…" />}
      </>
    );

  return (
    <article className="panel padded connections-panel">
      <div className="settings-section-intro">
        <h2>Connections</h2>
        <p>
          Collection runs while scrobbl.rs is running, even with the browser
          closed.
        </p>
      </div>
      <ErrorText>{statusError}</ErrorText>

      {status.connected ? (
        <SpotifyConnectedCard
          status={status}
          preferences={preferences}
          refresh={refresh}
          busy={busy}
          action={action}
          error={error}
          onOpenHttpsGuide={() => setShowHttpsGuide(true)}
        />
      ) : (
        <SpotifySetupWizard
          status={status}
          preferences={preferences}
          refresh={refresh}
          busy={busy}
          action={action}
          error={error}
          onOpenHttpsGuide={() => setShowHttpsGuide(true)}
        />
      )}

      {showHttpsGuide && (
        <HttpsGuideModal close={() => setShowHttpsGuide(false)} />
      )}
    </article>
  );
}
export function DataRecovery({
  preferences,
  active,
}: {
  preferences: Preferences;
  active: boolean;
}) {
  return (
    <article className="panel padded settings-form">
      <h2>Data & recovery</h2>
      <p>Your archive’s operations and saved reports.</p>
      <Link to="/activities" className="button secondary">
        View persistent activities
      </Link>
      <Recovery preferences={preferences} active={active} />
    </article>
  );
}
export const SECTIONS: [string, string, string][] = [
  ["general", "General", "tune"],
  ["account", "Account", "person"],
  ["application", "Application", "apps"],
  ["appearance", "Appearance", "palette"],
  ["connections", "Connections", "link"],
  ["images", "Image providers", "image"],
  ["mcp", "MCP server", "hub"],
  ["imports", "Imported files", "upload_file"],
  ["data", "Data & recovery", "inventory_2"],
];

export function Settings({
  section,
  preferences,
  saved,
  appearance,
  status,
  refresh,
  statusError,
  visible = true,
}: {
  section: string;
  preferences: Preferences;
  saved: (p: Preferences) => void;
  appearance: ReturnType<typeof useAppearance>;
  status: SpotifyStatus | null;
  refresh: () => Promise<void>;
  statusError: string;
  visible?: boolean;
}) {
  return (
    <div className="settings-page">
      <Heading title="Settings & connections">
        Preferences for your instance and this browser.
      </Heading>
      <label className="settings-section-select">
        Settings section
        <Select
          aria-label="Settings section"
          value={section}
          onChange={(value) => navigate(`/settings/${value}`)}
        >
          {SECTIONS.map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
        </Select>
      </label>
      <div className="settings-layout">
        <nav className="settings-tabs" aria-label="Settings sections">
          {SECTIONS.map(([key, title, icon]) => (
            <Link
              key={key}
              to={`/settings/${key}`}
              aria-current={section === key ? "page" : undefined}
            >
              <Icon>{icon}</Icon>
              {title}
            </Link>
          ))}
        </nav>
        <div className="settings-panels">
          {section === "images" && <ArtworkProviderSettings />}
          {section === "account" && <AccountSettings />}
          {section === "application" && <ApplicationSettings />}
          <div hidden={section !== "mcp"}>
            {section === "mcp" && (
              <McpSettingsSection preferences={preferences} />
            )}
          </div>
          <div hidden={section !== "general"}>
            <General preferences={preferences} saved={saved} />
          </div>
          <div hidden={section !== "appearance"}>
            <Appearance appearance={appearance} />
          </div>
          <div hidden={section !== "connections"}>
            <Connections
              status={status}
              preferences={preferences}
              refresh={refresh}
              statusError={statusError}
            />
          </div>
          <div hidden={section !== "data"}>
            <DataRecovery
              preferences={preferences}
              active={visible && section === "data"}
            />
          </div>
          <div hidden={section !== "imports"}>
            {section === "imports" && (
              <ImportFiles
                preferences={preferences}
                active={visible && section === "imports"}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
