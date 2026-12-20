//! Curated MCP prompt templates for common listening archive workflows.

use serde_json::{Value, json};

pub fn prompt_count() -> usize {
    4
}

pub fn list_prompts() -> Value {
    json!([
        {
            "name": "listening_recap",
            "description": "Generate a concise, grounded recap of listening activity for a given period.",
            "arguments": [
                {
                    "name": "period",
                    "description": "Period identifier (e.g. 'all', 'today', 'yesterday', 'week', 'last_week', 'month', 'last_month', 'year', 'last_year', '7d', '30d', '90d', '365d'). Defaults to 'month'.",
                    "required": false
                }
            ]
        },
        {
            "name": "artist_deep_dive",
            "description": "Explore an artist's complete history, top albums and tracks, milestones, streaks, and listening habits.",
            "arguments": [
                {
                    "name": "artist_name",
                    "description": "Artist name to search and analyze.",
                    "required": true
                }
            ]
        },
        {
            "name": "music_taste_profile",
            "description": "Build a taste profile combining top rankings, discovery ratio, ratings, and listening patterns.",
            "arguments": [
                {
                    "name": "period",
                    "description": "Period identifier (defaults to 'all').",
                    "required": false
                }
            ]
        },
        {
            "name": "compare_eras",
            "description": "Compare two custom listening date ranges across volume, time, artists, and tracks.",
            "arguments": [
                { "name": "from_a", "description": "Start date of period A (YYYY-MM-DD).", "required": true },
                { "name": "to_a", "description": "End date of period A (YYYY-MM-DD).", "required": true },
                { "name": "from_b", "description": "Start date of period B (YYYY-MM-DD).", "required": true },
                { "name": "to_b", "description": "End date of period B (YYYY-MM-DD).", "required": true }
            ]
        }
    ])
}

pub fn get_prompt(name: &str, args: &Value) -> std::result::Result<Value, (i64, String)> {
    match name {
        "listening_recap" => {
            let period = args
                .get("period")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("month");
            Ok(json!({
                "description": format!("Listening recap for period '{period}'."),
                "messages": [{
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": format!(
                            "Create a clear, engaging listening recap for the period '{period}'. \
                             Use get_archive_overview, get_rankings (for artists, albums, and tracks), \
                             get_discovery_ratio, get_discoveries, and get_listening_patterns. \
                             Respect scrobbl.rs counting rules (30s threshold, distinguish actual/estimated/unknown listening time)."
                        )
                    }
                }]
            }))
        }
        "artist_deep_dive" => {
            let artist_name = args
                .get("artist_name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    (
                        -32602,
                        "Missing required argument 'artist_name'.".to_owned(),
                    )
                })?;
            Ok(json!({
                "description": format!("Deep dive into artist '{artist_name}'."),
                "messages": [{
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": format!(
                            "Perform a deep dive into my listening history for the artist '{artist_name}'. \
                             First resolve the artist ID using search_library (kind='artists'). Then call \
                             get_entity_details, get_listening_milestones, get_listening_patterns, \
                             get_activity_chart (grain='month'), and get_playback_context_stats (group_by='platform' and 'skipped'). \
                             Summarize total listens, rank, top albums/tracks, streaks, and listening habits."
                        )
                    }
                }]
            }))
        }
        "music_taste_profile" => {
            let period = args
                .get("period")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("all");
            Ok(json!({
                "description": format!("Music taste profile for period '{period}'."),
                "messages": [{
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": format!(
                            "Build a thoughtful music taste profile from my scrobbl.rs archive for period '{period}'. \
                             Combine get_archive_overview, get_rankings (artists/albums/tracks), get_top_rated, \
                             get_discovery_ratio, and get_listening_patterns (hours, weekdays, devices, countries, skips). \
                             Note any differences between what I play most and what I rate highest."
                        )
                    }
                }]
            }))
        }
        "compare_eras" => {
            let from_a = required_arg(args, "from_a")?;
            let to_a = required_arg(args, "to_a")?;
            let from_b = required_arg(args, "from_b")?;
            let to_b = required_arg(args, "to_b")?;
            Ok(json!({
                "description": format!("Compare listening eras {from_a}..{to_a} vs {from_b}..{to_b}."),
                "messages": [{
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": format!(
                            "Compare my listening habits between era A ({from_a} to {to_a}) and era B ({from_b} to {to_b}). \
                             Use compare_periods with from='{from_a}', to='{to_a}', compare_from='{from_b}', compare_to='{to_b}', \
                             include_top_entities=true, and highlight key shifts in volume, listening time, artists, tracks, and duration evidence."
                        )
                    }
                }]
            }))
        }
        other => Err((-32602, format!("Unknown prompt '{other}'."))),
    }
}

fn required_arg<'a>(args: &'a Value, key: &str) -> std::result::Result<&'a str, (i64, String)> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (-32602, format!("Missing required argument '{key}'.")))
}
