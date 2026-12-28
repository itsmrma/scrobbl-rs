//! Canonical domain query helpers backing MCP tools and resources.

use crate::{
    AppState, auth, browse,
    consultation::{Filters, selection_at},
    error::{AppError, Result},
    library, listening_patterns, name_groups, preferences, review, spotify,
};
use chrono::{DateTime, NaiveDate, Timelike, Utc};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sqlx::{Row, SqliteConnection};
use std::collections::{BTreeMap, BTreeSet};

/// Classifies a raw Spotify `platform` string into `(platform_family, device_type)`.
pub fn classify_platform(raw: &str) -> (&'static str, &'static str) {
    let p = raw.trim().to_lowercase();
    if p.is_empty() || p == "not_applicable" || p == "unknown" {
        return ("unknown", "unknown");
    }
    let has = |needle: &str| p.contains(needle);
    if has("xbox") {
        ("xbox", "console")
    } else if has("playstation") || has("ps4") || has("ps5") {
        ("playstation", "console")
    } else if has("android_auto") || has("carplay") || has("car_thing") || has(";car") {
        ("car", "car")
    } else if has("echo") || has("alexa") || has("amazon_salmon") {
        ("alexa", "speaker")
    } else if has("sonos") {
        ("sonos", "speaker")
    } else if has("google_cast") || has("chromecast") || has("google_home") || has("nest") {
        ("google_cast", "speaker")
    } else if has("tizen")
        || has("webos")
        || has("_tv")
        || has("android_tv")
        || has("fire_tv")
        || has("roku")
        || has("smart_tv")
    {
        ("tv", "tv")
    } else if has("web_player") || p == "web" || p.starts_with("web ") {
        ("web", "web")
    } else if has("android") {
        ("android", if has("tablet") { "tablet" } else { "phone" })
    } else if p == "ios" || p.starts_with("ios ") || has("iphone") || has("ipad") {
        ("ios", if has("ipad") { "tablet" } else { "phone" })
    } else if has("windows") {
        ("windows", "computer")
    } else if p == "osx" || has("os x") || has("macos") || has("mac os") {
        ("macos", "computer")
    } else if has("linux") {
        ("linux", "computer")
    } else if has("partner") || has("speaker") {
        ("other", "speaker")
    } else {
        ("other", "other")
    }
}

#[derive(Clone, Debug, Default)]
pub struct ContextFilter {
    pub platform: Option<String>,
    pub country: Option<String>,
    pub skipped: Option<bool>,
    pub shuffle: Option<bool>,
    pub offline: Option<bool>,
    pub reason_start: Option<String>,
    pub reason_end: Option<String>,
}

impl ContextFilter {
    pub fn is_empty(&self) -> bool {
        self.platform.is_none()
            && self.country.is_none()
            && self.skipped.is_none()
            && self.shuffle.is_none()
            && self.offline.is_none()
            && self.reason_start.is_none()
            && self.reason_end.is_none()
    }
}

#[derive(Clone, Debug, Default)]
struct AgreedContext {
    device: Option<String>,
    platform_family: Option<&'static str>,
    device_type: Option<&'static str>,
    country: Option<String>,
    shuffle: Option<bool>,
    skipped: Option<bool>,
    offline: Option<bool>,
    reason_start: Option<String>,
    reason_end: Option<String>,
}

impl AgreedContext {
    fn from_contexts(contexts: &[Value]) -> Self {
        let device = agreed_text(contexts, "platform");
        let (platform_family, device_type) = match device.as_deref() {
            Some(raw) => {
                let (p, d) = classify_platform(raw);
                (Some(p), Some(d))
            }
            None => (None, None),
        };
        Self {
            device,
            platform_family,
            device_type,
            country: agreed_text(contexts, "conn_country"),
            shuffle: agreed_bool(contexts, "shuffle"),
            skipped: agreed_bool(contexts, "skipped"),
            offline: agreed_bool(contexts, "offline"),
            reason_start: agreed_text(contexts, "reason_start"),
            reason_end: agreed_text(contexts, "reason_end"),
        }
    }

    fn matches(&self, filter: &ContextFilter) -> bool {
        if let Some(ref want) = filter.platform {
            let want_l = want.trim().to_lowercase();
            let raw_ok = self
                .device
                .as_deref()
                .is_some_and(|d| d.to_lowercase().contains(&want_l));
            let fam_ok = self.platform_family.is_some_and(|f| f == want_l);
            let dev_ok = self.device_type.is_some_and(|d| d == want_l);
            if !raw_ok && !fam_ok && !dev_ok {
                return false;
            }
        }
        if let Some(ref want) = filter.country
            && !self
                .country
                .as_deref()
                .is_some_and(|c| c.eq_ignore_ascii_case(want.trim()))
        {
            return false;
        }
        if let Some(want) = filter.skipped
            && self.skipped != Some(want)
        {
            return false;
        }
        if let Some(want) = filter.shuffle
            && self.shuffle != Some(want)
        {
            return false;
        }
        if let Some(want) = filter.offline
            && self.offline != Some(want)
        {
            return false;
        }
        if let Some(ref want) = filter.reason_start
            && !self
                .reason_start
                .as_deref()
                .is_some_and(|r| r.eq_ignore_ascii_case(want.trim()))
        {
            return false;
        }
        if let Some(ref want) = filter.reason_end
            && !self
                .reason_end
                .as_deref()
                .is_some_and(|r| r.eq_ignore_ascii_case(want.trim()))
        {
            return false;
        }
        true
    }

    fn to_json(&self) -> Value {
        json!({
            "device": self.device,
            "platform": self.platform_family,
            "device_type": self.device_type,
            "country": self.country,
            "shuffle": self.shuffle,
            "skipped": self.skipped,
            "offline": self.offline,
            "reason_start": self.reason_start,
            "reason_end": self.reason_end,
        })
    }
}

fn agreed_text(contexts: &[Value], key: &str) -> Option<String> {
    let mut values = BTreeSet::new();
    for ctx in contexts {
        if let Some(s) = ctx
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            values.insert(s.to_owned());
            if values.len() > 1 {
                return None;
            }
        }
    }
    values.into_iter().next()
}

fn agreed_bool(contexts: &[Value], key: &str) -> Option<bool> {
    let mut values = BTreeSet::new();
    for ctx in contexts {
        if let Some(b) = ctx.get(key).and_then(Value::as_bool) {
            values.insert(b);
            if values.len() > 1 {
                return None;
            }
        }
    }
    values.into_iter().next()
}

pub async fn archive_overview(state: &AppState, filters: Filters) -> Result<Value> {
    let mut view = state.storage.read_view().await?;
    let prefs = preferences::read(&mut view.transaction).await?;
    let now = auth::now_ms();

    let all_time_totals = totals_for(&mut view.transaction, &Filters::default(), now).await?;
    let period_totals = totals_for(&mut view.transaction, &filters, now).await?;

    let mut top_filter = filters.clone();
    top_filter.page = Some(1);
    top_filter.page_size = Some(10);
    top_filter.order = Some("desc".into());
    if top_filter.sort.is_none() {
        top_filter.sort = Some("plays".into());
    }
    let top_artists = browse::ranking_page(&mut view.transaction, "artists", &top_filter, now)
        .await?
        .items;
    let top_albums = browse::ranking_page(&mut view.transaction, "albums", &top_filter, now)
        .await?
        .items;
    let top_tracks = browse::ranking_page(&mut view.transaction, "tracks", &top_filter, now)
        .await?
        .items;

    let mut recent_filters = filters.clone();
    if recent_filters.status.is_none() {
        recent_filters.status = Some("counted".into());
    }
    let mut recent_q = selection_at(&mut view.transaction, &recent_filters, true, now).await?;
    recent_q
        .push(crate::web::LISTEN_COLUMNS)
        .push(" ORDER BY s.played_at_ms DESC, s.id DESC LIMIT 8");
    let recent: Vec<Value> = recent_q
        .build()
        .fetch_all(&mut *view.transaction)
        .await?
        .into_iter()
        .map(crate::web::listen_json)
        .collect();

    let (tracks_count, artists_count, albums_count, review_count, trashed_count): (
        i64,
        i64,
        i64,
        i64,
        i64,
    ) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM tracks),\
         (SELECT COUNT(*) FROM name_groups WHERE kind='artists'),\
         (SELECT COUNT(*) FROM name_groups WHERE kind='albums'),\
         (SELECT COUNT(*) FROM listens WHERE needs_review=1 AND trashed_at_ms IS NULL),\
         (SELECT COUNT(*) FROM listens WHERE trashed_at_ms IS NOT NULL)",
    )
    .fetch_one(&mut *view.transaction)
    .await?;

    let (first_listen_ms, last_listen_ms): (Option<i64>, Option<i64>) = sqlx::query_as(
        "SELECT MIN(played_at_ms), MAX(played_at_ms) FROM listens WHERE trashed_at_ms IS NULL",
    )
    .fetch_one(&mut *view.transaction)
    .await?;

    Ok(json!({
        "instance_name": prefs.name,
        "timezone": prefs.timezone,
        "week_start": prefs.week_start,
        "period": filters.period.as_deref().unwrap_or("all"),
        "archive_span": {
            "first_listen_ms": first_listen_ms,
            "last_listen_ms": last_listen_ms,
            "artists": artists_count,
            "albums": albums_count,
            "tracks": tracks_count,
            "pending_review": review_count,
            "trashed_listens": trashed_count,
        },
        "all_time_totals": all_time_totals,
        "period_totals": period_totals,
        "top_artists": top_artists.into_iter().take(5).collect::<Vec<_>>(),
        "top_albums": top_albums.into_iter().take(5).collect::<Vec<_>>(),
        "top_tracks": top_tracks.into_iter().take(5).collect::<Vec<_>>(),
        "recent_listens": recent,
    }))
}

async fn totals_for(conn: &mut SqliteConnection, filters: &Filters, now: i64) -> Result<Value> {
    let mut query = selection_at(conn, filters, false, now).await?;
    query.push(
        "SELECT json_object(\
         'records', COUNT(*),\
         'listens', COALESCE(SUM(counted), 0),\
         'tracks', COUNT(DISTINCT CASE WHEN counted=1 THEN track_id END),\
         'actual_ms', COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='actual' THEN listened_ms END), 0),\
         'estimated_ms', COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='estimated' THEN listened_ms END), 0),\
         'unknown_durations', COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='unknown' THEN 1 ELSE 0 END), 0)\
         ) FROM selected",
    );
    let raw: String = query.build_query_scalar().fetch_one(conn).await?;
    serde_json::from_str(&raw).map_err(|_| AppError::Internal)
}

pub async fn entity_details(
    state: &AppState,
    kind: &str,
    id: &str,
    filters: Filters,
) -> Result<Value> {
    if !matches!(kind, "artists" | "albums" | "tracks") {
        return Err(AppError::BadRequest(
            "Choose artists, albums or tracks.".into(),
        ));
    }
    let mut view = state.storage.read_view().await?;
    let page = browse::music_in(&mut view.transaction, kind, id, filters.clone()).await?;
    let details = library::details_in(&mut view.transaction, kind, &page.id).await?;

    let mut scope_filters = filters;
    scope_filters.artist = None;
    scope_filters.album = None;
    scope_filters.track = None;
    match kind {
        "artists" => scope_filters.artist = Some(page.id.clone()),
        "albums" => scope_filters.album = Some(page.id.clone()),
        _ => scope_filters.track = Some(page.id.clone()),
    }
    let milestones =
        browse::listening_milestones(&mut view.transaction, &scope_filters, auth::now_ms()).await?;

    let mut extra = serde_json::Map::new();
    let now = auth::now_ms();
    if kind == "artists" {
        let mut child = scope_filters.clone();
        child.page = Some(1);
        child.page_size = Some(10);
        child.sort = Some("plays".into());
        child.order = Some("desc".into());
        let top_albums = browse::ranking_page(&mut view.transaction, "albums", &child, now)
            .await?
            .items;
        let top_tracks = browse::ranking_page(&mut view.transaction, "tracks", &child, now)
            .await?
            .items;
        extra.insert("top_albums".into(), json!(top_albums));
        extra.insert("top_tracks".into(), json!(top_tracks));
        let group = name_groups::members_in(
            &mut view.transaction,
            "artists",
            &page.id,
            name_groups::GroupQuery::default(),
        )
        .await?;
        extra.insert(
            "name_group".into(),
            json!({ "member_count": group.total, "can_rejoin": group.can_rejoin }),
        );
    } else if kind == "albums" {
        let mut child = scope_filters;
        child.page = Some(1);
        child.page_size = Some(50);
        child.sort = Some("plays".into());
        child.order = Some("desc".into());
        let tracks = browse::ranking_page(&mut view.transaction, "tracks", &child, now)
            .await?
            .items;
        extra.insert("tracks".into(), json!(tracks));
        let group = name_groups::members_in(
            &mut view.transaction,
            "albums",
            &page.id,
            name_groups::GroupQuery::default(),
        )
        .await?;
        extra.insert(
            "name_group".into(),
            json!({ "member_count": group.total, "can_rejoin": group.can_rejoin }),
        );
    }

    Ok(json!({
        "kind": page.kind,
        "id": page.id,
        "name": page.name,
        "original_name": details.original_name,
        "rating": details.rating,
        "spotify_url": details.spotify_url,
        "custom_image": details.custom_image,
        "album_id": page.album_id,
        "album": page.album,
        "artists": page.artists,
        "totals": page.totals,
        "rank": page.rank,
        "milestones": milestones,
        "details": Value::Object(extra),
    }))
}

pub async fn rankings_with_ratings(
    state: &AppState,
    kind: &str,
    filters: Filters,
) -> Result<Value> {
    let mut view = state.storage.read_view().await?;
    let page = browse::ranking_page(&mut view.transaction, kind, &filters, auth::now_ms()).await?;
    let singular = match kind {
        "artists" => "artist",
        "albums" => "album",
        "tracks" => "track",
        _ => {
            return Err(AppError::BadRequest(
                "Choose artists, albums or tracks.".into(),
            ));
        }
    };
    let ratings = load_ratings(&mut view.transaction, singular).await?;
    let items: Vec<Value> = page
        .items
        .into_iter()
        .map(|item| {
            let rating = ratings.get(&item.id).copied();
            json!({
                "position": item.position,
                "id": item.id,
                "name": item.name,
                "subtitle": item.subtitle,
                "album_id": item.album_id,
                "plays": item.plays,
                "listened_ms": item.listened_ms,
                "actual_ms": item.actual_ms,
                "estimated_ms": item.estimated_ms,
                "unknown_durations": item.unknown_durations,
                "rating": rating,
            })
        })
        .collect();
    Ok(json!({
        "kind": kind,
        "total": page.total,
        "page": page.page,
        "page_size": page.page_size,
        "items": items,
    }))
}

async fn load_ratings(
    conn: &mut SqliteConnection,
    singular: &str,
) -> Result<BTreeMap<String, f64>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT entity_id, value_json FROM local_corrections WHERE entity_kind=? AND field='rating'",
    )
    .bind(singular)
    .fetch_all(conn)
    .await?;
    let mut map = BTreeMap::new();
    for (id, value_json) in rows {
        if let Ok(rating) = serde_json::from_str::<f64>(&value_json) {
            map.insert(id, rating);
        }
    }
    Ok(map)
}

pub async fn top_rated_filtered(
    state: &AppState,
    kind: &str,
    min_rating: Option<f64>,
    max_rating: Option<f64>,
    limit: usize,
) -> Result<Value> {
    if !matches!(kind, "all" | "artists" | "albums" | "tracks") {
        return Err(AppError::BadRequest(
            "Choose all, artists, albums or tracks.".into(),
        ));
    }
    let min_r = min_rating.unwrap_or(0.5);
    let max_r = max_rating.unwrap_or(5.0);
    let mut view = state.storage.read_view().await?;
    let top = browse::top_rated_in(&mut view.transaction).await?;
    let filter = |items: Vec<crate::dto::TopRatedItem>| -> Vec<crate::dto::TopRatedItem> {
        items
            .into_iter()
            .filter(|i| i.rating >= min_r && i.rating <= max_r)
            .take(limit)
            .collect()
    };
    Ok(json!({
        "artists": if matches!(kind, "all" | "artists") { json!(filter(top.artists)) } else { json!([]) },
        "albums": if matches!(kind, "all" | "albums") { json!(filter(top.albums)) } else { json!([]) },
        "tracks": if matches!(kind, "all" | "tracks") { json!(filter(top.tracks)) } else { json!([]) },
    }))
}

pub async fn listening_history(
    state: &AppState,
    mut filters: Filters,
    ctx_filter: ContextFilter,
    include_context: bool,
) -> Result<Value> {
    let mut view = state.storage.read_view().await?;
    if filters.status.is_none() {
        filters.status = Some("counted".into());
    }
    let direction = browse::order_direction(&filters)?;
    let page = i64::from(filters.page.unwrap_or(1)).clamp(1, 1_000_000);
    let page_size = filters.page_size.unwrap_or(50).clamp(1, 100);
    let now = auth::now_ms();
    let prefs = preferences::read(&mut view.transaction).await?;
    let need_post_filter = filters.hour.is_some() || !ctx_filter.is_empty();
    let need_context = include_context || !ctx_filter.is_empty();

    if !need_post_filter {
        let mut query = selection_at(&mut view.transaction, &filters, true, now).await?;
        if need_context {
            query.push(
                "SELECT s.*, (SELECT timezone FROM calendars WHERE id=s.calendar_id) AS timezone, \
                 (SELECT json_group_array(json_object('id',id,'name',name)) FROM \
                   (SELECT ar.id, ar.name FROM track_artists ta JOIN artists ar ON ar.id=ta.artist_id \
                    WHERE ta.track_id=s.track_id ORDER BY ta.ordinal)) AS artists, \
                 (SELECT json_group_array(source) FROM observations o WHERE o.listen_id=s.id) AS sources, \
                 (SELECT COALESCE(json_group_array(json(v.context_json)), '[]') FROM observations o \
                   JOIN observation_variants v ON v.observation_id=o.id \
                   WHERE o.listen_id=s.id AND o.source='spotify_import') AS contexts \
                 FROM selected s ",
            );
        } else {
            query.push(crate::web::LISTEN_COLUMNS);
        }
        query.push(format!(
            "ORDER BY s.played_at_ms {direction}, s.id {direction}"
        ));
        let mut count_q = selection_at(&mut view.transaction, &filters, true, now).await?;
        count_q.push("SELECT COUNT(*) FROM selected");
        let total: i64 = count_q
            .build_query_scalar()
            .fetch_one(&mut *view.transaction)
            .await?;
        query
            .push(" LIMIT ")
            .push_bind(page_size)
            .push(" OFFSET ")
            .push_bind((page - 1) * page_size);
        let items: Vec<Value> = query
            .build()
            .fetch_all(&mut *view.transaction)
            .await?
            .into_iter()
            .map(|row| {
                let contexts_raw: Option<String> = row.try_get("contexts").ok();
                let mut item = crate::web::listen_json(row);
                if let Some(raw) = contexts_raw
                    && let Ok(parsed) = serde_json::from_str::<Vec<Value>>(&raw)
                {
                    item["playback"] = AgreedContext::from_contexts(&parsed).to_json();
                }
                item
            })
            .collect();
        return Ok(json!({
            "items": items,
            "total": total,
            "page": page,
            "page_size": page_size,
            "timezone": prefs.timezone,
        }));
    }

    // DST-aware hour and/or playback context filtering. Scan minimal columns
    // (id, timestamp, timezone, and playback contexts only when filtering on
    // them) to count every match and collect just the requested page's IDs,
    // then hydrate full metadata for those rows alone.
    let mut scan = selection_at(&mut view.transaction, &filters, false, now).await?;
    scan.push(
        "SELECT s.id, s.played_at_ms, (SELECT timezone FROM calendars WHERE id=s.calendar_id) AS timezone",
    );
    if !ctx_filter.is_empty() {
        scan.push(
            ", (SELECT COALESCE(json_group_array(json(v.context_json)), '[]') FROM observations o \
             JOIN observation_variants v ON v.observation_id=o.id \
             WHERE o.listen_id=s.id AND o.source='spotify_import') AS contexts",
        );
    }
    scan.push(format!(
        " FROM selected s ORDER BY s.played_at_ms {direction}, s.id {direction}"
    ));
    let rows = scan.build().fetch_all(&mut *view.transaction).await?;
    let mut zones = BTreeMap::<String, Tz>::new();
    let offset = usize::try_from((page - 1).saturating_mul(page_size)).unwrap_or(usize::MAX);
    let take = usize::try_from(page_size).unwrap_or(50);
    let mut total = 0usize;
    let mut ids: Vec<String> = Vec::with_capacity(take);
    for row in rows {
        if let Some(want_hour) = filters.hour {
            let zone: String = row.get("timezone");
            let tz = match zones.get(&zone) {
                Some(tz) => *tz,
                None => {
                    let parsed: Tz = zone.parse().map_err(|_| AppError::Internal)?;
                    zones.insert(zone, parsed);
                    parsed
                }
            };
            let played_at_ms: i64 = row.get("played_at_ms");
            let local_hour = DateTime::<Utc>::from_timestamp_millis(played_at_ms)
                .ok_or(AppError::Internal)?
                .with_timezone(&tz)
                .hour();
            if u8::try_from(local_hour).ok() != Some(want_hour) {
                continue;
            }
        }
        if !ctx_filter.is_empty() {
            let contexts_raw: Option<String> = row.try_get("contexts").ok();
            let agreed = contexts_raw
                .as_deref()
                .and_then(|s| serde_json::from_str::<Vec<Value>>(s).ok())
                .map(|c| AgreedContext::from_contexts(&c))
                .unwrap_or_default();
            if !agreed.matches(&ctx_filter) {
                continue;
            }
        }
        if total >= offset && ids.len() < take {
            ids.push(row.get("id"));
        }
        total += 1;
    }

    let mut items: Vec<Value> = Vec::with_capacity(ids.len());
    if !ids.is_empty() {
        let mut hydrate = selection_at(&mut view.transaction, &filters, true, now).await?;
        if include_context {
            hydrate.push(
                "SELECT s.*, (SELECT timezone FROM calendars WHERE id=s.calendar_id) AS timezone, \
                 (SELECT json_group_array(json_object('id',id,'name',name)) FROM \
                   (SELECT ar.id, ar.name FROM track_artists ta JOIN artists ar ON ar.id=ta.artist_id \
                    WHERE ta.track_id=s.track_id ORDER BY ta.ordinal)) AS artists, \
                 (SELECT json_group_array(source) FROM observations o WHERE o.listen_id=s.id) AS sources, \
                 (SELECT COALESCE(json_group_array(json(v.context_json)), '[]') FROM observations o \
                   JOIN observation_variants v ON v.observation_id=o.id \
                   WHERE o.listen_id=s.id AND o.source='spotify_import') AS contexts \
                 FROM selected s WHERE s.id IN (",
            );
        } else {
            hydrate.push(crate::web::LISTEN_COLUMNS);
            hydrate.push(" WHERE s.id IN (");
        }
        let mut separated = hydrate.separated(",");
        for id in &ids {
            separated.push_bind(id.clone());
        }
        separated.push_unseparated(")");
        hydrate.push(format!(
            " ORDER BY s.played_at_ms {direction}, s.id {direction}"
        ));
        let mut by_id: BTreeMap<String, Value> = BTreeMap::new();
        for row in hydrate.build().fetch_all(&mut *view.transaction).await? {
            let id: String = row.get("id");
            let contexts_raw: Option<String> = row.try_get("contexts").ok();
            let mut item = crate::web::listen_json(row);
            if include_context {
                let agreed = contexts_raw
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<Vec<Value>>(s).ok())
                    .map(|c| AgreedContext::from_contexts(&c))
                    .unwrap_or_default();
                item["playback"] = agreed.to_json();
            }
            by_id.insert(id, item);
        }
        for id in &ids {
            if let Some(item) = by_id.get(id) {
                items.push(item.clone());
            }
        }
    }
    Ok(json!({
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "timezone": prefs.timezone,
    }))
}

pub async fn discoveries(
    state: &AppState,
    kind: &str,
    filters: Filters,
    sort: &str,
    limit: usize,
) -> Result<Value> {
    if !matches!(kind, "artists" | "albums" | "tracks") {
        return Err(AppError::BadRequest(
            "Choose artists, albums or tracks.".into(),
        ));
    }
    if !matches!(sort, "plays" | "first_listen") {
        return Err(AppError::BadRequest(
            "Sort must be 'plays' or 'first_listen'.".into(),
        ));
    }
    let mut view = state.storage.read_view().await?;
    let now = auth::now_ms();
    let mut period_filters = filters;
    period_filters.status = Some("counted".into());
    let mut query = selection_at(&mut view.transaction, &period_filters, false, now).await?;
    let order_sql = if sort == "first_listen" {
        "p.first_listen_ms ASC, p.plays DESC, name COLLATE NOCASE, p.id"
    } else {
        "p.plays DESC, p.first_listen_ms ASC, name COLLATE NOCASE, p.id"
    };
    let body = match kind {
        // in_period is defined first so the all-time MIN only covers entities
        // present in the selected period.
        "artists" => format!(
            ", in_period AS (\
                SELECT ta.artist_id AS id, COUNT(*) AS plays, MIN(s.played_at_ms) AS first_listen_ms, \
                       COALESCE(SUM(s.listened_ms), 0) AS listened_ms \
                FROM selected s JOIN track_artists ta ON ta.track_id=s.track_id GROUP BY ta.artist_id\
             ), ever AS (\
                SELECT ta.artist_id AS id, MIN(l.played_at_ms) AS first_ever_ms \
                FROM listens l JOIN track_artists ta ON ta.track_id=l.track_id \
                WHERE l.trashed_at_ms IS NULL AND l.counted=1 \
                  AND ta.artist_id IN (SELECT id FROM in_period) GROUP BY ta.artist_id\
             ) SELECT p.id, ar.name AS name, NULL AS subtitle, p.plays, p.listened_ms, p.first_listen_ms \
               FROM in_period p JOIN ever e ON e.id=p.id JOIN artists ar ON ar.id=p.id \
               WHERE p.first_listen_ms = e.first_ever_ms \
               ORDER BY {order_sql} LIMIT "
        ),
        "albums" => format!(
            ", in_period AS (\
                SELECT t.album_id AS id, COUNT(*) AS plays, MIN(s.played_at_ms) AS first_listen_ms, \
                       COALESCE(SUM(s.listened_ms), 0) AS listened_ms \
                FROM selected s JOIN tracks t ON t.id=s.track_id \
                WHERE t.album_id IS NOT NULL GROUP BY t.album_id\
             ), ever AS (\
                SELECT t.album_id AS id, MIN(l.played_at_ms) AS first_ever_ms \
                FROM listens l JOIN tracks t ON t.id=l.track_id \
                WHERE l.trashed_at_ms IS NULL AND l.counted=1 AND t.album_id IS NOT NULL \
                  AND t.album_id IN (SELECT id FROM in_period) GROUP BY t.album_id\
             ) SELECT p.id, a.name AS name, NULL AS subtitle, p.plays, p.listened_ms, p.first_listen_ms \
               FROM in_period p JOIN ever e ON e.id=p.id JOIN albums a ON a.id=p.id \
               WHERE p.first_listen_ms = e.first_ever_ms \
               ORDER BY {order_sql} LIMIT "
        ),
        _ => format!(
            ", in_period AS (\
                SELECT s.track_id AS id, COUNT(*) AS plays, MIN(s.played_at_ms) AS first_listen_ms, \
                       COALESCE(SUM(s.listened_ms), 0) AS listened_ms \
                FROM selected s GROUP BY s.track_id\
             ), ever AS (\
                SELECT l.track_id AS id, MIN(l.played_at_ms) AS first_ever_ms \
                FROM listens l WHERE l.trashed_at_ms IS NULL AND l.counted=1 \
                  AND l.track_id IN (SELECT id FROM in_period) GROUP BY l.track_id\
             ) SELECT p.id, t.title AS name, a.name AS subtitle, p.plays, p.listened_ms, p.first_listen_ms \
               FROM in_period p JOIN ever e ON e.id=p.id JOIN tracks t ON t.id=p.id LEFT JOIN albums a ON a.id=t.album_id \
               WHERE p.first_listen_ms = e.first_ever_ms \
               ORDER BY {order_sql} LIMIT "
        ),
    };
    query
        .push(body)
        .push_bind(i64::try_from(limit).unwrap_or(25));
    let rows = query.build().fetch_all(&mut *view.transaction).await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|row| {
            json!({
                "id": row.get::<String, _>("id"),
                "name": row.get::<String, _>("name"),
                "subtitle": row.get::<Option<String>, _>("subtitle"),
                "plays": row.get::<i64, _>("plays"),
                "listened_ms": row.get::<i64, _>("listened_ms"),
                "first_listen_ms": row.get::<i64, _>("first_listen_ms"),
            })
        })
        .collect();
    Ok(json!({
        "kind": kind,
        "count": items.len(),
        "items": items,
    }))
}

pub async fn compare_periods(
    state: &AppState,
    filters: Filters,
    compare_from: Option<String>,
    compare_to: Option<String>,
    include_top_entities: bool,
) -> Result<Value> {
    let mut view = state.storage.read_view().await?;
    let now = auth::now_ms();
    match (compare_from, compare_to) {
        (Some(cf), Some(ct)) => {
            let cur_snap = period_snapshot(&mut view.transaction, &filters, now).await?;
            let mut prev_filters = filters.clone();
            prev_filters.period = Some("custom".into());
            prev_filters.year = None;
            prev_filters.from = Some(cf.clone());
            prev_filters.to = Some(ct.clone());
            let prev_snap = period_snapshot(&mut view.transaction, &prev_filters, now).await?;
            let delta = |a: i64, b: i64| -> Value {
                let d = a - b;
                let pct = (b > 0).then(|| ((d as f64 / b as f64) * 1000.0).round() / 10.0);
                json!({ "delta": d, "percent": pct })
            };
            let mut result = json!({
                "comparable": true,
                "current_from": filters.from,
                "current_to": filters.to,
                "previous_from": cf,
                "previous_to": ct,
                "current": cur_snap,
                "previous": prev_snap,
                "deltas": {
                    "listens": delta(cur_snap["listens"].as_i64().unwrap_or(0), prev_snap["listens"].as_i64().unwrap_or(0)),
                    "listened_ms": delta(cur_snap["listened_ms"].as_i64().unwrap_or(0), prev_snap["listened_ms"].as_i64().unwrap_or(0)),
                    "artists": delta(cur_snap["artists"].as_i64().unwrap_or(0), prev_snap["artists"].as_i64().unwrap_or(0)),
                    "tracks": delta(cur_snap["tracks"].as_i64().unwrap_or(0), prev_snap["tracks"].as_i64().unwrap_or(0)),
                }
            });
            if include_top_entities {
                let mut cur_rank = filters;
                cur_rank.page = Some(1);
                cur_rank.page_size = Some(10);
                cur_rank.sort = Some("plays".into());
                let mut prev_rank = prev_filters;
                prev_rank.page = Some(1);
                prev_rank.page_size = Some(10);
                prev_rank.sort = Some("plays".into());
                result["current_top_artists"] = json!(
                    browse::ranking_page(&mut view.transaction, "artists", &cur_rank, now)
                        .await?
                        .items
                        .into_iter()
                        .take(5)
                        .collect::<Vec<_>>()
                );
                result["previous_top_artists"] = json!(
                    browse::ranking_page(&mut view.transaction, "artists", &prev_rank, now)
                        .await?
                        .items
                        .into_iter()
                        .take(5)
                        .collect::<Vec<_>>()
                );
                result["current_top_tracks"] = json!(
                    browse::ranking_page(&mut view.transaction, "tracks", &cur_rank, now)
                        .await?
                        .items
                        .into_iter()
                        .take(5)
                        .collect::<Vec<_>>()
                );
                result["previous_top_tracks"] = json!(
                    browse::ranking_page(&mut view.transaction, "tracks", &prev_rank, now)
                        .await?
                        .items
                        .into_iter()
                        .take(5)
                        .collect::<Vec<_>>()
                );
            }
            Ok(result)
        }
        (None, None) => {
            let cmp = browse::period_comparison_calc(&mut view.transaction, &filters, now).await?;
            let mut result = serde_json::to_value(&cmp).map_err(|_| AppError::Internal)?;
            if include_top_entities
                && cmp.comparable
                && let (Some(cf), Some(ct), Some(pf), Some(pt)) = (
                    cmp.current_from.clone(),
                    cmp.current_to.clone(),
                    cmp.previous_from.clone(),
                    cmp.previous_to.clone(),
                )
            {
                let mut cur_rank = filters.clone();
                cur_rank.period = Some("custom".into());
                cur_rank.from = Some(cf);
                cur_rank.to = Some(ct);
                cur_rank.page = Some(1);
                cur_rank.page_size = Some(10);
                cur_rank.sort = Some("plays".into());
                let mut prev_rank = filters;
                prev_rank.period = Some("custom".into());
                prev_rank.from = Some(pf);
                prev_rank.to = Some(pt);
                prev_rank.page = Some(1);
                prev_rank.page_size = Some(10);
                prev_rank.sort = Some("plays".into());
                result["current_top_artists"] = json!(
                    browse::ranking_page(&mut view.transaction, "artists", &cur_rank, now)
                        .await?
                        .items
                        .into_iter()
                        .take(5)
                        .collect::<Vec<_>>()
                );
                result["previous_top_artists"] = json!(
                    browse::ranking_page(&mut view.transaction, "artists", &prev_rank, now)
                        .await?
                        .items
                        .into_iter()
                        .take(5)
                        .collect::<Vec<_>>()
                );
            }
            Ok(result)
        }
        _ => Err(AppError::BadRequest(
            "Provide both compare_from and compare_to, or neither.".into(),
        )),
    }
}

async fn period_snapshot(
    conn: &mut SqliteConnection,
    filters: &Filters,
    now: i64,
) -> Result<Value> {
    let mut query = selection_at(conn, filters, false, now).await?;
    query.push(
        "SELECT json_object(\
         'listens', COALESCE(SUM(counted), 0),\
         'listened_ms', COALESCE(SUM(CASE WHEN counted=1 THEN listened_ms ELSE 0 END), 0),\
         'actual_ms', COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='actual' THEN listened_ms ELSE 0 END), 0),\
         'estimated_ms', COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='estimated' THEN listened_ms ELSE 0 END), 0),\
         'unknown_durations', COALESCE(SUM(CASE WHEN counted=1 AND duration_kind='unknown' THEN 1 ELSE 0 END), 0),\
         'artists', (SELECT COUNT(DISTINCT ta.artist_id) FROM selected s2 JOIN track_artists ta ON ta.track_id=s2.track_id WHERE s2.counted=1),\
         'tracks', COUNT(DISTINCT CASE WHEN counted=1 THEN track_id END)\
         ) FROM selected",
    );
    let raw: String = query.build_query_scalar().fetch_one(conn).await?;
    serde_json::from_str(&raw).map_err(|_| AppError::Internal)
}

pub async fn on_this_day(state: &AppState, month: Option<u32>, day: Option<u32>) -> Result<Value> {
    let mut view = state.storage.read_view().await?;
    let now = auth::now_ms();
    match (month, day) {
        (None, None) => {
            let data = browse::on_this_day_at(&mut view.transaction, now).await?;
            serde_json::to_value(data).map_err(|_| AppError::Internal)
        }
        (Some(m), Some(d)) => {
            if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
                return Err(AppError::BadRequest(
                    "Provide a valid month (1..=12) and day (1..=31).".into(),
                ));
            }
            if NaiveDate::from_ymd_opt(2024, m, d).is_none() {
                return Err(AppError::BadRequest("Invalid calendar month/day.".into()));
            }
            let prefs = preferences::read(&mut view.transaction).await?;
            let calendar = crate::calendar::current(&mut view.transaction).await?;
            let (today, _) = calendar.dates(now)?;
            let through_year = today
                .get(..4)
                .and_then(|year| year.parse::<i32>().ok())
                .ok_or(AppError::Internal)?;
            let dates =
                browse::on_this_day_dates(&mut view.transaction, m, d, through_year).await?;
            let years: Vec<(i32, String, i64, i64, i64, i64)> = if dates.is_empty() {
                Vec::new()
            } else {
                let mut query = sqlx::query_as::<_, (i32, String, i64, i64, i64, i64)>(
                    sqlx::AssertSqlSafe(format!(
                        "SELECT CAST(substr(local_date,1,4) AS INTEGER) AS y, local_date, \
                         COUNT(*), \
                         COALESCE(SUM(CASE WHEN duration_kind='actual' THEN listened_ms ELSE 0 END), 0), \
                         COALESCE(SUM(CASE WHEN duration_kind='estimated' THEN listened_ms ELSE 0 END), 0), \
                         COALESCE(SUM(CASE WHEN duration_kind='unknown' THEN 1 ELSE 0 END), 0) \
                         FROM listens \
                         WHERE trashed_at_ms IS NULL AND counted=1 AND local_date IN ({}) \
                         GROUP BY local_date ORDER BY y DESC",
                        browse::in_placeholders(dates.len())
                    )),
                );
                for date in &dates {
                    query = query.bind(date);
                }
                query.fetch_all(&mut *view.transaction).await?
            };
            let mut year_entries = Vec::with_capacity(years.len());
            for (year, date, listens, actual_ms, estimated_ms, unknown_durations) in years {
                let f = Filters {
                    period: Some("custom".into()),
                    from: Some(date.clone()),
                    to: Some(date.clone()),
                    page: Some(1),
                    page_size: Some(10),
                    sort: Some("plays".into()),
                    order: Some("desc".into()),
                    ..Default::default()
                };
                let top_tracks: Vec<_> =
                    browse::ranking_page(&mut view.transaction, "tracks", &f, now)
                        .await?
                        .items
                        .into_iter()
                        .take(5)
                        .collect();
                let top_artists: Vec<_> =
                    browse::ranking_page(&mut view.transaction, "artists", &f, now)
                        .await?
                        .items
                        .into_iter()
                        .take(5)
                        .collect();
                year_entries.push(json!({
                    "year": year,
                    "date": date,
                    "listens": listens,
                    "actual_ms": actual_ms,
                    "estimated_ms": estimated_ms,
                    "unknown_durations": unknown_durations,
                    "top_tracks": top_tracks,
                    "top_artists": top_artists,
                }));
            }
            let today_valid = NaiveDate::from_ymd_opt(2024, m, d).is_some();
            if !today_valid {
                return Err(AppError::BadRequest("Invalid calendar month/day.".into()));
            }
            Ok(json!({
                "month_day": format!("{m:02}-{d:02}"),
                "timezone": prefs.timezone,
                "years": year_entries,
            }))
        }
        _ => Err(AppError::BadRequest(
            "Provide both month and day, or neither.".into(),
        )),
    }
}

pub async fn playback_context_stats(
    state: &AppState,
    group_by: &str,
    filters: Filters,
    ctx_filter: ContextFilter,
    limit: usize,
) -> Result<Value> {
    if !matches!(
        group_by,
        "platform"
            | "device_type"
            | "country"
            | "skipped"
            | "shuffle"
            | "offline"
            | "reason_start"
            | "reason_end"
            | "artist"
            | "album"
            | "track"
    ) {
        return Err(AppError::BadRequest(format!(
            "Unsupported group_by value '{group_by}'."
        )));
    }
    let mut view = state.storage.read_view().await?;
    let now = auth::now_ms();
    let needs_artist_names = matches!(group_by, "artist" | "track");
    let needs_metadata = needs_artist_names || group_by == "album" || group_by == "track";
    let mut query = selection_at(&mut view.transaction, &filters, needs_metadata, now).await?;
    let mut select = String::from("SELECT s.listened_ms");
    if needs_artist_names {
        select.push_str(
            ", (SELECT COALESCE(json_group_array(ar.name), '[]') FROM track_artists ta \
              JOIN artists ar ON ar.id=ta.artist_id WHERE ta.track_id=s.track_id) AS artist_names",
        );
    }
    if group_by == "album" {
        select.push_str(", s.album");
    }
    if group_by == "track" {
        select.push_str(", s.title");
    }
    select.push_str(
        ", (SELECT COALESCE(json_group_array(json(v.context_json)), '[]') FROM observations o \
          JOIN observation_variants v ON v.observation_id=o.id \
          WHERE o.listen_id=s.id AND o.source='spotify_import') AS contexts \
          FROM selected s WHERE s.counted=1",
    );
    query.push(select);
    let rows = query.build().fetch_all(&mut *view.transaction).await?;
    let mut matched_listens = 0u64;
    let mut with_context = 0u64;
    let mut buckets: BTreeMap<String, (u64, u64, u64)> = BTreeMap::new(); // (listens, skipped, listened_ms)
    for row in rows {
        let contexts_raw: String = row.get("contexts");
        let parsed: Vec<Value> = serde_json::from_str(&contexts_raw).unwrap_or_default();
        let agreed = AgreedContext::from_contexts(&parsed);
        if !ctx_filter.is_empty() && !agreed.matches(&ctx_filter) {
            continue;
        }
        matched_listens += 1;
        if !parsed.is_empty() {
            with_context += 1;
        }
        let listened_ms =
            u64::try_from(row.get::<Option<i64>, _>("listened_ms").unwrap_or(0)).unwrap_or(0);
        let skipped = u64::from(agreed.skipped == Some(true));
        let keys: Vec<String> = match group_by {
            "platform" => vec![agreed.platform_family.unwrap_or("unknown").to_owned()],
            "device_type" => vec![agreed.device_type.unwrap_or("unknown").to_owned()],
            "country" => vec![agreed.country.clone().unwrap_or_else(|| "unknown".into())],
            "skipped" => vec![
                agreed
                    .skipped
                    .map(|b| if b { "true" } else { "false" })
                    .unwrap_or("unknown")
                    .to_owned(),
            ],
            "shuffle" => vec![
                agreed
                    .shuffle
                    .map(|b| if b { "true" } else { "false" })
                    .unwrap_or("unknown")
                    .to_owned(),
            ],
            "offline" => vec![
                agreed
                    .offline
                    .map(|b| if b { "true" } else { "false" })
                    .unwrap_or("unknown")
                    .to_owned(),
            ],
            "reason_start" => vec![
                agreed
                    .reason_start
                    .clone()
                    .unwrap_or_else(|| "unknown".into()),
            ],
            "reason_end" => vec![
                agreed
                    .reason_end
                    .clone()
                    .unwrap_or_else(|| "unknown".into()),
            ],
            "artist" => {
                let raw: String = row.get("artist_names");
                let names: Vec<String> = serde_json::from_str(&raw).unwrap_or_default();
                if names.is_empty() {
                    vec!["unknown".into()]
                } else {
                    names
                }
            }
            "album" => vec![
                row.get::<Option<String>, _>("album")
                    .unwrap_or_else(|| "unknown".into()),
            ],
            "track" => {
                let title: String = row.get("title");
                let raw: String = row.get("artist_names");
                let names: Vec<String> = serde_json::from_str(&raw).unwrap_or_default();
                if names.is_empty() {
                    vec![title]
                } else {
                    vec![format!("{title} — {}", names.join(", "))]
                }
            }
            _ => vec!["unknown".into()],
        };
        for key in keys {
            let entry = buckets.entry(key).or_default();
            entry.0 += 1;
            entry.1 += skipped;
            entry.2 = entry.2.saturating_add(listened_ms);
        }
    }
    let mut ranked: Vec<(String, (u64, u64, u64))> = buckets.into_iter().collect();
    ranked.sort_by(|a, b| b.1.0.cmp(&a.1.0).then_with(|| a.0.cmp(&b.0)));
    ranked.truncate(limit);
    let items: Vec<Value> = ranked
        .into_iter()
        .map(|(label, (listens, skipped_count, listened_ms))| {
            json!({
                "label": label,
                "listens": listens,
                "skipped_count": skipped_count,
                "listened_ms": listened_ms,
            })
        })
        .collect();
    Ok(json!({
        "group_by": group_by,
        "matched_listens": matched_listens,
        "listens_with_export_context": with_context,
        "buckets": items,
    }))
}

pub async fn duplicate_review_status(
    state: &AppState,
    page: u32,
    include_trash: bool,
) -> Result<Value> {
    let mut view = state.storage.read_view().await?;
    let p = review::Page {
        page,
        decisions_page: 0,
    };
    let pending = review::list_in(&mut view.transaction, &p).await?;
    let mut result = json!({ "review": pending });
    if include_trash {
        result["trash"] = review::trash_in(&mut view.transaction, &p).await?;
    }
    Ok(result)
}

pub async fn activities_and_imports(
    state: &AppState,
    kind: &str,
    page: u32,
    include_imported_files: bool,
) -> Result<Value> {
    let activities = crate::activities::list_in(state, page, kind).await?;
    let mut result = json!({ "activities": activities });
    if include_imported_files {
        let mut view = state.storage.read_view().await?;
        let files = crate::imports_admin::list_in(&mut view.transaction).await?;
        result["imported_files"] = json!(files);
    }
    Ok(result)
}

pub async fn listening_patterns_data(state: &AppState, filters: Filters) -> Result<Value> {
    let mut view = state.storage.read_view().await?;
    listening_patterns::compute(&mut view.transaction, &filters, auth::now_ms()).await
}

pub async fn now_playing_and_status(state: &AppState) -> Result<Value> {
    let now_playing = spotify::now_playing_data(state)
        .await
        .unwrap_or(Value::Null);
    let status = spotify::status_data(state).await?;
    Ok(json!({
        "now_playing": now_playing,
        "spotify": {
            "configured": status.configured,
            "connected": status.connected,
            "connection": status.connection,
            "collection": status.collection,
            "last_sync_ms": status.last_sync_ms,
            "last_added": status.last_added,
            "review_count": status.review_count,
        }
    }))
}

pub async fn preferences_data(state: &AppState) -> Result<Value> {
    let mut view = state.storage.read_view().await?;
    let prefs = preferences::read(&mut view.transaction).await?;
    let today = Utc::now().date_naive().format("%Y-%m-%d").to_string();
    Ok(json!({
        "name": prefs.name,
        "timezone": prefs.timezone,
        "week_start": prefs.week_start,
        "hour_format": prefs.hour_format,
        "initial_period": prefs.initial_period,
        "utc_today": today,
    }))
}
