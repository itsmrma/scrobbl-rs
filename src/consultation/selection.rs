//! Canonical predicates shared by consultation, history and frozen exports.
use crate::{
    auth,
    error::{AppError, Result},
};
use chrono::{Datelike, NaiveDate};
use serde::Deserialize;
use sqlx::{QueryBuilder, Sqlite};
#[derive(Default, Deserialize, serde::Serialize, Clone)]
pub struct Filters {
    pub period: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub q: Option<String>,
    pub page: Option<u32>,
    pub status: Option<String>,
    pub sort: Option<String>,
    /// Display order for rankings and history: `desc` (default) or `asc`.
    pub order: Option<String>,
    pub page_size: Option<i64>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub track: Option<String>,
    pub source: Option<String>,
    pub grain: Option<String>,
    pub bucket: Option<String>,
    pub bucket_start: Option<String>,
    pub widgets: Option<String>,
    pub kind: Option<String>,
    pub id: Option<String>,
    pub entity_type: Option<String>,
    pub entity_id: Option<String>,
    pub year: Option<i32>,
    pub month: Option<u8>,
    pub weekday: Option<String>,
    /// The assigned-calendar hour cannot be derived with portable SQLite date
    /// functions (DST), so Ask applies it after the canonical selection.
    pub hour: Option<u8>,
    pub include_totals: Option<bool>,
    /// Ask only: several editions of one song, counted together.
    #[serde(skip)]
    pub track_any: Vec<String>,
}

impl Filters {
    pub fn normalize_scope(&mut self) -> Result<()> {
        let kind = self.kind.as_deref().or(self.entity_type.as_deref());
        let id = self.id.as_deref().or(self.entity_id.as_deref());
        match (kind, id) {
            (Some(k), Some(i)) => match k {
                "artists" | "artist" => self.artist = Some(i.to_string()),
                "albums" | "album" => self.album = Some(i.to_string()),
                "tracks" | "track" => self.track = Some(i.to_string()),
                _ => return Err(AppError::BadRequest(format!("Unknown entity kind '{k}'."))),
            },
            (Some(_), None) | (None, Some(_)) => {
                return Err(AppError::BadRequest(
                    "Both kind and id must be provided.".into(),
                ));
            }
            (None, None) => {}
        }
        Ok(())
    }
}
pub async fn selection(
    conn: &mut sqlx::SqliteConnection,
    filters: &Filters,
) -> Result<QueryBuilder<Sqlite>> {
    selection_at(conn, filters, true, auth::now_ms()).await
}
pub(crate) fn parse_period(filters: &Filters) -> Result<crate::calendar::Period> {
    let parse = |s: &Option<String>| -> Result<Option<NaiveDate>> {
        s.as_deref()
            .filter(|s| !s.is_empty())
            .map(|s| {
                NaiveDate::parse_from_str(s, "%Y-%m-%d")
                    .map_err(|_| AppError::BadRequest("Use dates in YYYY-MM-DD format.".into()))
            })
            .transpose()
    };
    let (from_str, to_str) = match filters.year {
        Some(y) => (
            filters
                .from
                .clone()
                .or_else(|| Some(format!("{y:04}-01-01"))),
            filters.to.clone().or_else(|| Some(format!("{y:04}-12-31"))),
        ),
        None => (filters.from.clone(), filters.to.clone()),
    };
    if from_str.as_deref().is_some_and(|s| !s.is_empty())
        || to_str.as_deref().is_some_and(|s| !s.is_empty())
        || filters.period.as_deref() == Some("custom")
    {
        Ok(crate::calendar::Period::Dates {
            from: parse(&from_str)?,
            through: parse(&to_str)?,
        })
    } else {
        match filters.period.as_deref().unwrap_or("all") {
            "all" => Ok(crate::calendar::Period::All),
            "today" => Ok(crate::calendar::Period::Today),
            "yesterday" => Ok(crate::calendar::Period::Yesterday),
            "week" => Ok(crate::calendar::Period::Week),
            "last_week" => Ok(crate::calendar::Period::LastWeek),
            "month" => Ok(crate::calendar::Period::Month),
            "last_month" => Ok(crate::calendar::Period::LastMonth),
            "year" => Ok(crate::calendar::Period::Year),
            "last_year" => Ok(crate::calendar::Period::LastYear),
            "7d" => Ok(crate::calendar::Period::RollingDays(7)),
            "30d" => Ok(crate::calendar::Period::RollingDays(30)),
            "90d" => Ok(crate::calendar::Period::RollingDays(90)),
            "180d" => Ok(crate::calendar::Period::RollingDays(180)),
            "365d" => Ok(crate::calendar::Period::RollingDays(365)),
            _ => Err(AppError::BadRequest("Unknown period.".into())),
        }
    }
}

pub(crate) async fn selection_at(
    conn: &mut sqlx::SqliteConnection,
    filters: &Filters,
    metadata: bool,
    now: i64,
) -> Result<QueryBuilder<Sqlite>> {
    let period = parse_period(filters)?;
    selection_with_period_at(conn, filters, metadata, &period, now).await
}

pub(crate) async fn selection_with_period_at(
    conn: &mut sqlx::SqliteConnection,
    filters: &Filters,
    metadata: bool,
    period: &crate::calendar::Period,
    now: i64,
) -> Result<QueryBuilder<Sqlite>> {
    let mut b = QueryBuilder::new(format!(
        "{}, selected AS (SELECT l.*",
        crate::library::METADATA
    ));
    if metadata {
        b.push(", t.title, t.album_id, t.spotify_url, a.name AS album, a.cover_url");
    }
    b.push(" FROM listens l");
    if metadata || filters.q.as_deref().is_some_and(|q| !q.trim().is_empty()) {
        b.push(" JOIN tracks t ON t.id=l.track_id LEFT JOIN albums a ON a.id=t.album_id");
    }
    b.push(" WHERE l.trashed_at_ms IS NULL");
    crate::calendar::filter(conn, &mut b, period, now).await?;
    if let Some(id) = filters.artist.as_deref().filter(|s| !s.is_empty()) {
        let id = crate::name_groups::canonical(conn, "artists", id).await?;
        b.push(" AND EXISTS(SELECT 1 FROM track_artists ta WHERE ta.track_id=l.track_id AND ta.artist_id=").push_bind(id.to_owned()).push(")");
    }
    if let Some(id) = filters.album.as_deref().filter(|s| !s.is_empty()) {
        let id = crate::name_groups::canonical(conn, "albums", id).await?;
        b.push(" AND l.track_id IN (SELECT id FROM tracks WHERE album_id=")
            .push_bind(id.to_owned())
            .push(")");
    }
    if !filters.track_any.is_empty() {
        b.push(" AND l.track_id IN (");
        let mut ids = b.separated(",");
        for id in &filters.track_any {
            ids.push_bind(id.to_owned());
        }
        b.push(")");
    } else if let Some(id) = filters.track.as_deref().filter(|s| !s.is_empty()) {
        b.push(" AND l.track_id=").push_bind(id.to_owned());
    }
    if let Some(source) = filters.source.as_deref().filter(|s| !s.is_empty()) {
        b.push(" AND EXISTS(SELECT 1 FROM observations o WHERE o.listen_id=l.id AND o.source=")
            .push_bind(source.to_owned())
            .push(")");
    }
    if let Some(month) = filters.month {
        if !(1..=12).contains(&month) {
            return Err(AppError::BadRequest(
                "The month must be between 1 and 12.".into(),
            ));
        }
        b.push(" AND CAST(substr(l.local_date,6,2) AS INTEGER)=")
            .push_bind(i64::from(month));
    }
    if let Some(weekday) = filters.weekday.as_deref() {
        // SQLite %w is 0=Sunday..6=Saturday; the API names stay stable.
        let index = match weekday {
            "sunday" => 0,
            "monday" => 1,
            "tuesday" => 2,
            "wednesday" => 3,
            "thursday" => 4,
            "friday" => 5,
            "saturday" => 6,
            _ => return Err(AppError::BadRequest("Unknown weekday.".into())),
        };
        b.push(" AND CAST(strftime('%w',l.local_date) AS INTEGER)=")
            .push_bind(index);
    }
    if let Some(grain) = &filters.bucket {
        let start = filters
            .bucket_start
            .as_deref()
            .and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
            .ok_or_else(|| {
                AppError::BadRequest("A chart segment requires a valid start date.".into())
            })?;
        let (first, through) = crate::calendar::bucket_bounds(
            start,
            grain,
            i64::from(start.weekday().num_days_from_monday()),
        )?;
        if first != start {
            return Err(AppError::BadRequest("Invalid segment boundary.".into()));
        }
        if grain == "week" {
            b.push(" AND l.week_date=").push_bind(start.to_string());
        } else {
            b.push(" AND l.local_date>=")
                .push_bind(start.to_string())
                .push(" AND l.local_date<=")
                .push_bind(through.to_string());
        }
    }
    if let Some(q) = filters.q.as_deref().filter(|s| !s.trim().is_empty()) {
        let pattern = crate::db::search_pattern(q)?;
        b.push(" AND (t.title LIKE ").push_bind(pattern.clone()).push(" ESCAPE '\\' OR a.name LIKE ").push_bind(pattern.clone()).push(" ESCAPE '\\' OR EXISTS(SELECT 1 FROM track_artists ta JOIN artists ar ON ar.id=ta.artist_id WHERE ta.track_id=t.id AND ar.name LIKE ").push_bind(pattern).push(" ESCAPE '\\'))");
    }
    match filters.status.as_deref().unwrap_or("all") {
        "all" => {}
        "counted" => {
            b.push(" AND l.counted=1");
        }
        "short" => {
            b.push(" AND l.counted=0");
        }
        "actual" => {
            b.push(" AND l.duration_kind='actual'");
        }
        "review" => {
            b.push(" AND l.needs_review=1");
        }
        "estimated" => {
            b.push(" AND l.duration_kind IN ('estimated','unknown')");
        }
        _ => return Err(AppError::BadRequest("Unknown listen filter.".into())),
    }
    b.push(") ");
    Ok(b)
}
