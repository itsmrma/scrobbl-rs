import { useState } from "react";
import type { FocusEvent } from "react";
import { api, setCsrf } from "./api";
import { useAppearance } from "./preferences";
import { ErrorText, Icon, Wordmark } from "./ui";
import {
  confirmCustomMessage,
  describeIds,
  FieldError,
  useFormValidation,
} from "./validation";

export function passwordChecks(password: string, username = "") {
  const compact = password.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const sequences = [
    "abcdefghijklmnopqrstuvwxyz",
    "0123456789",
    "qwertyuiop",
    "asdfghjkl",
    "zxcvbnm",
  ];
  const lower = password.toLowerCase();
  const sequential = sequences.some((sequence) =>
    [sequence, Array.from(sequence).reverse().join("")].some((order) =>
      Array.from({ length: order.length - 2 }, (_, i) =>
        order.slice(i, i + 3),
      ).some((part) => lower.includes(part)),
    ),
  );
  const accountName = username.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const chars = Array.from(password);
  const repeated =
    chars.length > 0 &&
    [1, 2, 3, 4].some(
      (n) =>
        chars.length % n === 0 && chars.every((c, i) => c === chars[i % n]),
    );
  return [
    { label: "At least 8 characters", met: chars.length >= 8 },
    { label: "At least one letter", met: /\p{L}/u.test(password) },
    { label: "At least one number", met: /\p{N}/u.test(password) },
    {
      label: "At least one special character",
      met: /[^\p{L}\p{N}\s]/u.test(password),
    },
    {
      label: "No sequences or repeating patterns",
      met: password.length > 0 && !sequential && !repeated,
    },
    {
      label: "Different from your username",
      met:
        password.length > 0 &&
        (!username ||
          ![
            accountName,
            `${accountName}password`,
            `${accountName}123456789`,
          ].includes(compact)),
    },
    {
      label: "Password is too long. Try a shorter passphrase.",
      hidden: true,
      met: new TextEncoder().encode(password).length <= 1024,
    },
  ];
}

export function PasswordFeedback({
  password,
  username = "",
}: {
  password: string;
  username?: string;
}) {
  return (
    <div className="password-guidance" id="password-guidance">
      <p>Choose a unique password. You can paste from a password manager.</p>
      <ul>
        {passwordChecks(password, username)
          .filter((check) => !check.hidden || !check.met)
          .map(({ label, met }) => (
            <li key={label} className={met ? "requirement-met" : ""}>
              <Icon>{met ? "check_circle" : "radio_button_unchecked"}</Icon>
              {label}
            </li>
          ))}
      </ul>
    </div>
  );
}

function Username({
  value,
  change,
  enterKeyHint = "next",
  error,
  onBlur,
  onClearIfValid,
}: {
  value: string;
  change: (s: string) => void;
  enterKeyHint?: "next" | "done";
  error?: string;
  onBlur?: (e: FocusEvent<HTMLInputElement>) => void;
  onClearIfValid?: (el: HTMLInputElement) => void;
}) {
  return (
    <label htmlFor="auth-username">
      Username
      <input
        id="auth-username"
        name="username"
        aria-label="Username"
        value={value}
        onChange={(e) => {
          change(e.target.value);
          onClearIfValid?.(e.currentTarget);
        }}
        onBlur={onBlur}
        autoComplete="username"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint={enterKeyHint}
        required
        minLength={3}
        maxLength={40}
        pattern="[a-zA-Z0-9._\-]+"
        autoFocus
        aria-invalid={error ? "true" : "false"}
        aria-describedby={describeIds(
          "username-hint",
          error && "auth-username-error",
        )}
      />
      <FieldError id="auth-username-error" error={error} />
      <small id="username-hint">
        3–40 letters, numbers, dots, underscores or hyphens. Not case sensitive.
      </small>
    </label>
  );
}

export function UsernameSetup({ done }: { done: () => Promise<void> }) {
  const [username, setUsername] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const validation = useFormValidation<"username">();
  return (
    <div className="auth-layout">
      <div className="auth-story">
        <div className="brand">
          <img
            src={`${import.meta.env.BASE_URL}favicon.svg`}
            alt=""
            width="34"
            height="34"
          />
          <Wordmark />
        </div>
        <h1>
          Claim your owner identity<span className="accent">.</span>
        </h1>
        <p>
          Your archive now supports an explicit owner username for signing in
          across devices. Choose yours once to open your listening ledger.
        </p>
      </div>
      <main className="account-upgrade auth-card panel padded">
        <h2>
          Choose your username<span className="accent">.</span>
        </h2>
        <p>
          Add a username to finish setting up your owner account. Your existing
          listens and settings remain untouched.
        </p>
        <form
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              !validation.validateForm(e.currentTarget, [
                { key: "username", name: "username" },
              ])
            ) {
              return;
            }
            setBusy(true);
            setError("");
            try {
              await api.setUsername(username);
              await done();
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Username
            value={username}
            change={setUsername}
            enterKeyHint="done"
            error={validation.getError("username")}
            onBlur={(e) =>
              validation.validateField("username", e.currentTarget)
            }
            onClearIfValid={(el) => {
              if (validation.getError("username")) {
                validation.validateField("username", el);
              }
            }}
          />
          <ErrorText>{error}</ErrorText>
          <button
            type="submit"
            className="btn btn-primary primary"
            disabled={busy}
          >
            Save username and open archive<Icon>arrow_forward</Icon>
          </button>
        </form>
      </main>
    </div>
  );
}

export function Auth({
  setup,
  usernameRequired,
  done,
}: {
  setup: boolean;
  usernameRequired: boolean;
  done: () => Promise<void>;
}) {
  useAppearance();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const validation = useFormValidation<
    "username" | "password" | "confirmation"
  >();
  const valid = passwordChecks(password, username).every((c) => c.met);
  return (
    <div className="auth-layout">
      <div className="auth-story">
        <a className="brand" href="/">
          <img
            src={`${import.meta.env.BASE_URL}favicon.svg`}
            alt=""
            width="34"
            height="34"
          />
          <Wordmark />
        </a>
        <h1>
          A little archive<span className="accent">.</span>
          <br />A lifetime of listening<span className="accent">.</span>
        </h1>
        <p>
          Your favourite songs, the late-night repeats, the artists you keep
          coming back to. Preserved in an immutable, local-first ledger on your
          own server.
        </p>
        <ul className="auth-highlights">
          <li>Private by default with zero third-party CDNs or telemetry</li>
          <li>Local SQLite WAL archive with instant rankings and provenance</li>
          <li>Live Spotify collection and ListenBrainz import</li>
        </ul>
      </div>
      <main className="auth-card">
        <h2>
          {setup ? "Make this space yours" : "Welcome back"}
          <span className="accent">.</span>
        </h2>
        <p>
          {setup
            ? "Create your owner account to start your listening archive."
            : "Sign in to your listening archive."}
        </p>
        {!setup && !usernameRequired && (
          <p className="subtle">
            Sign in with your existing password. You’ll choose a username next.
          </p>
        )}
        <form
          noValidate
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229 &&
              e.target instanceof HTMLInputElement
            ) {
              e.preventDefault();
              const submit = e.currentTarget.querySelector<HTMLButtonElement>(
                'button[type="submit"]',
              );
              if (submit && !submit.disabled)
                e.currentTarget.requestSubmit(submit);
            }
          }}
          onSubmit={async (e) => {
            e.preventDefault();
            const fields: Array<{
              key: "username" | "password" | "confirmation";
              name: string;
              customMessage?: string;
            }> = [];
            if (setup || usernameRequired) {
              fields.push({ key: "username", name: "username" });
            }
            fields.push({ key: "password", name: "password" });
            if (setup) {
              fields.push({
                key: "confirmation",
                name: "passwordConfirmation",
                customMessage: confirmCustomMessage(confirmation, password),
              });
            }
            if (!validation.validateForm(e.currentTarget, fields)) {
              return;
            }
            setBusy(true);
            setError("");
            try {
              if (setup && !valid)
                throw new Error("Check the password requirements below.");
              if (setup && password !== confirmation)
                throw new Error("The passwords do not match.");
              const result = await api.login(password, setup, username);
              setCsrf(result.csrf);
              setPassword("");
              setConfirmation("");
              validation.clearErrors();
              await done();
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {(setup || usernameRequired) && (
            <Username
              value={username}
              change={setUsername}
              enterKeyHint="next"
              error={validation.getError("username")}
              onBlur={(e) =>
                validation.validateField("username", e.currentTarget)
              }
              onClearIfValid={(el) => {
                if (validation.getError("username")) {
                  validation.validateField("username", el);
                }
              }}
            />
          )}
          <div className="password-control">
            <label htmlFor="auth-password">Password</label>
            <div className="password-field">
              <input
                id="auth-password"
                name="password"
                type={show ? "text" : "password"}
                value={password}
                required
                maxLength={1024}
                autoComplete={setup ? "new-password" : "current-password"}
                enterKeyHint={setup ? "next" : "done"}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (validation.getError("password")) {
                    validation.validateField("password", e.currentTarget);
                  }
                }}
                onBlur={(e) =>
                  validation.validateField("password", e.currentTarget)
                }
                aria-invalid={
                  validation.getError("password") ? "true" : "false"
                }
                aria-describedby={describeIds(
                  setup && "password-guidance",
                  validation.getError("password") && "auth-password-error",
                )}
              />
              <button
                type="button"
                className="btn-icon icon-button"
                aria-label="Show password"
                aria-pressed={show}
                onClick={() => setShow(!show)}
              >
                <Icon>{show ? "visibility_off" : "visibility"}</Icon>
              </button>
            </div>
            <FieldError
              id="auth-password-error"
              error={validation.getError("password")}
            />
          </div>
          {setup && (
            <>
              <PasswordFeedback password={password} username={username} />
              <label htmlFor="auth-password-confirm">
                Confirm password
                <input
                  id="auth-password-confirm"
                  name="passwordConfirmation"
                  type={show ? "text" : "password"}
                  value={confirmation}
                  required
                  maxLength={1024}
                  autoComplete="new-password"
                  enterKeyHint="done"
                  onChange={(e) => {
                    const next = e.target.value;
                    setConfirmation(next);
                    if (validation.getError("confirmation")) {
                      validation.validateField(
                        "confirmation",
                        e.currentTarget,
                        confirmCustomMessage(next, password),
                      );
                    }
                  }}
                  onBlur={(e) =>
                    validation.validateField(
                      "confirmation",
                      e.currentTarget,
                      confirmCustomMessage(confirmation, password),
                    )
                  }
                  aria-invalid={
                    validation.getError("confirmation") ? "true" : "false"
                  }
                  aria-describedby={describeIds(
                    validation.getError("confirmation") &&
                      "auth-password-confirm-error",
                  )}
                />
                <FieldError
                  id="auth-password-confirm-error"
                  error={validation.getError("confirmation")}
                />
              </label>
              {confirmation && (
                <p
                  className={`password-match ${confirmation === password ? "requirement-met" : "subtle"}`}
                  role="status"
                >
                  <Icon>
                    {confirmation === password
                      ? "check_circle"
                      : "radio_button_unchecked"}
                  </Icon>
                  {confirmation === password
                    ? "Passwords match"
                    : "Enter the same password again"}
                </p>
              )}
            </>
          )}
          <ErrorText>{error}</ErrorText>
          <button
            type="submit"
            className="btn btn-primary primary"
            aria-busy={busy}
            disabled={
              busy ||
              (setup && (!valid || !confirmation || password !== confirmation))
            }
          >
            {busy && (
              <span className="spinner-dot spinner-sm" aria-hidden="true" />
            )}
            {setup ? "Create your archive" : "Sign in"}
          </button>
        </form>
      </main>
    </div>
  );
}
