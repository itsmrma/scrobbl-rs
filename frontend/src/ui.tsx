import { queueArtwork, useArtworkRevision } from "./artwork-activity";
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
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setCopied(false);
    setError("");
  }, [value]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="copy-control">
      <button
        type="button"
        className="btn btn-secondary secondary"
        disabled={disabled}
        onClick={async () => {
          setError("");
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
          } catch {
            setCopied(false);
            setError("Could not copy. Select and copy the text manually.");
          }
        }}
      >
        <Icon>content_copy</Icon>
        {children}
      </button>
      <span className="copy-feedback" role="status">
        {copied && (
          <>
            <Icon>check</Icon>
            <span className="visually-hidden">Copied</span>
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
  children,
}: {
  url?: string | null;
  large?: boolean;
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
    if (!local || !source || !marker.current) return;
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
  }, [local, source, cacheMiss, cleanUrl]);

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

  const downloading =
    local && !failed && ready?.source !== source && cacheMiss === source;

  return local && !failed && ready?.source === source ? (
    <span
      className={`cover image-frame ${large ? "large" : ""} ${!loaded ? "is-loading" : ""}`}
    >
      {!loaded && (
        <span className="cover-loader" aria-hidden="true">
          <Spinner size={large ? "lg" : "sm"} />
        </span>
      )}
      <img
        ref={(node) => {
          marker.current = node;
          if (node?.complete && node.naturalWidth > 0 && !loaded) {
            setLoaded(true);
          }
        }}
        className={`cover-image ${large ? "zoomable" : ""} ${loaded ? "is-loaded" : ""}`}
        src={ready.src}
        alt=""
        loading="eager"
        referrerPolicy="no-referrer"
        tabIndex={large ? 0 : undefined}
        role={large ? "button" : undefined}
        aria-label={large ? "View enlarged artwork" : undefined}
        onClick={large ? () => setZoomed(true) : undefined}
        onKeyDown={
          large
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setZoomed(true);
                }
              }
            : undefined
        }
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

export function Toasts({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<
    { id: number; message: string; error: boolean }[]
  >([]);
  const next = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout);
    },
    [],
  );
  const dismiss = (id: number) =>
    setToasts((items) => items.filter((item) => item.id !== id));
  function notify(message: string, error = false) {
    const id = next.current++;
    setToasts((items) => [...items, { id, message, error }]);
    const timer = setTimeout(() => {
      dismiss(id);
      timers.current.delete(timer);
    }, 5000);
    timers.current.add(timer);
  }
  return (
    <ToastContext value={notify}>
      {children}
      <div className="toasts" aria-live="polite" aria-relevant="additions">
        {toasts.map((item) => (
          <div
            className={`toast ${item.error ? "error" : ""}`}
            key={item.id}
            role="status"
          >
            <div>{item.message}</div>
            <button
              type="button"
              className="btn-icon icon-button"
              aria-label="Dismiss notification"
              onClick={() => dismiss(item.id)}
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
