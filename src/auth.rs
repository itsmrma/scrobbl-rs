use crate::{
    AppState,
    error::{AppError, Result},
};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::time::{Duration, Instant};

#[cfg(test)]
thread_local! {
    // Tests run on their own harness thread. A thread-local offset lets a test
    // advance the application clock without waiting for real hours, while
    // keeping unrelated tests on the wall clock.
    static CLOCK_OFFSET_MS: std::cell::Cell<i64> = const { std::cell::Cell::new(0) };
}

pub fn now_ms() -> i64 {
    let now = chrono::Utc::now().timestamp_millis();
    #[cfg(test)]
    let now = now + CLOCK_OFFSET_MS.with(std::cell::Cell::get);
    now
}

#[cfg(test)]
pub(crate) fn advance_clock(ms: i64) {
    CLOCK_OFFSET_MS.with(|offset| offset.set(offset.get().saturating_add(ms)));
}
pub fn random_secret() -> String {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    encode_hex(&bytes)
}
pub(crate) fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push(HEX[(byte >> 4) as usize] as char);
        encoded.push(HEX[(byte & 15) as usize] as char);
    }
    encoded
}
pub fn digest(value: &str) -> String {
    encode_hex(&Sha256::digest(value.as_bytes()))
}
fn session_cookies(headers: &HeaderMap) -> Vec<&str> {
    let mut tokens = Vec::new();
    for header_value in headers.get_all(header::COOKIE) {
        let Ok(raw) = header_value.to_str() else {
            continue;
        };
        for part in raw.split(';') {
            if let Some(token) = part.trim().strip_prefix("scrobbl_session=")
                && token.len() == 64
                && token.bytes().all(|b| b.is_ascii_hexdigit())
            {
                tokens.push(token);
            }
        }
    }
    tokens
}

fn constant_time_eq(left: &str, right: &str) -> bool {
    let lb = left.as_bytes();
    let rb = right.as_bytes();
    if lb.len() != rb.len() {
        return false;
    }
    let mut diff = 0_u8;
    for (&a, &b) in lb.iter().zip(rb.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

#[derive(Clone)]
pub struct Session {
    pub digest: String,
    pub csrf: String,
}
pub async fn session(state: &AppState, headers: &HeaderMap) -> Result<Session> {
    // Integration authorization can never fall back to an owner cookie.
    if headers.contains_key(header::AUTHORIZATION) {
        return Err(AppError::Forbidden);
    }
    let tokens = session_cookies(headers);
    if tokens.is_empty() {
        return Err(AppError::Unauthorized);
    }
    let now = now_ms();
    for token in tokens {
        let digest = digest(token);
        if let Some(row) =
            sqlx::query("SELECT csrf FROM sessions WHERE digest = ? AND expires_at_ms > ?")
                .bind(&digest)
                .bind(now)
                .fetch_optional(&state.private_read_db)
                .await?
        {
            return Ok(Session {
                digest,
                csrf: row.get("csrf"),
            });
        }
    }
    Err(AppError::Unauthorized)
}
pub async fn require_write(state: &AppState, headers: &HeaderMap) -> Result<Session> {
    let session = session(state, headers).await?;
    let Some(given) = headers.get("x-csrf-token").and_then(|h| h.to_str().ok()) else {
        return Err(AppError::Forbidden);
    };
    if !constant_time_eq(given, &session.csrf) {
        return Err(AppError::Forbidden);
    }
    Ok(session)
}
async fn new_session(state: &AppState) -> Result<Response> {
    let token = random_secret();
    let csrf = random_secret();
    let mut tx = state.private_db.begin().await?;
    sqlx::query("DELETE FROM sessions WHERE expires_at_ms <= ?")
        .bind(now_ms())
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO sessions(digest, csrf, expires_at_ms) VALUES (?, ?, ?)")
        .bind(digest(&token))
        .bind(&csrf)
        .bind(now_ms() + 7 * 86_400_000)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "DELETE FROM sessions WHERE digest NOT IN (SELECT digest FROM sessions ORDER BY expires_at_ms DESC LIMIT 64)",
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut response = Json(json!({"authenticated":true,"csrf":csrf})).into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&format!(
            "scrobbl_session={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800{}",
            if state.config.secure_cookies() {
                "; Secure"
            } else {
                ""
            }
        ))
        .map_err(|_| AppError::Internal)?,
    );
    Ok(response)
}
pub async fn status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>> {
    let setup_required = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM owner")
        .fetch_one(&state.private_read_db)
        .await?
        == 0;
    let username: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='owner_username'")
            .fetch_optional(&state.private_read_db)
            .await?;
    match session(&state, &headers).await {
        Ok(s) => Ok(Json(
            json!({"setup_required":setup_required,"authenticated":true,"csrf":s.csrf,"username_required":username.is_some(),"username_setup_required":username.is_none(),"username":username}),
        )),
        Err(AppError::Unauthorized) => Ok(Json(
            json!({"setup_required":setup_required,"authenticated":false,"username_required":username.is_some()}),
        )),
        Err(e) => Err(e),
    }
}
#[derive(Deserialize)]
pub struct PasswordForm {
    pub password: String,
    pub username: Option<String>,
}
fn validate_username(username: &str) -> Result<&str> {
    let username = username.trim();
    if !(3..=40).contains(&username.len())
        || !username
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err(AppError::BadRequest(
            "Choose a username of 3–40 letters, numbers, dots, underscores or hyphens.".into(),
        ));
    }
    Ok(username)
}
pub fn validate_password(password: &str, username: Option<&str>) -> Result<()> {
    if password.chars().count() < 8 || password.len() > 1024 {
        return Err(AppError::BadRequest(
            "Choose a password of at least 8 characters (maximum 1024 bytes).".into(),
        ));
    }
    if !password.chars().any(char::is_alphabetic)
        || !password.chars().any(char::is_numeric)
        || !password
            .chars()
            .any(|c| !c.is_alphanumeric() && !c.is_whitespace())
    {
        return Err(AppError::BadRequest(
            "Include at least one letter, one number and one special character.".into(),
        ));
    }
    let compact: String = password
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    let lower = password.to_lowercase();
    let sequential = [
        "abcdefghijklmnopqrstuvwxyz",
        "0123456789",
        "qwertyuiop",
        "asdfghjkl",
        "zxcvbnm",
    ]
    .iter()
    .any(|sequence| {
        [sequence.to_string(), sequence.chars().rev().collect()]
            .iter()
            .any(|order| {
                order
                    .as_bytes()
                    .windows(3)
                    .any(|part| std::str::from_utf8(part).is_ok_and(|s| lower.contains(s)))
            })
    });
    let chars: Vec<_> = password.chars().collect();
    let repeats = (1..=4).any(|n| {
        chars.len().is_multiple_of(n) && chars.iter().enumerate().all(|(i, c)| *c == chars[i % n])
    });
    let account_password = username.is_some_and(|u| {
        let u: String = u
            .chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect();
        [u.clone(), format!("{u}password"), format!("{u}123456789")].contains(&compact)
    });
    if sequential || repeats || account_password {
        return Err(AppError::BadRequest(
            "Use a password without sequences or repeating patterns, different from your username."
                .into(),
        ));
    }
    Ok(())
}
#[derive(Deserialize)]
pub struct UsernameForm {
    pub username: String,
}
pub async fn set_username(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<UsernameForm>,
) -> Result<Json<serde_json::Value>> {
    require_write(&state, &headers).await?;
    let username = validate_username(&form.username)?;
    let result =
        sqlx::query("INSERT OR IGNORE INTO settings(key,value) VALUES('owner_username',?)")
            .bind(username)
            .execute(&state.private_db)
            .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "A username is already configured. Sign in with that username.".into(),
        ));
    }
    Ok(Json(json!({"saved":true})))
}
/// Per-minute allowance for sign-in and owner-setup attempts. A personal
/// server defaults to a strict 8; automated test harnesses raise it because
/// isolated browser contexts sign in several times per minute on one process.
fn login_attempt_allowance() -> usize {
    static ALLOWANCE: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *ALLOWANCE.get_or_init(|| {
        std::env::var("SCROBBL_LOGIN_ATTEMPTS_PER_MINUTE")
            .ok()
            .and_then(|value| value.parse().ok())
            .filter(|attempts| *attempts > 0)
            .unwrap_or(8)
    })
}
async fn enforce_rate_limit(
    bucket: &tokio::sync::Mutex<std::collections::VecDeque<Instant>>,
) -> Result<()> {
    let mut attempts = bucket.lock().await;
    let now = Instant::now();
    while attempts
        .front()
        .is_some_and(|t| now.duration_since(*t) >= Duration::from_secs(60))
    {
        attempts.pop_front();
    }
    if attempts.len() >= login_attempt_allowance() {
        return Err(AppError::TooManyRequests);
    }
    attempts.push_back(now);
    Ok(())
}

pub(crate) async fn rate_limit(state: &AppState) -> Result<()> {
    enforce_rate_limit(&state.login_attempts).await
}

pub(crate) async fn rate_limit_password(state: &AppState) -> Result<()> {
    enforce_rate_limit(&state.password_attempts).await
}
pub async fn setup(
    State(state): State<AppState>,
    Json(form): Json<PasswordForm>,
) -> Result<Response> {
    rate_limit(&state).await?;
    let username = validate_username(form.username.as_deref().unwrap_or(""))?.to_owned();
    validate_password(&form.password, Some(&username))?;
    let hash = tokio::task::spawn_blocking(move || {
        Argon2::default()
            .hash_password(form.password.as_bytes())
            .map(|v| v.to_string())
            .map_err(|_| AppError::Internal)
    })
    .await
    .map_err(|_| AppError::Internal)??;
    let mut tx = state.private_db.begin().await?;
    let result = sqlx::query(
        "INSERT OR IGNORE INTO owner(id, password_hash, created_at_ms) VALUES (1, ?, ?)",
    )
    .bind(hash)
    .bind(now_ms())
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "The owner password is already configured. Please sign in.".into(),
        ));
    }
    sqlx::query("INSERT INTO settings(key,value) VALUES('owner_username',?)")
        .bind(username)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    new_session(&state).await
}
fn invalid_credentials(has_username: bool) -> AppError {
    AppError::InvalidCredentials(
        if has_username {
            "Invalid username or password."
        } else {
            "Invalid password. Check your password and try again."
        }
        .into(),
    )
}
pub async fn login(
    State(state): State<AppState>,
    Json(form): Json<PasswordForm>,
) -> Result<Response> {
    rate_limit(&state).await?;
    let username: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='owner_username'")
            .fetch_optional(&state.private_db)
            .await?;
    let has_username = username.is_some();
    if form.password.len() > 1024 {
        return Err(invalid_credentials(has_username));
    }
    let hash: Option<String> = sqlx::query_scalar("SELECT password_hash FROM owner WHERE id = 1")
        .fetch_optional(&state.private_db)
        .await?;
    let hash = hash.ok_or_else(|| invalid_credentials(has_username))?;
    let username_valid = username.as_deref().is_none_or(|u| {
        form.username
            .as_deref()
            .is_some_and(|given| given.trim().eq_ignore_ascii_case(u))
    });
    let valid = tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash).is_ok_and(|hash| {
            Argon2::default()
                .verify_password(form.password.as_bytes(), &hash)
                .is_ok()
        })
    })
    .await
    .map_err(|_| AppError::Internal)?;
    if !valid || !username_valid {
        return Err(invalid_credentials(has_username));
    }
    new_session(&state).await
}
pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Result<Response> {
    let s = require_write(&state, &headers).await?;
    let mut tx = state.private_db.begin().await?;
    sqlx::query("DELETE FROM oauth_states WHERE session_digest = ?")
        .bind(&s.digest)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE digest = ?")
        .bind(s.digest)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let mut response = Json(json!({"ok":true})).into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&format!(
            "scrobbl_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0{}",
            if state.config.secure_cookies() {
                "; Secure"
            } else {
                ""
            }
        ))
        .map_err(|_| AppError::Internal)?,
    );
    Ok(response)
}
