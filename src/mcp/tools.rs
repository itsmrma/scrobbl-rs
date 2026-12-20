//! Exhaustive MCP tool definitions, JSON Schemas, scope checks, and dispatch.

use crate::{
    AppState, auth, browse,
    consultation::Filters,
    error::Result,
    library,
    mcp::{
        McpScope,
        queries::{self, ContextFilter},
    },
    name_groups, spotify,
};
use serde_json::{Value, json};

const READ_TOOLS: &[&str] = &[
    "get_archive_overview",
    "get_now_playing",
    "get_preferences",
    "search_library",
    "get_entity_details",
    "get_rankings",
    "get_top_rated",
    "get_listening_history",
    "get_activity_chart",
    "get_listening_calendar",
    "get_listening_milestones",
    "get_listening_patterns",
    "get_discovery_ratio",
    "get_discoveries",
    "compare_periods",
    "get_on_this_day",
    "get_playback_context_stats",
    "get_name_group",
    "get_duplicate_review_status",
    "get_activities_and_imports",
];

const WRITE_TOOLS: &[&str] = &[
    "set_entity_rating",
    "set_local_name",
    "trigger_spotify_sync",
];

pub fn read_tool_count() -> usize {
    READ_TOOLS.len()
}

pub fn write_tool_count() -> usize {
    WRITE_TOOLS.len()
}

pub fn tool_exists(name: &str) -> bool {
    READ_TOOLS.contains(&name) || WRITE_TOOLS.contains(&name)
}

pub fn is_write_tool(name: &str) -> bool {
    WRITE_TOOLS.contains(&name)
}

fn read_annotations() -> Value {
    json!({
        "readOnlyHint": true,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
    })
}

fn write_annotations(open_world: bool, idempotent: bool) -> Value {
    json!({
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": idempotent,
        "openWorldHint": open_world
    })
}

pub fn list_tools(scope: McpScope) -> Vec<Value> {
    let mut list = vec![
        json!({
            "name": "get_archive_overview",
            "description": "Get instance overview: all-time totals, period totals, top 5 artists/albums/tracks, archive date span, and 8 most recent counted listens.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "period": { "type": "string", "description": "Period: all, today, yesterday, week, last_week, month, last_month, year, last_year, 7d, 30d, 90d, 180d, 365d, custom." },
                    "from": { "type": "string", "description": "Inclusive start date YYYY-MM-DD." },
                    "to": { "type": "string", "description": "Inclusive end date YYYY-MM-DD." },
                    "sort": { "type": "string", "enum": ["plays", "time"] }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_now_playing",
            "description": "Get the currently playing Spotify track and sanitized Spotify connection/collection status.",
            "annotations": read_annotations(),
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "get_preferences",
            "description": "Get instance preferences: name, assigned calendar timezone, week_start (0=Monday), hour_format, and initial_period.",
            "annotations": read_annotations(),
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "search_library",
            "description": "Search artists, albums, and/or tracks by name/title, ordered by play count with grouped editions.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search text." },
                    "kind": { "type": "string", "enum": ["all", "artists", "albums", "tracks"], "default": "all" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 15 }
                },
                "required": ["query"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_entity_details",
            "description": "Get full consultation details for an artist, album, or track: totals, period rank, local/original name, personal rating, Spotify URL, milestones, streaks, child rankings, and name-group summary.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["artists", "albums", "tracks"] },
                    "id": { "type": "string", "description": "Entity ID from search_library or get_rankings." },
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" }
                },
                "required": ["kind", "id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_rankings",
            "description": "Get paginated rankings for artists, albums, or tracks with listen count, listening time (actual/estimated/unknown), position, and personal rating.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["artists", "albums", "tracks"] },
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "year": { "type": "integer" },
                    "month": { "type": "integer", "minimum": 1, "maximum": 12 },
                    "weekday": { "type": "string", "enum": ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] },
                    "artist_id": { "type": "string" },
                    "album_id": { "type": "string" },
                    "source": { "type": "string", "enum": ["spotify_api", "spotify_import", "listenbrainz"] },
                    "sort": { "type": "string", "enum": ["plays", "time"], "default": "plays" },
                    "order": { "type": "string", "enum": ["desc", "asc"], "default": "desc" },
                    "page": { "type": "integer", "minimum": 1, "default": 1 },
                    "page_size": { "type": "integer", "enum": [10, 25, 50, 100], "default": 25 }
                },
                "required": ["kind"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_top_rated",
            "description": "Get artists, albums, and/or tracks rated by the owner (0.5 to 5.0 stars).",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["all", "artists", "albums", "tracks"], "default": "all" },
                    "min_rating": { "type": "number", "minimum": 0.5, "maximum": 5.0 },
                    "max_rating": { "type": "number", "minimum": 0.5, "maximum": 5.0 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_listening_history",
            "description": "Query individual listens with filters for period, date, year, month, weekday, hour (DST-aware), artist/album/track, search query, status (counted/short/all/actual/estimated/review), source, and Spotify playback context.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "year": { "type": "integer" },
                    "month": { "type": "integer", "minimum": 1, "maximum": 12 },
                    "weekday": { "type": "string", "enum": ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] },
                    "hour": { "type": "integer", "minimum": 0, "maximum": 23 },
                    "artist_id": { "type": "string" },
                    "album_id": { "type": "string" },
                    "track_id": { "type": "string" },
                    "query": { "type": "string" },
                    "status": { "type": "string", "enum": ["counted", "short", "all", "actual", "estimated", "review"], "default": "counted" },
                    "source": { "type": "string", "enum": ["spotify_api", "spotify_import", "listenbrainz"] },
                    "platform": { "type": "string", "description": "Platform family (ios, android, windows, macos, linux, web, tv, xbox, playstation, car, alexa, sonos, google_cast) or device type (phone, tablet, computer, console, speaker) or raw substring." },
                    "country": { "type": "string", "description": "ISO country code (e.g. IT, US)." },
                    "skipped": { "type": "boolean" },
                    "shuffle": { "type": "boolean" },
                    "offline": { "type": "boolean" },
                    "reason_start": { "type": "string" },
                    "reason_end": { "type": "string" },
                    "order": { "type": "string", "enum": ["desc", "asc"], "default": "desc" },
                    "page": { "type": "integer", "minimum": 1, "default": 1 },
                    "page_size": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25 },
                    "include_context": { "type": "boolean", "default": true }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_activity_chart",
            "description": "Get time-series listening counts and durations grouped by day, week, month, or year.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "grain": { "type": "string", "enum": ["day", "week", "month", "year"] },
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "year": { "type": "integer" },
                    "artist_id": { "type": "string" },
                    "album_id": { "type": "string" },
                    "track_id": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_listening_calendar",
            "description": "Get day-by-day listening heatmap counts according to the assigned calendar.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "year": { "type": "integer" },
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "artist_id": { "type": "string" },
                    "album_id": { "type": "string" },
                    "track_id": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_listening_milestones",
            "description": "Get first/last listen, milestone thresholds, longest streak, and current streak for the whole archive or a specific artist/album/track.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "artist_id": { "type": "string" },
                    "album_id": { "type": "string" },
                    "track_id": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_listening_patterns",
            "description": "Get listening habit breakdowns by hour, weekday, device/platform, country, shuffle, skipped, offline, start/end reason, and duration evidence coverage.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "year": { "type": "integer" },
                    "artist_id": { "type": "string" },
                    "album_id": { "type": "string" },
                    "track_id": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_discovery_ratio",
            "description": "Get discovery vs repeat percentage for a period (optional artist or album scope).",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "year": { "type": "integer" },
                    "artist_id": { "type": "string" },
                    "album_id": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_discoveries",
            "description": "Find artists, albums, or tracks whose very first counted listen occurred within the selected period.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["artists", "albums", "tracks"] },
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "year": { "type": "integer" },
                    "sort": { "type": "string", "enum": ["plays", "first_listen"], "default": "plays" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25 }
                },
                "required": ["kind"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "compare_periods",
            "description": "Compare a period against its preceding period, or compare two explicit custom date ranges (from..to vs compare_from..compare_to), including optional top artists/tracks.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "compare_from": { "type": "string" },
                    "compare_to": { "type": "string" },
                    "artist_id": { "type": "string" },
                    "album_id": { "type": "string" },
                    "track_id": { "type": "string" },
                    "include_top_entities": { "type": "boolean", "default": false }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_on_this_day",
            "description": "Get listening history for today's date (or any specified month and day) across all years in the archive.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "month": { "type": "integer", "minimum": 1, "maximum": 12 },
                    "day": { "type": "integer", "minimum": 1, "maximum": 31 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_playback_context_stats",
            "description": "Cross-tabulate Spotify export playback context (e.g. skipped counts, top artists on phone, listens by country, reason_start/end breakdowns).",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "group_by": {
                        "type": "string",
                        "enum": ["platform", "device_type", "country", "skipped", "shuffle", "offline", "reason_start", "reason_end", "artist", "album", "track"]
                    },
                    "period": { "type": "string" },
                    "from": { "type": "string" },
                    "to": { "type": "string" },
                    "year": { "type": "integer" },
                    "artist_id": { "type": "string" },
                    "album_id": { "type": "string" },
                    "track_id": { "type": "string" },
                    "platform": { "type": "string" },
                    "country": { "type": "string" },
                    "skipped": { "type": "boolean" },
                    "shuffle": { "type": "boolean" },
                    "offline": { "type": "boolean" },
                    "reason_start": { "type": "string" },
                    "reason_end": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 }
                },
                "required": ["group_by"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_name_group",
            "description": "Inspect namesake group members and separation/rejoin status for an artist or album.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["artists", "albums"] },
                    "id": { "type": "string" },
                    "query": { "type": "string" },
                    "page": { "type": "integer", "minimum": 1, "default": 1 }
                },
                "required": ["kind", "id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_duplicate_review_status",
            "description": "Inspect possible duplicate listens pending review, recent review decisions, and optionally recoverable trashed listens.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "page": { "type": "integer", "minimum": 0, "default": 0 },
                    "include_trash": { "type": "boolean", "default": false }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_activities_and_imports",
            "description": "List durable background jobs (imports, artwork backfill, calendar recalculations, backups) and optionally imported Spotify files.",
            "annotations": read_annotations(),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string" },
                    "page": { "type": "integer", "minimum": 0, "default": 0 },
                    "include_imported_files": { "type": "boolean", "default": true }
                },
                "additionalProperties": false
            }
        }),
    ];

    if scope.allows_write() {
        list.push(json!({
            "name": "set_entity_rating",
            "description": "Set or clear the owner's personal rating (0.5 to 5.0 in 0.5 steps, or null to clear) for an artist, album, or track. Preserves any existing local name correction.",
            "annotations": write_annotations(false, true),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["artists", "albums", "tracks"] },
                    "id": { "type": "string" },
                    "rating": {
                        "type": ["number", "null"],
                        "minimum": 0.5,
                        "maximum": 5.0,
                        "description": "Star rating (0.5..=5.0 in 0.5 increments), or null to remove rating."
                    }
                },
                "required": ["kind", "id", "rating"],
                "additionalProperties": false
            }
        }));
        list.push(json!({
            "name": "set_local_name",
            "description": "Set or clear a local display name correction for an artist, album, or track without overwriting original source data. Preserves any existing personal rating.",
            "annotations": write_annotations(false, true),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["artists", "albums", "tracks"] },
                    "id": { "type": "string" },
                    "name": {
                        "type": ["string", "null"],
                        "description": "Display name (1..=300 chars), or null to reset to original source name."
                    }
                },
                "required": ["kind", "id", "name"],
                "additionalProperties": false
            }
        }));
        list.push(json!({
            "name": "trigger_spotify_sync",
            "description": "Trigger an immediate Spotify recently-played collection sync (respects coalescing and rate limits).",
            "annotations": write_annotations(true, false),
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }));
    }

    list
}

fn opt_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn opt_i32(args: &Value, key: &str) -> Option<i32> {
    args.get(key)
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
}

fn opt_u8(args: &Value, key: &str) -> Option<u8> {
    args.get(key)
        .and_then(Value::as_u64)
        .and_then(|v| u8::try_from(v).ok())
}

fn opt_u32(args: &Value, key: &str) -> Option<u32> {
    args.get(key)
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
}

fn opt_i64(args: &Value, key: &str) -> Option<i64> {
    args.get(key).and_then(Value::as_i64)
}

fn opt_bool(args: &Value, key: &str) -> Option<bool> {
    args.get(key).and_then(Value::as_bool)
}

fn opt_f64(args: &Value, key: &str) -> Option<f64> {
    args.get(key).and_then(Value::as_f64)
}

fn build_filters(args: &Value) -> Filters {
    Filters {
        period: opt_str(args, "period"),
        from: opt_str(args, "from"),
        to: opt_str(args, "to"),
        q: opt_str(args, "query"),
        page: opt_u32(args, "page"),
        status: opt_str(args, "status"),
        sort: opt_str(args, "sort"),
        order: opt_str(args, "order"),
        page_size: opt_i64(args, "page_size"),
        artist: opt_str(args, "artist_id"),
        album: opt_str(args, "album_id"),
        track: opt_str(args, "track_id"),
        source: opt_str(args, "source"),
        grain: opt_str(args, "grain"),
        year: opt_i32(args, "year"),
        month: opt_u8(args, "month"),
        weekday: opt_str(args, "weekday"),
        hour: opt_u8(args, "hour"),
        ..Default::default()
    }
}

fn build_context_filter(args: &Value) -> ContextFilter {
    ContextFilter {
        platform: opt_str(args, "platform"),
        country: opt_str(args, "country"),
        skipped: opt_bool(args, "skipped"),
        shuffle: opt_bool(args, "shuffle"),
        offline: opt_bool(args, "offline"),
        reason_start: opt_str(args, "reason_start"),
        reason_end: opt_str(args, "reason_end"),
    }
}

fn ok_tool(value: Value) -> Value {
    let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string());
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": value,
        "isError": false
    })
}

fn err_tool(message: impl Into<String>) -> Value {
    let msg = message.into();
    json!({
        "content": [{ "type": "text", "text": msg }],
        "isError": true
    })
}

pub async fn call_tool(state: &AppState, name: &str, args: Value) -> Value {
    match dispatch_tool(state, name, args).await {
        Ok(value) => ok_tool(value),
        Err(err) => err_tool(err.to_string()),
    }
}

async fn dispatch_tool(state: &AppState, name: &str, args: Value) -> Result<Value> {
    match name {
        "get_archive_overview" => queries::archive_overview(state, build_filters(&args)).await,
        "get_now_playing" => queries::now_playing_and_status(state).await,
        "get_preferences" => queries::preferences_data(state).await,
        "search_library" => {
            let query = opt_str(&args, "query").unwrap_or_default();
            if query.is_empty() {
                return Err(crate::error::AppError::BadRequest(
                    "Parameter 'query' is required.".into(),
                ));
            }
            let kind = opt_str(&args, "kind").unwrap_or_else(|| "all".into());
            if !matches!(kind.as_str(), "all" | "artists" | "albums" | "tracks") {
                return Err(crate::error::AppError::BadRequest(
                    "Kind must be all, artists, albums or tracks.".into(),
                ));
            }
            let limit =
                usize::try_from(opt_i64(&args, "limit").unwrap_or(15).clamp(1, 50)).unwrap_or(15);
            let mut view = state.storage.read_view().await?;
            let artists = if matches!(kind.as_str(), "all" | "artists") {
                browse::search_in(&mut view.transaction, "artists", &query)
                    .await?
                    .into_iter()
                    .take(limit)
                    .collect::<Vec<_>>()
            } else {
                vec![]
            };
            let albums = if matches!(kind.as_str(), "all" | "albums") {
                browse::search_in(&mut view.transaction, "albums", &query)
                    .await?
                    .into_iter()
                    .take(limit)
                    .collect::<Vec<_>>()
            } else {
                vec![]
            };
            let tracks = if matches!(kind.as_str(), "all" | "tracks") {
                browse::search_in(&mut view.transaction, "tracks", &query)
                    .await?
                    .into_iter()
                    .take(limit)
                    .collect::<Vec<_>>()
            } else {
                vec![]
            };
            Ok(json!({
                "query": query,
                "artists": artists,
                "albums": albums,
                "tracks": tracks,
            }))
        }
        "get_entity_details" => {
            let kind = opt_str(&args, "kind").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'kind' is required.".into())
            })?;
            let id = opt_str(&args, "id").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'id' is required.".into())
            })?;
            queries::entity_details(state, &kind, &id, build_filters(&args)).await
        }
        "get_rankings" => {
            let kind = opt_str(&args, "kind").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'kind' is required.".into())
            })?;
            let mut filters = build_filters(&args);
            if filters.page_size.is_none() {
                filters.page_size = Some(25);
            }
            queries::rankings_with_ratings(state, &kind, filters).await
        }
        "get_top_rated" => {
            let kind = opt_str(&args, "kind").unwrap_or_else(|| "all".into());
            let limit =
                usize::try_from(opt_i64(&args, "limit").unwrap_or(25).clamp(1, 100)).unwrap_or(25);
            queries::top_rated_filtered(
                state,
                &kind,
                opt_f64(&args, "min_rating"),
                opt_f64(&args, "max_rating"),
                limit,
            )
            .await
        }
        "get_listening_history" => {
            let include_context = opt_bool(&args, "include_context").unwrap_or(true);
            queries::listening_history(
                state,
                build_filters(&args),
                build_context_filter(&args),
                include_context,
            )
            .await
        }
        "get_activity_chart" => {
            let mut view = state.storage.read_view().await?;
            let chart = browse::activity_chart(
                &mut view.transaction,
                &build_filters(&args),
                auth::now_ms(),
            )
            .await?;
            serde_json::to_value(chart).map_err(|_| crate::error::AppError::Internal)
        }
        "get_listening_calendar" => {
            let mut view = state.storage.read_view().await?;
            let cal = browse::listening_calendar(
                &mut view.transaction,
                &build_filters(&args),
                auth::now_ms(),
            )
            .await?;
            serde_json::to_value(cal).map_err(|_| crate::error::AppError::Internal)
        }
        "get_listening_milestones" => {
            let mut view = state.storage.read_view().await?;
            let data = browse::listening_milestones(
                &mut view.transaction,
                &build_filters(&args),
                auth::now_ms(),
            )
            .await?;
            serde_json::to_value(data).map_err(|_| crate::error::AppError::Internal)
        }
        "get_listening_patterns" => {
            queries::listening_patterns_data(state, build_filters(&args)).await
        }
        "get_discovery_ratio" => {
            let filters = build_filters(&args);
            if filters.track.is_some() {
                return Err(crate::error::AppError::BadRequest(
                    "Discovery ratio is not supported for tracks.".into(),
                ));
            }
            let mut view = state.storage.read_view().await?;
            let ratio =
                browse::discovery_ratio_calc(&mut view.transaction, &filters, auth::now_ms())
                    .await?;
            serde_json::to_value(ratio).map_err(|_| crate::error::AppError::Internal)
        }
        "get_discoveries" => {
            let kind = opt_str(&args, "kind").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'kind' is required.".into())
            })?;
            let sort = opt_str(&args, "sort").unwrap_or_else(|| "plays".into());
            let limit =
                usize::try_from(opt_i64(&args, "limit").unwrap_or(25).clamp(1, 100)).unwrap_or(25);
            queries::discoveries(state, &kind, build_filters(&args), &sort, limit).await
        }
        "compare_periods" => {
            let include_top = opt_bool(&args, "include_top_entities").unwrap_or(false);
            queries::compare_periods(
                state,
                build_filters(&args),
                opt_str(&args, "compare_from"),
                opt_str(&args, "compare_to"),
                include_top,
            )
            .await
        }
        "get_on_this_day" => {
            let month = opt_u32(&args, "month");
            let day = opt_u32(&args, "day");
            queries::on_this_day(state, month, day).await
        }
        "get_playback_context_stats" => {
            let group_by = opt_str(&args, "group_by").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'group_by' is required.".into())
            })?;
            let limit =
                usize::try_from(opt_i64(&args, "limit").unwrap_or(20).clamp(1, 50)).unwrap_or(20);
            queries::playback_context_stats(
                state,
                &group_by,
                build_filters(&args),
                build_context_filter(&args),
                limit,
            )
            .await
        }
        "get_name_group" => {
            let kind = opt_str(&args, "kind").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'kind' is required.".into())
            })?;
            let id = opt_str(&args, "id").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'id' is required.".into())
            })?;
            let mut view = state.storage.read_view().await?;
            let page = name_groups::members_in(
                &mut view.transaction,
                &kind,
                &id,
                name_groups::GroupQuery {
                    q: opt_str(&args, "query"),
                    page: opt_i64(&args, "page"),
                },
            )
            .await?;
            serde_json::to_value(page).map_err(|_| crate::error::AppError::Internal)
        }
        "get_duplicate_review_status" => {
            queries::duplicate_review_status(
                state,
                opt_u32(&args, "page").unwrap_or(0),
                opt_bool(&args, "include_trash").unwrap_or(false),
            )
            .await
        }
        "get_activities_and_imports" => {
            queries::activities_and_imports(
                state,
                &opt_str(&args, "kind").unwrap_or_default(),
                opt_u32(&args, "page").unwrap_or(0),
                opt_bool(&args, "include_imported_files").unwrap_or(true),
            )
            .await
        }
        "set_entity_rating" => {
            let kind = opt_str(&args, "kind").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'kind' is required.".into())
            })?;
            let id = opt_str(&args, "id").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'id' is required.".into())
            })?;
            let rating = match args.get("rating") {
                Some(Value::Null) => None,
                Some(Value::Number(n)) => Some(n.as_f64().ok_or_else(|| {
                    crate::error::AppError::BadRequest("Invalid rating value.".into())
                })?),
                _ => {
                    return Err(crate::error::AppError::BadRequest(
                        "Parameter 'rating' must be a number (0.5..=5.0) or null.".into(),
                    ));
                }
            };
            // Preserve existing local name correction when updating rating.
            let existing = {
                let mut view = state.storage.read_view().await?;
                library::details_in(&mut view.transaction, &kind, &id).await?
            };
            let preserve_name = (existing.name != existing.original_name).then_some(existing.name);
            library::edit_entity(
                state,
                &kind,
                &id,
                library::Edit {
                    name: preserve_name,
                    rating,
                },
            )
            .await?;
            Ok(json!({
                "saved": true,
                "kind": kind,
                "id": id,
                "rating": rating
            }))
        }
        "set_local_name" => {
            let kind = opt_str(&args, "kind").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'kind' is required.".into())
            })?;
            let id = opt_str(&args, "id").ok_or_else(|| {
                crate::error::AppError::BadRequest("Parameter 'id' is required.".into())
            })?;
            let new_name = match args.get("name") {
                Some(Value::Null) => None,
                Some(Value::String(s)) => Some(s.to_owned()),
                _ => {
                    return Err(crate::error::AppError::BadRequest(
                        "Parameter 'name' must be a string or null.".into(),
                    ));
                }
            };
            // Preserve existing personal rating when updating local name.
            let existing = {
                let mut view = state.storage.read_view().await?;
                library::details_in(&mut view.transaction, &kind, &id).await?
            };
            library::edit_entity(
                state,
                &kind,
                &id,
                library::Edit {
                    name: new_name.clone(),
                    rating: existing.rating,
                },
            )
            .await?;
            Ok(json!({
                "saved": true,
                "kind": kind,
                "id": id,
                "name": new_name.unwrap_or(existing.original_name)
            }))
        }
        "trigger_spotify_sync" => {
            library::writable(state).await?;
            spotify::sync_manual(state).await
        }
        other => Err(crate::error::AppError::BadRequest(format!(
            "Unknown tool '{other}'."
        ))),
    }
}
