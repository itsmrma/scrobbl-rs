use crate::{
    AppState, auth, calendar, db,
    dto::*,
    error::{AppError, Result},
};
use axum::{Json, extract::State, http::HeaderMap};
use sqlx::SqliteConnection;

pub const PERIODS: &[&str] = &[
    "all",
    "today",
    "yesterday",
    "week",
    "month",
    "year",
    "7d",
    "30d",
    "90d",
    "180d",
    "365d",
];
pub async fn read(conn: &mut SqliteConnection) -> Result<Preferences> {
    let calendar = calendar::current(conn).await?;
    let rows = sqlx::query_as::<_, (String, String)>(
        "SELECT key, value FROM settings WHERE key IN (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind("instance_name")
    .bind("initial_period")
    .bind("selected_period")
    .bind("selected_period_from")
    .bind("selected_period_to")
    .bind("hour_format")
    .bind("preferences_version")
    .fetch_all(conn)
    .await?;
    let settings: std::collections::HashMap<&str, &str> = rows
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect();
    let setting = |key: &str, default: &str| -> String {
        settings.get(key).copied().unwrap_or(default).to_owned()
    };
    let initial_period = setting("initial_period", "all");
    let selected_period = setting("selected_period", &initial_period);
    let selected_from = setting("selected_period_from", "");
    let selected_to = setting("selected_period_to", "");
    Ok(Preferences {
        name: setting("instance_name", "scrobbl.rs"),
        initial_period,
        selected_period,
        selected_from: (!selected_from.is_empty()).then_some(selected_from),
        selected_to: (!selected_to.is_empty()).then_some(selected_to),
        hour_format: setting("hour_format", "24"),
        timezone: calendar.timezone,
        week_start: calendar.week_start,
        version: setting("preferences_version", "0")
            .parse()
            .map_err(|_| AppError::Internal)?,
    })
}
pub async fn get(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Preferences>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    Ok(Json(read(&mut view.transaction).await?))
}
pub async fn save(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<SavePreferences>,
) -> Result<Json<SavedPreferences>> {
    auth::require_write(&state, &headers).await?;
    let mut p = form.preferences;
    p.name = p.name.trim().into();
    if p.name.is_empty()
        || p.name.chars().count() > 80
        || p.name.chars().any(char::is_control)
        || !PERIODS.contains(&p.initial_period.as_str())
        || !["12", "24"].contains(&p.hour_format.as_str())
        || p.timezone.parse::<chrono_tz::Tz>().is_err()
        || !(0..=6).contains(&p.week_start)
    {
        return Err(AppError::BadRequest("Use a name of 1–80 characters, a valid period, 12/24-hour format and an IANA calendar.".into()));
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE archive_state SET revision=revision WHERE singleton=1 AND maintenance=0 RETURNING revision").fetch_optional(&mut *tx).await?.ok_or_else(|| AppError::Conflict("Archive is in maintenance.".into()))?;
    let previous = read(&mut tx).await?;
    if previous.version != p.version {
        return Err(AppError::Conflict(
            "Settings changed in another session. Reload settings before saving.".into(),
        ));
    }
    let changed = previous.timezone != p.timezone || previous.week_start != p.week_start;
    let job_id = if changed {
        let scope = form.calendar_scope.ok_or_else(|| {
            AppError::BadRequest("Choose how the calendar change applies before saving.".into())
        })?;
        calendar::change_in_transaction(
            &mut tx,
            &p.timezone,
            p.week_start,
            matches!(scope, CalendarScope::All),
        )
        .await?
    } else {
        None
    };
    for (key, value) in [
        ("instance_name", p.name.as_str()),
        ("initial_period", p.initial_period.as_str()),
        ("hour_format", p.hour_format.as_str()),
    ] {
        db::set_setting(&mut tx, key, value).await?;
    }
    if previous.initial_period != p.initial_period {
        db::set_setting(&mut tx, "selected_period", &p.initial_period).await?;
        db::set_setting(&mut tx, "selected_period_from", "").await?;
        db::set_setting(&mut tx, "selected_period_to", "").await?;
    }
    db::set_setting(
        &mut tx,
        "preferences_version",
        &(previous.version + 1).to_string(),
    )
    .await?;
    let preferences = read(&mut tx).await?;
    tx.commit().await?;
    if job_id.is_some() {
        state.storage.wake_workers();
    }
    Ok(Json(SavedPreferences {
        preferences,
        job_id,
    }))
}

pub async fn save_period(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<SaveSelectedPeriod>,
) -> Result<Json<Preferences>> {
    auth::require_write(&state, &headers).await?;
    let period = form.period.trim();
    let (from, to) = if PERIODS.contains(&period) {
        (String::new(), String::new())
    } else if period == "custom" {
        let parse_opt = |raw: Option<&str>| -> Result<Option<chrono::NaiveDate>> {
            match raw.map(str::trim).filter(|s| !s.is_empty()) {
                None => Ok(None),
                Some(s) => chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d")
                    .map(Some)
                    .map_err(|_| AppError::BadRequest("Use YYYY-MM-DD dates.".into())),
            }
        };
        let from_date = parse_opt(form.from.as_deref())?;
        let to_date = parse_opt(form.to.as_deref())?;
        if from_date.is_none() && to_date.is_none() {
            return Err(AppError::BadRequest(
                "Choose at least one date for a custom period.".into(),
            ));
        }
        if let (Some(f), Some(t)) = (from_date, to_date)
            && f > t
        {
            return Err(AppError::BadRequest(
                "The start date must be on or before the end date.".into(),
            ));
        }
        (
            from_date.map(|d| d.to_string()).unwrap_or_default(),
            to_date.map(|d| d.to_string()).unwrap_or_default(),
        )
    } else {
        return Err(AppError::BadRequest("Invalid period.".into()));
    };

    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE archive_state SET revision=revision WHERE singleton=1 AND maintenance=0 RETURNING revision")
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::Conflict("Archive is in maintenance.".into()))?;
    db::set_setting(&mut tx, "selected_period", period).await?;
    db::set_setting(&mut tx, "selected_period_from", &from).await?;
    db::set_setting(&mut tx, "selected_period_to", &to).await?;
    let preferences = read(&mut tx).await?;
    tx.commit().await?;
    Ok(Json(preferences))
}
