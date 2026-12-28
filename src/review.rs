//! Explicit, reversible review of listens. Original observations are never deleted.
use crate::{
    AppState, auth, db,
    error::{AppError, Result},
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeSet;

mod automatic;
pub use automatic::{execute as automatic_execute, preview as automatic_preview};

/// Read recoverable records independently from the flagged-record selection.
/// Restoration reuses decision Undo, including its evidence and revision checks.
pub async fn trash(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    Ok(Json(trash_in(&mut view.transaction, &page).await?))
}

pub(crate) async fn trash_in(conn: &mut sqlx::SqliteConnection, page: &Page) -> Result<Value> {
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM listens WHERE trashed_at_ms IS NOT NULL")
            .fetch_one(&mut *conn)
            .await?;
    // The page rides the listens_trash partial index first; track, album,
    // artist and decision metadata is hydrated only for those rows.
    let mut query = sqlx::QueryBuilder::new(format!(
        "{}, trash_page AS (SELECT id FROM listens WHERE trashed_at_ms IS NOT NULL ORDER BY trashed_at_ms DESC, id DESC LIMIT 50 OFFSET ",
        crate::library::METADATA
    ));
    query
        .push_bind(i64::from(page.page) * 50)
        .push("), selected AS (SELECT l.*,t.title,t.album_id,t.spotify_url,a.name AS album,a.cover_url,
        (SELECT d.id FROM identity_decisions d JOIN json_each(d.evidence_json,'$.before') b
        WHERE d.kind='listen_review' AND json_extract(b.value,'$.id')=l.id
        AND COALESCE(json_extract(d.evidence_json,'$.at_ms'),d.created_at_ms)=l.trashed_at_ms
        AND NOT EXISTS(SELECT 1 FROM identity_decisions u WHERE u.kind='listen_review_undo' AND u.to_id=d.id)
        ORDER BY d.created_at_ms DESC,d.id DESC LIMIT 1) AS decision_id
        FROM trash_page p JOIN listens l ON l.id=p.id JOIN tracks t ON t.id=l.track_id LEFT JOIN albums a ON a.id=t.album_id) ")
        .push(crate::web::LISTEN_COLUMNS)
        .push(" ORDER BY s.trashed_at_ms DESC,s.id DESC");
    let rows = query.build().fetch_all(&mut *conn).await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|row| {
            let decision_id: Option<String> = row.get("decision_id");
            let at: i64 = row.get("trashed_at_ms");
            let mut item = crate::web::listen_json(row);
            item["decision_id"] = json!(decision_id);
            item["trashed_at_ms"] = json!(at);
            item
        })
        .collect();
    Ok(json!({"total":total,"page":page.page,"items":items}))
}

#[derive(Default, Deserialize)]
pub struct Page {
    #[serde(default)]
    pub page: u32,
    #[serde(default)]
    pub decisions_page: u32,
}

pub async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>> {
    auth::session(&state, &headers).await?;
    let mut view = state.storage.read_view().await?;
    Ok(Json(list_in(&mut view.transaction, &page).await?))
}

pub(crate) async fn list_in(conn: &mut sqlx::SqliteConnection, page: &Page) -> Result<Value> {
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM listens WHERE needs_review=1 AND trashed_at_ms IS NULL",
    )
    .fetch_one(&mut *conn)
    .await?;
    let seeds: Vec<String> = sqlx::query_scalar("SELECT id FROM listens WHERE needs_review=1 AND trashed_at_ms IS NULL ORDER BY played_at_ms DESC,id DESC LIMIT 50 OFFSET ?").bind(i64::from(page.page)*50).fetch_all(&mut *conn).await?;
    let mut seen = BTreeSet::new();
    let mut clusters: Vec<(String, Vec<String>)> = Vec::new();
    for seed in seeds {
        if seen.contains(&seed) {
            continue;
        }
        // Suggestions are evidence for comparison, never an automatic deletion.
        let ids: Vec<String> = sqlx::query_scalar("SELECT l.id FROM listens l JOIN tracks t ON t.id=l.track_id JOIN listens anchor ON anchor.id=? JOIN tracks at ON at.id=anchor.track_id WHERE l.needs_review=1 AND l.trashed_at_ms IS NULL AND l.played_at_ms BETWEEN anchor.played_at_ms-2000 AND anchor.played_at_ms+2000 AND (l.track_id=anchor.track_id OR (t.title=at.title AND EXISTS(SELECT 1 FROM track_artists x JOIN artists a ON a.id=x.artist_id JOIN track_artists y JOIN artists b ON b.id=y.artist_id WHERE x.track_id=t.id AND y.track_id=at.id AND a.name=b.name))) ORDER BY l.played_at_ms DESC,l.id DESC LIMIT 100").bind(&seed).fetch_all(&mut *conn).await?;
        seen.extend(ids.iter().cloned());
        clusters.push((seed, ids));
    }
    let mut hydrated = std::collections::HashMap::with_capacity(seen.len());
    let all_ids: Vec<&str> = seen.iter().map(String::as_str).collect();
    let now = auth::now_ms();
    for chunk in all_ids.chunks(500) {
        let mut query =
            crate::consultation::selection_at(conn, &crate::web::Filters::default(), true, now)
                .await?;
        query
            .push(crate::web::LISTEN_COLUMNS)
            .push(" WHERE s.id IN (");
        let mut separated = query.separated(",");
        for id in chunk {
            separated.push_bind(*id);
        }
        separated.push_unseparated(")");
        let rows = query.build().fetch_all(&mut *conn).await?;
        for row in rows {
            let revision: i64 = row.get("revision");
            let mut item = crate::web::listen_json(row);
            item["revision"] = json!(revision);
            let id = item["id"].as_str().ok_or(AppError::Internal)?.to_owned();
            hydrated.insert(id, item);
        }
    }
    // Spotify export details tell apart rows of the same track and second:
    // the device, whether it was offline and how the playback ended.
    for chunk in all_ids.chunks(500) {
        let mut query = sqlx::QueryBuilder::new(
            "SELECT o.listen_id, json_group_array(json(v.context_json)) AS contexts FROM observations o JOIN observation_variants v ON v.observation_id=o.id WHERE o.source='spotify_import' AND o.listen_id IN (",
        );
        let mut separated = query.separated(",");
        for id in chunk {
            separated.push_bind(*id);
        }
        separated.push_unseparated(") GROUP BY o.listen_id");
        let rows: Vec<(String, String)> = query.build_query_as().fetch_all(&mut *conn).await?;
        for (listen_id, contexts) in rows {
            let Some(item) = hydrated.get_mut(&listen_id) else {
                continue;
            };
            let contexts: Vec<Value> =
                serde_json::from_str(&contexts).map_err(|_| AppError::Internal)?;
            item["playback"] = playback_context(&contexts);
        }
    }
    let groups: Vec<Value> = clusters
        .into_iter()
        .map(|(seed, ids)| {
            let items: Vec<Value> = ids
                .iter()
                .filter_map(|id| hydrated.get(id).cloned())
                .collect();
            json!({"id": seed, "items": items})
        })
        .collect();
    let decisions_total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM identity_decisions d WHERE d.kind='listen_review' AND NOT EXISTS(SELECT 1 FROM identity_decisions u WHERE u.kind='listen_review_undo' AND u.to_id=d.id)").fetch_one(&mut *conn).await?;
    let recent: Vec<Value> = sqlx::query("SELECT d.id,d.created_at_ms,d.evidence_json FROM identity_decisions d WHERE d.kind='listen_review' AND NOT EXISTS(SELECT 1 FROM identity_decisions u WHERE u.kind='listen_review_undo' AND u.to_id=d.id) ORDER BY d.created_at_ms DESC,d.id DESC LIMIT 20 OFFSET ?").bind(i64::from(page.decisions_page)*20).fetch_all(&mut *conn).await?.into_iter().map(|r| {
        let evidence: Value = serde_json::from_str(r.get::<&str,_>("evidence_json")).unwrap_or(Value::Null);
        json!({"id":r.get::<String,_>("id"),"at_ms":r.get::<i64,_>("created_at_ms"),"count":evidence["before"].as_array().map_or(0,Vec::len),"removed":evidence["removed"]})
    }).collect();
    Ok(
        json!({"total":total,"page":page.page,"groups":groups,"recent":recent,"decisions_total":decisions_total}),
    )
}

/// One value per field when every export variant agrees; null otherwise.
fn playback_context(contexts: &[Value]) -> Value {
    let agreed = |key: &str| -> Value {
        let mut values = contexts.iter().map(|context| &context[key]);
        match values.next() {
            Some(first) if !first.is_null() && values.all(|value| value == first) => first.clone(),
            _ => Value::Null,
        }
    };
    json!({
        "device": agreed("platform"),
        "offline": agreed("offline"),
        "skipped": agreed("skipped"),
        "reason_start": agreed("reason_start"),
        "reason_end": agreed("reason_end"),
    })
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Decision {
    pub ids: Vec<String>,
    pub revisions: Vec<i64>,
    pub keep_id: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Before {
    id: String,
    needs_review: bool,
    trashed_at_ms: Option<i64>,
    conflicts: Vec<String>,
    #[serde(default)]
    evidence_fingerprint: String,
}

async fn evidence_fingerprint(conn: &mut sqlx::SqliteConnection, id: &str) -> Result<String> {
    let evidence: Option<String> = sqlx::query_scalar("SELECT group_concat(id || ':' || fingerprint,'|') FROM (SELECT v.id,v.fingerprint FROM observation_variants v JOIN observations o ON o.id=v.observation_id WHERE o.listen_id=? ORDER BY v.id)").bind(id).fetch_one(conn).await?;
    Ok(auth::digest(evidence.as_deref().unwrap_or("")))
}

pub async fn decide(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<Decision>,
) -> Result<Json<Value>> {
    auth::require_write(&state, &headers).await?;
    crate::library::writable(&state).await?;
    let ids: BTreeSet<_> = form.ids.iter().cloned().collect();
    if ids.is_empty()
        || ids.len() > 100
        || ids.len() != form.ids.len()
        || form.revisions.len() != ids.len()
        || form.keep_id.as_ref().is_some_and(|id| !ids.contains(id))
    {
        return Err(AppError::BadRequest(
            "Select up to 100 distinct records and a record to keep, or keep them all separate."
                .into(),
        ));
    }
    let now = auth::now_ms();
    let mut tx = state.db.begin().await?;
    let before = apply_decision(&mut tx, &form, now).await?;
    db::publish(&mut tx, &ids).await?;
    let revision: i64 = sqlx::query_scalar("SELECT revision FROM archive_state WHERE singleton=1")
        .fetch_one(&mut *tx)
        .await?;
    let id = db::new_id();
    let removed = if form.keep_id.is_some() {
        ids.len() - 1
    } else {
        0
    };
    let evidence = json!({"before":before,"revision":revision,"removed":removed,"keep_id":form.keep_id,"at_ms":now});
    sqlx::query("INSERT INTO identity_decisions VALUES(?,'listen_review',?,?,?,?)")
        .bind(&id)
        .bind(&form.ids[0])
        .bind(form.keep_id.as_deref().unwrap_or(&form.ids[0]))
        .bind(evidence.to_string())
        .bind(now)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"decision_id":id,"removed":removed})))
}

async fn apply_decision(
    conn: &mut sqlx::SqliteConnection,
    form: &Decision,
    now: i64,
) -> Result<Vec<Before>> {
    let mut before = Vec::new();
    for (id, revision) in form.ids.iter().zip(&form.revisions) {
        let prior =
            sqlx::query("SELECT needs_review,trashed_at_ms,revision FROM listens WHERE id=?")
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?
                .ok_or(AppError::NotFound)?;
        if !prior.get::<bool, _>("needs_review")
            || prior.get::<Option<i64>, _>("trashed_at_ms").is_some()
            || prior.get::<i64, _>("revision") != *revision
        {
            return Err(AppError::Conflict(
                "These records changed. Refresh the comparison before deciding.".into(),
            ));
        }
        before.push(Before {
            id: id.clone(),
            needs_review: true,
            trashed_at_ms: None,
            conflicts: sqlx::query_scalar(
                "SELECT id FROM conflicts WHERE listen_id=? AND resolved_at_ms IS NULL",
            )
            .bind(id)
            .fetch_all(&mut *conn)
            .await?,
            evidence_fingerprint: evidence_fingerprint(conn, id).await?,
        });
        let trash = form
            .keep_id
            .as_ref()
            .filter(|keep| *keep != id)
            .map(|_| now);
        sqlx::query("UPDATE listens SET needs_review=0,trashed_at_ms=? WHERE id=?")
            .bind(trash)
            .bind(id)
            .execute(&mut *conn)
            .await?;
        sqlx::query(
            "UPDATE conflicts SET resolved_at_ms=? WHERE listen_id=? AND resolved_at_ms IS NULL",
        )
        .bind(now)
        .bind(id)
        .execute(&mut *conn)
        .await?;
    }
    Ok(before)
}

pub async fn undo(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    auth::require_write(&state, &headers).await?;
    crate::library::writable(&state).await?;
    let mut tx = state.db.begin().await?;
    let evidence: Option<String> = sqlx::query_scalar("SELECT json_set(evidence_json,'$.at_ms',COALESCE(json_extract(evidence_json,'$.at_ms'),created_at_ms)) FROM identity_decisions d WHERE id=? AND kind='listen_review' AND NOT EXISTS(SELECT 1 FROM identity_decisions u WHERE u.kind='listen_review_undo' AND u.to_id=d.id)").bind(&id).fetch_optional(&mut *tx).await?;
    let evidence: Value = serde_json::from_str(&evidence.ok_or_else(|| {
        AppError::Conflict("This decision has already been undone or is unavailable.".into())
    })?)
    .map_err(|_| AppError::Internal)?;
    let before: Vec<Before> =
        serde_json::from_value(evidence["before"].clone()).map_err(|_| AppError::Internal)?;
    let at = evidence["at_ms"].as_i64().ok_or(AppError::Internal)?;
    let mut ids = BTreeSet::new();
    for prior in before {
        let unchanged = if prior.evidence_fingerprint.is_empty() {
            // Compatibility with decisions made in the initial local preview.
            sqlx::query_scalar::<_, i64>("SELECT revision FROM listens WHERE id=?")
                .bind(&prior.id)
                .fetch_optional(&mut *tx)
                .await?
                == evidence["revision"].as_i64()
        } else {
            evidence_fingerprint(&mut tx, &prior.id).await? == prior.evidence_fingerprint
        };
        if !unchanged {
            return Err(AppError::Conflict("New source evidence arrived after this decision. Refresh and compare the current records before changing them.".into()));
        }
        // A name correction, rating or calendar revision is independent of the
        // decision. Preserve those changes; only restore review/trash state.
        let expected_trash = if let Some(keepers) = evidence["keep_ids"].as_array() {
            (!keepers.iter().any(|keep| keep.as_str() == Some(&prior.id))).then_some(at)
        } else {
            evidence["keep_id"]
                .as_str()
                .filter(|keep| *keep != prior.id)
                .map(|_| at)
        };
        let updated = sqlx::query(
            "UPDATE listens SET needs_review=?,trashed_at_ms=? WHERE id=? AND needs_review=0 AND trashed_at_ms IS ?",
        )
        .bind(prior.needs_review)
        .bind(prior.trashed_at_ms)
        .bind(&prior.id)
        .bind(expected_trash)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if updated != 1 {
            return Err(AppError::Conflict("A record has changed since this decision. Refresh and review its current evidence.".into()));
        }
        for conflict in prior.conflicts {
            sqlx::query("UPDATE conflicts SET resolved_at_ms=NULL WHERE id=?")
                .bind(conflict)
                .execute(&mut *tx)
                .await?;
        }
        ids.insert(prior.id);
    }
    db::publish(&mut tx, &ids).await?;
    sqlx::query("INSERT INTO identity_decisions VALUES(?,'listen_review_undo',?,?,?,?)")
        .bind(db::new_id())
        .bind(&id)
        .bind(&id)
        .bind("{}")
        .bind(auth::now_ms())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}
