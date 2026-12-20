//! Streamable HTTP MCP (Model Context Protocol) server for connecting external AI agents.
//!
//! Disabled by default until the owner explicitly accepts the privacy disclosure
//! in Settings → MCP server. Access tokens are stored only as SHA-256 hex digests
//! in `private/auth.db` (`mcp_tokens`), excluded from portable backups and exports.

pub mod prompts;
pub mod protocol;
pub mod queries;
pub mod resources;
pub mod tools;

use crate::{
    AppState, auth, db,
    error::{AppError, Result},
};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use ts_rs::TS;

pub const MCP_PRIVACY_VERSION: &str = "2026-12";
pub const MCP_PROTOCOL_VERSION: &str = "2025-03-26";
pub const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-03-26", "2025-06-18", "2024-11-05"];
pub const MAX_TOKENS: i64 = 32;
pub const MAX_SESSIONS: usize = 128;
pub const SESSION_TTL_MS: i64 = 24 * 3_600_000;
pub const TOKEN_RATE_LIMIT_PER_MINUTE: usize = 120;
pub const AUTH_FAIL_LIMIT_PER_MINUTE: usize = 20;
const TOKEN_PREFIX_LABEL: &str = "scrobbl_mcp_";
const SETTING_ENABLED: &str = "mcp_enabled";
const SETTING_PRIVACY_VERSION: &str = "mcp_privacy_accepted_version";
const SETTING_PRIVACY_AT_MS: &str = "mcp_privacy_accepted_at_ms";

#[derive(Clone, Debug)]
pub struct McpSession {
    pub token_digest: String,
    pub created_at_ms: i64,
    pub last_seen_ms: i64,
}

#[derive(Clone, Default)]
pub struct McpState {
    sessions: Arc<Mutex<HashMap<String, McpSession>>>,
    auth_failures: Arc<Mutex<VecDeque<Instant>>>,
    token_requests: Arc<Mutex<HashMap<String, VecDeque<Instant>>>>,
}

impl McpState {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn clear_all_sessions(&self) {
        self.sessions.lock().await.clear();
        self.token_requests.lock().await.clear();
    }

    pub async fn evict_sessions_for_digest(&self, digest: &str) {
        self.sessions
            .lock()
            .await
            .retain(|_, session| session.token_digest != digest);
        self.token_requests.lock().await.remove(digest);
    }

    pub async fn create_session(&self, token_digest: String) -> String {
        let now = auth::now_ms();
        let session_id = auth::random_secret();
        let mut sessions = self.sessions.lock().await;
        sessions.retain(|_, s| now.saturating_sub(s.last_seen_ms) < SESSION_TTL_MS);
        while sessions.len() >= MAX_SESSIONS {
            let oldest = sessions
                .iter()
                .min_by_key(|(_, s)| s.last_seen_ms)
                .map(|(k, _)| k.clone());
            if let Some(key) = oldest {
                sessions.remove(&key);
            } else {
                break;
            }
        }
        sessions.insert(
            session_id.clone(),
            McpSession {
                token_digest,
                created_at_ms: now,
                last_seen_ms: now,
            },
        );
        session_id
    }

    pub async fn validate_session(&self, session_id: &str, token_digest: &str) -> bool {
        let now = auth::now_ms();
        let mut sessions = self.sessions.lock().await;
        sessions.retain(|_, s| now.saturating_sub(s.last_seen_ms) < SESSION_TTL_MS);
        let Some(session) = sessions.get_mut(session_id) else {
            return false;
        };
        if !constant_time_eq(&session.token_digest, token_digest) {
            return false;
        }
        session.last_seen_ms = now;
        true
    }

    pub async fn delete_session(&self, session_id: &str, token_digest: &str) -> bool {
        let mut sessions = self.sessions.lock().await;
        let matches = sessions
            .get(session_id)
            .is_some_and(|s| constant_time_eq(&s.token_digest, token_digest));
        if matches {
            sessions.remove(session_id);
        }
        matches
    }

    pub async fn check_auth_failure_rate(&self) -> bool {
        let now = Instant::now();
        let window = Duration::from_secs(60);
        let mut failures = self.auth_failures.lock().await;
        while failures
            .front()
            .is_some_and(|t| now.duration_since(*t) >= window)
        {
            failures.pop_front();
        }
        failures.len() < AUTH_FAIL_LIMIT_PER_MINUTE
    }

    pub async fn record_auth_failure(&self) {
        let now = Instant::now();
        let window = Duration::from_secs(60);
        let mut failures = self.auth_failures.lock().await;
        while failures
            .front()
            .is_some_and(|t| now.duration_since(*t) >= window)
        {
            failures.pop_front();
        }
        failures.push_back(now);
    }

    pub async fn check_token_rate(&self, digest: &str) -> bool {
        let now = Instant::now();
        let window = Duration::from_secs(60);
        let mut map = self.token_requests.lock().await;
        let queue = map.entry(digest.to_owned()).or_default();
        while queue
            .front()
            .is_some_and(|t| now.duration_since(*t) >= window)
        {
            queue.pop_front();
        }
        if queue.len() >= TOKEN_RATE_LIMIT_PER_MINUTE {
            return false;
        }
        queue.push_back(now);
        true
    }
}

pub(crate) fn constant_time_eq(left: &str, right: &str) -> bool {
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum McpScope {
    Read,
    ReadWrite,
}

impl McpScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::ReadWrite => "read_write",
        }
    }

    pub fn from_db(value: &str) -> Self {
        if value == "read_write" {
            Self::ReadWrite
        } else {
            Self::Read
        }
    }

    pub fn allows_write(self) -> bool {
        matches!(self, Self::ReadWrite)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct McpSettings {
    pub enabled: bool,
    pub privacy_accepted: bool,
    pub privacy_accepted_at_ms: Option<i64>,
    pub privacy_version: String,
    pub endpoint_url: String,
    pub active_tokens: i64,
    pub tool_count: u32,
    pub read_tool_count: u32,
    pub write_tool_count: u32,
    pub resource_count: u32,
    pub prompt_count: u32,
}

#[derive(Debug, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveMcpSettings {
    pub enabled: bool,
    #[serde(default)]
    pub accept_privacy: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct McpTokenSummary {
    pub id: String,
    pub name: String,
    pub prefix: String,
    pub scope: McpScope,
    pub created_at_ms: i64,
    pub last_used_at_ms: Option<i64>,
    pub expires_at_ms: Option<i64>,
    pub expired: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct McpTokenList {
    pub tokens: Vec<McpTokenSummary>,
}

#[derive(Debug, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateMcpToken {
    pub name: String,
    pub scope: McpScope,
    #[serde(default)]
    pub expires_in_days: Option<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct CreatedMcpToken {
    pub token: String,
    pub summary: McpTokenSummary,
}

pub(crate) async fn read_enabled_and_privacy(
    pool: &sqlx::SqlitePool,
) -> Result<(bool, bool, Option<i64>)> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT key, value FROM settings WHERE key IN ('mcp_enabled', 'mcp_privacy_accepted_version', 'mcp_privacy_accepted_at_ms')",
    )
    .fetch_all(pool)
    .await?;
    let mut enabled_flag = false;
    let mut version: Option<String> = None;
    let mut accepted_at_ms: Option<i64> = None;
    for (key, value) in rows {
        match key.as_str() {
            SETTING_ENABLED => enabled_flag = value == "true",
            SETTING_PRIVACY_VERSION => version = Some(value),
            SETTING_PRIVACY_AT_MS => accepted_at_ms = value.parse::<i64>().ok(),
            _ => {}
        }
    }
    let privacy_accepted = version.as_deref() == Some(MCP_PRIVACY_VERSION);
    let enabled = enabled_flag && privacy_accepted;
    Ok((enabled, privacy_accepted, accepted_at_ms))
}

async fn load_settings(state: &AppState) -> Result<McpSettings> {
    let (enabled, privacy_accepted, privacy_accepted_at_ms) =
        read_enabled_and_privacy(&state.read_db).await?;
    let now = auth::now_ms();
    let active_tokens: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM mcp_tokens WHERE expires_at_ms IS NULL OR expires_at_ms > ?",
    )
    .bind(now)
    .fetch_one(&state.private_db)
    .await?;
    let read_tool_count = tools::read_tool_count() as u32;
    let write_tool_count = tools::write_tool_count() as u32;
    Ok(McpSettings {
        enabled,
        privacy_accepted,
        privacy_accepted_at_ms,
        privacy_version: MCP_PRIVACY_VERSION.to_owned(),
        endpoint_url: format!("{}/mcp", state.config.origin()),
        active_tokens,
        tool_count: read_tool_count + write_tool_count,
        read_tool_count,
        write_tool_count,
        resource_count: resources::static_resource_count() as u32,
        prompt_count: prompts::prompt_count() as u32,
    })
}

pub async fn settings_get(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<McpSettings>> {
    auth::session(&state, &headers).await?;
    Ok(Json(load_settings(&state).await?))
}

pub async fn settings_post(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<SaveMcpSettings>,
) -> Result<Json<McpSettings>> {
    auth::require_write(&state, &headers).await?;
    let (_, already_accepted, _) = read_enabled_and_privacy(&state.read_db).await?;
    if form.enabled && !already_accepted && !form.accept_privacy {
        return Err(AppError::BadRequest(
            "You must accept the privacy notice before enabling the MCP server.".into(),
        ));
    }
    let mut tx = state.db.begin().await?;
    if form.accept_privacy && !already_accepted {
        let now = auth::now_ms().to_string();
        db::set_setting(&mut tx, SETTING_PRIVACY_VERSION, MCP_PRIVACY_VERSION).await?;
        db::set_setting(&mut tx, SETTING_PRIVACY_AT_MS, &now).await?;
    }
    db::set_setting(
        &mut tx,
        SETTING_ENABLED,
        if form.enabled { "true" } else { "false" },
    )
    .await?;
    tx.commit().await?;
    if !form.enabled {
        state.mcp.clear_all_sessions().await;
    }
    Ok(Json(load_settings(&state).await?))
}

pub async fn tokens_get(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<McpTokenList>> {
    auth::session(&state, &headers).await?;
    let now = auth::now_ms();
    let rows = sqlx::query(
        "SELECT id, name, prefix, scope, created_at_ms, last_used_at_ms, expires_at_ms \
         FROM mcp_tokens ORDER BY created_at_ms DESC, id DESC",
    )
    .fetch_all(&state.private_db)
    .await?;
    let tokens = rows
        .into_iter()
        .map(|row| {
            let expires_at_ms: Option<i64> = row.get("expires_at_ms");
            let scope: String = row.get("scope");
            McpTokenSummary {
                id: row.get("id"),
                name: row.get("name"),
                prefix: row.get("prefix"),
                scope: McpScope::from_db(&scope),
                created_at_ms: row.get("created_at_ms"),
                last_used_at_ms: row.get("last_used_at_ms"),
                expires_at_ms,
                expired: expires_at_ms.is_some_and(|exp| exp <= now),
            }
        })
        .collect();
    Ok(Json(McpTokenList { tokens }))
}

pub async fn tokens_post(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(form): Json<CreateMcpToken>,
) -> Result<Json<CreatedMcpToken>> {
    auth::require_write(&state, &headers).await?;
    let (_, privacy_accepted, _) = read_enabled_and_privacy(&state.read_db).await?;
    if !privacy_accepted {
        return Err(AppError::BadRequest(
            "You must accept the privacy notice before creating MCP access tokens.".into(),
        ));
    }
    let name = form.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::BadRequest(
            "Choose a token name between 1 and 80 characters.".into(),
        ));
    }
    if let Some(days) = form.expires_in_days
        && !(1..=3650).contains(&days)
    {
        return Err(AppError::BadRequest(
            "Token expiration must be between 1 and 3650 days.".into(),
        ));
    }
    let existing: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM mcp_tokens")
        .fetch_one(&state.private_db)
        .await?;
    if existing >= MAX_TOKENS {
        return Err(AppError::Conflict(format!(
            "Maximum of {MAX_TOKENS} MCP access tokens reached. Revoke an unused token first."
        )));
    }
    let secret_hex = auth::random_secret();
    let raw_token = format!("{TOKEN_PREFIX_LABEL}{secret_hex}");
    let digest = auth::digest(&raw_token);
    let prefix = format!(
        "{TOKEN_PREFIX_LABEL}{}",
        secret_hex.get(..8).unwrap_or(&secret_hex)
    );
    let id = db::new_id();
    let now = auth::now_ms();
    let expires_at_ms = form
        .expires_in_days
        .map(|days| now.saturating_add(i64::from(days).saturating_mul(86_400_000)));
    sqlx::query(
        "INSERT INTO mcp_tokens(id, digest, name, prefix, scope, created_at_ms, last_used_at_ms, expires_at_ms) \
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
    )
    .bind(&id)
    .bind(&digest)
    .bind(name)
    .bind(&prefix)
    .bind(form.scope.as_str())
    .bind(now)
    .bind(expires_at_ms)
    .execute(&state.private_db)
    .await?;
    Ok(Json(CreatedMcpToken {
        token: raw_token,
        summary: McpTokenSummary {
            id,
            name: name.to_owned(),
            prefix,
            scope: form.scope,
            created_at_ms: now,
            last_used_at_ms: None,
            expires_at_ms,
            expired: false,
        },
    }))
}

pub async fn token_delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>> {
    auth::require_write(&state, &headers).await?;
    let digest: Option<String> =
        sqlx::query_scalar("DELETE FROM mcp_tokens WHERE id = ? RETURNING digest")
            .bind(&id)
            .fetch_optional(&state.private_db)
            .await?;
    let Some(digest) = digest else {
        return Err(AppError::NotFound);
    };
    state.mcp.evict_sessions_for_digest(&digest).await;
    Ok(Json(serde_json::json!({ "revoked": true })))
}
