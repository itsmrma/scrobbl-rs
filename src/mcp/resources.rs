//! MCP resources and resource templates exposing scrobbl.rs snapshots and rules.

use crate::{AppState, auth, browse, consultation::Filters, mcp::queries};
use serde_json::{Value, json};

const COUNTING_RULES_MARKDOWN: &str = r#"# scrobbl.rs Counting & Archive Rules

- **Counted listen threshold:** A play counts in statistics at **30 seconds (`30,000 ms`) or more** of actual playback. Shorter plays remain archived and searchable (`status: "short"` or `"all"`).
- **Listening time classification (`duration_kind`):**
  - `actual`: measured playback duration reported by the source.
  - `estimated`: derived from the track's length (for example from Spotify Recently Played API).
  - `unknown`: neither actual nor estimated duration is available (`listened_ms: null`, **never** coerced to zero).
- **Timestamps & assigned calendars:** Instants are stored in UTC Unix milliseconds (`played_at_ms`). Local dates (`local_date`), week buckets (`week_date`), and hours follow each listen's assigned calendar timezone and week-start day (including DST).
- **Reconciliation & duplicates:** Matching cross-source observations reconcile into one canonical listen. Ambiguous matches remain separate for review (`needs_review: true`). Deleted listens go to recoverable trash (`trashed_at_ms IS NOT NULL`) and are excluded from all statistics.
- **Edition & name grouping:** Track/album editions and namesake groups aggregate in consultation without overwriting original source observations or listened edition provenance.
"#;

pub fn static_resource_count() -> usize {
    5
}

pub fn list_resources() -> Value {
    json!([
        {
            "uri": "scrobbl://overview",
            "name": "Archive overview",
            "description": "All-time totals, top 5 artists/albums/tracks, and 8 most recent counted listens.",
            "mimeType": "application/json"
        },
        {
            "uri": "scrobbl://now-playing",
            "name": "Now playing",
            "description": "Currently playing Spotify track and sanitized connection status.",
            "mimeType": "application/json"
        },
        {
            "uri": "scrobbl://counting-rules",
            "name": "Counting rules",
            "description": "Authoritative scrobbl.rs rules for the 30-second threshold, duration classification, assigned calendars, and reconciliation.",
            "mimeType": "text/markdown"
        },
        {
            "uri": "scrobbl://top-rated",
            "name": "Top rated music",
            "description": "Owner-rated artists, albums, and tracks (0.5–5.0 stars).",
            "mimeType": "application/json"
        },
        {
            "uri": "scrobbl://on-this-day",
            "name": "On this day",
            "description": "Listening history on today's calendar month and day across all archive years.",
            "mimeType": "application/json"
        }
    ])
}

pub fn list_resource_templates() -> Value {
    json!([
        {
            "uriTemplate": "scrobbl://music/{kind}/{id}",
            "name": "Music entity details",
            "description": "Full consultation summary, metadata, rating, milestones, and streaks for an artist, album, or track (kind: artists | albums | tracks).",
            "mimeType": "application/json"
        }
    ])
}

pub async fn read_resource(
    state: &AppState,
    uri: &str,
) -> std::result::Result<Value, (i64, String)> {
    match uri {
        "scrobbl://counting-rules" => Ok(json!([{
            "uri": uri,
            "mimeType": "text/markdown",
            "text": COUNTING_RULES_MARKDOWN
        }])),
        "scrobbl://overview" => {
            let value = queries::archive_overview(state, Filters::default())
                .await
                .map_err(|e| (-32603, e.to_string()))?;
            Ok(json!([{
                "uri": uri,
                "mimeType": "application/json",
                "text": serde_json::to_string_pretty(&value).unwrap_or_default()
            }]))
        }
        "scrobbl://now-playing" => {
            let now_playing = crate::spotify::now_playing_data(state)
                .await
                .unwrap_or(Value::Null);
            let status = crate::spotify::status_data(state)
                .await
                .map_err(|e| (-32603, e.to_string()))?;
            let value = json!({
                "now_playing": now_playing,
                "spotify": {
                    "connected": status.connected,
                    "connection": status.connection,
                    "collection": status.collection,
                    "last_sync_ms": status.last_sync_ms,
                    "review_count": status.review_count
                }
            });
            Ok(json!([{
                "uri": uri,
                "mimeType": "application/json",
                "text": serde_json::to_string_pretty(&value).unwrap_or_default()
            }]))
        }
        "scrobbl://top-rated" => {
            let mut view = state
                .storage
                .read_view()
                .await
                .map_err(|e| (-32603, e.to_string()))?;
            let rated = browse::top_rated_in(&mut view.transaction)
                .await
                .map_err(|e| (-32603, e.to_string()))?;
            Ok(json!([{
                "uri": uri,
                "mimeType": "application/json",
                "text": serde_json::to_string_pretty(&rated).unwrap_or_default()
            }]))
        }
        "scrobbl://on-this-day" => {
            let mut view = state
                .storage
                .read_view()
                .await
                .map_err(|e| (-32603, e.to_string()))?;
            let data = browse::on_this_day_at(&mut view.transaction, auth::now_ms())
                .await
                .map_err(|e| (-32603, e.to_string()))?;
            Ok(json!([{
                "uri": uri,
                "mimeType": "application/json",
                "text": serde_json::to_string_pretty(&data).unwrap_or_default()
            }]))
        }
        other => {
            if let Some(rest) = other.strip_prefix("scrobbl://music/")
                && let Some((kind, id)) = rest.split_once('/')
                && matches!(kind, "artists" | "albums" | "tracks")
                && !id.is_empty()
                && !id.contains('/')
            {
                let value = queries::entity_details(state, kind, id, Filters::default())
                    .await
                    .map_err(|e| (-32002, e.to_string()))?;
                return Ok(json!([{
                    "uri": other,
                    "mimeType": "application/json",
                    "text": serde_json::to_string_pretty(&value).unwrap_or_default()
                }]));
            }
            Err((-32002, format!("Resource not found: '{other}'.")))
        }
    }
}
