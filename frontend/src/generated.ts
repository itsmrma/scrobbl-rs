// Generated from Rust DTOs. Run UPDATE_BROWSER_TYPES=1 cargo test browser_contract_is_current.
export type Preferences = { name: string, initial_period: string, selected_period: string, selected_from: string | null, selected_to: string | null, hour_format: string, timezone: string, week_start: number, version: number, };
export type SavePreferences = { preferences: Preferences, calendar_scope: CalendarScope | null, };
export type SaveSelectedPeriod = { period: string, from: string | null, to: string | null, };
export type CalendarScope = "future" | "all";
export type SavedPreferences = { preferences: Preferences, job_id: string | null, };
export type Artist = { id: string, name: string, };
export type DurationKind = "actual" | "estimated" | "unknown";
export type IngestReport = { originals: number, variants: number, added: number, reconciled: number, duplicates: number, skipped: number, invalid: number, ambiguous: number, errors: Array<string>, };
export type Listen = { id: string, track_id: string, title: string, album_id: string | null, timezone: string, local_date: string, week_date: string, album: string | null, cover_url: string | null, spotify_url: string | null, played_at_ms: number, first_acquired_at_ms: number, listened_ms: number | null, duration_kind: DurationKind, counted: boolean, needs_review: boolean, artists: Array<Artist>, sources: Array<string>, };
export type History = { items: Array<Listen>, total: number, page: number, page_size: number, timezone: string, };
export type Totals = { records: number, listens: number, tracks: number, actual_ms: number, estimated_ms: number, unknown_durations: number, };
export type Ranking = { id: string, name: string, subtitle: string | null, album_id: string | null, cover_url: string | null, plays: number, listened_ms: number, position: number, actual_ms: number, estimated_ms: number, unknown_durations: number, };
export type Rankings = { artists: Array<Ranking>, albums: Array<Ranking>, tracks: Array<Ranking>, };
export type Dashboard = { totals?: Totals, rankings?: Rankings, recent?: Array<Listen>, timezone: string, };
export type EntityChoice = { id: string, name: string, subtitle: string, };
export type SearchEdition = { id: string, subtitle: string, cover_url: string | null, plays: number, };
export type SearchItem = { id: string, name: string, subtitle: string, cover_url: string | null, plays: number, editions: Array<SearchEdition>, };
export type RankingPage = { items: Array<Ranking>, total: number, page: number, page_size: number, };
export type MusicPage = { id: string, name: string, kind: string, cover_url: string | null, album_id: string | null, album: string | null, artists: Array<Artist>, totals: Totals, 
/**
 * Position by plays in the matching ranking for the same period, with
 * shared positions for equal play counts. Absent when the selection has
 * no counted plays for the entity.
 */
rank: number | null, };
export type ActivityBucket = { start: string, through: string, listens: number, actual_ms: number, estimated_ms: number, unknown_durations: number, partial: boolean, };
export type ActivityChart = { grain: string, buckets: Array<ActivityBucket>, mixed_week_starts: boolean, partial: boolean, };
export type DiscoveryRatio = { discoveries: number, repeats: number, total: number, discovery_percent: number, };
export type CalendarDay = { date: string, count: number, };
export type ListeningCalendar = { days: Array<CalendarDay>, min_date: string | null, max_date: string | null, total_listens: number, years: Array<number>, };
export type ListenMilestone = { played_at_ms: number, track_title: string, };
export type MilestoneThreshold = { count: number, reached_at_ms: number, };
export type MilestoneStreak = { days: number, start_date: string | null, end_date: string | null, };
export type ListeningMilestones = { total_listens: number, first_listen: ListenMilestone | null, last_listen: ListenMilestone | null, thresholds: Array<MilestoneThreshold>, longest_streak: MilestoneStreak, current_streak: MilestoneStreak, };
export type OnThisDayTrack = { id: string, title: string, album_id: string | null, cover_url: string | null, plays: number, };
export type OnThisDayArtist = { id: string, name: string, cover_url: string | null, plays: number, };
export type OnThisDayYear = { year: number, date: string, listens: number, actual_ms: number, estimated_ms: number, unknown_durations: number, top_tracks: Array<OnThisDayTrack>, top_artists: Array<OnThisDayArtist>, };
export type OnThisDay = { month_day: string, today: string, timezone: string, years: Array<OnThisDayYear>, };
export type TopRatedItem = { id: string, name: string, subtitle: string | null, cover_url: string | null, rating: number, plays: number, };
export type TopRated = { artists: Array<TopRatedItem>, albums: Array<TopRatedItem>, tracks: Array<TopRatedItem>, };
export type PeriodComparisonSnapshot = { listens: number, listened_ms: number, actual_ms: number, estimated_ms: number, unknown_durations: number, artists: number, tracks: number, };
export type PeriodComparisonDelta = { delta: number, percent: number | null, };
export type PeriodComparisonDeltas = { listens: PeriodComparisonDelta, listened_ms: PeriodComparisonDelta, artists: PeriodComparisonDelta, tracks: PeriodComparisonDelta, };
export type PeriodComparison = { comparable: boolean, reason: string | null, current_from: string | null, current_to: string | null, previous_from: string | null, previous_to: string | null, current: PeriodComparisonSnapshot | null, previous: PeriodComparisonSnapshot | null, deltas: PeriodComparisonDeltas | null, };
export type UnavailableArtworkCounts = { artists: number, albums: number, };
export type UnavailableArtworkItem = { kind: string, id: string, name: string, subtitle: string | null, last_checked_at_ms: number | null, };
export type UnavailableArtworkPage = { total: number, page: number, page_size: number, counts: UnavailableArtworkCounts, items: Array<UnavailableArtworkItem>, };
export type NowPlaying = { track_id: string | null, title: string, artists: Array<Artist>, album: string | null, cover_url: string | null, spotify_url: string, duration_ms: number | null, progress_ms: number | null, observed_at_ms: number, source_timestamp_ms: number | null, requested_at_ms: number, source_requested_at_ms: number, response_received_at_ms: number, served_at_ms: number, };
export type NowPlayingTiming = { source_timestamp_ms: number | null, requested_at_ms: number, source_requested_at_ms: number, response_received_at_ms: number, };
export type SpotifyIntervals = { sync_seconds: number, now_playing_seconds: number, };
export type SpotifyStatus = { configured: boolean, connected: boolean, credentials_from_env: boolean, redirect_uri: string, sync_seconds: number, now_playing_seconds: number, connection: string, collection: string, last_attempt_ms: number | null, last_sync_ms: number | null, last_added: number | null, verified_at_ms: number | null, last_error: string | null, now_playing_error: string | null, now_playing_timing: NowPlayingTiming | null, coverage_warning: string | null, retry_at_ms: number | null, rate_limit_reason: string | null, review_count: number, };
export type Activity = { id: string, created_at_ms: number, kind: string, state: string, filename: string | null, attempt: number, processed: number, added: number, reconciled: number, duplicates: number, invalid: number, skipped: number, ambiguous: number, retry_at_ms: number | null, error_code: string | null, expected_rows: number | null, phase: string, outcome: string | null, inventory_complete: boolean, originals: number, variants: number, below_threshold: number, target_timezone: string | null, target_week_start: number | null, acknowledged_at_ms: number | null, progress_detail?: string, progress_percent?: number, };
export type ActivityMember = { originals: number, variants: number, duplicates: number, added: number, reconciled: number, invalid: number, skipped: number, below_threshold: number, member: string, kind: string, state: string, expected_rows: number | null, processed: number, error_code: string | null, };
export type ActivityDetail = { source_parameters: unknown, issues: Array<RowIssue>, activity: Activity, members: Array<ActivityMember>, };
export type RowIssue = { member: string, row_number: number, reason: string, };
export type ImportFile = { file_id: string, filename: string, job_id: string, created_at_ms: number, state: string, outcome: string | null, error_code: string | null, size_bytes: number, received_at_ms: number, listens: number, added: number, duplicates: number, invalid: number, skipped: number, };
export type Limits = { upload_bytes: number, expanded_bytes: number, members: number, row_bytes: number, };
export type GroupMember = { id: string, name: string, sample: string, tracks: number, listens: number, };
export type GroupPage = { members: Array<GroupMember>, total: number, page: number, can_rejoin: boolean, };
export type Details = { name: string, original_name: string, rating: number | null, custom_image: boolean, spotify_url: string | null, image_credit: ImageCredit | null, };
export type ImageProvider = "deezer" | "itunes" | "cover_art_archive" | "wikimedia";
export type ProviderPreference = { provider: ImageProvider, enabled: boolean, };
export type ArtworkSettings = { providers: Array<ProviderPreference>, version: number, };
export type ImageCredit = { provider: string, source_url: string, image_url: string, author: string | null, license: string | null, license_url: string | null, credit: string | null, };
export type Edit = { name: string | null, rating: number | null, };
export type ImportLimits = { upload_bytes: number, expanded_bytes: number, member_bytes: number, row_bytes: number, files: number, };
export type ImportResponse = { job_id: string, };
export type ExportSelection = { from: string | null, to: string | null, q: string | null, status: string | null, };
export type InventoryFile = { name: string, sha256: string, size_bytes: number, };
export type Manifest = { format: string, format_version: number, app_version: string, schema_version: number, created_at_ms: number, instance_id: string, generation: string, revision: number, counts: { [key in string]: number }, files: Array<InventoryFile>, };
export type Asset = { id: string, job_id: string, kind: string, format: string, state: string, created_at_ms: number, size_bytes: number | null, manifest_json: string | null, verified_at_ms: number | null, verification_error: string | null, error: string | null, job_state: string, job_phase: string, job_processed: number, job_expected: number | null, job_detail: string | null, job_percent: number | null, };
export type WidgetConfig = { id: string, type: string, colSpan: 2 | 3 | 4 | 6, periodOverride?: string | null, };
export type HeaderSize = "small" | "medium" | "large" | "xlarge";
export type DashboardLayout = { version: number, widgets: Array<WidgetConfig>, 
/**
 * Music templates only; absent means the default `Medium` header.
 */
headerSize?: HeaderSize | null, };
export type McpScope = "read" | "read_write";
export type McpSettings = { enabled: boolean, privacy_accepted: boolean, privacy_accepted_at_ms: number | null, privacy_version: string, endpoint_url: string, active_tokens: number, tool_count: number, read_tool_count: number, write_tool_count: number, resource_count: number, prompt_count: number, };
export type SaveMcpSettings = { enabled: boolean, accept_privacy: boolean, };
export type McpTokenSummary = { id: string, name: string, prefix: string, scope: McpScope, created_at_ms: number, last_used_at_ms: number | null, expires_at_ms: number | null, expired: boolean, };
export type McpTokenList = { tokens: Array<McpTokenSummary>, };
export type CreateMcpToken = { name: string, scope: McpScope, expires_in_days: number | null, };
export type CreatedMcpToken = { token: string, summary: McpTokenSummary, };
export type UpdateStatus = { current_version: string, latest_version: string | null, update_available: boolean, release_url: string | null, checked_at_ms: number | null, error: string | null, };
