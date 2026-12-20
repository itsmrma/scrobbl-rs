//! Streamable HTTP MCP transport (`2025-03-26`, JSON-RPC 2.0) at `/mcp`.

use crate::{
    AppState, auth,
    mcp::{MCP_PROTOCOL_VERSION, McpScope, SUPPORTED_PROTOCOL_VERSIONS, prompts, resources, tools},
};
use axum::{
    body::Bytes,
    extract::State,
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use sqlx::Row;

const MAX_BATCH_SIZE: usize = 20;
const LAST_USED_UPDATE_INTERVAL_MS: i64 = 60_000;
const SESSION_HEADER: &str = "mcp-session-id";

const SERVER_INSTRUCTIONS: &str = "scrobbl.rs is a private, single-owner music listening archive. \
Counting rules: plays count in statistics at 30 seconds (30,000 ms) or longer of actual playback; \
shorter plays remain archived and searchable (status='short' or 'all'). Listening time distinguishes \
'actual' (measured by source), 'estimated' (derived from track length), and 'unknown' (null, never zero). \
Timestamps are stored in UTC Unix milliseconds; dates/weeks/hours follow each listen's assigned calendar. \
Use search_library to resolve entity IDs before calling entity-scoped tools. Use get_playback_context_stats \
for questions about devices, countries, skips, shuffle, offline, or playback start/end reasons. \
Use get_discoveries to find artists/albums/tracks heard for the first time in a period. \
Use compare_periods to compare two periods or custom date ranges.";

pub struct AuthenticatedToken {
    pub id: String,
    pub digest: String,
    pub scope: McpScope,
}

fn json_response(status: StatusCode, payload: Value, session_id: Option<&str>) -> Response {
    let mut response = (
        status,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        payload.to_string(),
    )
        .into_response();
    if let Some(sid) = session_id
        && let Ok(val) = HeaderValue::from_str(sid)
    {
        response
            .headers_mut()
            .insert(HeaderName::from_static(SESSION_HEADER), val);
    }
    response
}

fn rpc_error_value(id: Value, code: i64, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message
        }
    })
}

fn unauthorized_response(message: &str) -> Response {
    let mut response = json_response(
        StatusCode::UNAUTHORIZED,
        rpc_error_value(Value::Null, -32000, message),
        None,
    );
    response.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static(r#"Bearer realm="scrobbl.rs MCP""#),
    );
    response
}

fn extract_bearer_token(headers: &HeaderMap) -> Option<&str> {
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let header_value = values.next()?;
    if values.next().is_some() {
        return None;
    }
    let raw = header_value.to_str().ok()?.trim();
    let token = raw
        .strip_prefix("Bearer ")
        .or_else(|| raw.strip_prefix("bearer "))?
        .trim();
    if token.is_empty() || token.len() > 256 || token.chars().any(char::is_whitespace) {
        return None;
    }
    Some(token)
}

async fn authenticate_mcp(
    state: &AppState,
    headers: &HeaderMap,
) -> std::result::Result<AuthenticatedToken, Box<Response>> {
    let Some(raw_token) = extract_bearer_token(headers) else {
        return Err(Box::new(unauthorized_response(
            "Missing or invalid Bearer token. Send Authorization: Bearer <token>.",
        )));
    };
    if !state.mcp.check_auth_failure_rate().await {
        return Err(Box::new(json_response(
            StatusCode::TOO_MANY_REQUESTS,
            rpc_error_value(
                Value::Null,
                -32004,
                "Too many failed authentication attempts. Wait a minute and try again.",
            ),
            None,
        )));
    }
    let digest = auth::digest(raw_token);
    let now = auth::now_ms();
    let row = match sqlx::query(
        "SELECT id, digest, scope, expires_at_ms, last_used_at_ms FROM mcp_tokens WHERE digest = ?",
    )
    .bind(&digest)
    .fetch_optional(&state.private_db)
    .await
    {
        Ok(row) => row,
        Err(_) => {
            return Err(Box::new(json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                rpc_error_value(Value::Null, -32603, "Internal server error."),
                None,
            )));
        }
    };
    let Some(row) = row else {
        state.mcp.record_auth_failure().await;
        return Err(Box::new(unauthorized_response("Invalid MCP access token.")));
    };
    let expires_at_ms: Option<i64> = row.get("expires_at_ms");
    if expires_at_ms.is_some_and(|exp| exp <= now) {
        state.mcp.record_auth_failure().await;
        return Err(Box::new(unauthorized_response(
            "MCP access token has expired.",
        )));
    }
    let (enabled, privacy_accepted, _) =
        match crate::mcp::read_enabled_and_privacy(&state.read_db).await {
            Ok(res) => res,
            Err(_) => {
                return Err(Box::new(json_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    rpc_error_value(Value::Null, -32603, "Internal server error."),
                    None,
                )));
            }
        };
    if !enabled || !privacy_accepted {
        return Err(Box::new(json_response(
            StatusCode::FORBIDDEN,
            rpc_error_value(
                Value::Null,
                -32001,
                "MCP server is disabled. Enable it in Settings -> MCP server after accepting the privacy notice.",
            ),
            None,
        )));
    }
    if !state.mcp.check_token_rate(&digest).await {
        return Err(Box::new(json_response(
            StatusCode::TOO_MANY_REQUESTS,
            rpc_error_value(
                Value::Null,
                -32004,
                "Rate limit exceeded for this MCP access token.",
            ),
            None,
        )));
    }
    let id: String = row.get("id");
    let scope_raw: String = row.get("scope");
    let last_used_at_ms: Option<i64> = row.get("last_used_at_ms");
    if last_used_at_ms.is_none_or(|prev| now.saturating_sub(prev) >= LAST_USED_UPDATE_INTERVAL_MS) {
        let _ = sqlx::query("UPDATE mcp_tokens SET last_used_at_ms = ? WHERE id = ?")
            .bind(now)
            .bind(&id)
            .execute(&state.private_db)
            .await;
    }
    Ok(AuthenticatedToken {
        id,
        digest,
        scope: McpScope::from_db(&scope_raw),
    })
}

pub async fn handle_get(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(response) = authenticate_mcp(&state, &headers).await {
        return *response;
    }
    let mut response = json_response(
        StatusCode::METHOD_NOT_ALLOWED,
        rpc_error_value(
            Value::Null,
            -32000,
            "SSE streaming is not offered on GET /mcp. Send JSON-RPC POST requests.",
        ),
        None,
    );
    response
        .headers_mut()
        .insert(header::ALLOW, HeaderValue::from_static("POST, DELETE"));
    response
}

pub async fn handle_delete(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let token = match authenticate_mcp(&state, &headers).await {
        Ok(token) => token,
        Err(response) => return *response,
    };
    let Some(session_id) = headers.get(SESSION_HEADER).and_then(|v| v.to_str().ok()) else {
        return json_response(
            StatusCode::BAD_REQUEST,
            rpc_error_value(Value::Null, -32600, "Missing Mcp-Session-Id header."),
            None,
        );
    };
    if state.mcp.delete_session(session_id, &token.digest).await {
        StatusCode::NO_CONTENT.into_response()
    } else {
        json_response(
            StatusCode::NOT_FOUND,
            rpc_error_value(Value::Null, -32000, "MCP session not found."),
            None,
        )
    }
}

pub async fn handle_post(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let token = match authenticate_mcp(&state, &headers).await {
        Ok(token) => token,
        Err(response) => return *response,
    };
    // Drain in-flight MCP calls before archive restore activation.
    let _read_gate = state.storage.requests.read().await;
    let payload: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => {
            return json_response(
                StatusCode::BAD_REQUEST,
                rpc_error_value(Value::Null, -32700, "Parse error: invalid JSON."),
                None,
            );
        }
    };

    let provided_session = headers
        .get(SESSION_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);

    match payload {
        Value::Object(_) => {
            let method = payload.get("method").and_then(Value::as_str);
            if method != Some("initialize")
                && let Some(ref sid) = provided_session
                && !state.mcp.validate_session(sid, &token.digest).await
            {
                return json_response(
                    StatusCode::NOT_FOUND,
                    rpc_error_value(Value::Null, -32000, "MCP session not found or expired."),
                    None,
                );
            }
            let (resp, new_session_id) = dispatch_single(&state, &token, payload).await;
            match resp {
                Some(value) => json_response(StatusCode::OK, value, new_session_id.as_deref()),
                None => StatusCode::ACCEPTED.into_response(),
            }
        }
        Value::Array(items) => {
            if items.is_empty() {
                return json_response(
                    StatusCode::BAD_REQUEST,
                    rpc_error_value(Value::Null, -32600, "Invalid Request: empty batch."),
                    None,
                );
            }
            if items.len() > MAX_BATCH_SIZE {
                return json_response(
                    StatusCode::BAD_REQUEST,
                    rpc_error_value(
                        Value::Null,
                        -32600,
                        "Invalid Request: batch exceeds maximum size of 20.",
                    ),
                    None,
                );
            }
            if let Some(ref sid) = provided_session {
                let has_non_init = items
                    .iter()
                    .any(|item| item.get("method").and_then(Value::as_str) != Some("initialize"));
                if has_non_init && !state.mcp.validate_session(sid, &token.digest).await {
                    return json_response(
                        StatusCode::NOT_FOUND,
                        rpc_error_value(Value::Null, -32000, "MCP session not found or expired."),
                        None,
                    );
                }
            }
            let mut responses = Vec::new();
            let mut new_session_id = None;
            for item in items {
                let (resp, created_sid) = dispatch_single(&state, &token, item).await;
                if created_sid.is_some() {
                    new_session_id = created_sid;
                }
                if let Some(val) = resp {
                    responses.push(val);
                }
            }
            if responses.is_empty() {
                StatusCode::ACCEPTED.into_response()
            } else {
                json_response(
                    StatusCode::OK,
                    Value::Array(responses),
                    new_session_id.as_deref(),
                )
            }
        }
        _ => json_response(
            StatusCode::BAD_REQUEST,
            rpc_error_value(
                Value::Null,
                -32600,
                "Invalid Request: expected JSON-RPC object or array.",
            ),
            None,
        ),
    }
}

async fn dispatch_single(
    state: &AppState,
    token: &AuthenticatedToken,
    message: Value,
) -> (Option<Value>, Option<String>) {
    let Some(obj) = message.as_object() else {
        return (
            Some(rpc_error_value(
                Value::Null,
                -32600,
                "Invalid Request: message must be an object.",
            )),
            None,
        );
    };
    let jsonrpc = obj.get("jsonrpc").and_then(Value::as_str);
    let id = obj.get("id").cloned();
    let method = obj.get("method").and_then(Value::as_str);
    if jsonrpc != Some("2.0") || method.is_none() {
        return (
            Some(rpc_error_value(
                id.unwrap_or(Value::Null),
                -32600,
                "Invalid Request: expected jsonrpc '2.0' and string method.",
            )),
            None,
        );
    }
    let method = method.unwrap_or_default();
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifications carry no `id` and expect no JSON-RPC response body.
    if id.is_none() {
        return (None, None);
    }
    let id = id.unwrap_or(Value::Null);

    match method {
        "initialize" => {
            let requested = params.get("protocolVersion").and_then(Value::as_str);
            let negotiated = requested
                .filter(|v| SUPPORTED_PROTOCOL_VERSIONS.contains(v))
                .unwrap_or(MCP_PROTOCOL_VERSION);
            let session_id = state.mcp.create_session(token.digest.clone()).await;
            let result = json!({
                "protocolVersion": negotiated,
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false },
                    "prompts": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "scrobbl.rs",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": SERVER_INSTRUCTIONS
            });
            (
                Some(json!({ "jsonrpc": "2.0", "id": id, "result": result })),
                Some(session_id),
            )
        }
        "ping" => (
            Some(json!({ "jsonrpc": "2.0", "id": id, "result": {} })),
            None,
        ),
        "tools/list" => {
            let list = tools::list_tools(token.scope);
            (
                Some(json!({ "jsonrpc": "2.0", "id": id, "result": { "tools": list } })),
                None,
            )
        }
        "tools/call" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return (
                    Some(rpc_error_value(
                        id,
                        -32602,
                        "Missing required string parameter 'name'.",
                    )),
                    None,
                );
            };
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if !arguments.is_object() {
                return (
                    Some(rpc_error_value(
                        id,
                        -32602,
                        "Parameter 'arguments' must be an object.",
                    )),
                    None,
                );
            }
            if !tools::tool_exists(name) {
                return (
                    Some(rpc_error_value(
                        id,
                        -32601,
                        &format!("Unknown tool '{name}'."),
                    )),
                    None,
                );
            }
            if tools::is_write_tool(name) && !token.scope.allows_write() {
                return (
                    Some(rpc_error_value(
                        id,
                        -32003,
                        "Insufficient token scope: this tool requires a 'read_write' MCP token.",
                    )),
                    None,
                );
            }
            let result = tools::call_tool(state, name, arguments).await;
            (
                Some(json!({ "jsonrpc": "2.0", "id": id, "result": result })),
                None,
            )
        }
        "resources/list" => (
            Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "resources": resources::list_resources() }
            })),
            None,
        ),
        "resources/templates/list" => (
            Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "resourceTemplates": resources::list_resource_templates() }
            })),
            None,
        ),
        "resources/read" => {
            let Some(uri) = params.get("uri").and_then(Value::as_str) else {
                return (
                    Some(rpc_error_value(
                        id,
                        -32602,
                        "Missing required string parameter 'uri'.",
                    )),
                    None,
                );
            };
            match resources::read_resource(state, uri).await {
                Ok(contents) => (
                    Some(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "contents": contents }
                    })),
                    None,
                ),
                Err((code, msg)) => (Some(rpc_error_value(id, code, &msg)), None),
            }
        }
        "prompts/list" => (
            Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "prompts": prompts::list_prompts() }
            })),
            None,
        ),
        "prompts/get" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return (
                    Some(rpc_error_value(
                        id,
                        -32602,
                        "Missing required string parameter 'name'.",
                    )),
                    None,
                );
            };
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match prompts::get_prompt(name, &arguments) {
                Ok(result) => (
                    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result })),
                    None,
                ),
                Err((code, msg)) => (Some(rpc_error_value(id, code, &msg)), None),
            }
        }
        other => (
            Some(rpc_error_value(
                id,
                -32601,
                &format!("Method not found: '{other}'."),
            )),
            None,
        ),
    }
}
