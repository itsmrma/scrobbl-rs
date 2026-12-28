//! Owner consultation: bounded projections of one coherent archive revision.
//! No source originals, duration estimation or timestamp interpretation lives here.
use crate::calendar::{Period, bucket_bounds};
use crate::{
    AppState, auth,
    calendar::Calendar,
    consultation::{self, Filters},
    dto::*,
    error::{AppError, Result},
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use sqlx::{FromRow, Row, SqliteConnection};
use std::collections::{BTreeMap, BTreeSet};

pub fn paging(filters: &Filters) -> Result<(i64, i64)> {
    let size = filters.page_size.unwrap_or(50);
    if ![10, 25, 50, 100].contains(&size) {
        return Err(AppError::BadRequest(
            "Choose 10, 25, 50 or 100 results per page.".into(),
        ));
    }
    Ok((
        i64::from(filters.page.unwrap_or(1)).clamp(1, 1_000_000),
        size,
    ))
}
/// SQL direction for the display order of rankings and history. Positions are
/// always computed from the descending ranking, whatever the display order.
pub fn order_direction(filters: &Filters) -> Result<&'static str> {
    match filters.order.as_deref().unwrap_or("desc") {
        "desc" => Ok("DESC"),
        "asc" => Ok("ASC"),
        _ => Err(AppError::BadRequest(
            "Choose ascending or descending order.".into(),
        )),
    }
}
fn kind_table(kind: &str) -> Result<&'static str> {
    match kind {
        "artists" => Ok("artist_ranks"),
        "albums" => Ok("album_ranks"),
        "tracks" => Ok("track_ranks"),
        _ => Err(AppError::BadRequest(
            "Choose artists, albums or tracks.".into(),
        )),
    }
}
/// Per-entity play counts for the rank badge. Mirrors the ranking page's
/// attribution (name-group CTEs, plays > 0) but carries only ids and plays,
/// without display metadata or duration sums.
fn entity_plays_sql(kind: &str) -> Result<&'static str> {
    match kind {
        "artists" => Ok(
            "SELECT ar.id AS id, SUM(b.plays) AS plays FROM by_track b JOIN track_artists ta ON ta.track_id = b.track_id JOIN artists ar ON ar.id = ta.artist_id WHERE b.plays > 0 GROUP BY ar.id",
        ),
        "albums" => Ok(
            "SELECT a.id AS id, SUM(b.plays) AS plays FROM by_track b JOIN tracks t ON t.id = b.track_id JOIN albums a ON a.id = t.album_id WHERE b.plays > 0 GROUP BY a.id",
        ),
        "tracks" => {
            Ok("SELECT b.track_id AS id, b.plays AS plays FROM by_track b WHERE b.plays > 0")
        }
        _ => Err(AppError::BadRequest(
            "Choose artists, albums or tracks.".into(),
        )),
    }
}
/// History choices include identities with only below-threshold listens.
/// A typeahead is bounded independently of the paginated result lists.
pub async fn choices(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    Query(filters): Query<Filters>,
) -> Result<Json<Vec<EntityChoice>>> {
    auth::session(&state, &headers).await?;
    let q = filters.q.as_deref().unwrap_or("").trim();
    let pattern = crate::db::search_pattern(q)?;
    let mut query = if kind == "albums" {
        let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(format!(
            "{}, selected AS (SELECT e.id,e.name FROM albums e JOIN name_group_members mg ON mg.kind='albums' AND mg.group_id=e.id JOIN main.tracks t ON t.album_id=mg.entity_id WHERE EXISTS(SELECT 1 FROM listens l WHERE l.track_id=t.id AND l.trashed_at_ms IS NULL) AND e.name LIKE ",
            crate::library::METADATA
        ));
        query
            .push_bind(pattern)
            .push(" ESCAPE '\\' GROUP BY e.id ORDER BY e.name COLLATE NOCASE,e.id LIMIT 50)");
        query.push(" SELECT s.id,s.name,CASE WHEN COUNT(DISTINCT t.id)=1 THEN MIN(COALESCE((SELECT json_extract(value_json,'$') FROM local_corrections WHERE entity_kind='track' AND entity_id=t.id AND field='name'),t.title)) ELSE CAST(COUNT(DISTINCT t.id) AS TEXT)||' tracks' END AS subtitle FROM selected s JOIN name_group_members mg ON mg.kind='albums' AND mg.group_id=s.id JOIN main.tracks t ON t.album_id=mg.entity_id WHERE EXISTS(SELECT 1 FROM listens l WHERE l.track_id=t.id AND l.trashed_at_ms IS NULL) GROUP BY s.id ORDER BY s.name COLLATE NOCASE,s.id");
        query
    } else {
        let join = match kind.as_str() {
            "artists" => {
                "artists e JOIN track_artists ta ON ta.artist_id=e.id JOIN tracks t ON t.id=ta.track_id"
            }
            _ => return Err(AppError::BadRequest("Choose artists or albums.".into())),
        };
        let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(format!(
            "{}SELECT e.id,e.name,CASE WHEN COUNT(DISTINCT t.id)=1 THEN MIN(t.title) ELSE CAST(COUNT(DISTINCT t.id) AS TEXT)||' tracks' END AS subtitle FROM ",
            crate::library::METADATA
        ));
        query.push(join).push(" WHERE EXISTS(SELECT 1 FROM listens l WHERE l.track_id=t.id AND l.trashed_at_ms IS NULL) AND e.name LIKE ").push_bind(pattern).push(" ESCAPE '\\' GROUP BY e.id ORDER BY e.name COLLATE NOCASE,e.id LIMIT 50");
        query
    };
    let mut view = state.storage.read_view().await?;
    Ok(Json(
        query
            .build_query_as()
            .fetch_all(&mut *view.transaction)
            .await?,
    ))
}
/// Library search includes all non-trashed identities, even when every listen
/// is below the counting threshold. Corrections and name groups match music pages.
pub async fn search(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    Query(filters): Query<Filters>,
) -> Result<Json<Vec<SearchItem>>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    Ok(Json(
        search_in(
            &mut view.transaction,
            &kind,
            filters.q.as_deref().unwrap_or(""),
        )
        .await?,
    ))
}

pub(crate) async fn search_in(
    conn: &mut SqliteConnection,
    kind: &str,
    q: &str,
) -> Result<Vec<SearchItem>> {
    let q = q.trim();
    let pattern = crate::db::search_pattern(q)?;
    if q.is_empty() {
        return Ok(vec![]);
    }
    let (join, name, subtitle) = match kind {
        "artists" => (
            "artists e JOIN track_artists ta ON ta.artist_id=e.id JOIN tracks t ON t.id=ta.track_id",
            "e.name",
            "CAST(COUNT(DISTINCT t.album_id) AS TEXT)||CASE WHEN COUNT(DISTINCT t.album_id)=1 THEN ' album · ' ELSE ' albums · ' END||CAST(COUNT(DISTINCT t.id) AS TEXT)||CASE WHEN COUNT(DISTINCT t.id)=1 THEN ' track' ELSE ' tracks' END",
        ),
        "albums" => (
            "albums e JOIN name_group_members mg ON mg.kind='albums' AND mg.group_id=e.id JOIN main.tracks t ON t.album_id=mg.entity_id",
            "e.name",
            "''",
        ),
        "tracks" => (
            "tracks e JOIN tracks t ON t.id=e.id LEFT JOIN albums al ON al.id=e.album_id",
            "e.title",
            "COALESCE((SELECT group_concat(name, ', ') FROM (SELECT a.name FROM artists a JOIN track_artists ta ON ta.artist_id=a.id WHERE ta.track_id=e.id ORDER BY ta.ordinal)), '')||CASE WHEN al.name IS NULL THEN '' ELSE ' · '||al.name END",
        ),
        _ => {
            return Err(AppError::BadRequest(
                "Choose artists, albums or tracks.".into(),
            ));
        }
    };
    // Presentation groups do not merge archive identities. Keep every edition
    // accessible and use the most-played identity as the primary destination.
    let key = if kind == "tracks" {
        "json_array(lower(trim(e.title)),COALESCE((SELECT group_concat(artist_id) FROM (SELECT artist_id FROM track_artists WHERE track_id=e.id ORDER BY artist_id)),e.id))"
    } else {
        "e.id"
    };
    let cover = match kind {
        "artists" => "'/api/v1/artwork/artists/'||e.id",
        "albums" => "e.cover_url",
        _ => "'/api/v1/artwork/albums/'||e.album_id",
    };
    let mut query = if kind == "albums" {
        let album_subtitle = |group: &str| {
            format!(
                "COALESCE((SELECT group_concat(name, ', ') FROM (SELECT a.name FROM artists a JOIN track_artists ta ON ta.artist_id=a.id JOIN main.tracks at ON at.id=ta.track_id JOIN name_group_members am ON am.kind='albums' AND am.group_id={group} AND am.entity_id=at.album_id GROUP BY a.id HAVING MIN(ta.ordinal)=0 ORDER BY COUNT(*) DESC, a.name COLLATE NOCASE)), '')"
            )
        };
        let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(format!(
            "{}, search_rows AS (SELECT e.id,{name} AS name,{subtitle} AS subtitle,{cover} AS cover_url,{key} AS search_key,COUNT(DISTINCT CASE WHEN l.counted=1 THEN l.id END) AS plays FROM {join} JOIN listens l ON l.track_id=t.id AND l.trashed_at_ms IS NULL WHERE {name} LIKE ",
            crate::library::METADATA
        ));
        query.push_bind(pattern).push(" ESCAPE '\\' GROUP BY e.id), ordered AS (SELECT *,SUM(plays) OVER(PARTITION BY search_key) AS total_plays,ROW_NUMBER() OVER(PARTITION BY search_key ORDER BY plays DESC,name COLLATE NOCASE,id) AS edition_rank FROM search_rows), selected AS (SELECT * FROM ordered WHERE edition_rank=1 ORDER BY total_plays DESC,name COLLATE NOCASE,id LIMIT 50) SELECT json_object('id',o.id,'name',o.name,'subtitle',");
        query.push(album_subtitle("o.id"));
        query.push(",'cover_url',o.cover_url,'plays',o.total_plays,'editions',json((SELECT json_group_array(json_object('id',r.id,'subtitle',");
        query.push(album_subtitle("r.id"));
        query.push(",'cover_url',r.cover_url,'plays',r.plays)) FROM (SELECT * FROM search_rows WHERE search_key=o.search_key ORDER BY plays DESC,name COLLATE NOCASE,id) r))) FROM selected o ORDER BY o.total_plays DESC,o.name COLLATE NOCASE,o.id");
        query
    } else {
        let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(format!(
            "{}, search_rows AS (SELECT e.id,{name} AS name,{subtitle} AS subtitle,{cover} AS cover_url,{key} AS search_key,COUNT(DISTINCT CASE WHEN l.counted=1 THEN l.id END) AS plays FROM {join} JOIN listens l ON l.track_id=t.id AND l.trashed_at_ms IS NULL WHERE {name} LIKE ",
            crate::library::METADATA
        ));
        query.push_bind(pattern).push(" ESCAPE '\\' GROUP BY e.id), ordered AS (SELECT *,SUM(plays) OVER(PARTITION BY search_key) AS total_plays,ROW_NUMBER() OVER(PARTITION BY search_key ORDER BY plays DESC,name COLLATE NOCASE,id) AS edition_rank FROM search_rows) SELECT json_object('id',o.id,'name',o.name,'subtitle',o.subtitle,'cover_url',o.cover_url,'plays',o.total_plays,'editions',json((SELECT json_group_array(json_object('id',id,'subtitle',subtitle,'cover_url',cover_url,'plays',plays)) FROM (SELECT * FROM search_rows WHERE search_key=o.search_key ORDER BY plays DESC,name COLLATE NOCASE,id)))) FROM ordered o WHERE edition_rank=1 ORDER BY total_plays DESC,name COLLATE NOCASE,id LIMIT 50");
        query
    };
    let rows: Vec<String> = query.build_query_scalar().fetch_all(conn).await?;
    rows.into_iter()
        .map(|row| serde_json::from_str(&row).map_err(|_| AppError::Internal))
        .collect::<Result<_>>()
}
pub async fn rankings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    Query(filters): Query<Filters>,
) -> Result<Json<RankingPage>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    Ok(Json(
        ranking_page(&mut view.transaction, &kind, &filters, auth::now_ms()).await?,
    ))
}
pub async fn ranking_page(
    conn: &mut SqliteConnection,
    kind: &str,
    filters: &Filters,
    now: i64,
) -> Result<RankingPage> {
    let table = kind_table(kind)?;
    let (page, size) = paging(filters)?;
    let (primary, secondary) = match filters.sort.as_deref().unwrap_or("plays") {
        "plays" => ("plays", "listened_ms"),
        "time" => ("listened_ms", "plays"),
        _ => return Err(AppError::BadRequest("Unknown ranking order.".into())),
    };
    let direction = order_direction(filters)?;
    let mut query = consultation::selection_at(conn, filters, false, now).await?;
    query.push(include_str!("ranking-aggregates.sql"));
    // Rank over the entire selection before applying the page boundary.
    query.push(format!(", ranked AS (SELECT *, RANK() OVER(ORDER BY {primary} DESC) AS position FROM {table}) SELECT json_object('total',(SELECT COUNT(*) FROM ranked),'items',(SELECT json_group_array(json_object('id',id,'name',name,'subtitle',subtitle,'album_id',album_id,'cover_url',cover_url,'plays',plays,'listened_ms',listened_ms,'position',position,'actual_ms',actual_ms,'estimated_ms',estimated_ms,'unknown_durations',unknown_durations)) FROM (SELECT * FROM ranked ORDER BY {primary} {direction},{secondary} {direction},name COLLATE NOCASE,id LIMIT "));
    query
        .push_bind(size)
        .push(" OFFSET ")
        .push_bind((page - 1) * size)
        .push(")))");
    let value: String = query.build_query_scalar().fetch_one(conn).await?;
    let value: serde_json::Value = serde_json::from_str(&value).map_err(|_| AppError::Internal)?;
    Ok(RankingPage {
        items: serde_json::from_value(value["items"].clone()).map_err(|_| AppError::Internal)?,
        total: value["total"].as_i64().ok_or(AppError::Internal)?,
        page,
        page_size: size,
    })
}
fn is_clock_independent(filters: &Filters) -> bool {
    matches!(filters.period.as_deref().unwrap_or("all"), "all" | "custom")
        || filters.from.as_deref().is_some_and(|s| !s.is_empty())
        || filters.to.as_deref().is_some_and(|s| !s.is_empty())
}

fn cache_time_bucket(filters: &Filters, now: i64) -> Option<i64> {
    (!is_clock_independent(filters)).then_some(now / 60_000)
}

pub async fn music(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((kind, id)): Path<(String, String)>,
    Query(filters): Query<Filters>,
) -> Result<Json<MusicPage>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    let preferences = crate::preferences::read(&mut view.transaction).await?;
    let now = auth::now_ms();
    let key = AppState::consultation_cache_key(
        "music",
        &view.identity,
        &preferences,
        &(&kind, &id, &filters),
        cache_time_bucket(&filters, now),
    );
    if let Some(ref k) = key
        && let Some(cached) = state.cached_consultation_get::<MusicPage>(k).await
    {
        return Ok(Json(cached));
    }
    let result = music_in(&mut view.transaction, &kind, &id, filters).await?;
    if let Some(k) = key {
        state.cached_consultation_put(k, &result).await;
    }
    Ok(Json(result))
}

pub(crate) async fn music_in(
    conn: &mut SqliteConnection,
    kind: &str,
    id: &str,
    mut filters: Filters,
) -> Result<MusicPage> {
    let kind = kind.to_owned();
    let id = crate::name_groups::canonical(conn, &kind, id).await?;
    let sql = match kind.as_str() {
        "artists" => {
            filters.artist = Some(id.clone());
            "SELECT id,name,'/api/v1/artwork/artists/'||id AS cover_url,NULL AS album_id,NULL AS album FROM artists WHERE id=?"
        }
        "albums" => {
            filters.album = Some(id.clone());
            "SELECT id,name,cover_url,NULL AS album_id,NULL AS album FROM albums WHERE id=?"
        }
        "tracks" => {
            filters.track = Some(id.clone());
            "SELECT t.id,t.title AS name,a.cover_url,t.album_id,a.name AS album FROM tracks t LEFT JOIN albums a ON a.id=t.album_id WHERE t.id=?"
        }
        _ => {
            return Err(AppError::BadRequest(
                "Choose artists, albums or tracks.".into(),
            ));
        }
    };
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "{}{sql}",
        crate::library::METADATA
    )))
    .bind(&id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(AppError::NotFound)?;
    let artists = if kind == "tracks" {
        sqlx::query(sqlx::AssertSqlSafe(format!("{}SELECT a.id,a.name FROM track_artists ta JOIN artists a ON a.id=ta.artist_id WHERE ta.track_id=? ORDER BY ta.ordinal",crate::library::METADATA))).bind(&id).fetch_all(&mut *conn).await?.into_iter().map(|r|crate::db::Artist{id:r.get("id"),name:r.get("name")}).collect()
    } else if kind == "albums" {
        crate::library::album_artists(&mut *conn, &id).await?
    } else {
        Vec::new()
    };
    let totals: Totals = if filters.include_totals == Some(false) {
        Totals {
            records: 0,
            listens: 0,
            tracks: 0,
            actual_ms: 0,
            estimated_ms: 0,
            unknown_durations: 0,
        }
    } else {
        let mut query = consultation::selection_at(conn, &filters, false, auth::now_ms()).await?;
        query.push("SELECT json_object('records',COUNT(*),'listens',COALESCE(SUM(counted),0),'tracks',COUNT(DISTINCT CASE WHEN counted=1 THEN track_id END),'actual_ms',COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='actual' THEN listened_ms END),0),'estimated_ms',COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='estimated' THEN listened_ms END),0),'unknown_durations',COALESCE(SUM(counted=1 AND duration_kind='unknown'),0)) FROM selected");
        let totals: String = query.build_query_scalar().fetch_one(&mut *conn).await?;
        serde_json::from_str(&totals).map_err(|_| AppError::Internal)?
    };
    // The badge mirrors the matching ranking page: same period, ordered by
    // plays, with shared positions for equal play counts. It is part of the
    // page header, so it does not depend on the totals widget being shown.
    // RANK() over plays equals one plus the number of entities with strictly
    // greater play counts, so counting avoids sorting the whole ranking table.
    let entity_plays = entity_plays_sql(&kind)?;
    let mut ranking = filters.clone();
    ranking.artist = None;
    ranking.album = None;
    ranking.track = None;
    ranking.q = None;
    let mut query = consultation::selection_at(conn, &ranking, false, auth::now_ms()).await?;
    query.push(", by_track AS MATERIALIZED (SELECT track_id, SUM(counted) AS plays FROM selected GROUP BY track_id)");
    query.push(format!(", entity_ranks AS MATERIALIZED ({entity_plays})"));
    query.push("SELECT 1 + (SELECT COUNT(*) FROM entity_ranks o WHERE o.plays > t.plays) FROM entity_ranks t WHERE t.id=");
    query.push_bind(id.as_str());
    let rank: Option<i64> = query
        .build_query_scalar::<Option<i64>>()
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
    Ok(MusicPage {
        id,
        name: row.get("name"),
        kind,
        cover_url: row.get("cover_url"),
        album_id: row.get("album_id"),
        album: row.get("album"),
        artists,
        totals,
        rank,
    })
}

fn date(s: &str) -> Result<NaiveDate> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d")
        .map_err(|_| AppError::BadRequest("Use dates in YYYY-MM-DD format.".into()))
}
fn calendar_day(calendar: &Calendar, time: i64) -> Result<NaiveDate> {
    date(&calendar.dates(time)?.0)
}
#[derive(FromRow)]
struct Daily {
    calendar_id: String,
    local_date: String,
    week_date: String,
    listens: i64,
    actual_ms: i64,
    estimated_ms: i64,
    unknown_durations: i64,
}
pub async fn activity(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(filters): Query<Filters>,
) -> Result<Json<ActivityChart>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    let preferences = crate::preferences::read(&mut view.transaction).await?;
    let now = auth::now_ms();
    let key = AppState::consultation_cache_key(
        "activity",
        &view.identity,
        &preferences,
        &filters,
        cache_time_bucket(&filters, now),
    );
    if let Some(ref k) = key
        && let Some(cached) = state.cached_consultation_get::<ActivityChart>(k).await
    {
        return Ok(Json(cached));
    }
    let result = activity_chart(&mut view.transaction, &filters, now).await?;
    if let Some(k) = key {
        state.cached_consultation_put(k, &result).await;
    }
    Ok(Json(result))
}
pub async fn discovery_ratio(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(mut filters): Query<Filters>,
) -> Result<Json<DiscoveryRatio>> {
    auth::session(&state, &headers).await?;
    filters.normalize_scope()?;
    if filters.track.is_some() {
        return Err(AppError::BadRequest(
            "Discovery ratio is not supported for tracks.".into(),
        ));
    }
    let mut view = state.storage.read_view().await?;
    let preferences = crate::preferences::read(&mut view.transaction).await?;
    let now = auth::now_ms();
    let key = AppState::consultation_cache_key(
        "discovery_ratio",
        &view.identity,
        &preferences,
        &filters,
        cache_time_bucket(&filters, now),
    );
    if let Some(ref k) = key
        && let Some(cached) = state.cached_consultation_get::<DiscoveryRatio>(k).await
    {
        return Ok(Json(cached));
    }
    let result = discovery_ratio_calc(&mut view.transaction, &filters, now).await?;
    if let Some(k) = key {
        state.cached_consultation_put(k, &result).await;
    }
    Ok(Json(result))
}

pub async fn calendar(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(mut filters): Query<Filters>,
) -> Result<Json<ListeningCalendar>> {
    auth::session(&state, &headers).await?;
    filters.normalize_scope()?;
    let mut view = state.storage.read_view().await?;
    let preferences = crate::preferences::read(&mut view.transaction).await?;
    let now = auth::now_ms();
    let key = AppState::consultation_cache_key(
        "calendar",
        &view.identity,
        &preferences,
        &filters,
        cache_time_bucket(&filters, now),
    );
    if let Some(ref k) = key
        && let Some(cached) = state.cached_consultation_get::<ListeningCalendar>(k).await
    {
        return Ok(Json(cached));
    }
    let result = listening_calendar(&mut view.transaction, &filters, now).await?;
    if let Some(k) = key {
        state.cached_consultation_put(k, &result).await;
    }
    Ok(Json(result))
}

pub async fn milestones(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(mut filters): Query<Filters>,
) -> Result<Json<ListeningMilestones>> {
    auth::session(&state, &headers).await?;
    filters.normalize_scope()?;
    let mut view = state.storage.read_view().await?;
    let preferences = crate::preferences::read(&mut view.transaction).await?;
    let now = auth::now_ms();
    let normalized = all_time_filters(&filters);
    let key = AppState::consultation_cache_key(
        "milestones",
        &view.identity,
        &preferences,
        &normalized,
        None,
    );
    if let Some(ref k) = key
        && let Some(cached) = state
            .cached_consultation_get::<ListeningMilestones>(k)
            .await
    {
        return Ok(Json(cached));
    }
    let result = listening_milestones(&mut view.transaction, &normalized, now).await?;
    if let Some(k) = key {
        state.cached_consultation_put(k, &result).await;
    }
    Ok(Json(result))
}

fn all_time_filters(filters: &Filters) -> Filters {
    let mut f = filters.clone();
    f.period = Some("all".into());
    f.from = None;
    f.to = None;
    f.bucket = None;
    f.bucket_start = None;
    f.year = None;
    f.include_totals = None;
    f
}

pub async fn listening_calendar(
    conn: &mut SqliteConnection,
    filters: &Filters,
    now: i64,
) -> Result<ListeningCalendar> {
    let all_time_filters = all_time_filters(filters);
    // Year discovery jumps between the first and last active year, probing
    // each year with an EXISTS check instead of materializing DISTINCT years
    // over every listen.
    let mut bounds_query = consultation::selection_at(conn, &all_time_filters, false, now).await?;
    bounds_query.push(
        "SELECT MIN(CAST(substr(local_date, 1, 4) AS INTEGER)) AS min_y, MAX(CAST(substr(local_date, 1, 4) AS INTEGER)) AS max_y FROM selected WHERE counted = 1",
    );
    let bounds = bounds_query.build().fetch_one(&mut *conn).await?;
    let min_year: Option<i32> = bounds.try_get("min_y")?;
    let max_year: Option<i32> = bounds.try_get("max_y")?;
    let mut years: Vec<i32> = Vec::new();
    if let (Some(first), Some(last)) = (min_year, max_year) {
        let mut year = last;
        while year >= first {
            let mut probe = consultation::selection_at(conn, &all_time_filters, false, now).await?;
            probe.push("SELECT EXISTS(SELECT 1 FROM selected WHERE counted = 1 AND local_date>=");
            probe.push_bind(format!("{year:04}-01-01"));
            probe.push(" AND local_date<");
            probe.push_bind(format!("{:04}-01-01", year + 1));
            probe.push(") AS present");
            let present: i64 = probe
                .build_query_scalar::<i64>()
                .fetch_one(&mut *conn)
                .await?;
            if present == 1 {
                years.push(year);
            }
            year -= 1;
        }
    }

    let calendar = crate::calendar::current(conn).await?;
    let today = calendar_day(&calendar, now)?;
    let period = filters.period.as_deref().unwrap_or("all");
    let custom = period == "custom"
        || filters.from.as_deref().is_some_and(|s| !s.is_empty())
        || filters.to.as_deref().is_some_and(|s| !s.is_empty());

    let target_year = filters.year.or_else(|| {
        if period == "all" && !custom {
            years.first().copied()
        } else {
            None
        }
    });

    let mut effective_filters = filters.clone();
    if let Some(y) = target_year {
        effective_filters.year = Some(y);
    }

    let mut query = consultation::selection_at(conn, &effective_filters, false, now).await?;
    query.push(
        "SELECT local_date, COUNT(*) AS listens FROM selected WHERE counted = 1 GROUP BY local_date ORDER BY local_date ASC",
    );
    let rows = query.build().fetch_all(&mut *conn).await?;
    let mut counts = BTreeMap::new();
    let mut total_listens = 0i64;
    for r in rows {
        let d: String = r.try_get("local_date")?;
        let c: i64 = r.try_get("listens")?;
        total_listens += c;
        counts.insert(d, c);
    }

    let (from, through) = if let Some(y) = target_year {
        let year_start = NaiveDate::from_ymd_opt(y, 1, 1)
            .ok_or_else(|| AppError::BadRequest("Invalid year.".into()))?;
        let year_end = if y < today.year() {
            NaiveDate::from_ymd_opt(y, 12, 31)
                .ok_or_else(|| AppError::BadRequest("Invalid year.".into()))?
        } else {
            today
        };
        if !years.contains(&y) {
            years.push(y);
            years.sort_by(|a, b| b.cmp(a));
        }
        (Some(year_start), Some(year_end))
    } else if custom {
        let min_d = counts.keys().next().and_then(|s| date(s).ok());
        let max_d = counts.keys().next_back().and_then(|s| date(s).ok());
        (
            filters
                .from
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(date)
                .transpose()?
                .or(min_d),
            filters
                .to
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(date)
                .transpose()?
                .or(max_d),
        )
    } else {
        match period {
            "all" => {
                let min_d = counts.keys().next().and_then(|s| date(s).ok());
                let max_d = counts.keys().next_back().and_then(|s| date(s).ok());
                (min_d, max_d)
            }
            "today" => (Some(today), Some(today)),
            "yesterday" => {
                let day = today.pred_opt().ok_or_else(|| {
                    AppError::BadRequest("Activity date outside supported range.".into())
                })?;
                (Some(day), Some(day))
            }
            "week" => (
                Some(bucket_bounds(today, "week", calendar.week_start)?.0),
                Some(today),
            ),
            "month" => (
                Some(bucket_bounds(today, "month", calendar.week_start)?.0),
                Some(today),
            ),
            "year" => (
                Some(bucket_bounds(today, "year", calendar.week_start)?.0),
                Some(today),
            ),
            "7d" | "30d" | "90d" | "180d" | "365d" => {
                let days = period
                    .trim_end_matches('d')
                    .parse::<i64>()
                    .map_err(|_| AppError::Internal)?;
                (
                    Some(calendar_day(&calendar, now - days * 86_400_000)?),
                    Some(today),
                )
            }
            _ => return Err(AppError::BadRequest("Unknown period.".into())),
        }
    };

    let mut days = Vec::new();
    let min_date = from.map(|d| d.to_string());
    let max_date = through.map(|d| d.to_string());

    if let (Some(from_date), Some(through_date)) = (from, through) {
        if (through_date - from_date).num_days() > 4000 {
            return Err(AppError::BadRequest(
                "Calendar range exceeds 4,000 days. Please choose a shorter period or navigate by year."
                    .into(),
            ));
        }
        let mut curr = from_date;
        while curr <= through_date {
            let d_str = curr.to_string();
            let count = counts.get(&d_str).copied().unwrap_or(0);
            days.push(CalendarDay { date: d_str, count });
            curr += chrono::Duration::days(1);
        }
    }

    Ok(ListeningCalendar {
        days,
        min_date,
        max_date,
        total_listens,
        years,
    })
}

pub async fn listening_milestones(
    conn: &mut SqliteConnection,
    filters: &Filters,
    now: i64,
) -> Result<ListeningMilestones> {
    let all_time_filters = all_time_filters(filters);

    let mut total_query = consultation::selection_at(conn, &all_time_filters, false, now).await?;
    total_query.push("SELECT COUNT(*) FROM selected WHERE counted = 1");
    let total_listens: i64 = total_query
        .build_query_scalar()
        .fetch_one(&mut *conn)
        .await?;

    if total_listens == 0 {
        return Ok(ListeningMilestones {
            total_listens: 0,
            first_listen: None,
            last_listen: None,
            thresholds: Vec::new(),
            longest_streak: MilestoneStreak {
                days: 0,
                start_date: None,
                end_date: None,
            },
            current_streak: MilestoneStreak {
                days: 0,
                start_date: None,
                end_date: None,
            },
        });
    }

    let mut first_query = consultation::selection_at(conn, &all_time_filters, true, now).await?;
    first_query.push(
        "SELECT s.played_at_ms, s.title FROM selected s WHERE s.counted = 1 ORDER BY s.played_at_ms ASC, s.id ASC LIMIT 1",
    );
    let first_row = first_query.build().fetch_optional(&mut *conn).await?;
    let first_listen = first_row.map(|r| ListenMilestone {
        played_at_ms: r.get("played_at_ms"),
        track_title: r.get("title"),
    });

    let mut last_query = consultation::selection_at(conn, &all_time_filters, true, now).await?;
    last_query.push(
        "SELECT s.played_at_ms, s.title FROM selected s WHERE s.counted = 1 ORDER BY s.played_at_ms DESC, s.id DESC LIMIT 1",
    );
    let last_row = last_query.build().fetch_optional(&mut *conn).await?;
    let last_listen = last_row.map(|r| ListenMilestone {
        played_at_ms: r.get("played_at_ms"),
        track_title: r.get("title"),
    });

    let mut thresholds = Vec::new();
    // Each threshold is the Nth counted listen in the same played_at_ms, id
    // order the milestones list uses, fetched with a bounded OFFSET scan
    // instead of numbering every listen through a window function.
    const MILESTONE_COUNTS: [i64; 12] = [
        10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000,
    ];
    for count in MILESTONE_COUNTS {
        if count > total_listens {
            break;
        }
        let mut thresh_query =
            consultation::selection_at(conn, &all_time_filters, false, now).await?;
        thresh_query.push(
            "SELECT played_at_ms FROM selected WHERE counted = 1 ORDER BY played_at_ms ASC, id ASC LIMIT 1 OFFSET ",
        );
        thresh_query.push_bind(count - 1);
        let reached_at_ms: i64 = thresh_query
            .build_query_scalar::<i64>()
            .fetch_one(&mut *conn)
            .await?;
        thresholds.push(MilestoneThreshold {
            count,
            reached_at_ms,
        });
    }

    let mut dates_query = consultation::selection_at(conn, &all_time_filters, false, now).await?;
    dates_query
        .push("SELECT DISTINCT local_date FROM selected WHERE counted = 1 ORDER BY local_date ASC");
    let date_rows = dates_query.build().fetch_all(&mut *conn).await?;

    let dates: Vec<NaiveDate> = date_rows
        .iter()
        .filter_map(|r| {
            let s: String = r.get("local_date");
            date(&s).ok()
        })
        .collect();

    let mut longest_days = 0i64;
    let mut longest_start: Option<NaiveDate> = None;
    let mut longest_end: Option<NaiveDate> = None;

    let mut streak_days = 0i64;
    let mut streak_start: Option<NaiveDate> = None;
    let mut prev_date: Option<NaiveDate> = None;

    for &curr in &dates {
        match prev_date {
            None => {
                streak_days = 1;
                streak_start = Some(curr);
            }
            Some(prev) => {
                if curr == prev + chrono::Duration::days(1) {
                    streak_days += 1;
                } else {
                    if streak_days > longest_days {
                        longest_days = streak_days;
                        longest_start = streak_start;
                        longest_end = Some(prev);
                    }
                    streak_days = 1;
                    streak_start = Some(curr);
                }
            }
        }
        prev_date = Some(curr);
    }

    if streak_days > longest_days {
        longest_days = streak_days;
        longest_start = streak_start;
        longest_end = prev_date;
    }

    let calendar = crate::calendar::current(conn).await?;
    let today = calendar_day(&calendar, now)?;
    let yesterday = today - chrono::Duration::days(1);

    let (current_days, current_start, current_end) = if let Some(&last_date) = dates.last() {
        if last_date == today || last_date == yesterday {
            (streak_days, streak_start, Some(last_date))
        } else {
            (0, None, None)
        }
    } else {
        (0, None, None)
    };

    Ok(ListeningMilestones {
        total_listens,
        first_listen,
        last_listen,
        thresholds,
        longest_streak: MilestoneStreak {
            days: longest_days,
            start_date: longest_start.map(|d| d.to_string()),
            end_date: longest_end.map(|d| d.to_string()),
        },
        current_streak: MilestoneStreak {
            days: current_days,
            start_date: current_start.map(|d| d.to_string()),
            end_date: current_end.map(|d| d.to_string()),
        },
    })
}
pub async fn discovery_ratio_calc(
    conn: &mut SqliteConnection,
    filters: &Filters,
    now: i64,
) -> Result<DiscoveryRatio> {
    // Over all time nothing is excluded, so every counted track's first play is
    // inside the window and no track can count as a repeat. Narrowing filters
    // (status, month, weekday, bucket, source) can still hide earlier plays.
    let unscoped = filters.status.as_deref().is_none_or(|s| s == "all")
        && filters.month.is_none()
        && filters.weekday.is_none()
        && filters.bucket.is_none()
        && filters.source.is_none();
    if unscoped && matches!(consultation::parse_period(filters)?, Period::All) {
        let discoveries: i64 = sqlx::query_scalar(
            "SELECT COUNT(DISTINCT track_id) FROM listens WHERE trashed_at_ms IS NULL AND counted = 1",
        )
        .fetch_one(&mut *conn)
        .await?;
        return Ok(DiscoveryRatio {
            discoveries,
            repeats: 0,
            total: discoveries,
            discovery_percent: if discoveries > 0 { 100.0 } else { 0.0 },
        });
    }
    let mut query = consultation::selection_at(conn, filters, false, now).await?;
    query.push(
        "SELECT \
            COALESCE(SUM(CASE WHEN first_played_ms >= min_period_played_ms THEN 1 ELSE 0 END), 0) AS discoveries, \
            COALESCE(SUM(CASE WHEN first_played_ms < min_period_played_ms THEN 1 ELSE 0 END), 0) AS repeats \
        FROM ( \
            SELECT \
                s.track_id, \
                MIN(s.played_at_ms) AS min_period_played_ms, \
                ( \
                    SELECT MIN(l.played_at_ms) \
                    FROM listens l \
                    WHERE l.track_id = s.track_id \
                      AND l.counted = 1 \
                      AND l.trashed_at_ms IS NULL \
                ) AS first_played_ms \
            FROM selected s \
            WHERE s.counted = 1 \
            GROUP BY s.track_id \
        )",
    );
    let row = query.build().fetch_one(&mut *conn).await?;
    let discoveries: i64 = row.try_get("discoveries")?;
    let repeats: i64 = row.try_get("repeats")?;
    let total = discoveries + repeats;
    let discovery_percent = if total > 0 {
        (discoveries as f64 / total as f64) * 100.0
    } else {
        0.0
    };
    Ok(DiscoveryRatio {
        discoveries,
        repeats,
        total,
        discovery_percent,
    })
}
pub async fn activity_chart(
    conn: &mut SqliteConnection,
    filters: &Filters,
    now: i64,
) -> Result<ActivityChart> {
    let mut query = consultation::selection_at(conn, filters, false, now).await?;
    query.push(
        "SELECT calendar_id,local_date,week_date,COALESCE(SUM(counted=1),0) AS listens,COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='actual' THEN listened_ms END),0) AS actual_ms,COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='estimated' THEN listened_ms END),0) AS estimated_ms,COALESCE(SUM(counted=1 AND duration_kind='unknown'),0) AS unknown_durations FROM selected GROUP BY calendar_id,local_date,week_date ORDER BY local_date",
    );
    let rows: Vec<Daily> = query.build_query_as().fetch_all(&mut *conn).await?;
    // Used calendars, plus the effective calendar when there are no matching listens.
    let calendar_ids: BTreeSet<&str> = rows.iter().map(|r| r.calendar_id.as_str()).collect();
    let calendars: Vec<Calendar> = if calendar_ids.is_empty() {
        vec![crate::calendar::current(conn).await?]
    } else {
        let mut cal_query = sqlx::QueryBuilder::new("SELECT * FROM calendars WHERE id IN (");
        let mut separated = cal_query.separated(",");
        for id in calendar_ids {
            separated.push_bind(id);
        }
        separated.push_unseparated(")");
        cal_query.build_query_as().fetch_all(&mut *conn).await?
    };
    let period = filters.period.as_deref().unwrap_or("all");
    let custom = period == "custom"
        || filters.from.as_deref().is_some_and(|s| !s.is_empty())
        || filters.to.as_deref().is_some_and(|s| !s.is_empty());
    let min = rows
        .iter()
        .find(|r| r.listens > 0)
        .map(|r| date(&r.local_date))
        .transpose()?;
    let max = rows
        .iter()
        .rev()
        .find(|r| r.listens > 0)
        .map(|r| date(&r.local_date))
        .transpose()?;
    let mut ranges = Vec::new();
    for calendar in &calendars {
        let today = calendar_day(calendar, now)?;
        let (from, through) = if custom {
            (
                filters
                    .from
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .map(date)
                    .transpose()?
                    .or(min),
                filters
                    .to
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .map(date)
                    .transpose()?
                    .or(max),
            )
        } else {
            match period {
                "all" => (min, max),
                "today" => (Some(today), Some(today)),
                "yesterday" => {
                    let day = today.pred_opt().ok_or_else(|| {
                        AppError::BadRequest("Activity date outside supported range.".into())
                    })?;
                    (Some(day), Some(day))
                }
                "week" => (
                    Some(bucket_bounds(today, "week", calendar.week_start)?.0),
                    Some(today),
                ),
                "month" => (
                    Some(bucket_bounds(today, "month", calendar.week_start)?.0),
                    Some(today),
                ),
                "year" => (
                    Some(bucket_bounds(today, "year", calendar.week_start)?.0),
                    Some(today),
                ),
                "7d" | "30d" | "90d" | "180d" | "365d" => {
                    let days = period
                        .trim_end_matches('d')
                        .parse::<i64>()
                        .map_err(|_| AppError::Internal)?;
                    (
                        Some(calendar_day(calendar, now - days * 86_400_000)?),
                        Some(today),
                    )
                }
                _ => return Err(AppError::BadRequest("Unknown period.".into())),
            }
        };
        if let (Some(from), Some(through)) = (from, through) {
            ranges.push((from, through, calendar.week_start));
        }
    }
    let span = ranges
        .iter()
        .map(|(f, t, _)| (*t - *f).num_days())
        .max()
        .unwrap_or(0);
    let grain = filters.grain.as_deref().unwrap_or(if span <= 90 {
        "day"
    } else if span <= 9125 {
        "month"
    } else {
        "year"
    });
    // Validate even empty archives and avoid unbounded responses for extreme custom ranges.
    bucket_bounds(
        DateTime::<Utc>::from_timestamp_millis(now)
            .ok_or(AppError::Internal)?
            .date_naive(),
        grain,
        0,
    )?;
    let mut buckets = BTreeMap::<NaiveDate, ActivityBucket>::new();
    let partial = matches!(
        period,
        "today" | "week" | "month" | "year" | "7d" | "30d" | "90d" | "180d" | "365d"
    ) && !custom;
    for (from, through, week_start) in &ranges {
        let mut day = bucket_bounds(*from, grain, *week_start)?.0;
        while day <= *through {
            let (start, end) = bucket_bounds(day, grain, *week_start)?;
            let bucket = buckets.entry(start).or_insert_with(|| ActivityBucket {
                start: start.to_string(),
                through: end.to_string(),
                ..Default::default()
            });
            bucket.partial |= start < *from
                || end > *through
                || (partial && end >= *through)
                || (partial && period.ends_with('d') && start <= *from);
            if buckets.len() > 12000 {
                return Err(AppError::BadRequest("This chart exceeds 12,000 segments. Choose a coarser grouping or a shorter period.".into()));
            }
            day = end.succ_opt().ok_or_else(|| {
                AppError::BadRequest("Activity date outside supported range.".into())
            })?;
        }
    }
    for row in rows {
        if row.listens == 0 {
            continue;
        }
        let start = if grain == "week" {
            date(&row.week_date)?
        } else {
            bucket_bounds(date(&row.local_date)?, grain, 0)?.0
        };
        if let Some(bucket) = buckets.get_mut(&start) {
            bucket.listens += row.listens;
            bucket.actual_ms += row.actual_ms;
            bucket.estimated_ms += row.estimated_ms;
            bucket.unknown_durations += row.unknown_durations;
        }
    }
    Ok(ActivityChart {
        grain: grain.into(),
        buckets: buckets.into_values().collect(),
        mixed_week_starts: grain == "week"
            && calendars
                .iter()
                .map(|c| c.week_start)
                .collect::<BTreeSet<_>>()
                .len()
                > 1,
        partial,
    })
}

pub async fn on_this_day(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<OnThisDay>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    let preferences = crate::preferences::read(&mut view.transaction).await?;
    let now = auth::now_ms();
    let key = AppState::consultation_cache_key(
        "on_this_day",
        &view.identity,
        &preferences,
        &(),
        Some(now / 60_000),
    );
    if let Some(ref k) = key
        && let Some(cached) = state.cached_consultation_get::<OnThisDay>(k).await
    {
        return Ok(Json(cached));
    }
    let result = on_this_day_at(&mut view.transaction, now).await?;
    if let Some(k) = key {
        state.cached_consultation_put(k, &result).await;
    }
    Ok(Json(result))
}

/// Placeholders for a bound `IN` list, so generated date lists stay parameterised.
pub(crate) fn in_placeholders(len: usize) -> String {
    vec!["?"; len].join(", ")
}
/// Exact `local_date` values for a month/day, from the earliest listen through
/// `through_year`, skipping dates that cannot exist (February 29 in common years).
/// Listing the dates keeps the lookup inside `listens_calendar_date`, which
/// `substr(local_date, 6)` cannot use.
pub(crate) async fn on_this_day_dates(
    conn: &mut SqliteConnection,
    month: u32,
    day: u32,
    through_year: i32,
) -> Result<Vec<String>> {
    let earliest: Option<String> =
        sqlx::query_scalar("SELECT local_date FROM listens ORDER BY local_date ASC LIMIT 1")
            .fetch_optional(&mut *conn)
            .await?;
    let mut dates = Vec::new();
    let Some(first_year) = earliest
        .as_deref()
        .and_then(|date| date.get(..4))
        .and_then(|year| year.parse::<i32>().ok())
    else {
        return Ok(dates);
    };
    for year in first_year..=through_year {
        if let Some(date) = NaiveDate::from_ymd_opt(year, month, day) {
            dates.push(date.to_string());
        }
    }
    Ok(dates)
}
pub async fn on_this_day_at(conn: &mut SqliteConnection, now: i64) -> Result<OnThisDay> {
    let calendar = crate::calendar::current(conn).await?;
    let today = calendar_day(&calendar, now)?;
    let month_day = format!("{:02}-{:02}", today.month(), today.day());
    let dates = on_this_day_dates(conn, today.month(), today.day(), today.year() - 1).await?;
    if dates.is_empty() {
        return Ok(OnThisDay {
            month_day,
            today: today.to_string(),
            timezone: calendar.timezone,
            years: Vec::new(),
        });
    }
    let placeholders = in_placeholders(dates.len());

    let mut year_query = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT CAST(substr(local_date, 1, 4) AS INTEGER) AS year,
                local_date AS date,
                COUNT(*) AS listens,
                COALESCE(SUM(CASE WHEN duration_kind='actual' THEN listened_ms ELSE 0 END), 0) AS actual_ms,
                COALESCE(SUM(CASE WHEN duration_kind='estimated' THEN listened_ms ELSE 0 END), 0) AS estimated_ms,
                SUM(CASE WHEN duration_kind='unknown' THEN 1 ELSE 0 END) AS unknown_durations
         FROM listens
         WHERE trashed_at_ms IS NULL
           AND counted = 1
           AND local_date IN ({placeholders})
         GROUP BY year, local_date
         ORDER BY year DESC"
    )));
    for date in &dates {
        year_query = year_query.bind(date);
    }
    let year_rows = year_query.fetch_all(&mut *conn).await?;

    let mut years = Vec::with_capacity(year_rows.len());
    let mut index_by_year = BTreeMap::<i32, usize>::new();
    for r in year_rows {
        let year: i32 = r.try_get("year")?;
        index_by_year.insert(year, years.len());
        years.push(OnThisDayYear {
            year,
            date: r.try_get("date")?,
            listens: r.try_get("listens")?,
            actual_ms: r.try_get("actual_ms")?,
            estimated_ms: r.try_get("estimated_ms")?,
            unknown_durations: r.try_get("unknown_durations")?,
            top_tracks: Vec::new(),
            top_artists: Vec::new(),
        });
    }

    if !years.is_empty() {
        let tracks_sql = format!(
            "{}, day_listens AS (
                SELECT CAST(substr(l.local_date, 1, 4) AS INTEGER) AS year,
                       l.track_id,
                       COUNT(*) AS plays,
                       COALESCE(SUM(l.listened_ms), 0) AS listened_ms
                FROM listens l
                WHERE l.trashed_at_ms IS NULL
                  AND l.counted = 1
                  AND l.local_date IN ({placeholders})
                GROUP BY year, l.track_id
            ), ranked AS (
                SELECT dl.year,
                       t.id,
                       t.title,
                       t.album_id,
                       a.cover_url,
                       dl.plays,
                       ROW_NUMBER() OVER (
                           PARTITION BY dl.year
                           ORDER BY dl.plays DESC, dl.listened_ms DESC, t.title COLLATE NOCASE ASC, t.id ASC
                       ) AS rn
                FROM day_listens dl
                JOIN tracks t ON t.id = dl.track_id
                LEFT JOIN albums a ON a.id = t.album_id
            )
            SELECT year, id, title, album_id, cover_url, plays
            FROM ranked
            WHERE rn <= 3
            ORDER BY year DESC, rn ASC",
            crate::library::METADATA
        );
        let mut track_query = sqlx::query(sqlx::AssertSqlSafe(tracks_sql));
        for date in &dates {
            track_query = track_query.bind(date);
        }
        let track_rows = track_query.fetch_all(&mut *conn).await?;
        for r in track_rows {
            let year: i32 = r.try_get("year")?;
            if let Some(&idx) = index_by_year.get(&year) {
                years[idx].top_tracks.push(OnThisDayTrack {
                    id: r.try_get("id")?,
                    title: r.try_get("title")?,
                    album_id: r.try_get("album_id")?,
                    cover_url: r.try_get("cover_url")?,
                    plays: r.try_get("plays")?,
                });
            }
        }

        let artists_sql = format!(
            "{}, day_artist_listens AS (
                SELECT CAST(substr(l.local_date, 1, 4) AS INTEGER) AS year,
                       ta.artist_id,
                       COUNT(*) AS plays,
                       COALESCE(SUM(l.listened_ms), 0) AS listened_ms
                FROM listens l
                JOIN track_artists ta ON ta.track_id = l.track_id
                WHERE l.trashed_at_ms IS NULL
                  AND l.counted = 1
                  AND l.local_date IN ({placeholders})
                GROUP BY year, ta.artist_id
            ), ranked AS (
                SELECT dal.year,
                       ar.id,
                       ar.name,
                       '/api/v1/artwork/artists/' || ar.id AS cover_url,
                       dal.plays,
                       ROW_NUMBER() OVER (
                           PARTITION BY dal.year
                           ORDER BY dal.plays DESC, dal.listened_ms DESC, ar.name COLLATE NOCASE ASC, ar.id ASC
                       ) AS rn
                FROM day_artist_listens dal
                JOIN artists ar ON ar.id = dal.artist_id
            )
            SELECT year, id, name, cover_url, plays
            FROM ranked
            WHERE rn <= 3
            ORDER BY year DESC, rn ASC",
            crate::library::METADATA
        );
        let mut artist_query = sqlx::query(sqlx::AssertSqlSafe(artists_sql));
        for date in &dates {
            artist_query = artist_query.bind(date);
        }
        let artist_rows = artist_query.fetch_all(&mut *conn).await?;
        for r in artist_rows {
            let year: i32 = r.try_get("year")?;
            if let Some(&idx) = index_by_year.get(&year) {
                years[idx].top_artists.push(OnThisDayArtist {
                    id: r.try_get("id")?,
                    name: r.try_get("name")?,
                    cover_url: r.try_get("cover_url")?,
                    plays: r.try_get("plays")?,
                });
            }
        }
    }

    Ok(OnThisDay {
        month_day,
        today: today.to_string(),
        timezone: calendar.timezone,
        years,
    })
}

pub async fn top_rated(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<TopRated>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    let preferences = crate::preferences::read(&mut view.transaction).await?;
    let key =
        AppState::consultation_cache_key("top_rated", &view.identity, &preferences, &(), None);
    if let Some(ref k) = key
        && let Some(cached) = state.cached_consultation_get::<TopRated>(k).await
    {
        return Ok(Json(cached));
    }
    let result = top_rated_in(&mut view.transaction).await?;
    if let Some(k) = key {
        state.cached_consultation_put(k, &result).await;
    }
    Ok(Json(result))
}

pub async fn top_rated_in(conn: &mut SqliteConnection) -> Result<TopRated> {
    let rated: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM local_corrections WHERE field = 'rating' AND json_extract(value_json, '$') IS NOT NULL",
    )
    .fetch_one(&mut *conn)
    .await?;
    if rated == 0 {
        return Ok(TopRated {
            artists: Vec::new(),
            albums: Vec::new(),
            tracks: Vec::new(),
        });
    }

    // Each query starts from the rated corrections and resolves catalog metadata
    // only for those entity IDs, instead of materialising the full archive CTEs.
    let artists_sql = "
        WITH rated AS (
            SELECT entity_id AS id, CAST(json_extract(value_json, '$') AS REAL) AS rating
            FROM local_corrections
            WHERE entity_kind = 'artist'
              AND field = 'rating'
              AND json_extract(value_json, '$') IS NOT NULL
        ), artists AS (
            SELECT r.id, r.rating,
                   COALESCE((SELECT json_extract(value_json, '$') FROM local_corrections WHERE entity_kind = 'artist' AND entity_id = r.id AND field = 'name'), a.name) AS name
            FROM rated r
            JOIN name_groups g ON g.id = r.id AND g.kind = 'artists'
            JOIN main.artists a ON a.id = g.representative_id
            WHERE EXISTS(SELECT 1 FROM name_group_members m WHERE m.group_id = g.id)
        ), track_artists AS (
            SELECT m.group_id AS artist_id, ta.track_id
            FROM main.track_artists ta
            JOIN name_group_members m ON m.kind = 'artists' AND m.entity_id = ta.artist_id
            WHERE m.group_id IN (SELECT id FROM rated)
        ), tracks AS (
            SELECT t.id,
                   COALESCE((SELECT json_extract(value_json, '$') FROM local_corrections WHERE entity_kind = 'track' AND entity_id = t.id AND field = 'name'), t.title) AS title
            FROM main.tracks t
            WHERE t.id IN (SELECT track_id FROM track_artists)
        )
        SELECT ar.id,
               ar.name,
               CASE
                   WHEN COUNT(DISTINCT t.id) = 0 THEN NULL
                   WHEN COUNT(DISTINCT t.id) = 1 THEN MIN(t.title)
                   ELSE CAST(COUNT(DISTINCT t.id) AS TEXT) || ' tracks'
               END AS subtitle,
               '/api/v1/artwork/artists/' || ar.id AS cover_url,
               ar.rating AS rating,
               COALESCE((
                   SELECT COUNT(*)
                   FROM listens l
                   JOIN track_artists ta2 ON ta2.track_id = l.track_id
                   WHERE ta2.artist_id = ar.id
                     AND l.trashed_at_ms IS NULL
                     AND l.counted = 1
               ), 0) AS plays
        FROM artists ar
        LEFT JOIN track_artists ta ON ta.artist_id = ar.id
        LEFT JOIN tracks t ON t.id = ta.track_id
        GROUP BY ar.id, ar.name, ar.rating
        ORDER BY rating DESC, plays DESC, ar.name COLLATE NOCASE ASC, ar.id ASC
        LIMIT 25";
    let artists: Vec<TopRatedItem> = sqlx::query_as(artists_sql).fetch_all(&mut *conn).await?;

    let albums_sql = "
        WITH rated AS (
            SELECT entity_id AS id, CAST(json_extract(value_json, '$') AS REAL) AS rating
            FROM local_corrections
            WHERE entity_kind = 'album'
              AND field = 'rating'
              AND json_extract(value_json, '$') IS NOT NULL
        ), albums AS (
            SELECT r.id, r.rating,
                   COALESCE((SELECT json_extract(value_json, '$') FROM local_corrections WHERE entity_kind = 'album' AND entity_id = r.id AND field = 'name'), a.name) AS name,
                   '/api/v1/artwork/albums/' || r.id AS cover_url
            FROM rated r
            JOIN name_groups g ON g.id = r.id AND g.kind = 'albums'
            JOIN main.albums a ON a.id = g.representative_id
            WHERE EXISTS(SELECT 1 FROM name_group_members m WHERE m.group_id = g.id)
        ), tracks AS (
            SELECT t.id, COALESCE(m.group_id, t.album_id) AS album_id
            FROM main.tracks t
            LEFT JOIN name_group_members m ON m.kind = 'albums' AND m.entity_id = t.album_id
            WHERE COALESCE(m.group_id, t.album_id) IN (SELECT id FROM rated)
        ), track_artists AS (
            SELECT ta.track_id, m.group_id AS artist_id, MIN(ta.ordinal) AS ordinal
            FROM main.track_artists ta
            JOIN name_group_members m ON m.kind = 'artists' AND m.entity_id = ta.artist_id
            WHERE ta.track_id IN (SELECT id FROM tracks)
            GROUP BY ta.track_id, m.group_id
        ), artists AS (
            SELECT g.id,
                   COALESCE((SELECT json_extract(value_json, '$') FROM local_corrections WHERE entity_kind = 'artist' AND entity_id = g.id AND field = 'name'), a.name) AS name
            FROM name_groups g
            JOIN main.artists a ON a.id = g.representative_id
            WHERE g.kind = 'artists'
              AND EXISTS(SELECT 1 FROM name_group_members m WHERE m.group_id = g.id)
              AND g.id IN (SELECT artist_id FROM track_artists)
        )
        SELECT al.id,
               al.name,
               (
                   SELECT group_concat(name, ', ')
                   FROM (
                       SELECT a.name
                       FROM artists a
                       JOIN track_artists ta ON ta.artist_id = a.id
                       JOIN tracks at ON at.id = ta.track_id
                       WHERE at.album_id = al.id
                       GROUP BY a.id
                       HAVING MIN(ta.ordinal) = 0
                       ORDER BY COUNT(*) DESC, a.name COLLATE NOCASE
                   )
               ) AS subtitle,
               al.cover_url,
               al.rating AS rating,
               COALESCE((
                   SELECT COUNT(*)
                   FROM listens l
                   JOIN tracks t ON t.id = l.track_id
                   WHERE t.album_id = al.id
                     AND l.trashed_at_ms IS NULL
                     AND l.counted = 1
               ), 0) AS plays
        FROM albums al
        ORDER BY rating DESC, plays DESC, al.name COLLATE NOCASE ASC, al.id ASC
        LIMIT 25";
    let albums: Vec<TopRatedItem> = sqlx::query_as(albums_sql).fetch_all(&mut *conn).await?;

    let tracks_sql = "
        WITH rated AS (
            SELECT entity_id AS id, CAST(json_extract(value_json, '$') AS REAL) AS rating
            FROM local_corrections
            WHERE entity_kind = 'track'
              AND field = 'rating'
              AND json_extract(value_json, '$') IS NOT NULL
        ), tracks AS (
            SELECT r.id, r.rating,
                   COALESCE((SELECT json_extract(value_json, '$') FROM local_corrections WHERE entity_kind = 'track' AND entity_id = r.id AND field = 'name'), t.title) AS title,
                   COALESCE(m.group_id, t.album_id) AS album_id
            FROM rated r
            JOIN main.tracks t ON t.id = r.id
            LEFT JOIN name_group_members m ON m.kind = 'albums' AND m.entity_id = t.album_id
        ), track_artists AS (
            SELECT ta.track_id, m.group_id AS artist_id, MIN(ta.ordinal) AS ordinal
            FROM main.track_artists ta
            JOIN name_group_members m ON m.kind = 'artists' AND m.entity_id = ta.artist_id
            WHERE ta.track_id IN (SELECT id FROM rated)
            GROUP BY ta.track_id, m.group_id
        ), artists AS (
            SELECT g.id,
                   COALESCE((SELECT json_extract(value_json, '$') FROM local_corrections WHERE entity_kind = 'artist' AND entity_id = g.id AND field = 'name'), a.name) AS name
            FROM name_groups g
            JOIN main.artists a ON a.id = g.representative_id
            WHERE g.kind = 'artists'
              AND EXISTS(SELECT 1 FROM name_group_members m WHERE m.group_id = g.id)
              AND g.id IN (SELECT artist_id FROM track_artists)
        ), albums AS (
            SELECT g.id,
                   COALESCE((SELECT json_extract(value_json, '$') FROM local_corrections WHERE entity_kind = 'album' AND entity_id = g.id AND field = 'name'), a.name) AS name,
                   '/api/v1/artwork/albums/' || g.id AS cover_url
            FROM name_groups g
            JOIN main.albums a ON a.id = g.representative_id
            WHERE g.kind = 'albums'
              AND EXISTS(SELECT 1 FROM name_group_members m WHERE m.group_id = g.id)
              AND g.id IN (SELECT album_id FROM tracks)
        )
        SELECT t.id,
               t.title AS name,
               NULLIF(
                   COALESCE((
                       SELECT group_concat(name, ', ')
                       FROM (
                           SELECT a.name
                           FROM artists a
                           JOIN track_artists ta ON ta.artist_id = a.id
                           WHERE ta.track_id = t.id
                           ORDER BY ta.ordinal
                       )
                   ), '') || CASE WHEN al.name IS NULL THEN '' ELSE ' · ' || al.name END,
                   ''
               ) AS subtitle,
               al.cover_url,
               t.rating AS rating,
               COALESCE((
                   SELECT COUNT(*)
                   FROM listens l
                   WHERE l.track_id = t.id
                     AND l.trashed_at_ms IS NULL
                     AND l.counted = 1
               ), 0) AS plays
        FROM tracks t
        LEFT JOIN albums al ON al.id = t.album_id
        ORDER BY rating DESC, plays DESC, t.title COLLATE NOCASE ASC, t.id ASC
        LIMIT 25";
    let tracks: Vec<TopRatedItem> = sqlx::query_as(tracks_sql).fetch_all(&mut *conn).await?;

    Ok(TopRated {
        artists,
        albums,
        tracks,
    })
}

pub async fn period_comparison(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(mut filters): Query<Filters>,
) -> Result<Json<PeriodComparison>> {
    auth::session(&state, &headers).await?;
    filters.normalize_scope()?;
    let mut view = state.storage.read_view().await?;
    let preferences = crate::preferences::read(&mut view.transaction).await?;
    let now = auth::now_ms();
    let key = AppState::consultation_cache_key(
        "period_comparison",
        &view.identity,
        &preferences,
        &filters,
        cache_time_bucket(&filters, now),
    );
    if let Some(ref k) = key
        && let Some(cached) = state.cached_consultation_get::<PeriodComparison>(k).await
    {
        return Ok(Json(cached));
    }
    let result = period_comparison_calc(&mut view.transaction, &filters, now).await?;
    if let Some(k) = key {
        state.cached_consultation_put(k, &result).await;
    }
    Ok(Json(result))
}

fn comparison_delta(current: i64, previous: i64) -> PeriodComparisonDelta {
    let delta = current - previous;
    let percent = if previous <= 0 {
        None
    } else {
        Some(((delta as f64 / previous as f64) * 1000.0).round() / 10.0)
    };
    PeriodComparisonDelta { delta, percent }
}

async fn period_snapshot(
    conn: &mut SqliteConnection,
    filters: &Filters,
    period: &crate::calendar::Period,
    now: i64,
) -> Result<PeriodComparisonSnapshot> {
    let mut query =
        consultation::selection_with_period_at(conn, filters, false, period, now).await?;
    query.push(
        r#", counted_listens AS MATERIALIZED (
            SELECT track_id, listened_ms, duration_kind
            FROM selected
            WHERE counted = 1
        )
        SELECT
            (SELECT COUNT(*) FROM counted_listens) AS listens,
            COALESCE((SELECT SUM(CASE WHEN duration_kind = 'actual' THEN listened_ms ELSE 0 END) FROM counted_listens), 0) AS actual_ms,
            COALESCE((SELECT SUM(CASE WHEN duration_kind = 'estimated' THEN listened_ms ELSE 0 END) FROM counted_listens), 0) AS estimated_ms,
            (SELECT COUNT(*) FROM counted_listens WHERE duration_kind = 'unknown') AS unknown_durations,
            (SELECT COUNT(DISTINCT ta.artist_id) FROM counted_listens cl JOIN track_artists ta ON ta.track_id = cl.track_id) AS artists,
            (SELECT COUNT(DISTINCT track_id) FROM counted_listens) AS tracks"#,
    );
    let row = query.build().fetch_one(&mut *conn).await?;
    let actual_ms: i64 = row.get("actual_ms");
    let estimated_ms: i64 = row.get("estimated_ms");
    Ok(PeriodComparisonSnapshot {
        listens: row.get("listens"),
        listened_ms: actual_ms + estimated_ms,
        actual_ms,
        estimated_ms,
        unknown_durations: row.get("unknown_durations"),
        artists: row.get("artists"),
        tracks: row.get("tracks"),
    })
}

pub async fn period_comparison_calc(
    conn: &mut SqliteConnection,
    filters: &Filters,
    now: i64,
) -> Result<PeriodComparison> {
    let period = consultation::parse_period(filters)?;
    let Some((current_from, current_to, previous_from, previous_to)) =
        crate::calendar::comparison_bounds(conn, &period, now).await?
    else {
        let reason = if matches!(period, crate::calendar::Period::All) {
            "Period comparison is available for bounded periods and custom date ranges."
        } else {
            "Select both start and end dates to compare against the previous period."
        };
        return Ok(PeriodComparison {
            comparable: false,
            reason: Some(reason.into()),
            current_from: None,
            current_to: None,
            previous_from: None,
            previous_to: None,
            current: None,
            previous: None,
            deltas: None,
        });
    };
    let current = period_snapshot(conn, filters, &period, now).await?;
    let prev_period = crate::calendar::Period::Preceding(Box::new(period));
    let previous = period_snapshot(conn, filters, &prev_period, now).await?;
    let deltas = PeriodComparisonDeltas {
        listens: comparison_delta(current.listens, previous.listens),
        listened_ms: comparison_delta(current.listened_ms, previous.listened_ms),
        artists: comparison_delta(current.artists, previous.artists),
        tracks: comparison_delta(current.tracks, previous.tracks),
    };
    Ok(PeriodComparison {
        comparable: true,
        reason: None,
        current_from: Some(current_from),
        current_to: Some(current_to),
        previous_from: Some(previous_from),
        previous_to: Some(previous_to),
        current: Some(current),
        previous: Some(previous),
        deltas: Some(deltas),
    })
}
