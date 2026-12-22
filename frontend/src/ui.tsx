import { queueArtwork, useArtworkRevision } from "./artwork-activity";
import { resolveArtworkSource } from "./api";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  ReactNode,
  RefObject,
} from "react";
import type { Preferences } from "./generated";

export function Icon({ children }: { children: string }) {
  return (
    <span className="material-icons-outlined" aria-hidden="true">
      {children}
    </span>
  );
}

export function Wordmark({ name = "scrobbl.rs" }: { name?: string }) {
  return name === "scrobbl.rs" ? (
    <span className="wordmark">
      scrobbl<span className="accent">.</span>
      <span className="wordmark-suffix">rs</span>
    </span>
  ) : (
    <span className="wordmark">
      {name}
      {!name.endsWith(".") && <span className="accent">.</span>}
    </span>
  );
}

export type ButtonVariant =
  "primary" | "secondary" | "ghost" | "icon" | "danger";

export const buttonClass = (
  variant: ButtonVariant = "secondary",
  extra = "",
) => {
  const map: Record<ButtonVariant, string> = {
    primary: "btn btn-primary primary",
    secondary: "btn btn-secondary secondary",
    ghost: "btn btn-ghost",
    icon: "btn-icon icon-button",
    danger: "btn btn-danger danger",
  };
  return `${map[variant]} ${extra}`.trim();
};

export function Button({
  variant = "secondary",
  className = "",
  type = "button",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return (
    <button type={type} className={buttonClass(variant, className)} {...rest}>
      {children}
    </button>
  );
}

export function CopyButton({
  value,
  children,
  disabled = false,
}: {
  value: string;
  children: ReactNode;
  disabled?: boolean;
}) {
  const [copiedCount, setCopiedCount] = useState(0);
  const [error, setError] = useState("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(() => {
    clearTimer();
    setCopiedCount(0);
    setError("");
    return clearTimer;
  }, [value]);
  return (
    <div className="copy-control">
      <button
        type="button"
        className="btn btn-secondary secondary"
        disabled={disabled}
        onClick={async () => {
          setError("");
          clearTimer();
          try {
            await navigator.clipboard.writeText(value);
            setCopiedCount((c) => c + 1);
            timerRef.current = setTimeout(() => {
              timerRef.current = null;
              setCopiedCount(0);
            }, 3000);
          } catch {
            setCopiedCount(0);
            setError("Could not copy. Select and copy the text manually.");
          }
        }}
      >
        <Icon>content_copy</Icon>
        {children}
      </button>
      <span className="copy-feedback" role="status">
        {copiedCount > 0 && (
          <>
            <Icon>check</Icon>
            <span className="visually-hidden">
              {copiedCount % 2 === 0 ? "Copied\u00A0" : "Copied"}
            </span>
          </>
        )}
      </span>
      {error && (
        <span className="copy-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

export function Spinner({
  size = "sm",
}: {
  size?: "sm" | "md" | "lg";
} = {}) {
  return (
    <span
      className={`spinner-dot${size !== "md" ? ` spinner-${size}` : ""}`}
      aria-hidden="true"
    />
  );
}

export function LoadingDots() {
  return (
    <span className="loading-dots" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

function isOutsideDialogRect(
  event: { clientX: number; clientY: number },
  dialog: HTMLDialogElement,
): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

/**
 * Provides declarative `closedby="any"` light-dismiss plus a drag-safe
 * pointerdown+pointerup fallback when `closedBy` is unsupported (e.g. Safari).
 */
export function useDialogLightDismiss(
  dialogRef: RefObject<HTMLDialogElement | null>,
  onClose: () => void,
) {
  const pointerDownOutside = useRef(false);
  return {
    closedby: "any" as const,
    onPointerDown: (event: React.PointerEvent<HTMLDialogElement>) => {
      const dialog = dialogRef.current;
      pointerDownOutside.current =
        !!dialog &&
        event.target === dialog &&
        isOutsideDialogRect(event, dialog);
    },
    onPointerUp: (event: React.PointerEvent<HTMLDialogElement>) => {
      const wasOutside = pointerDownOutside.current;
      pointerDownOutside.current = false;
      const dialog = dialogRef.current;
      if (!dialog || "closedBy" in dialog) return;
      if (
        wasOutside &&
        event.target === dialog &&
        isOutsideDialogRect(event, dialog)
      ) {
        onClose();
      }
    },
  };
}

export function Cover({
  url,
  large = false,
  hero = false,
  children,
}: {
  url?: string | null;
  large?: boolean;
  hero?: boolean;
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const globalRevision = useArtworkRevision(url);
  const [localRevision, setLocalRevision] = useState(0);
  const revision = globalRevision + localRevision;
  const [ready, setReady] = useState<{ source: string; src: string } | null>(
    null,
  );
  const [loaded, setLoaded] = useState(false);
  const [cacheMiss, setCacheMiss] = useState("");
  const [zoomed, setZoomed] = useState(false);
  const marker = useRef<HTMLElement | null>(null);
  const lightboxRef = useRef<HTMLDialogElement>(null);
  const lightboxDismiss = useDialogLightDismiss(lightboxRef, () =>
    setZoomed(false),
  );

  useEffect(() => {
    if (!zoomed) return;
    const dialog = lightboxRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, [zoomed]);

  const cleanUrl = url?.split("?")[0] ?? "";
  const local = cleanUrl.startsWith("/api/v1/artwork/");
  const source = local ? `${cleanUrl}?image_revision=${revision}` : "";

  useEffect(() => {
    setLoaded(false);
    const src = ready?.src;
    return () => {
      if (src?.startsWith("blob:")) URL.revokeObjectURL(src);
    };
  }, [ready?.src]);

  useEffect(() => {
    if (!local || !source) return;
    // Demo seam (ticket #335): when the API boundary resolves the artwork
    // synchronously, skip the /api/v1/artwork/... HTTP request entirely.
    const resolved = resolveArtworkSource(cleanUrl);
    if (resolved !== null) {
      setReady({ source, src: resolved });
      return;
    }
    if (hero) {
      if (cacheMiss !== source) {
        setReady({ source, src: `${source}&cached=true` });
        return;
      }
      let current = true;
      void queueArtwork(source, true)
        .then((blob) => {
          if (current) setReady({ source, src: URL.createObjectURL(blob) });
        })
        .catch(() => {
          if (current) setFailed(true);
        });
      return () => {
        current = false;
      };
    }
    if (!marker.current) return;
    let pending = false;
    let current = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (cacheMiss !== source) {
          observer.disconnect();
          setReady({ source, src: `${source}&cached=true` });
        } else if (!pending) {
          pending = true;
          observer.disconnect();
          void queueArtwork(source, !!marker.current?.closest(".music-heading"))
            .then((blob) => {
              if (current) setReady({ source, src: URL.createObjectURL(blob) });
            })
            .catch(() => {
              if (current) setFailed(true);
            });
        }
      },
      { rootMargin: cacheMiss === source ? "0px" : "240px" },
    );
    observer.observe(marker.current);
    return () => {
      current = false;
      observer.disconnect();
    };
  }, [local, source, cacheMiss, cleanUrl, hero]);

  useEffect(() => setFailed(false), [cleanUrl, globalRevision]);

  useEffect(() => {
    if (!failed || !local) return;
    const due = Date.now() + 60_000;
    const retry = () => {
      if (!document.hidden && Date.now() >= due) {
        setFailed(false);
        setLocalRevision((v) => v + 1);
      }
    };
    const timer = setTimeout(retry, 60_000);
    document.addEventListener("visibilitychange", retry);
    window.addEventListener("online", retry);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", retry);
      window.removeEventListener("online", retry);
    };
  }, [failed, local]);

  const sameArtwork = !!cleanUrl && ready?.source.split("?")[0] === cleanUrl;
  const downloading = local && !failed && !sameArtwork && cacheMiss === source;

  const coverImage =
    local && !failed && ready && sameArtwork ? (
      <img
        ref={(node) => {
          marker.current = node;
          if (node?.complete && node.naturalWidth > 0 && !loaded) {
            setLoaded(true);
          }
        }}
        className={`cover-image ${loaded ? "is-loaded" : ""}`}
        src={ready.src}
        alt=""
        width={large ? undefined : 44}
        height={large ? undefined : 44}
        loading={hero ? "eager" : "lazy"}
        decoding={hero ? undefined : "async"}
        fetchPriority={hero ? "high" : undefined}
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={() => {
          if (ready.src.endsWith("&cached=true")) {
            setReady(null);
            setCacheMiss(source);
            return;
          }
          setFailed(true);
        }}
      />
    ) : null;

  return coverImage && ready ? (
    <span
      className={`cover image-frame ${large ? "large" : ""} ${!loaded ? "is-loading" : ""}`}
    >
      {!loaded && (
        <span className="cover-loader" aria-hidden="true">
          <Spinner size={large ? "lg" : "sm"} />
        </span>
      )}
      {large ? (
        <button
          type="button"
          className="cover-zoom-trigger"
          aria-label="View enlarged artwork"
          onClick={() => setZoomed(true)}
        >
          {coverImage}
        </button>
      ) : (
        coverImage
      )}
      {children}
      {large && zoomed && (
        <dialog
          ref={lightboxRef}
          className="artwork-lightbox"
          aria-label="Enlarged artwork"
          {...lightboxDismiss}
          onCancel={(e) => {
            e.preventDefault();
            setZoomed(false);
          }}
        >
          <div className="artwork-lightbox-container">
            <div className="artwork-lightbox-actions">
              <a
                href={ready.src}
                download="artwork"
                className="button secondary artwork-lightbox-download"
                target={
                  local || ready.src.startsWith("blob:") ? undefined : "_blank"
                }
                rel={
                  local || ready.src.startsWith("blob:")
                    ? undefined
                    : "noopener noreferrer"
                }
              >
                <Icon>download</Icon>
                Download artwork
              </a>
              <button
                type="button"
                className="btn-icon icon-button artwork-lightbox-close"
                aria-label="Close enlarged artwork"
                onClick={() => setZoomed(false)}
              >
                <Icon>close</Icon>
              </button>
            </div>
            <img src={ready.src} alt="" className="artwork-lightbox-image" />
          </div>
        </dialog>
      )}
    </span>
  ) : (
    <span
      ref={(node) => {
        marker.current = node;
      }}
      className={`cover placeholder ${large ? "large" : ""} ${downloading ? "is-loading" : ""}`}
      aria-busy={downloading || undefined}
    >
      {downloading ? (
        <Spinner size={large ? "lg" : "sm"} />
      ) : (
        <Icon>music_note</Icon>
      )}
      {children}
    </span>
  );
}

export const number = new Intl.NumberFormat("en-GB");

export function duration(ms: number | null, compact = false): string {
  if (ms === null) return "Unknown";
  const seconds = Math.floor(ms / 1000),
    minutes = Math.floor(seconds / 60),
    hours = Math.floor(minutes / 60);
  return compact
    ? hours
      ? `${number.format(hours)}h ${minutes % 60}m`
      : `${number.format(minutes)}m`
    : `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
export function date(ms: number | null, preferences: Preferences) {
  if (ms === null) return "Never";
  const hourCycle = preferences.hour_format === "12" ? "h12" : "h23";
  const key = `${preferences.timezone}:${hourCycle}`;
  let formatter = dateFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: preferences.timezone,
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle,
    });
    dateFormatters.set(key, formatter);
  }
  return formatter.format(ms);
}

export function lookupRecord<V>(
  map: Record<string, V>,
  key: string | null | undefined,
): V | undefined {
  if (!key || !Object.hasOwn(map, key)) return undefined;
  return map[key];
}

export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

const SOURCE_LABELS: Record<string, string> = {
  spotify_api: "Spotify collection",
  spotify_import: "Spotify import",
  listenbrainz: "ListenBrainz",
};

export function formatSources(sources: string[]): string {
  return [...new Set(sources)]
    .map((source) => lookupRecord(SOURCE_LABELS, source) || source)
    .join(" + ");
}

/**
 * Signature typographic header (`Name.`): every page and entity title ends
 * immediately with the warm/accent period `<span className="accent">.</span>`.
 */
export function Heading({
  title,
  children,
  actions,
}: {
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const cleanTitle = title.endsWith(".") ? title.slice(0, -1) : title;
  return (
    <div className="page-heading">
      <div className="page-heading-copy">
        <h1>
          {cleanTitle}
          <span className="accent">.</span>
        </h1>
        {children && <p>{children}</p>}
      </div>
      {actions && <div className="page-heading-actions">{actions}</div>}
    </div>
  );
}

export function Notice({
  children,
  title,
  tone = "error",
}: {
  children?: ReactNode;
  title: string;
  tone?: "error" | "warning" | "success" | "info";
}) {
  return children ? (
    <div
      className={`notice notice-${tone}`}
      role={tone === "error" ? "alert" : "status"}
    >
      <Icon>
        {
          {
            error: "error_outline",
            warning: "schedule",
            success: "check_circle",
            info: "info",
          }[tone]
        }
      </Icon>
      <div>
        <strong>{title}</strong>
        <div className="notice-message">{children}</div>
      </div>
    </div>
  ) : null;
}

export function ErrorText({ children }: { children?: ReactNode }) {
  return <Notice title="Something needs attention">{children}</Notice>;
}

const ToastContext = createContext<(message: string, error?: boolean) => void>(
  () => {},
);
export const useToast = () => useContext(ToastContext);

type ToastTimerEntry = {
  timer: ReturnType<typeof setTimeout> | null;
  remaining: number;
  startedAt: number | null;
  hovered: boolean;
  focused: boolean;
};

export function Toasts({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<
    { id: number; message: string; error: boolean }[]
  >([]);
  const next = useRef(0);
  const entries = useRef(new Map<number, ToastTimerEntry>());
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef(new Map<number, HTMLButtonElement>());
  const priorFocusRef = useRef<HTMLElement | null>(null);
  const pendingFocusRef = useRef<
    { type: "toast"; id: number } | { type: "prior" } | null
  >(null);

  useEffect(() => {
    const currentEntries = entries.current;
    return () => {
      currentEntries.forEach((entry) => {
        if (entry.timer !== null) clearTimeout(entry.timer);
      });
      currentEntries.clear();
    };
  }, []);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    if (pending.type === "toast") {
      buttonRefs.current.get(pending.id)?.focus();
    } else if (priorFocusRef.current?.isConnected) {
      priorFocusRef.current.focus();
      priorFocusRef.current = null;
    }
  }, [toasts]);

  const dismiss = (id: number, fromUser = false) => {
    const entry = entries.current.get(id);
    if (entry?.timer !== null && entry?.timer !== undefined) {
      clearTimeout(entry.timer);
    }
    entries.current.delete(id);
    setToasts((items) => {
      const index = items.findIndex((item) => item.id === id);
      const remaining = items.filter((item) => item.id !== id);
      if (fromUser && index !== -1) {
        if (remaining.length > 0) {
          const nextItem = remaining[Math.min(index, remaining.length - 1)];
          pendingFocusRef.current = { type: "toast", id: nextItem.id };
        } else {
          pendingFocusRef.current = { type: "prior" };
        }
      }
      return remaining;
    });
  };

  function startTimer(id: number, entry: ToastTimerEntry) {
    if (entry.timer !== null || entry.hovered || entry.focused) return;
    if (entry.remaining <= 0) {
      dismiss(id);
      return;
    }
    entry.startedAt = Date.now();
    entry.timer = setTimeout(() => {
      entry.timer = null;
      dismiss(id);
    }, entry.remaining);
  }

  function pauseTimer(id: number) {
    const entry = entries.current.get(id);
    if (!entry || entry.timer === null) return;
    clearTimeout(entry.timer);
    entry.timer = null;
    if (entry.startedAt !== null) {
      entry.remaining = Math.max(
        0,
        entry.remaining - (Date.now() - entry.startedAt),
      );
      entry.startedAt = null;
    }
  }

  function notify(message: string, error = false) {
    const id = next.current++;
    const entry: ToastTimerEntry = {
      timer: null,
      remaining: 5000,
      startedAt: null,
      hovered: false,
      focused: false,
    };
    entries.current.set(id, entry);
    setToasts((items) => [...items, { id, message, error }]);
    startTimer(id, entry);
  }

  return (
    <ToastContext value={notify}>
      {children}
      <div
        ref={containerRef}
        className="toasts"
        role="region"
        aria-label="Notifications"
        aria-live="polite"
        aria-relevant="additions"
        onFocusCapture={(event) => {
          const related = event.relatedTarget;
          if (
            related instanceof HTMLElement &&
            !containerRef.current?.contains(related)
          ) {
            priorFocusRef.current = related;
          }
        }}
      >
        {toasts.map((item) => (
          <div
            className={`toast ${item.error ? "error" : ""}`}
            key={item.id}
            role="status"
            onMouseEnter={() => {
              const entry = entries.current.get(item.id);
              if (!entry) return;
              entry.hovered = true;
              pauseTimer(item.id);
            }}
            onMouseLeave={() => {
              const entry = entries.current.get(item.id);
              if (!entry) return;
              entry.hovered = false;
              startTimer(item.id, entry);
            }}
            onFocusCapture={() => {
              const entry = entries.current.get(item.id);
              if (!entry) return;
              entry.focused = true;
              pauseTimer(item.id);
            }}
            onBlurCapture={(event) => {
              if (
                event.currentTarget.contains(event.relatedTarget as Node | null)
              ) {
                return;
              }
              const entry = entries.current.get(item.id);
              if (!entry) return;
              entry.focused = false;
              startTimer(item.id, entry);
            }}
          >
            <div>{item.message}</div>
            <button
              ref={(node) => {
                if (node) buttonRefs.current.set(item.id, node);
                else buttonRefs.current.delete(item.id);
              }}
              type="button"
              className="btn-icon icon-button"
              aria-label="Dismiss notification"
              onClick={() => dismiss(item.id, true)}
            >
              <Icon>close</Icon>
            </button>
            <span className="toast-time" aria-hidden="true" />
          </div>
        ))}
      </div>
    </ToastContext>
  );
}

export function Modal({
  title,
  children,
  close,
  className = "",
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const lightDismiss = useDialogLightDismiss(ref, close);
  const [previousFocus] = useState<HTMLElement | null>(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const target = dialog.querySelector<HTMLElement>("[data-autofocus]");
    if (target) target.focus();
    return () => {
      if (dialog.open) dialog.close();
      if (
        previousFocus &&
        previousFocus.isConnected &&
        document.activeElement !== previousFocus
      ) {
        previousFocus.focus();
      }
    };
  }, [previousFocus]);
  return (
    <dialog
      ref={ref}
      className={className || undefined}
      {...lightDismiss}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-labelledby={titleId}
    >
      <h2 id={titleId} className="dialog-title">
        {title}
        {!title.endsWith(".") && <span className="accent">.</span>}
      </h2>
      {children}
    </dialog>
  );
}

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** Shown instead of `label` on phones, where every option shares one row. */
  shortLabel?: ReactNode;
  icon?: string;
  className?: string;
  ariaLabel?: string;
}

export interface SegmentedControlProps<T extends string = string> extends Omit<
  React.HTMLAttributes<HTMLDivElement>,
  "onChange"
> {
  value: T;
  onChange: (value: T) => void;
  options: SegmentedOption<T>[];
  ariaLabel: string;
  disabled?: boolean;
}

export function SegmentedControl<T extends string = string>({
  value,
  onChange,
  options,
  ariaLabel,
  disabled = false,
  className = "",
  ...rest
}: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`segmented-control ${className}`.trim()}
      data-count={options.length}
      {...rest}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={`segmented-option ${option.className || ""}`.trim()}
            aria-pressed={active}
            aria-label={option.ariaLabel}
            disabled={disabled}
            onClick={() => onChange(option.value)}
          >
            {option.icon && <Icon>{option.icon}</Icon>}
            {option.shortLabel !== undefined ? (
              <>
                <span className="segmented-label segmented-label-full">
                  {option.label}
                </span>
                <span className="segmented-label segmented-label-short">
                  {option.shortLabel}
                </span>
              </>
            ) : (
              <span className="segmented-label">{option.label}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export type Style = CSSProperties & Record<`--${string}`, string | number>;

export type TopbarCustomizeAction = {
  ariaLabel: string;
  onClick: () => void;
  disabled?: boolean;
  controls?: string;
  pressed?: boolean;
  buttonRef?: RefObject<HTMLButtonElement | null>;
};

export const TopbarCustomizeContext = createContext<
  (action: TopbarCustomizeAction | null) => void
>(() => {});

export function useTopbarCustomize() {
  return useContext(TopbarCustomizeContext);
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    setMatches(media.matches);
    const onChange = () => setMatches(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}
