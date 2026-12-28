use crate::{
    AppState, auth,
    error::{AppError, Result},
};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::{
    Json,
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Running,
    Restart,
    Stop,
}

#[derive(Clone)]
pub struct Application {
    pub action: tokio::sync::watch::Sender<Action>,
    pub boot_id: String,
    pub started_at_ms: i64,
}
impl Default for Application {
    fn default() -> Self {
        Self::new()
    }
}
impl Application {
    pub fn new() -> Self {
        let (action, _) = tokio::sync::watch::channel(Action::Running);
        Self {
            action,
            boot_id: auth::random_secret(),
            started_at_ms: auth::now_ms(),
        }
    }
}

pub async fn profile(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>> {
    auth::session(&state, &headers).await?;
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT key, CASE WHEN key IN ('profile_avatar','profile_gravatar') THEN '1' ELSE value END FROM settings WHERE key IN ('owner_username','profile_name','profile_email','profile_avatar_etag','profile_avatar','profile_gravatar_etag','profile_gravatar')",
    )
    .fetch_all(&state.private_db)
    .await?;
    let mut username = None;
    let mut name = None;
    let mut email = None;
    let mut avatar_etag = None;
    let mut has_avatar = false;
    let mut gravatar_etag = None;
    let mut has_gravatar = false;
    for (key, value) in rows {
        match key.as_str() {
            "owner_username" => username = Some(value),
            "profile_name" => name = Some(value),
            "profile_email" => email = Some(value),
            "profile_avatar_etag" => avatar_etag = Some(value),
            "profile_avatar" => has_avatar = true,
            "profile_gravatar_etag" => gravatar_etag = Some(value),
            "profile_gravatar" => has_gravatar = true,
            _ => {}
        }
    }
    if has_avatar
        && avatar_etag.is_none()
        && let Some(raw) =
            sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key='profile_avatar'")
                .fetch_optional(&state.private_db)
                .await?
    {
        let etag = auth::digest(&raw);
        let _ = sqlx::query(
            "INSERT INTO settings(key,value) VALUES('profile_avatar_etag',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .bind(&etag)
        .execute(&state.private_db)
        .await;
        avatar_etag = Some(etag);
    }
    let (avatar_url, avatar_source) = if has_avatar {
        (
            avatar_etag.map(|etag| format!("/api/v1/account/avatar?v={etag}")),
            "custom",
        )
    } else if has_gravatar {
        (
            gravatar_etag.map(|etag| format!("/api/v1/account/avatar?v={etag}")),
            "gravatar",
        )
    } else {
        (None, "none")
    };
    Ok(Json(json!({
        "username": username,
        "name": name.unwrap_or_default(),
        "email": email.unwrap_or_default(),
        "avatar_url": avatar_url,
        "avatar_source": avatar_source,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileEdit {
    pub name: String,
    #[serde(default)]
    pub email: Option<String>,
}

fn validate_profile_email(raw: Option<&str>) -> Result<Option<String>> {
    let Some(trimmed) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if trimmed.len() > 254 || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::BadRequest(
            "Enter a valid email address of 254 characters or fewer.".into(),
        ));
    }
    let Some((local, domain)) = trimmed.split_once('@') else {
        return Err(AppError::BadRequest("Enter a valid email address.".into()));
    };
    if local.is_empty() || domain.is_empty() || !domain.contains('.') || domain.contains('@') {
        return Err(AppError::BadRequest("Enter a valid email address.".into()));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn gravatar_url(email: &str) -> String {
    let normalized = email.trim().to_lowercase();
    let hash = auth::digest(&normalized);
    format!("https://gravatar.com/avatar/{hash}?s=256&d=404")
}

pub async fn edit_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<ProfileEdit>,
) -> Result<Json<Value>> {
    auth::require_write(&state, &headers).await?;
    let name = form.name.trim();
    if name.chars().count() > 80 {
        return Err(AppError::BadRequest(
            "Use a display name of 80 characters or fewer.".into(),
        ));
    }
    let email = validate_profile_email(form.email.as_deref())?;
    let previous_email: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='profile_email'")
            .fetch_optional(&state.private_db)
            .await?
            .filter(|v: &String| !v.is_empty());

    sqlx::query("INSERT INTO settings(key,value) VALUES('profile_name',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .bind(name)
        .execute(&state.private_db)
        .await?;

    if let Some(ref addr) = email {
        sqlx::query("INSERT INTO settings(key,value) VALUES('profile_email',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
            .bind(addr)
            .execute(&state.private_db)
            .await?;
        if previous_email.as_deref() != Some(addr.as_str()) {
            let url = gravatar_url(addr);
            if let Ok(fetched) =
                crate::artwork_http::get(&url, crate::artwork_http::IMAGE_LIMIT).await
            {
                match fetched {
                    crate::artwork_http::Fetched::Body(bytes)
                        if crate::library::image_type(&bytes).is_ok() =>
                    {
                        let encoded = auth::encode_hex(&bytes);
                        let etag = auth::digest(&encoded);
                        let mut tx = state.private_db.begin().await?;
                        sqlx::query("INSERT INTO settings(key,value) VALUES('profile_gravatar',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
                            .bind(&encoded)
                            .execute(&mut *tx)
                            .await?;
                        sqlx::query("INSERT INTO settings(key,value) VALUES('profile_gravatar_etag',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
                            .bind(&etag)
                            .execute(&mut *tx)
                            .await?;
                        tx.commit().await?;
                    }
                    crate::artwork_http::Fetched::Missing => {
                        sqlx::query("DELETE FROM settings WHERE key IN ('profile_gravatar','profile_gravatar_etag')")
                            .execute(&state.private_db)
                            .await?;
                    }
                    _ => {}
                }
            }
        }
    } else {
        sqlx::query("DELETE FROM settings WHERE key IN ('profile_email','profile_gravatar','profile_gravatar_etag')")
            .execute(&state.private_db)
            .await?;
    }
    profile(State(state), headers).await
}

pub async fn upload_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<Value>> {
    auth::require_write(&state, &headers).await?;
    crate::library::image_type(&bytes)?;
    let encoded = auth::encode_hex(&bytes);
    let etag = auth::digest(&encoded);
    let mut tx = state.private_db.begin().await?;
    sqlx::query("INSERT INTO settings(key,value) VALUES('profile_avatar',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .bind(&encoded)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO settings(key,value) VALUES('profile_avatar_etag',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .bind(&etag)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    profile(State(state), headers).await
}
pub async fn remove_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    auth::require_write(&state, &headers).await?;
    sqlx::query("DELETE FROM settings WHERE key IN ('profile_avatar','profile_avatar_etag')")
        .execute(&state.private_db)
        .await?;
    profile(State(state), headers).await
}
fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
pub async fn avatar(State(state): State<AppState>, headers: HeaderMap) -> Result<Response> {
    auth::session(&state, &headers).await?;
    let value: String = match sqlx::query_scalar::<_, String>(
        "SELECT value FROM settings WHERE key='profile_avatar'",
    )
    .fetch_optional(&state.private_db)
    .await?
    {
        Some(v) => v,
        None => sqlx::query_scalar::<_, String>(
            "SELECT value FROM settings WHERE key='profile_gravatar'",
        )
        .fetch_optional(&state.private_db)
        .await?
        .ok_or(AppError::NotFound)?,
    };
    // The ETag covers the stored hex string, so a revalidating client gets
    // its 304 without decoding the image bytes or sniffing the MIME type.
    let etag = format!("\"{}\"", auth::digest(&value));
    if headers
        .get(header::IF_NONE_MATCH)
        .is_some_and(|v| crate::web::etag_matches(v, &etag))
    {
        return Ok((
            axum::http::StatusCode::NOT_MODIFIED,
            [
                (header::ETAG, etag.as_str()),
                (
                    header::CACHE_CONTROL,
                    "private, max-age=3600, must-revalidate",
                ),
            ],
        )
            .into_response());
    }
    if !value.len().is_multiple_of(2) {
        return Err(AppError::Internal);
    }
    let bytes = value
        .as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[hi, lo]| {
            hex_nibble(hi)
                .zip(hex_nibble(lo))
                .map(|(h, l)| (h << 4) | l)
                .ok_or(AppError::Internal)
        })
        .collect::<Result<Vec<_>>>()?;
    let mime = crate::library::image_type(&bytes)?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::ETAG, etag.as_str()),
            (
                header::CACHE_CONTROL,
                "private, max-age=3600, must-revalidate",
            ),
        ],
        bytes,
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PasswordEdit {
    pub current_password: String,
    pub password: String,
}
pub async fn password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<PasswordEdit>,
) -> Result<Json<Value>> {
    let session = auth::require_write(&state, &headers).await?;
    auth::rate_limit_password(&state).await?;
    let username: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='owner_username'")
            .fetch_optional(&state.private_db)
            .await?;
    auth::validate_password(&form.password, username.as_deref())?;
    let original: String = sqlx::query_scalar("SELECT password_hash FROM owner WHERE id=1")
        .fetch_one(&state.private_db)
        .await?;
    let previous = original.clone();
    let hash = tokio::task::spawn_blocking(move || {
        let old = PasswordHash::new(&original).map_err(|_| AppError::Internal)?;
        Argon2::default()
            .verify_password(form.current_password.as_bytes(), &old)
            .map_err(|_| AppError::BadRequest("The current password is incorrect.".into()))?;
        Argon2::default()
            .hash_password(form.password.as_bytes())
            .map(|v| v.to_string())
            .map_err(|_| AppError::Internal)
    })
    .await
    .map_err(|_| AppError::Internal)??;
    let mut tx = state.private_db.begin().await?;
    if sqlx::query("UPDATE owner SET password_hash=? WHERE id=1 AND password_hash=?")
        .bind(hash)
        .bind(previous)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        != 1
    {
        return Err(AppError::Conflict(
            "The password changed elsewhere. Reload and try again.".into(),
        ));
    }
    sqlx::query("DELETE FROM oauth_states WHERE session_digest != ?")
        .bind(&session.digest)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE digest != ?")
        .bind(&session.digest)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"saved":true})))
}

fn directory_size(root: &std::path::Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(root) else {
        return 0;
    };
    if meta.file_type().is_symlink() {
        return 0;
    }
    if meta.is_file() {
        return meta.len();
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(entry_meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if entry_meta.file_type().is_symlink() {
            continue;
        }
        if entry_meta.is_file() {
            total = total.saturating_add(entry_meta.len());
        } else if entry_meta.is_dir() {
            total = total.saturating_add(directory_size(&path));
        }
    }
    total
}

/// What the Application settings page shows about this instance.
pub async fn application(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>> {
    auth::session(&state, &headers).await?;
    let (listens, tracks, artists, albums, images): (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM listens WHERE trashed_at_ms IS NULL),\
         (SELECT COUNT(*) FROM tracks),\
         (SELECT COUNT(*) FROM name_groups WHERE kind='artists'),\
         (SELECT COUNT(*) FROM name_groups WHERE kind='albums'),\
         (SELECT COUNT(*) FROM artwork WHERE bytes IS NOT NULL)",
    )
    .fetch_one(&state.read_db)
    .await?;
    let schema: Option<i64> =
        sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success=1")
            .fetch_one(&state.read_db)
            .await?;
    let first_listen: Option<i64> =
        sqlx::query_scalar("SELECT MIN(played_at_ms) FROM listens WHERE trashed_at_ms IS NULL")
            .fetch_one(&state.read_db)
            .await?;
    // SQLite knows its own size; no filesystem path is involved.
    let archive_bytes: i64 = sqlx::query_scalar(
        "SELECT page_count*page_size FROM pragma_page_count(), pragma_page_size()",
    )
    .fetch_one(&state.read_db)
    .await?;
    let artwork_bytes: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(LENGTH(bytes)), 0) FROM artwork WHERE bytes IS NOT NULL",
    )
    .fetch_one(&state.read_db)
    .await?;
    let listens_bytes = archive_bytes.saturating_sub(artwork_bytes);
    // Recursive filesystem traversal; keep it off the Tokio worker threads.
    let backups_dir = state.storage.directory.join("backups");
    let backups_bytes = tokio::task::spawn_blocking(move || directory_size(&backups_dir))
        .await
        .map_err(|_| AppError::Internal)?;
    let total_storage_bytes = u64::try_from(archive_bytes)
        .unwrap_or(0)
        .saturating_add(backups_bytes);
    Ok(Json(json!({
        "boot_id": state.application.boot_id,
        "version": env!("CARGO_PKG_VERSION"),
        "revision": option_env!("SCROBBL_BUILD_REF").unwrap_or("development"),
        "started_at_ms": state.application.started_at_ms,
        "schema": schema,
        "archive_bytes": archive_bytes,
        "artwork_bytes": artwork_bytes,
        "listens_bytes": listens_bytes,
        "backups_bytes": backups_bytes,
        "total_storage_bytes": total_storage_bytes,
        "listens": listens,
        "tracks": tracks,
        "artists": artists,
        "albums": albums,
        "images": images,
        "first_listen_ms": first_listen,
        "license": "GPL-3.0-or-later",
        "repository": "https://github.com/itsmrma/scrobbl-rs",
    })))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Control {
    pub action: Action,
    pub confirmed: bool,
}
pub async fn control(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<Control>,
) -> Result<Response> {
    auth::require_write(&state, &headers).await?;
    if !form.confirmed || form.action == Action::Running {
        return Err(AppError::BadRequest(
            "Confirm restart or stop explicitly.".into(),
        ));
    }
    state.application.action.send_if_modified(|current| {
        if *current == Action::Running {
            *current = form.action;
            true
        } else {
            false
        }
    });
    if *state.application.action.borrow() != form.action {
        return Err(AppError::Conflict(
            "Another application action is already in progress.".into(),
        ));
    }
    Ok((StatusCode::ACCEPTED, Json(json!({"accepted":true}))).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gravatar_url_normalizes_and_hashes_sha256() {
        assert_eq!(
            gravatar_url("  User@Example.COM "),
            format!(
                "https://gravatar.com/avatar/{}?s=256&d=404",
                auth::digest("user@example.com")
            )
        );
    }

    #[test]
    fn validate_profile_email_rejects_invalid_addresses() {
        assert_eq!(validate_profile_email(None).unwrap(), None);
        assert_eq!(validate_profile_email(Some("   ")).unwrap(), None);
        assert_eq!(
            validate_profile_email(Some(" a@b.com ")).unwrap(),
            Some("a@b.com".to_string())
        );
        assert!(validate_profile_email(Some("not-an-email")).is_err());
        assert!(validate_profile_email(Some("a@localhost")).is_err());
        assert!(validate_profile_email(Some("a b@example.com")).is_err());
    }
}
