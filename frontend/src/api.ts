import type {
  Activity,
  ActivityDetail,
  Dashboard,
  RankingPage,
  EntityChoice,
  SearchItem,
  MusicPage,
  ActivityChart,
  History,
  ImportResponse,
  ImportLimits,
  ImportFile,
  IngestReport,
  NowPlaying,
  Preferences,
  SavedPreferences,
  SavePreferences,
  SpotifyStatus,
  SpotifyIntervals,
  Asset,
  ExportSelection,
  Limits,
  Details,
  ArtworkSettings,
  UnavailableArtworkPage,
  ImageCredit,
  Edit,
  GroupPage,
  Listen,
  DashboardLayout,
  DiscoveryRatio,
  ListeningCalendar,
  ListeningMilestones,
  OnThisDay,
  TopRated,
  PeriodComparison,
  McpSettings,
  SaveMcpSettings,
  McpTokenList,
  CreateMcpToken,
  CreatedMcpToken,
  UpdateStatus,
} from "./generated";

export interface BootStatus {
  ready?: boolean;
  stage?: string;
  detail?: string;
  error?: string | null;
}

class SessionExpired extends Error {}
let csrf: string | null = null;
export function setCsrf(value: string | null) {
  csrf = value;
  if (value === null) window.dispatchEvent(new Event("read-cache-cleared"));
}

// Explicit cancellation before document teardown avoids WebKit reporting pending
// same-origin reads as access-control errors when the old document disappears.
const pendingRequests = new Set<AbortController>();
let leavingDocument = false;
function leaveDocument() {
  leavingDocument = true;
  for (const controller of pendingRequests) controller.abort();
}
window.addEventListener("beforeunload", leaveDocument);
window.addEventListener("pagehide", leaveDocument);
window.addEventListener("pageshow", () => {
  leavingDocument = false;
});

// Artwork downloads survive SPA navigation but must be cancelled before the
// document disappears, just like the JSON reads below (not left to WebKit).
export type ApplicationInfo = {
  boot_id: string;
  version: string;
  revision: string;
  started_at_ms: number;
  schema: number | null;
  archive_bytes: number;
  artwork_bytes: number;
  listens_bytes: number;
  backups_bytes: number;
  total_storage_bytes: number;
  listens: number;
  tracks: number;
  artists: number;
  albums: number;
  images: number;
  first_listen_ms: number | null;
  license: string;
  repository: string;
};

export class ArtworkRetry extends Error {
  constructor(public readonly delayMs: number) {
    super("Artwork temporarily unavailable");
  }
}

export async function downloadArtwork(path: string): Promise<Blob> {
  if (leavingDocument)
    throw new DOMException("The page is being left.", "AbortError");
  const controller = new AbortController();
  pendingRequests.add(controller);
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(path, {
      signal: controller.signal,
      credentials: "same-origin",
    });
    if (response.status === 503) {
      const seconds = Number(response.headers.get("Retry-After"));
      throw new ArtworkRetry(
        Number.isFinite(seconds) && seconds > 0
          ? Math.min(seconds * 1000, 2_147_483_647)
          : 60_000,
      );
    }
    if (!response.ok) throw new Error("Artwork download failed");
    return await response.blob();
  } finally {
    clearTimeout(timeout);
    pendingRequests.delete(controller);
  }
}

type RequestOptions = RequestInit & {
  notifyDataChanged?: boolean;
  priority?: "high" | "low" | "auto";
};

async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { notifyDataChanged = true, ...fetchOptions } = options;
  if (leavingDocument)
    throw new DOMException("The page is being left.", "AbortError");
  const controller = new AbortController();
  const cancel = () => controller.abort(fetchOptions.signal?.reason);
  if (fetchOptions.signal?.aborted) cancel();
  else fetchOptions.signal?.addEventListener("abort", cancel, { once: true });
  pendingRequests.add(controller);
  try {
    const headers = new Headers(fetchOptions.headers);
    if (
      fetchOptions.body &&
      !(fetchOptions.body instanceof FormData) &&
      !(fetchOptions.body instanceof Blob)
    )
      headers.set("Content-Type", "application/json");
    if (fetchOptions.method === "POST" && csrf)
      headers.set("X-CSRF-Token", csrf);
    if (fetchOptions.method === "DELETE" && csrf)
      headers.set("X-CSRF-Token", csrf);
    const response = await fetch(path, {
      ...fetchOptions,
      signal: controller.signal,
      headers,
      credentials: "same-origin",
    });
    const data = await response.json().catch((error) => {
      if (controller.signal.aborted) throw error;
      throw new Error("The server returned an unreadable response.");
    });
    if (response.status === 401 && path !== "/api/login") {
      setCsrf(null);
      window.dispatchEvent(new Event("session-expired"));
      throw new SessionExpired("Your session expired. Sign in again.");
    }
    if (!response.ok)
      throw new Error(data.error || `Request failed (${response.status}).`);
    if (
      notifyDataChanged &&
      (fetchOptions.method === "POST" || fetchOptions.method === "DELETE")
    )
      window.dispatchEvent(new Event("read-data-changed"));
    return data;
  } finally {
    pendingRequests.delete(controller);
    fetchOptions.signal?.removeEventListener("abort", cancel);
  }
}

const post = <T>(
  path: string,
  body: unknown = {},
  signal?: AbortSignal,
  notifyDataChanged = true,
) =>
  request<T>(path, {
    method: "POST",
    signal,
    body: body instanceof FormData ? body : JSON.stringify(body),
    notifyDataChanged,
  });

export type Session = {
  authenticated: boolean;
  setup_required: boolean;
  csrf: string | null;
  username_required?: boolean;
  username_setup_required?: boolean;
  username?: string;
};

export type AccountProfile = {
  username: string | null;
  name: string;
  email?: string;
  avatar_url: string | null;
  avatar_source?: "custom" | "gravatar" | "none";
};

export type ConnectOutcome = {
  outcome: "pending" | "processing" | "connected" | "error";
  message: string | null;
};

/** Spotify export details, when every export variant of the listen agrees. */
export type PlaybackContext = {
  device: string | null;
  offline: boolean | null;
  skipped: boolean | null;
  reason_start: string | null;
  reason_end: string | null;
};

export type ReviewRecord = Listen & {
  revision: number;
  playback?: PlaybackContext;
};

export type ReviewPage = {
  total: number;
  page: number;
  decisions_total: number;
  groups: { id: string; items: ReviewRecord[] }[];
  recent: { id: string; at_ms: number; count: number; removed: number }[];
};

export type ListenBrainzOriginalsPage = {
  total: number;
  files: { file_id: string; name: string }[];
  rows: {
    member: string;
    row_number: number;
    outcome: string;
    reason: string | null;
    raw: unknown;
  }[];
};

export type ArtworkCandidate = {
  id: string;
  title: string;
  subtitle: string;
  provider: string;
  provider_label: string;
  preview_url: string;
  image_url: string;
  source_url: string;
  credit: ImageCredit;
};

export type ArtworkCandidatesResponse = {
  target_kind: string;
  target_id: string;
  target_name: string;
  default_query: string;
  query: string;
  current_image_url?: string | null;
  current_provider?: string | null;
  candidates: ArtworkCandidate[];
  warnings: string[];
};

export function artworkPreviewUrl(url: string): string {
  return `/api/v1/artwork-preview?${new URLSearchParams({ url })}`;
}

// ---------------------------------------------------------------------------
// Demo seams (ticket #335). The demo build aliases this module to the demo
// API implementation, which is compile-time checked to satisfy the same
// exported contract. The self-hosted production implementations below are
// inert: Cover keeps firing its /api/v1/artwork/... requests, anchors
// download server-only URLs natively, and Licenses links route to the
// server-rendered /licenses page.
// ---------------------------------------------------------------------------

/**
 * Optional synchronous artwork resolver consulted by the Cover component
 * before it fires an HTTP request. The production build provides no resolver
 * and returns null; the demo implementation returns a locally resolved source
 * (for example a data URL) for /api/v1/artwork/... paths, preventing 404s.
 */
export function resolveArtworkSource(path: string): string | null {
  void path; // The self-hosted build provides no resolver.
  return null;
}

/**
 * Server-only download URLs (Data & recovery assets, ListenBrainz original
 * files). The production build returns false so the browser navigates the
 * anchor natively; the demo implementation generates the file locally as a
 * Blob, triggers the download, and returns true.
 */
export function downloadServerFile(href: string): boolean {
  void href; // The self-hosted build lets the anchor navigate natively.
  return false;
}

/**
 * Licenses link target. The production build routes to the server-rendered
 * /licenses page; the demo implementation returns the bundled third-party
 * notices document instead.
 */
export function licensesUrl(): string {
  return "/licenses";
}

export const api = {
  account: () => request<AccountProfile>("/api/v1/account"),
  saveAccount: (name: string, email?: string) =>
    post<AccountProfile>("/api/v1/account", { name, email }),
  uploadAvatar: (image: Blob) =>
    request<AccountProfile>("/api/v1/account/avatar", {
      method: "POST",
      body: image,
    }),
  removeAvatar: () => post<AccountProfile>("/api/v1/account/avatar/remove"),
  changePassword: (current_password: string, password: string) =>
    post("/api/v1/account/password", { current_password, password }),
  application: () => request<ApplicationInfo>("/api/v1/application"),
  onThisDay: (signal?: AbortSignal) =>
    request<OnThisDay>("/api/v1/on-this-day", { signal }),
  topRated: (signal?: AbortSignal) =>
    request<TopRated>("/api/v1/top-rated", { signal }),
  updateStatus: (options?: RequestOptions) =>
    request<UpdateStatus>("/api/v1/application/update", {
      priority: "low",
      ...options,
    }),
  checkUpdate: () => post<UpdateStatus>("/api/v1/application/update/check"),
  controlApplication: (action: "restart" | "stop") =>
    post("/api/v1/application", { action, confirmed: true }),
  listeningPatterns: (params: URLSearchParams, signal?: AbortSignal) =>
    request<{
      total: number;
      series: Record<string, { label: string; count: number }[]>;
      coverage: Record<
        string,
        { known: number; unknown: number; conflicting: number }
      >;
    }>(`/api/v1/consultation/patterns?${params}`, { signal }),
  reviewTrash: (page = 0) =>
    request<{
      total: number;
      items: (Listen & { decision_id: string | null; trashed_at_ms: number })[];
    }>(`/api/v1/review/trash?page=${page}`),
  automaticReview: () =>
    request<{
      token: string;
      groups: number;
      records: number;
      trash: number;
      separate: number;
      lonely: number;
      remaining: number;
    }>("/api/v1/review/automatic"),
  executeAutomaticReview: (token: string) =>
    post<{ removed: number }>("/api/v1/review/automatic", { token }),
  review: (page = 0, decisionsPage = 0) =>
    request<ReviewPage>(
      `/api/v1/review?page=${page}&decisions_page=${decisionsPage}`,
    ),
  decideReview: (ids: string[], revisions: number[], keep_id: string | null) =>
    post<{ decision_id: string; removed: number }>("/api/v1/review", {
      ids,
      revisions,
      keep_id,
    }),
  undoReview: (id: string) =>
    post(`/api/v1/review/${encodeURIComponent(id)}/undo`),
  nameGroup: (kind: string, id: string, q: string, page: number) =>
    request<GroupPage>(
      `/api/v1/library/${kind}/${id}/group?${new URLSearchParams({ q, page: String(page) })}`,
    ),
  changeNameGroup: (
    kind: string,
    id: string,
    action: string,
    member_ids: string[],
  ) =>
    post<{ group_id: string }>(`/api/v1/library/${kind}/${id}/group`, {
      action,
      member_ids,
    }),
  listenBrainzLimits: () => request<Limits>("/api/v1/listenbrainz/limits"),
  listenBrainzOriginals: (id: string, offset: number) =>
    request<ListenBrainzOriginalsPage>(
      `/api/v1/listenbrainz/jobs/${encodeURIComponent(id)}/originals?offset=${offset}`,
    ),
  importListenBrainz: (form: FormData) =>
    post<{ jobs: string[] }>("/api/v1/listenbrainz/upload", form),
  fetchListenBrainz: (form: { username: string; from: string; to: string }) =>
    post<{ jobs: string[] }>("/api/v1/listenbrainz/fetch", form),
  libraryDetails: (kind: string, id: string) =>
    request<Details>(`/api/v1/library/${kind}/${encodeURIComponent(id)}`),
  editMusic: (kind: string, id: string, form: Edit) =>
    post(`/api/v1/library/${kind}/${encodeURIComponent(id)}`, form),
  uploadArtwork: (kind: string, id: string, file: File) =>
    request(`/api/v1/artwork/${kind}/${encodeURIComponent(id)}/upload`, {
      method: "POST",
      body: file,
      headers: { "Content-Type": file.type || "application/octet-stream" },
    }),
  artworkCandidates: (kind: string, id: string, q?: string) => {
    const qs = q?.trim() ? `?${new URLSearchParams({ q: q.trim() })}` : "";
    return request<ArtworkCandidatesResponse>(
      `/api/v1/artwork/${kind}/${encodeURIComponent(id)}/candidates${qs}`,
    );
  },
  artworkSettings: () => request<ArtworkSettings>("/api/v1/artwork-providers"),
  artworkCredit: (url: string) =>
    request<ImageCredit | null>(url.split("?")[0] + "/credit"),
  saveArtworkSettings: (settings: ArtworkSettings) =>
    post<ArtworkSettings>("/api/v1/artwork-providers", settings),
  backfillArtwork: () =>
    post<{
      ok: boolean;
      queued: number;
      queued_albums: number;
      queued_artists: number;
    }>("/api/v1/artwork/backfill"),
  unavailableArtwork: (params?: {
    kind?: "all" | "artists" | "albums";
    job_id?: string;
    page?: number;
    page_size?: number;
  }) => {
    const search = new URLSearchParams();
    if (params?.kind && params.kind !== "all") search.set("kind", params.kind);
    if (params?.job_id) search.set("job_id", params.job_id);
    if (params?.page) search.set("page", String(params.page));
    if (params?.page_size) search.set("page_size", String(params.page_size));
    const qs = search.toString();
    return request<UnavailableArtworkPage>(
      `/api/v1/artwork/unavailable${qs ? `?${qs}` : ""}`,
    );
  },
  artworkUrl: (
    kind: string,
    id: string,
    url: string | null,
    credit?: ImageCredit | null,
  ) =>
    post(`/api/v1/artwork/${kind}/${encodeURIComponent(id)}`, {
      url,
      ...(credit ? { credit } : {}),
    }),
  session: () => request<Session>("/api/session"),
  login: (password: string, setup: boolean, username?: string) =>
    post<{ csrf: string }>(setup ? "/api/setup" : "/api/login", {
      password,
      username,
    }),
  setUsername: (username: string) => post("/api/owner/username", { username }),
  logout: () => post("/api/logout"),
  preferences: () => request<Preferences>("/api/v1/preferences"),
  savePreferences: (form: SavePreferences) =>
    post<SavedPreferences>("/api/v1/preferences", form),
  saveSelectedPeriod: (period: string, from?: string, to?: string) =>
    post<Preferences>(
      "/api/v1/preferences/period",
      {
        period,
        from: from || null,
        to: to || null,
      },
      undefined,
      false,
    ),
  dashboardLayout: (template?: string) =>
    request<DashboardLayout>(
      template
        ? `/api/v1/dashboard/layout?template=${encodeURIComponent(template)}`
        : "/api/v1/dashboard/layout",
    ),
  saveDashboardLayout: (layout: DashboardLayout, template?: string) =>
    post<DashboardLayout>(
      template
        ? `/api/v1/dashboard/layout?template=${encodeURIComponent(template)}`
        : "/api/v1/dashboard/layout",
      layout,
    ),
  dashboard: (params: URLSearchParams, signal?: AbortSignal) =>
    request<Dashboard>(`/api/dashboard?${params}`, { signal }),
  history: (params: URLSearchParams, signal?: AbortSignal) =>
    request<History>(`/api/history?${params}`, { signal }),
  choices: (kind: string, q: string) =>
    request<EntityChoice[]>(
      `/api/v1/consultation/choices/${kind}?${new URLSearchParams({ q })}`,
    ),
  search: (kind: string, q: string, signal?: AbortSignal) =>
    request<SearchItem[]>(
      `/api/v1/consultation/search/${kind}?${new URLSearchParams({ q })}`,
      { signal },
    ),
  rankings: (kind: string, params: URLSearchParams, signal?: AbortSignal) =>
    request<RankingPage>(`/api/v1/consultation/rankings/${kind}?${params}`, {
      signal,
    }),
  music: (
    kind: string,
    id: string,
    params: URLSearchParams,
    signal?: AbortSignal,
  ) =>
    request<MusicPage>(
      `/api/v1/consultation/music/${kind}/${encodeURIComponent(id)}?${params}`,
      { signal },
    ),
  chart: (params: URLSearchParams, signal?: AbortSignal) =>
    request<ActivityChart>(`/api/v1/consultation/activity?${params}`, {
      signal,
    }),
  discoveryRatio: (params: URLSearchParams, signal?: AbortSignal) =>
    request<DiscoveryRatio>(`/api/v1/consultation/discovery-ratio?${params}`, {
      signal,
    }),
  calendar: (params: URLSearchParams, signal?: AbortSignal) =>
    request<ListeningCalendar>(`/api/v1/consultation/calendar?${params}`, {
      signal,
    }),
  milestones: (params: URLSearchParams, signal?: AbortSignal) =>
    request<ListeningMilestones>(`/api/v1/consultation/milestones?${params}`, {
      signal,
    }),
  periodComparison: (params: URLSearchParams, signal?: AbortSignal) =>
    request<PeriodComparison>(`/api/v1/period-comparison?${params}`, {
      signal,
    }),
  bootStatus: async (signal?: AbortSignal): Promise<BootStatus | null> => {
    try {
      const res = await fetch("/api/boot-status", {
        signal,
        cache: "no-store",
      });
      if (!res.ok) return null;
      return (await res.json()) as BootStatus;
    } catch {
      return null;
    }
  },
  spotify: (options?: RequestOptions) =>
    request<SpotifyStatus>("/api/spotify/status", options),
  saveSpotifyIntervals: (intervals: SpotifyIntervals) =>
    post<SpotifyIntervals>("/api/spotify/intervals", intervals),
  nowPlaying: () => request<NowPlaying | null>("/api/spotify/now-playing"),
  credentials: (client_id: string, client_secret: string) =>
    post("/api/spotify/credentials", { client_id, client_secret }),
  connect: () =>
    post<{ url: string; attempt: string }>(
      "/api/spotify/connect",
      {},
      AbortSignal.timeout(15000),
    ),
  connectStatus: (attempt: string) =>
    request<ConnectOutcome>(
      `/api/spotify/connect/${encodeURIComponent(attempt)}`,
      { signal: AbortSignal.timeout(15000) },
    ),
  cancelConnect: (attempt: string) =>
    post(
      `/api/spotify/connect/${encodeURIComponent(attempt)}`,
      {},
      AbortSignal.timeout(15000),
    ),
  sync: () => post<IngestReport>("/api/spotify/sync"),
  retrySpotifyNow: () =>
    post<{ status: string; message: string }>("/api/spotify/retry-now"),
  disconnect: () => post("/api/spotify/disconnect"),
  importLimits: () => request<ImportLimits>("/api/v1/import/limits"),
  imports: () => request<ImportFile[]>("/api/v1/imports"),
  deleteImportFile: (file_id: string) =>
    post<{ removed: number }>(
      `/api/v1/imports/${encodeURIComponent(file_id)}/delete`,
      { confirm: true },
    ),
  deleteAllImports: () =>
    post<{ removed: number }>("/api/v1/imports/delete-all", { confirm: true }),
  resetArchive: () =>
    post<{ ok: boolean }>("/api/v1/recovery/reset", { confirm: true }),
  importSpotify: (form: FormData) =>
    post<ImportResponse>("/api/import/spotify", form),
  activities: (page = 0, kind = "", options?: RequestOptions) =>
    request<Activity[]>(
      `/api/v1/activities${page || kind ? `?page=${page}&kind=${encodeURIComponent(kind)}` : ""}`,
      options,
    ),
  activity: (id: string, issuesPage = 0) =>
    request<ActivityDetail>(
      `/api/v1/activities/${encodeURIComponent(id)}${issuesPage ? `?issues_page=${issuesPage}` : ""}`,
    ),
  activityAction: (id: string, action: string) =>
    action === "cancel"
      ? post(`/api/v1/activities/${encodeURIComponent(id)}/cancel`)
      : post(`/api/v1/activities/${encodeURIComponent(id)}`, { action }),
  acknowledgeActivity: (id: string) =>
    post<{ ok: boolean }>(
      `/api/v1/activities/${encodeURIComponent(id)}/acknowledge`,
    ),
  acknowledgeAllActivities: () =>
    post<{ ok: boolean; acknowledged: number }>(
      "/api/v1/activities/acknowledge-all",
    ),
  recovery: () =>
    request<{
      assets: Asset[];
      paused: boolean;
      restart_required: boolean;
      active_jobs?: Activity[];
    }>("/api/v1/recovery"),
  createBackup: () => post("/api/v1/recovery", { kind: "backup" }),
  exportArchive: (format: string, selection: ExportSelection) =>
    post("/api/v1/recovery", { kind: "export", format, selection }),
  backupAction: (id: string, action: string) =>
    post(`/api/v1/recovery/${encodeURIComponent(id)}`, { action }),
  uploadBackup: (file: File) => {
    const form = new FormData();
    form.append("backup", file);
    return post("/api/v1/recovery/upload", form);
  },
  restoreBackup: (asset_id: string, password: string) =>
    post("/api/v1/recovery/restore", {
      asset_id,
      password,
      confirm_replace: true,
    }),
  resumeRecovery: () => post("/api/v1/recovery/resume"),
  mcpSettings: () => request<McpSettings>("/api/v1/mcp/settings"),
  saveMcpSettings: (form: SaveMcpSettings) =>
    post<McpSettings>("/api/v1/mcp/settings", form),
  mcpTokens: () => request<McpTokenList>("/api/v1/mcp/tokens"),
  createMcpToken: (form: CreateMcpToken) =>
    post<CreatedMcpToken>("/api/v1/mcp/tokens", form),
  revokeMcpToken: (id: string) =>
    request<{ revoked: boolean }>(
      `/api/v1/mcp/tokens/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
};
