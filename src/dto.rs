//! Browser contracts. The checked-in TypeScript declarations are checked by a Rust test.
use crate::db::{Artist, DurationKind};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Preferences {
    pub name: String,
    pub initial_period: String,
    #[serde(default)]
    pub selected_period: String,
    #[serde(default)]
    pub selected_from: Option<String>,
    #[serde(default)]
    pub selected_to: Option<String>,
    pub hour_format: String,
    pub timezone: String,
    pub week_start: i64,
    pub version: i64,
}
#[derive(Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveSelectedPeriod {
    pub period: String,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
}
#[derive(Deserialize, TS)]
pub struct SavePreferences {
    pub preferences: Preferences,
    pub calendar_scope: Option<CalendarScope>,
}
#[derive(Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum CalendarScope {
    Future,
    All,
}
#[derive(Serialize, TS)]
pub struct SavedPreferences {
    pub preferences: Preferences,
    pub job_id: Option<String>,
}
#[derive(Serialize, Deserialize, TS)]
pub struct Listen {
    pub id: String,
    pub track_id: String,
    pub title: String,
    pub album_id: Option<String>,
    pub timezone: String,
    pub local_date: String,
    pub week_date: String,
    pub album: Option<String>,
    pub cover_url: Option<String>,
    pub spotify_url: Option<String>,
    pub played_at_ms: i64,
    pub first_acquired_at_ms: i64,
    pub listened_ms: Option<i64>,
    pub duration_kind: DurationKind,
    pub counted: bool,
    pub needs_review: bool,
    pub artists: Vec<Artist>,
    pub sources: Vec<String>,
}
#[derive(Serialize, Deserialize, TS)]
pub struct History {
    pub items: Vec<Listen>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub timezone: String,
}
#[derive(Serialize, Deserialize, TS)]
pub struct Totals {
    pub records: i64,
    pub listens: i64,
    pub tracks: i64,
    pub actual_ms: i64,
    pub estimated_ms: i64,
    pub unknown_durations: i64,
}
#[derive(Serialize, Deserialize, TS)]
pub struct Ranking {
    pub id: String,
    pub name: String,
    pub subtitle: Option<String>,
    pub album_id: Option<String>,
    pub cover_url: Option<String>,
    pub plays: i64,
    pub listened_ms: i64,
    pub position: i64,
    pub actual_ms: i64,
    pub estimated_ms: i64,
    pub unknown_durations: i64,
}
#[derive(Serialize, Deserialize, TS)]
pub struct Rankings {
    pub artists: Vec<Ranking>,
    pub albums: Vec<Ranking>,
    pub tracks: Vec<Ranking>,
}
#[derive(Serialize, Deserialize, TS)]
pub struct Dashboard {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub totals: Option<Totals>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rankings: Option<Rankings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub recent: Option<Vec<Listen>>,
    pub timezone: String,
}
#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
pub struct EntityChoice {
    pub id: String,
    pub name: String,
    pub subtitle: String,
}
#[derive(Serialize, Deserialize, TS)]
pub struct SearchEdition {
    pub id: String,
    pub subtitle: String,
    pub cover_url: Option<String>,
    pub plays: i64,
}
#[derive(Serialize, Deserialize, TS)]
pub struct SearchItem {
    pub id: String,
    pub name: String,
    pub subtitle: String,
    pub cover_url: Option<String>,
    pub plays: i64,
    pub editions: Vec<SearchEdition>,
}
#[derive(Serialize, Deserialize, TS)]
pub struct RankingPage {
    pub items: Vec<Ranking>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}
#[derive(Serialize, Deserialize, TS)]
pub struct MusicPage {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub cover_url: Option<String>,
    pub album_id: Option<String>,
    pub album: Option<String>,
    pub artists: Vec<Artist>,
    pub totals: Totals,
    /// Position by plays in the matching ranking for the same period, with
    /// shared positions for equal play counts. Absent when the selection has
    /// no counted plays for the entity.
    pub rank: Option<i64>,
}
#[derive(Default, Serialize, Deserialize, TS)]
pub struct ActivityBucket {
    pub start: String,
    pub through: String,
    pub listens: i64,
    pub actual_ms: i64,
    pub estimated_ms: i64,
    pub unknown_durations: i64,
    pub partial: bool,
}
#[derive(Serialize, Deserialize, TS)]
pub struct ActivityChart {
    pub grain: String,
    pub buckets: Vec<ActivityBucket>,
    pub mixed_week_starts: bool,
    pub partial: bool,
}
#[derive(Serialize, Deserialize, TS, Debug, Clone, PartialEq)]
pub struct DiscoveryRatio {
    pub discoveries: i64,
    pub repeats: i64,
    pub total: i64,
    pub discovery_percent: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct CalendarDay {
    pub date: String,
    pub count: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct ListeningCalendar {
    pub days: Vec<CalendarDay>,
    pub min_date: Option<String>,
    pub max_date: Option<String>,
    pub total_listens: i64,
    pub years: Vec<i32>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct ListenMilestone {
    pub played_at_ms: i64,
    pub track_title: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct MilestoneThreshold {
    pub count: i64,
    pub reached_at_ms: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct MilestoneStreak {
    pub days: i64,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct ListeningMilestones {
    pub total_listens: i64,
    pub first_listen: Option<ListenMilestone>,
    pub last_listen: Option<ListenMilestone>,
    pub thresholds: Vec<MilestoneThreshold>,
    pub longest_streak: MilestoneStreak,
    pub current_streak: MilestoneStreak,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct OnThisDayTrack {
    pub id: String,
    pub title: String,
    pub album_id: Option<String>,
    pub cover_url: Option<String>,
    pub plays: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct OnThisDayArtist {
    pub id: String,
    pub name: String,
    pub cover_url: Option<String>,
    pub plays: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct OnThisDayYear {
    pub year: i32,
    pub date: String,
    pub listens: i64,
    pub actual_ms: i64,
    pub estimated_ms: i64,
    pub unknown_durations: i64,
    pub top_tracks: Vec<OnThisDayTrack>,
    pub top_artists: Vec<OnThisDayArtist>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct OnThisDay {
    pub month_day: String,
    pub today: String,
    pub timezone: String,
    pub years: Vec<OnThisDayYear>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, sqlx::FromRow)]
pub struct TopRatedItem {
    pub id: String,
    pub name: String,
    pub subtitle: Option<String>,
    pub cover_url: Option<String>,
    pub rating: f64,
    pub plays: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct TopRated {
    pub artists: Vec<TopRatedItem>,
    pub albums: Vec<TopRatedItem>,
    pub tracks: Vec<TopRatedItem>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct PeriodComparisonSnapshot {
    pub listens: i64,
    pub listened_ms: i64,
    pub actual_ms: i64,
    pub estimated_ms: i64,
    pub unknown_durations: i64,
    pub artists: i64,
    pub tracks: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct PeriodComparisonDelta {
    pub delta: i64,
    pub percent: Option<f64>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct PeriodComparisonDeltas {
    pub listens: PeriodComparisonDelta,
    pub listened_ms: PeriodComparisonDelta,
    pub artists: PeriodComparisonDelta,
    pub tracks: PeriodComparisonDelta,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct PeriodComparison {
    pub comparable: bool,
    pub reason: Option<String>,
    pub current_from: Option<String>,
    pub current_to: Option<String>,
    pub previous_from: Option<String>,
    pub previous_to: Option<String>,
    pub current: Option<PeriodComparisonSnapshot>,
    pub previous: Option<PeriodComparisonSnapshot>,
    pub deltas: Option<PeriodComparisonDeltas>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct UnavailableArtworkCounts {
    pub artists: i64,
    pub albums: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct UnavailableArtworkItem {
    pub kind: String,
    pub id: String,
    pub name: String,
    pub subtitle: Option<String>,
    pub last_checked_at_ms: Option<i64>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct UnavailableArtworkPage {
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub counts: UnavailableArtworkCounts,
    pub items: Vec<UnavailableArtworkItem>,
}
#[derive(Serialize, Deserialize, TS)]
pub struct NowPlaying {
    pub track_id: Option<String>,
    pub title: String,
    pub artists: Vec<Artist>,
    pub album: Option<String>,
    pub cover_url: Option<String>,
    pub spotify_url: String,
    pub duration_ms: Option<i64>,
    pub progress_ms: Option<i64>,
    pub observed_at_ms: i64,
    pub source_timestamp_ms: Option<i64>,
    pub requested_at_ms: i64,
    pub source_requested_at_ms: i64,
    pub response_received_at_ms: i64,
    pub served_at_ms: i64,
}
#[derive(Serialize, Deserialize, TS)]
pub struct NowPlayingTiming {
    pub source_timestamp_ms: Option<i64>,
    pub requested_at_ms: i64,
    pub source_requested_at_ms: i64,
    pub response_received_at_ms: i64,
}
#[derive(Serialize, TS, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SpotifyIntervals {
    pub sync_seconds: u64,
    pub now_playing_seconds: u64,
}
#[derive(Serialize, TS)]
pub struct SpotifyStatus {
    pub configured: bool,
    pub connected: bool,
    pub credentials_from_env: bool,
    pub redirect_uri: String,
    pub sync_seconds: u64,
    pub now_playing_seconds: u64,
    pub connection: String,
    pub collection: String,
    pub last_attempt_ms: Option<i64>,
    pub last_sync_ms: Option<i64>,
    pub last_added: Option<i64>,
    pub verified_at_ms: Option<i64>,
    pub last_error: Option<String>,
    pub now_playing_error: Option<String>,
    pub now_playing_timing: Option<NowPlayingTiming>,
    pub coverage_warning: Option<String>,
    pub retry_at_ms: Option<i64>,
    pub rate_limit_reason: Option<String>,
    pub review_count: i64,
}
#[derive(Serialize, TS)]
pub struct Activity {
    pub id: String,
    pub created_at_ms: i64,
    pub kind: String,
    pub state: String,
    pub filename: Option<String>,
    pub attempt: i64,
    pub processed: i64,
    pub added: i64,
    pub reconciled: i64,
    pub duplicates: i64,
    pub invalid: i64,
    pub skipped: i64,
    pub ambiguous: i64,
    pub retry_at_ms: Option<i64>,
    pub error_code: Option<String>,
    pub expected_rows: Option<i64>,
    pub phase: String,
    pub outcome: Option<String>,
    pub inventory_complete: bool,
    pub originals: i64,
    pub variants: i64,
    pub below_threshold: i64,
    pub target_timezone: Option<String>,
    pub target_week_start: Option<i64>,
    pub acknowledged_at_ms: Option<i64>,
}
#[derive(Serialize, sqlx::FromRow, TS)]
pub struct ActivityMember {
    pub originals: i64,
    pub variants: i64,
    pub duplicates: i64,
    pub added: i64,
    pub reconciled: i64,
    pub invalid: i64,
    pub skipped: i64,
    pub below_threshold: i64,
    pub member: String,
    pub kind: String,
    pub state: String,
    pub expected_rows: Option<i64>,
    pub processed: i64,
    pub error_code: Option<String>,
}
#[derive(Serialize, TS)]
pub struct ActivityDetail {
    #[ts(type = "unknown")]
    pub source_parameters: Option<serde_json::Value>,
    pub issues: Vec<RowIssue>,
    pub activity: Activity,
    pub members: Vec<ActivityMember>,
}

#[derive(Serialize, sqlx::FromRow, TS)]
pub struct RowIssue {
    pub member: String,
    pub row_number: i64,
    pub reason: String,
}

/// One uploaded file of a Spotify import, as listed in Settings.
#[derive(Serialize, Deserialize, TS)]
pub struct ImportFile {
    pub file_id: String,
    pub filename: String,
    pub job_id: String,
    pub created_at_ms: i64,
    pub state: String,
    pub outcome: Option<String>,
    pub error_code: Option<String>,
    pub size_bytes: i64,
    pub received_at_ms: i64,
    pub listens: i64,
    pub added: i64,
    pub duplicates: i64,
    pub invalid: i64,
    pub skipped: i64,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_contract_is_current() {
        let config = ts_rs::Config::default().with_large_int("number");
        let types = [
            Preferences::decl(&config),
            SavePreferences::decl(&config),
            SaveSelectedPeriod::decl(&config),
            CalendarScope::decl(&config),
            SavedPreferences::decl(&config),
            Artist::decl(&config),
            DurationKind::decl(&config),
            crate::db::IngestReport::decl(&config),
            Listen::decl(&config),
            History::decl(&config),
            Totals::decl(&config),
            Ranking::decl(&config),
            Rankings::decl(&config),
            Dashboard::decl(&config),
            EntityChoice::decl(&config),
            SearchEdition::decl(&config),
            SearchItem::decl(&config),
            RankingPage::decl(&config),
            MusicPage::decl(&config),
            ActivityBucket::decl(&config),
            ActivityChart::decl(&config),
            DiscoveryRatio::decl(&config),
            CalendarDay::decl(&config),
            ListeningCalendar::decl(&config),
            ListenMilestone::decl(&config),
            MilestoneThreshold::decl(&config),
            MilestoneStreak::decl(&config),
            ListeningMilestones::decl(&config),
            OnThisDayTrack::decl(&config),
            OnThisDayArtist::decl(&config),
            OnThisDayYear::decl(&config),
            OnThisDay::decl(&config),
            TopRatedItem::decl(&config),
            TopRated::decl(&config),
            PeriodComparisonSnapshot::decl(&config),
            PeriodComparisonDelta::decl(&config),
            PeriodComparisonDeltas::decl(&config),
            PeriodComparison::decl(&config),
            UnavailableArtworkCounts::decl(&config),
            UnavailableArtworkItem::decl(&config),
            UnavailableArtworkPage::decl(&config),
            NowPlaying::decl(&config),
            NowPlayingTiming::decl(&config),
            SpotifyIntervals::decl(&config),
            SpotifyStatus::decl(&config),
            Activity::decl(&config),
            ActivityMember::decl(&config),
            ActivityDetail::decl(&config),
            RowIssue::decl(&config),
            ImportFile::decl(&config),
            crate::listenbrainz::Limits::decl(&config),
            crate::name_groups::GroupMember::decl(&config),
            crate::name_groups::GroupPage::decl(&config),
            crate::library::Details::decl(&config),
            crate::artwork_settings::ImageProvider::decl(&config),
            crate::artwork_settings::ProviderPreference::decl(&config),
            crate::artwork_settings::ArtworkSettings::decl(&config),
            crate::artwork_sources::ImageCredit::decl(&config),
            crate::library::Edit::decl(&config),
            crate::imports::ImportLimits::decl(&config),
            crate::imports::ImportResponse::decl(&config),
            crate::exports::ExportSelection::decl(&config),
            crate::recovery::InventoryFile::decl(&config),
            crate::recovery::Manifest::decl(&config),
            crate::recovery::Asset::decl(&config),
            crate::api_keys::ApiKey::decl(&config),
            crate::api_keys::ApiKeySettings::decl(&config),
            crate::api_keys::CreateApiKey::decl(&config),
            crate::api_keys::CreatedApiKey::decl(&config),
            crate::api_keys::ApiCorsSettings::decl(&config),
            crate::read_api::ApiSelection::decl(&config),
            crate::read_api::ApiListen::decl(&config),
            crate::read_api::ApiRemoval::decl(&config),
            crate::read_api::ApiPage::decl(&config),
            crate::dashboard_layout::WidgetConfig::decl(&config),
            crate::dashboard_layout::HeaderSize::decl(&config),
            crate::dashboard_layout::DashboardLayout::decl(&config),
            crate::ask::AskStatus::decl(&config),
            crate::ask::schema::SqlAnswerKind::decl(&config),
            crate::ask::schema::ColumnFormat::decl(&config),
            crate::ask::sandbox::SandboxRule::decl(&config),
            crate::ask::sandbox::SqlValue::decl(&config),
            crate::ask::SqlColumn::decl(&config),
            crate::ask::SqlAnswer::decl(&config),
            crate::ask::AskResponse::decl(&config),
            crate::ask::SqlPrevious::decl(&config),
            crate::ask::AskPrevious::decl(&config),
            crate::ask::AskRequest::decl(&config),
            crate::ask::AskCancelRequest::decl(&config),
            crate::ask::AskCancelResponse::decl(&config),
            crate::ask::AskSqlRequest::decl(&config),
            crate::ai::AiSettings::decl(&config),
            crate::ai::SaveAiSettings::decl(&config),
            crate::ai::AiAskStatus::decl(&config),
            crate::ai::AiLicense::decl(&config),
            crate::ai::AiDownload::decl(&config),
            crate::ai::AiRequirements::decl(&config),
            crate::ai::AiSpeed::decl(&config),
            crate::ai::AiDownloadJob::decl(&config),
            crate::ai::AiCatalogModel::decl(&config),
            crate::ai::AiInstalledModel::decl(&config),
            crate::ai::AiCatalog::decl(&config),
            crate::ai::AiDownloadStarted::decl(&config),
            crate::ai::AiDeleteRequest::decl(&config),
            crate::ai::AiDeleteResult::decl(&config),
            crate::ai::AiSelection::decl(&config),
            crate::ai::AiTestResult::decl(&config),
            crate::update_check::UpdateStatus::decl(&config),
        ];
        let content = format!(
            "// Generated from Rust DTOs. Run UPDATE_BROWSER_TYPES=1 cargo test browser_contract_is_current.\n{}\n",
            types.map(|t| format!("export {t}")).join("\n")
        );
        let path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("frontend/src/generated.ts");
        if std::env::var_os("UPDATE_BROWSER_TYPES").is_some() {
            std::fs::write(&path, &content).unwrap();
        }
        assert_eq!(
            std::fs::read_to_string(path).unwrap().replace("\r\n", "\n"),
            content,
            "Regenerate the browser contract"
        );
    }
}
