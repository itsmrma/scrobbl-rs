//! Per-listen listening habits. Missing source facts are never inferred.
use crate::{
    AppState, auth,
    consultation::{self, Filters},
    error::{AppError, Result},
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use chrono::{DateTime, Datelike, Timelike, Utc};
use futures_util::TryStreamExt;
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeMap;

pub(crate) fn context(source: &str, raw: &Value) -> String {
    let mut result = serde_json::Map::new();
    if source == "spotify_import" {
        for key in ["platform", "conn_country", "reason_start", "reason_end"] {
            if let Some(value) = raw[key]
                .as_str()
                .map(str::trim)
                .filter(|v| !v.is_empty() && v.chars().count() <= 160)
            {
                result.insert(key.into(), json!(value));
            }
        }
        for key in ["shuffle", "skipped", "offline"] {
            if let Some(value) = raw[key].as_bool() {
                result.insert(key.into(), json!(value));
            }
        }
    }
    Value::Object(result).to_string()
}

const HOUR_LABELS: [&str; 24] = [
    "00:00", "01:00", "02:00", "03:00", "04:00", "05:00", "06:00", "07:00", "08:00", "09:00",
    "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00", "19:00",
    "20:00", "21:00", "22:00", "23:00",
];

const WEEKDAY_LABELS: [&str; 7] = [
    "1 Monday",
    "2 Tuesday",
    "3 Wednesday",
    "4 Thursday",
    "5 Friday",
    "6 Saturday",
    "7 Sunday",
];

const CONTEXT_METRICS: [(&str, &str); 7] = [
    ("devices", "platform"),
    ("countries", "conn_country"),
    ("shuffle", "shuffle"),
    ("skipped", "skipped"),
    ("offline", "offline"),
    ("start", "reason_start"),
    ("end", "reason_end"),
];

fn extract_fact<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    match value.get(key) {
        Some(Value::String(s)) if !s.is_empty() => Some(s.as_str()),
        Some(Value::Bool(true)) => Some("Yes"),
        Some(Value::Bool(false)) => Some("No"),
        _ => None,
    }
}

fn record_context_metric(
    series: &mut BTreeMap<&'static str, BTreeMap<String, u64>>,
    metric: &'static str,
    label: &str,
) {
    let map = series.entry(metric).or_default();
    if let Some(count) = map.get_mut(label) {
        *count += 1;
    } else {
        map.insert(label.to_owned(), 1);
    }
}

fn record_contexts(series: &mut BTreeMap<&'static str, BTreeMap<String, u64>>, contexts: &[Value]) {
    if contexts.is_empty() {
        for (metric, _) in CONTEXT_METRICS {
            record_context_metric(series, metric, "Unknown");
        }
        return;
    }
    if contexts.len() == 1 {
        let ctx = &contexts[0];
        for (metric, key) in CONTEXT_METRICS {
            let label = extract_fact(ctx, key).unwrap_or("Unknown");
            record_context_metric(series, metric, label);
        }
        return;
    }
    for (metric, key) in CONTEXT_METRICS {
        let mut first: Option<&str> = None;
        let mut conflict = false;
        for ctx in contexts {
            if let Some(v) = extract_fact(ctx, key) {
                match first {
                    None => first = Some(v),
                    Some(prev) if prev == v => {}
                    Some(_) => {
                        conflict = true;
                        break;
                    }
                }
            }
        }
        let label = if conflict {
            "Conflicting values"
        } else {
            first.unwrap_or("Unknown")
        };
        record_context_metric(series, metric, label);
    }
}

pub async fn get(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(filters): Query<Filters>,
) -> Result<Json<Value>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    let preferences = crate::preferences::read(&mut view.transaction).await?;
    let now = auth::now_ms();
    let cacheable = matches!(filters.period.as_deref().unwrap_or("all"), "all" | "custom")
        || filters.from.as_deref().is_some_and(|s| !s.is_empty())
        || filters.to.as_deref().is_some_and(|s| !s.is_empty());
    let time_bucket = (!cacheable).then_some(now / 60_000);
    let key = AppState::consultation_cache_key(
        "patterns",
        &view.identity,
        &preferences,
        &filters,
        time_bucket,
    );
    if let Some(ref k) = key
        && let Some(cached) = state.cached_consultation_get::<Value>(k).await
    {
        return Ok(Json(cached));
    }
    let result = compute(&mut view.transaction, &filters, now).await?;
    if let Some(k) = key {
        state.cached_consultation_put(k, &result).await;
    }
    Ok(Json(result))
}

pub(crate) async fn compute(
    conn: &mut sqlx::SqliteConnection,
    filters: &Filters,
    now: i64,
) -> Result<Value> {
    let mut query = consultation::selection_at(conn, filters, false, now).await?;
    query.push("SELECT s.played_at_ms,c.timezone,(SELECT json_group_array(json(v.context_json)) FROM observations o JOIN observation_variants v ON v.observation_id=o.id WHERE o.listen_id=s.id AND o.source='spotify_import' AND v.context_json!='{}') AS contexts,s.duration_kind FROM selected s JOIN calendars c ON c.id=s.calendar_id WHERE s.counted=1");
    let statement = query.build();
    let mut rows = statement.fetch(&mut *conn);
    let mut total = 0u64;
    let mut hours = [0u64; 24];
    let mut weekdays = [0u64; 7];
    let mut series: BTreeMap<&'static str, BTreeMap<String, u64>> = BTreeMap::new();
    let mut zones = BTreeMap::<String, chrono_tz::Tz>::new();
    while let Some(row) = rows.try_next().await? {
        total += 1;
        let zone: String = row.get("timezone");
        let tz = if let Some(tz) = zones.get(&zone) {
            *tz
        } else {
            let tz = zone.parse().map_err(|_| AppError::Internal)?;
            zones.insert(zone, tz);
            tz
        };
        let local = DateTime::<Utc>::from_timestamp_millis(row.get("played_at_ms"))
            .ok_or(AppError::Internal)?
            .with_timezone(&tz);
        if let Some(slot) = hours.get_mut(local.hour() as usize) {
            *slot += 1;
        }
        if let Some(slot) = weekdays.get_mut(local.weekday().num_days_from_monday() as usize) {
            *slot += 1;
        }
        let duration_kind: String = row.get("duration_kind");
        record_context_metric(&mut series, "evidence", &duration_kind);
        let raw_contexts: &str = row.get("contexts");
        if raw_contexts == "[]" {
            record_contexts(&mut series, &[]);
        } else {
            let contexts: Vec<Value> =
                serde_json::from_str(raw_contexts).map_err(|_| AppError::Internal)?;
            record_contexts(&mut series, &contexts);
        }
    }
    series.insert(
        "hours",
        HOUR_LABELS
            .iter()
            .zip(hours)
            .map(|(label, count)| ((*label).to_owned(), count))
            .collect(),
    );
    series.insert(
        "weekdays",
        WEEKDAY_LABELS
            .iter()
            .zip(weekdays)
            .map(|(label, count)| ((*label).to_owned(), count))
            .collect(),
    );
    let mut coverage = BTreeMap::new();
    let series: BTreeMap<_,_> = series.into_iter().map(|(metric, bins)| {
        let unknown = bins.get("Unknown").copied().unwrap_or(0);
        let conflicting = bins.get("Conflicting values").copied().unwrap_or(0);
        coverage.insert(metric,json!({"known":total - unknown - conflicting,"unknown":unknown,"conflicting":conflicting}));
        let mut bins: Vec<_> = bins.into_iter().collect();
        if metric != "hours" && metric != "weekdays" { bins.sort_by(|a,b| b.1.cmp(&a.1).then_with(||a.0.cmp(&b.0))); }
        // Bound categorical output while preserving every listen in the total.
        if bins.len() > 30 {
            let others: u64 = bins.drain(29..).map(|(_,count)|count).sum();
            bins.push(("Other values".into(),others));
        }
        (metric,bins.into_iter().map(|(label,count)|json!({"label":label,"count":count})).collect::<Vec<_>>())
    }).collect();
    Ok(json!({"total":total,"series":series,"coverage":coverage}))
}
