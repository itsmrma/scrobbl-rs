#![allow(clippy::unwrap_used, clippy::disallowed_methods)]

use axum::{
    Router,
    body::Body,
    http::{HeaderMap, Request, StatusCode},
};
use http_body_util::BodyExt;
use scrobbl_rs::{AppState, config::Config, db, web};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn setup_app() -> (tempfile::TempDir, AppState, Router, String, String) {
    let dir = tempfile::tempdir().unwrap();
    let store = db::open(dir.path()).await.unwrap();
    let config = Config {
        port: 3210,
        bind_ip: "127.0.0.1".parse().unwrap(),
        external_origin: None,
        data_dir: dir.path().into(),
        sync_seconds: 120,
        now_playing_seconds: 30,
        import_limits: Default::default(),
        api_snapshot_limits: Default::default(),
        env_client_id: None,
        env_client_secret: None,
    };
    let state = AppState::new(store, config);
    let app = web::router(state.clone());

    let (_, headers, setup) = http_json(
        &app,
        "POST",
        "/api/setup",
        &[
            ("host", "127.0.0.1:3210"),
            ("origin", "http://127.0.0.1:3210"),
        ],
        json!({"username":"owner","password":"MCP integration test password 7!"}),
    )
    .await;
    let cookie = headers["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let csrf = setup["csrf"].as_str().unwrap().to_owned();
    (dir, state, app, cookie, csrf)
}

async fn http_json(
    app: &Router,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Value,
) -> (StatusCode, HeaderMap, Value) {
    let mut builder = Request::builder().method(method).uri(path);
    let has_ct = headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("content-type"));
    if !has_ct && method != "GET" && method != "DELETE" {
        builder = builder.header("content-type", "application/json");
    }
    for (k, v) in headers {
        builder = builder.header(*k, *v);
    }
    let body_bytes = if method == "GET" || method == "DELETE" {
        Body::empty()
    } else {
        Body::from(body.to_string())
    };
    let res = app
        .clone()
        .oneshot(builder.body(body_bytes).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let res_headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, res_headers, value)
}

async fn seed_spotify_history(state: &AppState) {
    let rows = json!([
        {
            "ts": "2025-05-10T18:30:00Z",
            "ms_played": 210000,
            "master_metadata_track_name": "Usseewa",
            "master_metadata_album_artist_name": "Ado",
            "master_metadata_album_album_name": "Kyougen",
            "spotify_track_uri": "spotify:track:1111111111111111111111",
            "platform": "iOS 17.5 (iPhone15,2)",
            "conn_country": "IT",
            "reason_start": "playbtn",
            "reason_end": "trackdone",
            "shuffle": false,
            "skipped": false,
            "offline": false
        },
        {
            "ts": "2025-05-10T18:35:00Z",
            "ms_played": 45000,
            "master_metadata_track_name": "Odo",
            "master_metadata_album_artist_name": "Ado",
            "master_metadata_album_album_name": "Kyougen",
            "spotify_track_uri": "spotify:track:2222222222222222222222",
            "platform": "iOS 17.5 (iPhone15,2)",
            "conn_country": "IT",
            "reason_start": "fwdbtn",
            "reason_end": "fwdbtn",
            "shuffle": true,
            "skipped": true,
            "offline": false
        },
        {
            "ts": "2024-05-10T10:00:00Z",
            "ms_played": 180000,
            "master_metadata_track_name": "Midnight Song",
            "master_metadata_album_artist_name": "Harbor Lights",
            "master_metadata_album_album_name": "Low Tide",
            "spotify_track_uri": "spotify:track:3333333333333333333333",
            "platform": "windows",
            "conn_country": "US",
            "reason_start": "trackdone",
            "reason_end": "trackdone",
            "shuffle": false,
            "skipped": false,
            "offline": true
        }
    ]);
    let json_bytes = serde_json::to_vec(&rows).unwrap();
    let limits = scrobbl_rs::imports::ImportLimits::default();
    let job_id = state
        .storage
        .enqueue(
            "spotify_import",
            None,
            Some("mcp-fixture.json"),
            &json!(limits),
        )
        .await
        .unwrap();
    let file_id = state
        .storage
        .receive(&mut json_bytes.as_slice(), limits.upload_bytes)
        .await
        .unwrap();
    sqlx::query("INSERT INTO job_inputs(job_id,ordinal,file_id,filename) VALUES(?,1,?,?)")
        .bind(&job_id)
        .bind(file_id)
        .bind("mcp-fixture.json")
        .execute(&state.storage.writer)
        .await
        .unwrap();
    let lease = state
        .storage
        .claim("spotify_import")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(lease.id, job_id);
    scrobbl_rs::import_worker::run(&state.storage, lease)
        .await
        .unwrap();
}

#[tokio::test]
async fn mcp_privacy_gate_security_scopes_and_session_lifecycle() {
    let (_dir, state, app, cookie, csrf) = setup_app().await;
    let owner = [
        ("host", "127.0.0.1:3210"),
        ("origin", "http://127.0.0.1:3210"),
        ("cookie", cookie.as_str()),
        ("x-csrf-token", csrf.as_str()),
    ];

    // 1. Starts disabled without privacy consent.
    let (status, _, settings) =
        http_json(&app, "GET", "/api/v1/mcp/settings", &owner, json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings["enabled"], false);
    assert_eq!(settings["privacy_accepted"], false);
    assert_eq!(settings["tool_count"], 23);

    // 2. Enabling without privacy consent is refused.
    let (status, _, err) = http_json(
        &app,
        "POST",
        "/api/v1/mcp/settings",
        &owner,
        json!({"enabled": true}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(err["error"].as_str().unwrap().contains("privacy"));

    // 3. Minting a token before privacy consent is refused.
    let (status, _, _) = http_json(
        &app,
        "POST",
        "/api/v1/mcp/tokens",
        &owner,
        json!({"name": "Early", "scope": "read"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 4. Accept privacy and enable MCP.
    let (status, _, settings) = http_json(
        &app,
        "POST",
        "/api/v1/mcp/settings",
        &owner,
        json!({"enabled": true, "accept_privacy": true}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings["enabled"], true);
    assert_eq!(settings["privacy_accepted"], true);

    // 5. Create read-only token and verify GET never exposes plaintext secret.
    let (status, _, created) = http_json(
        &app,
        "POST",
        "/api/v1/mcp/tokens",
        &owner,
        json!({"name": "Reader", "scope": "read", "expires_in_days": 30}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let read_token = created["token"].as_str().unwrap().to_owned();
    let read_token_id = created["summary"]["id"].as_str().unwrap().to_owned();
    assert!(read_token.starts_with("scrobbl_mcp_"));
    let bearer_read = format!("Bearer {read_token}");

    let (status, _, listed) = http_json(&app, "GET", "/api/v1/mcp/tokens", &owner, json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!listed.to_string().contains(&read_token));

    // 6. Owner /api/* routes still unconditionally reject Authorization header.
    let (status, _, _) = http_json(
        &app,
        "GET",
        "/api/v1/preferences",
        &[
            ("host", "127.0.0.1:3210"),
            ("cookie", cookie.as_str()),
            ("authorization", bearer_read.as_str()),
        ],
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // 7. /mcp rejects owner cookie alone (no Bearer token).
    let (status, headers, _) = http_json(
        &app,
        "POST",
        "/mcp",
        &[("host", "127.0.0.1:3210"), ("cookie", cookie.as_str())],
        json!({"jsonrpc":"2.0","id":1,"method":"ping"}),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(
        headers["www-authenticate"]
            .to_str()
            .unwrap()
            .contains("Bearer")
    );

    // 8. /mcp rejects wrong Host and cross-origin Origin.
    let (status, _, _) = http_json(
        &app,
        "POST",
        "/mcp",
        &[
            ("host", "evil.example"),
            ("authorization", bearer_read.as_str()),
        ],
        json!({"jsonrpc":"2.0","id":1,"method":"ping"}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, _, _) = http_json(
        &app,
        "POST",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("origin", "https://evil.example"),
            ("authorization", bearer_read.as_str()),
        ],
        json!({"jsonrpc":"2.0","id":1,"method":"ping"}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // 9. GET /mcp returns 405 with Allow: POST, DELETE.
    let (status, headers, _) = http_json(
        &app,
        "GET",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("authorization", bearer_read.as_str()),
        ],
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(headers["allow"], "POST, DELETE");

    // 10. Initialize session, verify session header, ping, read-only tools/list & write denial.
    let (status, headers, init) = http_json(
        &app,
        "POST",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("authorization", bearer_read.as_str()),
        ],
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
    let session_id = headers["mcp-session-id"].to_str().unwrap().to_owned();

    // Notification returns 202 Accepted.
    let (status, _, _) = http_json(
        &app,
        "POST",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("authorization", bearer_read.as_str()),
            ("mcp-session-id", session_id.as_str()),
        ],
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);

    // Batch ping + tools/list on read token hides write tools.
    let (status, _, batch) = http_json(
        &app,
        "POST",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("authorization", bearer_read.as_str()),
            ("mcp-session-id", session_id.as_str()),
        ],
        json!([
            {"jsonrpc":"2.0","id":2,"method":"ping"},
            {"jsonrpc":"2.0","id":3,"method":"tools/list"}
        ]),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(batch.as_array().unwrap().len(), 2);
    let tools = batch[1]["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 20);
    assert!(!tools.iter().any(|t| t["name"] == "set_entity_rating"));

    // Read token calling write tool gets -32003.
    let (status, _, denied) = http_json(
        &app,
        "POST",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("authorization", bearer_read.as_str()),
        ],
        json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"tools/call",
            "params":{"name":"set_entity_rating","arguments":{"kind":"artists","id":"x","rating":5}}
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(denied["error"]["code"], -32003);

    // DELETE /mcp closes session; subsequent call with same session ID returns 404.
    let (status, _, _) = http_json(
        &app,
        "DELETE",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("authorization", bearer_read.as_str()),
            ("mcp-session-id", session_id.as_str()),
        ],
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let (status, _, _) = http_json(
        &app,
        "POST",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("authorization", bearer_read.as_str()),
            ("mcp-session-id", session_id.as_str()),
        ],
        json!({"jsonrpc":"2.0","id":5,"method":"ping"}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Disable MCP -> /mcp returns 403 immediately.
    let (status, _, _) = http_json(
        &app,
        "POST",
        "/api/v1/mcp/settings",
        &owner,
        json!({"enabled": false}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, _) = http_json(
        &app,
        "POST",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("authorization", bearer_read.as_str()),
        ],
        json!({"jsonrpc":"2.0","id":6,"method":"ping"}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Re-enable and revoke token -> 401.
    let _ = http_json(
        &app,
        "POST",
        "/api/v1/mcp/settings",
        &owner,
        json!({"enabled": true}),
    )
    .await;
    let (status, _, _) = http_json(
        &app,
        "DELETE",
        &format!("/api/v1/mcp/tokens/{read_token_id}"),
        &owner,
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, _) = http_json(
        &app,
        "POST",
        "/mcp",
        &[
            ("host", "127.0.0.1:3210"),
            ("authorization", bearer_read.as_str()),
        ],
        json!({"jsonrpc":"2.0","id":7,"method":"ping"}),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Pre-boot gate returns 503 + Retry-After: 1 on /mcp.
    let boot = scrobbl_rs::boot::BootManager::new();
    let boot_app = scrobbl_rs::boot::router(boot);
    let (status, headers, _) =
        http_json(&boot_app, "POST", "/mcp", &[], json!({"jsonrpc":"2.0"})).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(headers["retry-after"], "1");

    state.storage.close().await;
}

#[tokio::test]
async fn mcp_all_tools_resources_and_prompts_work_end_to_end() {
    let (_dir, state, app, cookie, csrf) = setup_app().await;
    seed_spotify_history(&state).await;

    let owner = [
        ("host", "127.0.0.1:3210"),
        ("origin", "http://127.0.0.1:3210"),
        ("cookie", cookie.as_str()),
        ("x-csrf-token", csrf.as_str()),
    ];
    let _ = http_json(
        &app,
        "POST",
        "/api/v1/mcp/settings",
        &owner,
        json!({"enabled": true, "accept_privacy": true}),
    )
    .await;
    let (_, _, created) = http_json(
        &app,
        "POST",
        "/api/v1/mcp/tokens",
        &owner,
        json!({"name": "Full", "scope": "read_write"}),
    )
    .await;
    let bearer = format!("Bearer {}", created["token"].as_str().unwrap());
    let mcp_headers = [
        ("host", "127.0.0.1:3210"),
        ("authorization", bearer.as_str()),
    ];

    let call_tool = |name: &str, arguments: Value| {
        let app = app.clone();
        let auth = bearer.clone();
        let name = name.to_owned();
        async move {
            let (status, _, body) = http_json(
                &app,
                "POST",
                "/mcp",
                &[("host", "127.0.0.1:3210"), ("authorization", auth.as_str())],
                json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": { "name": name, "arguments": arguments }
                }),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "tool {name} http status");
            body["result"].clone()
        }
    };

    // 1. tools/list returns all 23 tools for read_write scope.
    let (_, _, list_res) = http_json(
        &app,
        "POST",
        "/mcp",
        &mcp_headers,
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
    )
    .await;
    assert_eq!(list_res["result"]["tools"].as_array().unwrap().len(), 23);

    // 2. Search & resolve Ado ID.
    let search = call_tool("search_library", json!({"query": "Ado", "kind": "artists"})).await;
    assert_eq!(search["isError"], false);
    let ado_id = search["structuredContent"]["artists"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    // 3. Invoke all read tools.
    for (tool, args) in [
        ("get_archive_overview", json!({})),
        ("get_now_playing", json!({})),
        ("get_preferences", json!({})),
        (
            "get_entity_details",
            json!({"kind": "artists", "id": ado_id}),
        ),
        ("get_rankings", json!({"kind": "artists"})),
        ("get_top_rated", json!({})),
        (
            "get_listening_history",
            json!({"platform": "ios", "skipped": true, "include_context": true}),
        ),
        ("get_activity_chart", json!({"grain": "month"})),
        ("get_listening_calendar", json!({"year": 2025})),
        ("get_listening_milestones", json!({"artist_id": ado_id})),
        ("get_listening_patterns", json!({"year": 2025})),
        ("get_discovery_ratio", json!({"year": 2025})),
        ("get_discoveries", json!({"kind": "artists", "year": 2025})),
        (
            "compare_periods",
            json!({
                "from": "2025-01-01",
                "to": "2025-12-31",
                "compare_from": "2024-01-01",
                "compare_to": "2024-12-31",
                "include_top_entities": true
            }),
        ),
        ("get_on_this_day", json!({"month": 5, "day": 10})),
        (
            "get_playback_context_stats",
            json!({"group_by": "artist", "skipped": true}),
        ),
        ("get_name_group", json!({"kind": "artists", "id": ado_id})),
        (
            "get_duplicate_review_status",
            json!({"include_trash": true}),
        ),
        ("get_activities_and_imports", json!({})),
    ] {
        let res = call_tool(tool, args).await;
        assert_eq!(res["isError"], false, "tool {tool} returned error: {res}");
    }

    // Invalid calendar date fails fast with isError=true.
    let bad_date = call_tool("get_on_this_day", json!({"month": 2, "day": 31})).await;
    assert_eq!(bad_date["isError"], true);

    // 4. Write tools preserve sibling fields.
    let r = call_tool(
        "set_entity_rating",
        json!({"kind": "artists", "id": ado_id, "rating": 4.5}),
    )
    .await;
    assert_eq!(r["isError"], false);
    let n = call_tool(
        "set_local_name",
        json!({"kind": "artists", "id": ado_id, "name": "Ado (JP)"}),
    )
    .await;
    assert_eq!(n["isError"], false);
    let details = call_tool(
        "get_entity_details",
        json!({"kind": "artists", "id": ado_id}),
    )
    .await;
    assert_eq!(details["structuredContent"]["rating"], 4.5);
    assert_eq!(details["structuredContent"]["name"], "Ado (JP)");
    assert_eq!(details["structuredContent"]["original_name"], "Ado");

    // Updating rating again preserves local name.
    let r2 = call_tool(
        "set_entity_rating",
        json!({"kind": "artists", "id": ado_id, "rating": 5.0}),
    )
    .await;
    assert_eq!(r2["isError"], false);
    let details2 = call_tool(
        "get_entity_details",
        json!({"kind": "artists", "id": ado_id}),
    )
    .await;
    assert_eq!(details2["structuredContent"]["rating"], 5.0);
    assert_eq!(details2["structuredContent"]["name"], "Ado (JP)");

    // trigger_spotify_sync returns clean error when Spotify is disconnected.
    let sync = call_tool("trigger_spotify_sync", json!({})).await;
    assert_eq!(sync["isError"], true);

    // 5. Resources & resource templates.
    let (_, _, res_list) = http_json(
        &app,
        "POST",
        "/mcp",
        &mcp_headers,
        json!({"jsonrpc":"2.0","id":1,"method":"resources/list"}),
    )
    .await;
    assert_eq!(res_list["result"]["resources"].as_array().unwrap().len(), 5);
    for uri in [
        "scrobbl://overview",
        "scrobbl://now-playing",
        "scrobbl://counting-rules",
        "scrobbl://top-rated",
        "scrobbl://on-this-day",
        &format!("scrobbl://music/artists/{ado_id}"),
    ] {
        let (_, _, rr) = http_json(
            &app,
            "POST",
            "/mcp",
            &mcp_headers,
            json!({"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":uri}}),
        )
        .await;
        assert!(
            rr["result"]["contents"][0]["text"].is_string(),
            "{uri}: {rr}"
        );
    }

    // 6. Prompts.
    let (_, _, p_list) = http_json(
        &app,
        "POST",
        "/mcp",
        &mcp_headers,
        json!({"jsonrpc":"2.0","id":1,"method":"prompts/list"}),
    )
    .await;
    assert_eq!(p_list["result"]["prompts"].as_array().unwrap().len(), 4);
    for (name, args) in [
        ("listening_recap", json!({"period": "year"})),
        ("artist_deep_dive", json!({"artist_name": "Ado"})),
        ("music_taste_profile", json!({})),
        (
            "compare_eras",
            json!({"from_a":"2024-01-01","to_a":"2024-12-31","from_b":"2025-01-01","to_b":"2025-12-31"}),
        ),
    ] {
        let (_, _, pr) = http_json(
            &app,
            "POST",
            "/mcp",
            &mcp_headers,
            json!({"jsonrpc":"2.0","id":1,"method":"prompts/get","params":{"name":name,"arguments":args}}),
        )
        .await;
        assert!(
            pr["result"]["messages"][0]["content"]["text"].is_string(),
            "{name}: {pr}"
        );
    }

    state.storage.close().await;
}
