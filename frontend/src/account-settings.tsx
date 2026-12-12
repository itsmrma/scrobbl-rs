import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, setCsrf } from "./api";
import type { AccountProfile } from "./api";
import type { UpdateStatus } from "./generated";
import { useLoad } from "./load";
import { SkeletonCard } from "./skeleton";
import { Link } from "./navigation";
import {
  ErrorText,
  Icon,
  Modal,
  number,
  safeExternalUrl,
  useToast,
} from "./ui";
import { PasswordFeedback, passwordChecks } from "./account";
import { LifecycleScreen } from "./lifecycle-screen";
import { describeIds, FieldError, useFormValidation } from "./validation";

function useAccount() {
  return useLoad(api.account, "account", true, undefined, true);
}
async function prepareAvatar(file: File): Promise<Blob> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("Choose a PNG, JPEG or WebP photo.");
  }
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 512 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare this photo.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob
            ? resolve(blob)
            : reject(new Error("Could not prepare this photo.")),
        "image/png",
      ),
    );
  } finally {
    image.close();
  }
}
function Avatar({
  profile,
  large = false,
}: {
  profile: AccountProfile | null;
  large?: boolean;
}) {
  return (
    <span className={`account-avatar ${large ? "large" : ""}`}>
      {profile?.avatar_url ? (
        <img
          src={profile.avatar_url}
          alt=""
          width={large ? 64 : 28}
          height={large ? 64 : 28}
        />
      ) : (
        <Icon>person</Icon>
      )}
    </span>
  );
}

export function AccountMenu({ logout }: { logout: () => void }) {
  const profile = useAccount();
  const [updateRev, setUpdateRev] = useState(0);
  const update = useLoad(
    () => api.updateStatus(),
    `update-status:${updateRev}`,
    true,
    undefined,
    true,
  );
  useEffect(() => {
    const onUpdate = () => setUpdateRev((v) => v + 1);
    window.addEventListener("scrobbl-update-status", onUpdate);
    return () => window.removeEventListener("scrobbl-update-status", onUpdate);
  }, []);
  const updateAvailable = Boolean(update.data?.update_available);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<"restart" | "stop" | null>(null);
  const toast = useToast();
  const close = () => menu.current?.hidePopover();
  useLayoutEffect(() => {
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
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="icon-button account-trigger"
        aria-label={
          updateAvailable ? "Account menu (update available)" : "Account menu"
        }
        title={updateAvailable ? "Update available" : undefined}
        popoverTarget="account-menu"
        aria-expanded={open}
        onClick={(event) => event.currentTarget.focus()}
      >
        <Avatar profile={profile.data} />
        {updateAvailable && (
          <span className="account-update-dot" aria-hidden="true" />
        )}
      </button>
      <div
        popover="auto"
        id="account-menu"
        className="account-menu panel"
        ref={menu}
        onToggle={(e) => setOpen(e.newState === "open")}
      >
        <div className="account-menu-heading">
          <Avatar profile={profile.data} />
          <div>
            <strong>
              {profile.data?.name || profile.data?.username || "Your account"}
            </strong>
            <small>Owner account</small>
          </div>
        </div>
        <ErrorText>{profile.error}</ErrorText>
        <nav aria-label="Account actions">
          <Link to="/settings/account" onClick={close}>
            <Icon>manage_accounts</Icon>Account settings
          </Link>
          <Link to="/settings/application" onClick={close}>
            <Icon>tune</Icon>Application settings
            {updateAvailable && (
              <span className="menu-update-badge">Update</span>
            )}
          </Link>
          <hr />
          <button
            type="button"
            onClick={() => {
              close();
              setAction("restart");
            }}
          >
            <Icon>restart_alt</Icon>Restart application
          </button>
          <button
            type="button"
            onClick={() => {
              close();
              setAction("stop");
            }}
          >
            <Icon>power_settings_new</Icon>Stop application
          </button>
          <hr />
          <button
            type="button"
            onClick={async () => {
              try {
                await api.logout();
                close();
                setCsrf(null);
                logout();
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), true);
              }
            }}
          >
            <Icon>logout</Icon>Sign out
          </button>
        </nav>
      </div>
      {action && (
        <ApplicationDialog action={action} close={() => setAction(null)} />
      )}
    </>
  );
}

export function AccountSettings() {
  const profile = useAccount();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();
  const profileValidation = useFormValidation<"email">();
  const passwordValidation = useFormValidation<
    "current" | "password" | "confirmation"
  >();
  const confirmCustomMessage = (nextConfirm: string, nextPassword: string) =>
    nextConfirm && nextConfirm !== nextPassword
      ? "The passwords do not match."
      : "";
  const initialized = useRef(false);
  useLayoutEffect(() => {
    if (profile.data && !initialized.current) {
      setName(profile.data.name);
      setEmail(profile.data.email ?? "");
      initialized.current = true;
    }
  }, [profile.data]);
  const save = async (operation: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError("");
    try {
      await operation();
      toast(message);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="account-settings">
      <article className="panel padded settings-form">
        <h2>Your account</h2>
        <p>
          Your profile belongs to this archive. Your photo appears in the
          account menu.
        </p>
        <ErrorText>{profile.error || error}</ErrorText>
        {!profile.data && !profile.error && (
          <SkeletonCard label="Loading account…" />
        )}
        {profile.data && (
          <>
            <div className="profile-photo-row">
              <Avatar profile={profile.data} large />
              <div className="profile-photo-controls">
                <label className="profile-upload">
                  Profile photo
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={busy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      void save(
                        async () => api.uploadAvatar(await prepareAvatar(file)),
                        "Profile photo saved.",
                      );
                    }}
                  />
                </label>
                <small>
                  PNG, JPEG or WebP · Large photos are resized automatically
                </small>
                {profile.data.avatar_source === "gravatar" && (
                  <small className="field-hint">
                    Using Gravatar from your email. Upload a photo to override
                    it.
                  </small>
                )}
                {profile.data.avatar_source === "custom" &&
                  profile.data.avatar_url && (
                    <div className="profile-photo-actions">
                      <button
                        type="button"
                        className="secondary profile-photo-remove"
                        disabled={busy}
                        onClick={() =>
                          void save(api.removeAvatar, "Profile photo removed.")
                        }
                      >
                        <Icon>delete</Icon>Remove photo
                      </button>
                    </div>
                  )}
              </div>
            </div>
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  !profileValidation.validateForm(e.currentTarget, [
                    { key: "email", name: "email" },
                  ])
                ) {
                  return;
                }
                void save(() => api.saveAccount(name, email), "Profile saved.");
              }}
            >
              <label htmlFor="account-username">
                Username
                <input
                  id="account-username"
                  name="username"
                  value={profile.data.username || ""}
                  readOnly
                  autoComplete="username"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </label>
              <label htmlFor="account-name">
                Display name
                <input
                  id="account-name"
                  name="name"
                  value={name}
                  maxLength={80}
                  autoComplete="name"
                  enterKeyHint="next"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label htmlFor="account-email">
                Email (optional — used for Gravatar)
                <input
                  id="account-email"
                  name="email"
                  type="email"
                  value={email}
                  maxLength={254}
                  placeholder="you@example.com"
                  autoComplete="email"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="done"
                  aria-invalid={
                    profileValidation.getError("email") ? "true" : "false"
                  }
                  aria-describedby={describeIds(
                    profileValidation.getError("email") &&
                      "account-email-error",
                  )}
                  onBlur={(e) =>
                    profileValidation.validateField("email", e.currentTarget)
                  }
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (profileValidation.getError("email")) {
                      profileValidation.validateField("email", e.currentTarget);
                    }
                  }}
                />
                <FieldError
                  id="account-email-error"
                  error={profileValidation.getError("email")}
                />
              </label>
              <button type="submit" className="primary" disabled={busy}>
                <Icon>save</Icon>Save profile
              </button>
            </form>
          </>
        )}
      </article>
      <article className="panel padded settings-form">
        <h2>Password & access</h2>
        <p>
          Changing your password signs out other browser sessions. This browser
          stays signed in.
        </p>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (
              !passwordValidation.validateForm(e.currentTarget, [
                { key: "current", name: "currentPassword" },
                { key: "password", name: "newPassword" },
                {
                  key: "confirmation",
                  name: "confirmPassword",
                  customMessage: confirmCustomMessage(confirmation, password),
                },
              ])
            ) {
              return;
            }
            if (password !== confirmation) {
              setError("The passwords do not match.");
              return;
            }
            void save(async () => {
              await api.changePassword(current, password);
              setCurrent("");
              setPassword("");
              setConfirmation("");
              passwordValidation.clearErrors();
            }, "Password changed. Other browser sessions have been signed out.");
          }}
        >
          <label htmlFor="account-current-password">
            Current password
            <input
              id="account-current-password"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              enterKeyHint="next"
              required
              value={current}
              maxLength={1024}
              aria-invalid={
                passwordValidation.getError("current") ? "true" : "false"
              }
              aria-describedby={describeIds(
                passwordValidation.getError("current") &&
                  "account-current-password-error",
              )}
              onBlur={(e) =>
                passwordValidation.validateField("current", e.currentTarget)
              }
              onChange={(e) => {
                setCurrent(e.target.value);
                if (passwordValidation.getError("current")) {
                  passwordValidation.validateField("current", e.currentTarget);
                }
              }}
            />
            <FieldError
              id="account-current-password-error"
              error={passwordValidation.getError("current")}
            />
          </label>
          <label htmlFor="account-new-password">
            New password
            <input
              id="account-new-password"
              name="newPassword"
              type="password"
              autoComplete="new-password"
              enterKeyHint="next"
              required
              value={password}
              maxLength={1024}
              aria-invalid={
                passwordValidation.getError("password") ? "true" : "false"
              }
              aria-describedby={describeIds(
                "password-guidance",
                passwordValidation.getError("password") &&
                  "account-new-password-error",
              )}
              onBlur={(e) =>
                passwordValidation.validateField("password", e.currentTarget)
              }
              onChange={(e) => {
                setPassword(e.target.value);
                if (passwordValidation.getError("password")) {
                  passwordValidation.validateField("password", e.currentTarget);
                }
              }}
            />
            <FieldError
              id="account-new-password-error"
              error={passwordValidation.getError("password")}
            />
          </label>
          <label htmlFor="account-confirm-password">
            Confirm new password
            <input
              id="account-confirm-password"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              enterKeyHint="done"
              required
              value={confirmation}
              maxLength={1024}
              aria-invalid={
                passwordValidation.getError("confirmation") ? "true" : "false"
              }
              aria-describedby={describeIds(
                passwordValidation.getError("confirmation") &&
                  "account-confirm-password-error",
              )}
              onBlur={(e) =>
                passwordValidation.validateField(
                  "confirmation",
                  e.currentTarget,
                  confirmCustomMessage(confirmation, password),
                )
              }
              onChange={(e) => {
                const next = e.target.value;
                setConfirmation(next);
                if (passwordValidation.getError("confirmation")) {
                  passwordValidation.validateField(
                    "confirmation",
                    e.currentTarget,
                    confirmCustomMessage(next, password),
                  );
                }
              }}
            />
            <FieldError
              id="account-confirm-password-error"
              error={passwordValidation.getError("confirmation")}
            />
          </label>
          <PasswordFeedback
            password={password}
            username={profile.data?.username || ""}
          />
          <button
            type="submit"
            className="primary"
            disabled={
              busy ||
              !passwordChecks(password, profile.data?.username || "").every(
                (c) => c.met,
              )
            }
          >
            <Icon>lock</Icon>Change password
          </button>
        </form>
      </article>
    </div>
  );
}

function since(ms: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days`;
}

function size(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function AboutApplication() {
  const info = useLoad(() => api.application(), "application-info");
  const update = useLoad(() => api.updateStatus(), "application-update");
  const [checked, setChecked] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const toast = useToast();
  const data = info.data;
  const updateData = checked ?? update.data;
  const releaseHref = safeExternalUrl(updateData?.release_url ?? null);

  async function checkUpdates() {
    setChecking(true);
    try {
      const next = await api.checkUpdate();
      setChecked(next);
      window.dispatchEvent(new CustomEvent("scrobbl-update-status"));
      if (next.error) {
        toast(next.error, true);
      } else if (next.update_available && next.latest_version) {
        toast(`Update available: v${next.latest_version}`);
      } else {
        toast("scrobbl.rs is up to date.");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setChecking(false);
    }
  }

  return (
    <article className="panel padded about-application">
      <div className="about-identity">
        <span className="wordmark about-wordmark">
          scrobbl<span className="accent">.</span>
          <span className="wordmark-suffix">rs</span>
        </span>
        <p>
          A private listening archive. Your listens, corrections and images stay
          on this server.
        </p>
      </div>
      <ErrorText>{info.error}</ErrorText>
      {data ? (
        <dl className="connection-facts">
          <div>
            <dt>Version</dt>
            <dd>
              {data.version}
              {data.revision !== "development" &&
                ` · ${data.revision.slice(0, 7)}`}
            </dd>
          </div>
          <div>
            <dt>Running for</dt>
            <dd>{since(data.started_at_ms)}</dd>
          </div>
          <div>
            <dt>Listens</dt>
            <dd>{number.format(data.listens)}</dd>
          </div>
          <div>
            <dt>Archive since</dt>
            <dd>
              {data.first_listen_ms
                ? new Date(data.first_listen_ms).toLocaleDateString("en-GB", {
                    year: "numeric",
                    month: "long",
                  })
                : "No listens yet"}
            </dd>
          </div>
          <div>
            <dt>Artists · albums · tracks</dt>
            <dd>
              {number.format(data.artists)} · {number.format(data.albums)} ·{" "}
              {number.format(data.tracks)}
            </dd>
          </div>
          <div>
            <dt>Saved images</dt>
            <dd>
              {number.format(data.images)} ({size(data.artwork_bytes)})
            </dd>
          </div>
          <div>
            <dt>Listens &amp; catalog data</dt>
            <dd>{size(data.listens_bytes)}</dd>
          </div>
          <div>
            <dt>Archive database total</dt>
            <dd>{size(data.archive_bytes)}</dd>
          </div>
          <div>
            <dt>AI models on disk</dt>
            <dd>{size(data.models_bytes)}</dd>
          </div>
          <div>
            <dt>Ask projection on disk</dt>
            <dd>{size(data.projection_bytes)}</dd>
          </div>
          <div>
            <dt>Backups on disk</dt>
            <dd>{size(data.backups_bytes)}</dd>
          </div>
          <div>
            <dt>Total app data</dt>
            <dd>{size(data.total_storage_bytes)}</dd>
          </div>
          <div>
            <dt>Database schema</dt>
            <dd>{data.schema ?? "—"}</dd>
          </div>
        </dl>
      ) : (
        !info.error && <SkeletonCard label="Loading application details…" />
      )}
      <div className="about-update-row">
        <div className="about-update-copy">
          <strong>Updates</strong>
          <p className="field-hint">
            {updateData?.update_available && updateData.latest_version ? (
              <>
                Version <strong>v{updateData.latest_version}</strong> is
                available (current: v{updateData.current_version}).{" "}
                {releaseHref && (
                  <a href={releaseHref} target="_blank" rel="noreferrer">
                    View release
                  </a>
                )}{" "}
                Pull the latest Docker image and restart the container to
                update.
              </>
            ) : updateData?.checked_at_ms ? (
              <>
                Up to date (v{updateData.current_version}). Last checked{" "}
                {new Intl.DateTimeFormat("en-GB", {
                  day: "2-digit",
                  month: "short",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  hourCycle: "h23",
                }).format(updateData.checked_at_ms)}
                .
              </>
            ) : (
              "Checked daily against GitHub Releases. You can also check manually."
            )}
          </p>
          {updateData?.error && <ErrorText>{updateData.error}</ErrorText>}
        </div>
        <button
          type="button"
          className="btn btn-secondary secondary"
          disabled={checking}
          onClick={() => void checkUpdates()}
        >
          <Icon>system_update_alt</Icon>
          {checking ? "Checking…" : "Check for updates"}
        </button>
      </div>
      <div className="about-links">
        <a
          href="https://github.com/itsmrma/scrobbl-rs"
          target="_blank"
          rel="noreferrer"
        >
          Source code
          <Icon>open_in_new</Icon>
        </a>
        <a
          href="https://github.com/itsmrma/scrobbl-rs/issues"
          target="_blank"
          rel="noreferrer"
        >
          Report a problem
          <Icon>open_in_new</Icon>
        </a>
        <a href="/licenses">Licenses · {data?.license ?? "GPL-3.0-or-later"}</a>
      </div>
    </article>
  );
}

export function ApplicationSettings() {
  const [action, setAction] = useState<"restart" | "stop" | null>(null);
  return (
    <>
      <AboutApplication />
      <article className="panel padded settings-form">
        <h2>Application</h2>
        <p>Manage scrobbl.rs without restarting or shutting down your host.</p>
        <div className="application-action">
          <div>
            <h3>Startup screen</h3>
            <p>
              Inspect the scrobbl.rs boot and archive verification screen at any
              time.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary secondary"
            onClick={() =>
              window.dispatchEvent(new Event("preview-startup-screen"))
            }
          >
            <Icon>bolt</Icon>Preview startup screen
          </button>
        </div>
        <div className="application-action">
          <div>
            <h3>Restart application</h3>
            <p>
              Close the archive safely and start scrobbl.rs again. Saved data
              and account access are retained.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary secondary"
            onClick={() => setAction("restart")}
          >
            <Icon>restart_alt</Icon>Restart application
          </button>
        </div>
        <div className="application-action">
          <div>
            <h3>Stop application</h3>
            <p>
              Stop collection and close scrobbl.rs. Start the application again
              from Docker or your process manager.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-danger secondary danger"
            onClick={() => setAction("stop")}
          >
            <Icon>power_settings_new</Icon>Stop application
          </button>
        </div>
        {action && (
          <ApplicationDialog action={action} close={() => setAction(null)} />
        )}
      </article>
    </>
  );
}
function ApplicationDialog({
  action,
  close,
}: {
  action: "restart" | "stop";
  close: () => void;
}) {
  const [phase, setPhase] = useState<"confirm" | "active">("confirm");
  const [error, setError] = useState("");

  const confirm = async () => {
    setError("");
    try {
      await api.controlApplication(action);
      setPhase("active");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("confirm");
    }
  };

  if (phase === "active") {
    return <LifecycleScreen action={action} onDismiss={close} />;
  }

  return (
    <Modal
      title={action === "restart" ? "Restart application" : "Stop application"}
      close={close}
    >
      <ErrorText>{error}</ErrorText>
      <p>
        {action === "restart"
          ? "Restart scrobbl.rs now? Collection pauses while the archive closes and reopens."
          : "Stop scrobbl.rs now? Collection will stop and this page will become unavailable. You will need Docker or your process manager to start it again."}
      </p>
      <p>
        Your saved archive is retained. Your host and other containers stay
        running.
      </p>
      <div className="form-actions">
        <button
          type="button"
          className="secondary"
          autoFocus
          data-autofocus=""
          onClick={close}
        >
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => void confirm()}
        >
          {action === "restart" ? "Restart now" : "Stop now"}
        </button>
      </div>
    </Modal>
  );
}
