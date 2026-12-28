#![allow(clippy::unwrap_used, clippy::disallowed_methods)]

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use chrono::Datelike;
use http_body_util::BodyExt;
use scrobbl_rs::{
    AppState, auth, browse,
    config::Config,
    db::{self, DurationKind, Event},
    spotify::parse_track,
    storage::Storage,
    web::{self, Filters},
};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use tower::ServiceExt;

fn at(s: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(s)
        .unwrap()
        .timestamp_millis()
}
fn event(
    index: usize,
    when: i64,
    ms: Option<i64>,
    kind: DurationKind,
    artists: &[(&str, &str)],
) -> Event {
    let raw = json!({"uri":format!("spotify:track:{index:022}"),"type":"track","name":format!("Track {index:03}"),"duration_ms":240000,"album":{"id":format!("album{index}"),"name":format!("Album {index:03}"),"images":[]},"artists":artists.iter().map(|(id,name)|json!({"id":id,"name":name})).collect::<Vec<_>>()});
    Event {
        source: "spotify_api",
        source_key: format!("{index}:{when}"),
        source_timestamp_ms: when,
        played_at_ms: when,
        listened_ms: ms,
        duration_kind: kind,
        counted: kind != DurationKind::Actual || ms.unwrap_or(0) >= 30000,
        track: parse_track(&raw).unwrap(),
        raw,
    }
}
async fn save(store: &Storage, events: &[Event]) {
    let mut tx = store.writer.begin().await.unwrap();
    db::ingest(&mut tx, events).await.unwrap();
    tx.commit().await.unwrap();
}
async fn setup() -> (tempfile::TempDir, AppState, String) {
    let dir = tempfile::tempdir().unwrap();
    let storage = db::open(dir.path()).await.unwrap();
    let config = Config {
        bind_ip: "127.0.0.1".parse().unwrap(),
        external_origin: None,
        port: 3210,
        data_dir: dir.path().into(),
        sync_seconds: 120,
        now_playing_seconds: 30,
        import_limits: Default::default(),
        api_snapshot_limits: Default::default(),
        env_client_id: None,
        env_client_secret: None,
    };
    let token = auth::random_secret();
    sqlx::query("INSERT INTO sessions VALUES(?,'test-csrf',9999999999999)")
        .bind(auth::digest(&token))
        .execute(&storage.private)
        .await
        .unwrap();
    (dir, AppState::new(storage, config), token)
}
async fn get(state: &AppState, token: &str, path: &str) -> (StatusCode, Value) {
    let response = web::router(state.clone())
        .oneshot(
            Request::builder()
                .uri(path)
                .header("host", "127.0.0.1:3210")
                .header("cookie", format!("scrobbl_session={token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}
async fn json_get(state: &AppState, token: &str, path: &str) -> Value {
    let (status, value) = get(state, token, path).await;
    assert_eq!(status, StatusCode::OK, "{path}: {value}");
    value
}

#[tokio::test]
async fn listening_patterns_preserve_context_reimport_and_assigned_dst_without_double_counting() {
    let (_dir, state, token) = setup().await;
    let mut first = event(
        1,
        at("2025-10-26T00:30:00Z"),
        Some(180000),
        DurationKind::Actual,
        &[("a", "Artist")],
    );
    first.source = "spotify_import";
    first.raw["platform"] = json!("Android");
    first.raw["shuffle"] = json!(false);
    first.raw["offline"] = json!(true);
    first.raw["skipped"] = json!(false);
    first.raw["conn_country"] = json!("IT");
    first.raw["reason_end"] = json!("trackdone");
    first.raw["ip_addr"] = json!("192.0.2.99");
    first.raw["username"] = json!("private user");
    let mut second = first.clone();
    second.source_key = "second".into();
    second.played_at_ms = at("2025-10-26T01:30:00Z");
    second.source_timestamp_ms = second.played_at_ms;
    second.raw["platform"] = json!("Windows");
    second.raw["shuffle"] = json!(true);
    let unknown = event(
        3,
        at("2025-10-27T23:30:00Z"),
        None,
        DurationKind::Unknown,
        &[("a", "Artist")],
    );
    let short = event(
        4,
        at("2025-10-26T02:30:00Z"),
        Some(1000),
        DurationKind::Actual,
        &[("a", "Artist")],
    );
    save(
        &state.storage,
        &[first.clone(), second.clone(), unknown, short],
    )
    .await;
    let path = "/api/v1/consultation/patterns?period=all";
    assert_eq!(
        get(&state, "invalid", path).await.0,
        StatusCode::UNAUTHORIZED
    );
    let patterns = json_get(&state, &token, path).await;
    assert_eq!(patterns["total"], 3);
    for bins in patterns["series"].as_object().unwrap().values() {
        assert_eq!(
            bins.as_array()
                .unwrap()
                .iter()
                .map(|b| b["count"].as_i64().unwrap())
                .sum::<i64>(),
            3
        );
    }
    assert_eq!(patterns["series"]["hours"][2]["count"], 2); // Repeated 02:30 across DST fallback.
    assert_eq!(patterns["series"]["hours"][0]["count"], 1);
    assert_eq!(patterns["series"]["weekdays"][6]["count"], 2);
    assert_eq!(patterns["coverage"]["devices"]["known"], 2);
    assert_eq!(patterns["coverage"]["shuffle"]["unknown"], 1);
    let saved: Vec<String> = sqlx::query_scalar("SELECT context_json FROM observation_variants")
        .fetch_all(&state.db)
        .await
        .unwrap();
    assert!(
        saved
            .iter()
            .all(|s| !s.contains("private user") && !s.contains("192.0.2.99"))
    );
    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM listens ORDER BY id")
        .fetch_all(&state.db)
        .await
        .unwrap();
    sqlx::query("UPDATE observation_variants SET context_json='{}'")
        .execute(&state.db)
        .await
        .unwrap();
    save(&state.storage, &[first.clone(), second.clone()]).await;
    assert_eq!(
        json_get(&state, &token, path).await["coverage"]["devices"]["known"],
        2
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT id FROM listens ORDER BY id")
            .fetch_all(&state.db)
            .await
            .unwrap(),
        ids
    );
    let dashboard = json_get(&state, &token, "/api/dashboard?period=all").await;
    for (kind, filter) in [
        ("artists", "artist"),
        ("albums", "album"),
        ("tracks", "track"),
    ] {
        let id = dashboard["rankings"][kind][0]["id"].as_str().unwrap();
        let scoped = json_get(&state, &token, &format!("{path}&{filter}={id}")).await;
        assert_eq!(scoped["total"], if kind == "artists" { 3 } else { 2 });
    }
    let mut conflict = first.clone();
    conflict.raw["platform"] = json!("iOS");
    save(&state.storage, &[conflict]).await;
    assert_eq!(
        json_get(&state, &token, path).await["coverage"]["devices"]["conflicting"],
        1
    );
    assert_eq!(
        json_get(&state, &token, &format!("{path}&source=spotify_import")).await["total"],
        2
    );
    assert_eq!(
        json_get(&state, &token, &format!("{path}&from=2026-01-01")).await["total"],
        0
    );
    let frozen = _dir.path().join("patterns-snapshot.db");
    scrobbl_rs::recovery::freeze(&state.storage, &frozen)
        .await
        .unwrap();
    let exported = _dir.path().join("patterns-export.json");
    scrobbl_rs::exports::write(&frozen, &exported, "json", &Default::default())
        .await
        .unwrap();
    let exported = std::fs::read_to_string(exported).unwrap();
    assert!(exported.contains("\"platform\":\"Android\""));
    assert!(!exported.contains("192.0.2.99") && !exported.contains("private user"));
    let mut tx = state.db.begin().await.unwrap();
    let id: String = sqlx::query_scalar("SELECT id FROM listens WHERE played_at_ms=?")
        .bind(first.played_at_ms)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    db::set_trashed(&mut tx, &[id], Some(auth::now_ms()))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(json_get(&state, &token, path).await["total"], 2);
}

#[tokio::test]
async fn rankings_keep_primary_ties_across_pages_secondary_order_precision_and_full_attribution() {
    let (_dir, state, token) = setup().await;
    let mut events = Vec::new();
    let base = at("2025-01-01T12:00:00Z");
    for i in 0..105 {
        for n in 0..if i < 9 {
            3
        } else if i < 11 {
            2
        } else {
            1
        } {
            events.push(event(
                i,
                base + n * 300000,
                Some(60000 + i as i64),
                DurationKind::Actual,
                &[("one", "Shared artist"), ("two", "Other artist")],
            ));
        }
    }
    save(&state.storage, &events).await;
    let first = json_get(
        &state,
        &token,
        "/api/v1/consultation/rankings/tracks?page_size=10",
    )
    .await;
    let second = json_get(
        &state,
        &token,
        "/api/v1/consultation/rankings/tracks?page_size=10&page=2",
    )
    .await;
    assert_eq!(first["total"], 105);
    assert_eq!(first["items"][9]["position"], 10);
    assert_eq!(second["items"][0]["position"], 10);
    assert_eq!(second["items"][1]["position"], 12);
    // Secondary precise milliseconds order rows without breaking the primary tie.
    assert_eq!(first["items"][9]["name"], "Track 010");
    assert_eq!(second["items"][0]["name"], "Track 009");
    let mut identities = BTreeSet::new();
    for size in [10, 25, 50, 100] {
        identities.clear();
        for page in 1..=((105 + size - 1) / size) {
            let data = json_get(
                &state,
                &token,
                &format!("/api/v1/consultation/rankings/tracks?page_size={size}&page={page}"),
            )
            .await;
            for item in data["items"].as_array().unwrap() {
                assert!(identities.insert(item["id"].as_str().unwrap().to_owned()));
            }
        }
        assert_eq!(identities.len(), 105);
    }
    let timed = json_get(
        &state,
        &token,
        "/api/v1/consultation/rankings/tracks?sort=time",
    )
    .await;
    assert_eq!(timed["items"][0]["name"], "Track 008");
    assert_eq!(timed["items"][0]["position"], 1);
    assert_eq!(timed["items"][1]["position"], 2);
    let dashboard = json_get(&state, &token, "/api/dashboard").await;
    let artists = json_get(&state, &token, "/api/v1/consultation/rankings/artists").await;
    for artist in artists["items"].as_array().unwrap() {
        assert_eq!(artist["plays"], dashboard["totals"]["listens"]);
        assert_eq!(artist["actual_ms"], dashboard["totals"]["actual_ms"]);
    }
    assert_eq!(dashboard["rankings"]["tracks"][0], first["items"][0]);
    assert_eq!(
        get(
            &state,
            &token,
            "/api/v1/consultation/rankings/tracks?page_size=11"
        )
        .await
        .0,
        400
    );
    assert_eq!(
        get(&state, &token, "/api/v1/consultation/rankings/nope")
            .await
            .0,
        400
    );
    // The entity pages report the same position as the matching ranking,
    // including the shared position for equal play counts.
    for (kind, list) in [("tracks", &first), ("artists", &artists)] {
        for item in list["items"].as_array().unwrap() {
            let page = json_get(
                &state,
                &token,
                &format!(
                    "/api/v1/consultation/music/{kind}/{}",
                    item["id"].as_str().unwrap()
                ),
            )
            .await;
            assert_eq!(page["rank"], item["position"], "{kind} {}", item["id"]);
        }
    }
    // A period without counted plays has no position to report.
    let empty = json_get(
        &state,
        &token,
        &format!(
            "/api/v1/consultation/music/tracks/{}?from=2030-01-01&to=2030-01-02",
            first["items"][0]["id"].as_str().unwrap()
        ),
    )
    .await;
    assert!(empty["rank"].is_null(), "{empty}");

    // Ascending order lists the least played first but keeps each item's
    // position from the descending ranking; history can list oldest first.
    let ascending = json_get(
        &state,
        &token,
        "/api/v1/consultation/rankings/tracks?sort=time&order=asc&page_size=100",
    )
    .await;
    let descending = json_get(
        &state,
        &token,
        "/api/v1/consultation/rankings/tracks?sort=time&page_size=100",
    )
    .await;
    let asc_items = ascending["items"].as_array().unwrap();
    let desc_items = descending["items"].as_array().unwrap();
    assert_eq!(ascending["total"], descending["total"]);
    assert!(asc_items[0]["position"].as_i64() >= desc_items.last().unwrap()["position"].as_i64());
    let last_page = (ascending["total"].as_i64().unwrap() + 99) / 100;
    let tail = json_get(
        &state,
        &token,
        &format!(
            "/api/v1/consultation/rankings/tracks?sort=time&order=asc&page_size=100&page={last_page}"
        ),
    )
    .await;
    let top = tail["items"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(top["name"], "Track 008");
    assert_eq!(top["position"], 1);
    assert!(
        asc_items
            .windows(2)
            .all(|w| w[0]["listened_ms"].as_i64() <= w[1]["listened_ms"].as_i64())
    );
    let newest = json_get(&state, &token, "/api/history?page_size=100").await;
    let pages = (newest["total"].as_i64().unwrap() + 99) / 100;
    let oldest = json_get(&state, &token, "/api/history?page_size=100&order=asc").await;
    let oldest_tail = json_get(
        &state,
        &token,
        &format!("/api/history?page_size=100&order=asc&page={pages}"),
    )
    .await;
    let newest = newest["items"].as_array().unwrap();
    let oldest = oldest["items"].as_array().unwrap();
    assert_eq!(
        newest.first().unwrap()["id"],
        oldest_tail["items"].as_array().unwrap().last().unwrap()["id"]
    );
    assert!(
        oldest
            .windows(2)
            .all(|w| w[0]["played_at_ms"].as_i64() <= w[1]["played_at_ms"].as_i64())
    );
    for path in [
        "/api/v1/consultation/rankings/tracks?order=sideways",
        "/api/history?order=random",
    ] {
        assert_eq!(get(&state, &token, path).await.0, 400, "{path}");
    }
    state.storage.close().await;
}
#[tokio::test]
async fn browsing_combines_filters_hides_short_plays_and_distinguishes_missing_time() {
    let (_dir, state, token) = setup().await;
    let base = at("2025-06-01T22:30:00Z");
    let a = event(
        1,
        base,
        Some(240000),
        DurationKind::Actual,
        &[("one", "Artist One"), ("two", "Artist Two")],
    );
    let mut unknown = event(
        2,
        base + 86400000,
        None,
        DurationKind::Unknown,
        &[("one", "Artist One")],
    );
    unknown.source = "listenbrainz";
    let estimated = event(
        3,
        base + 2 * 86400000,
        Some(10000),
        DurationKind::Estimated,
        &[("one", "Artist One")],
    );
    let short = event(
        4,
        base + 3 * 86400000,
        Some(29000),
        DurationKind::Actual,
        &[("one", "Artist One")],
    );
    let counted = event(
        5,
        base + 3 * 86400000,
        Some(30000),
        DurationKind::Actual,
        &[("one", "Artist One")],
    );
    save(&state.storage, &[a, unknown, estimated, short, counted]).await;
    let history = json_get(&state, &token, "/api/history").await;
    assert_eq!(history["total"], 4);
    assert_eq!(
        json_get(&state, &token, "/api/history?status=all").await["total"],
        5
    );
    assert_eq!(
        json_get(&state, &token, "/api/history?status=short").await["total"],
        1
    );
    let dashboard = json_get(&state, &token, "/api/dashboard").await;
    assert_eq!(dashboard["totals"]["listens"], 4);
    assert_eq!(dashboard["totals"]["actual_ms"], 270000);
    assert_eq!(dashboard["totals"]["estimated_ms"], 10000);
    assert_eq!(dashboard["totals"]["unknown_durations"], 1);
    let listen = &history["items"][3];
    assert_eq!(listen["timezone"], "Europe/Rome");
    assert_eq!(listen["local_date"], "2025-06-02");
    let artist = listen["artists"][0]["id"].as_str().unwrap();
    let album = listen["album_id"].as_str().unwrap();
    let track = listen["track_id"].as_str().unwrap();
    let filtered=json_get(&state,&token,&format!("/api/history?from=2025-06-02&to=2025-06-02&artist={artist}&album={album}&q=Track&source=spotify_api")).await;
    assert_eq!(filtered["total"], 1);
    assert!(
        filtered["items"][0]["first_acquired_at_ms"]
            .as_i64()
            .unwrap()
            > 0
    );
    assert_eq!(
        json_get(
            &state,
            &token,
            &format!("/api/history?artist={artist}&source=listenbrainz")
        )
        .await["total"],
        1
    );
    for (kind, id) in [("artists", artist), ("albums", album), ("tracks", track)] {
        let page = json_get(
            &state,
            &token,
            &format!("/api/v1/consultation/music/{kind}/{id}"),
        )
        .await;
        assert!(page["totals"]["listens"].as_i64().unwrap() > 0);
        // A track lists every credited artist; an album only its album
        // artists (the primary credit), not a guest on one song.
        if kind == "tracks" {
            assert_eq!(page["artists"].as_array().unwrap().len(), 2);
        }
        if kind == "albums" {
            assert_eq!(page["artists"].as_array().unwrap().len(), 1);
        }
        if kind == "tracks" {
            assert_eq!(page["album_id"], album);
        }
    }
    let charts = json_get(
        &state,
        &token,
        "/api/v1/consultation/activity?period=custom&from=2025-06-01&to=2025-06-07&grain=day",
    )
    .await;
    let buckets = charts["buckets"].as_array().unwrap();
    assert_eq!(buckets.len(), 7);
    assert_eq!(buckets[0]["listens"], 0);
    assert_eq!(buckets[1]["actual_ms"], 240000);
    assert_eq!(buckets[2]["unknown_durations"], 1);
    assert_eq!(buckets[2]["actual_ms"], 0);
    assert_eq!(
        buckets
            .iter()
            .map(|b| b["listens"].as_i64().unwrap())
            .sum::<i64>(),
        4
    );
    for grain in ["day", "week", "month", "year"] {
        let chart = json_get(
            &state,
            &token,
            &format!("/api/v1/consultation/activity?grain={grain}&artist={artist}"),
        )
        .await;
        let mut seen = BTreeSet::new();
        for bucket in chart["buckets"].as_array().unwrap() {
            let start = bucket["start"].as_str().unwrap();
            let page = json_get(
                &state,
                &token,
                &format!("/api/history?artist={artist}&bucket={grain}&bucket_start={start}"),
            )
            .await;
            assert_eq!(page["total"], bucket["listens"], "{grain} {start}");
            for item in page["items"].as_array().unwrap() {
                assert!(seen.insert(item["id"].as_str().unwrap().to_owned()));
            }
        }
        assert_eq!(seen.len(), 4);
    }
    let empty = json_get(
        &state,
        &token,
        &format!(
            "/api/v1/consultation/rankings/albums?artist={artist}&from=2020-01-01&to=2020-01-01"
        ),
    )
    .await;
    assert_eq!(empty["total"], 0);
    assert_eq!(
        get(&state, &token, "/api/v1/consultation/music/tracks/missing")
            .await
            .0,
        404
    );
    assert_eq!(
        get(&state, "invalid", "/api/v1/consultation/activity")
            .await
            .0,
        401
    );
    state.storage.close().await;
}
#[tokio::test]
async fn assigned_calendars_rolling_dst_current_periods_and_recalculation_stay_coherent() {
    let (_dir, state, token) = setup().await;
    let now = at("2025-03-30T10:00:00Z"); // European DST changes during the rolling window.
    let artists = &[("one", "One")];
    save(
        &state.storage,
        &[
            event(
                1,
                now - 7 * 86400000 - 1,
                Some(60000),
                DurationKind::Actual,
                artists,
            ),
            event(
                2,
                now - 7 * 86400000,
                Some(60000),
                DurationKind::Actual,
                artists,
            ),
            event(
                3,
                at("2025-03-29T23:30:00Z"),
                Some(60000),
                DurationKind::Actual,
                artists,
            ),
            event(4, now + 1, Some(60000), DurationKind::Actual, artists),
        ],
    )
    .await;
    state
        .storage
        .change_calendar("UTC", 6, false)
        .await
        .unwrap();
    save(
        &state.storage,
        &[event(
            5,
            at("2025-03-29T23:30:00Z"),
            Some(60000),
            DurationKind::Actual,
            artists,
        )],
    )
    .await;
    let mut conn = state.storage.read_view().await.unwrap();
    let rolling = Filters {
        period: Some("7d".into()),
        ..Default::default()
    };
    assert_eq!(
        browse::ranking_page(&mut conn.transaction, "tracks", &rolling, now)
            .await
            .unwrap()
            .total,
        3
    );
    let today = Filters {
        period: Some("today".into()),
        ..Default::default()
    };
    assert_eq!(
        browse::ranking_page(&mut conn.transaction, "tracks", &today, now)
            .await
            .unwrap()
            .total,
        1
    ); // Rome listen, not UTC yesterday or a future instant.
    let custom = Filters {
        period: Some("custom".into()),
        from: Some("2025-03-30".into()),
        to: Some("2025-03-30".into()),
        grain: Some("day".into()),
        ..Default::default()
    };
    let chart = browse::activity_chart(&mut conn.transaction, &custom, now)
        .await
        .unwrap();
    assert_eq!(chart.buckets[0].listens, 2); // Whole inclusive date includes the future fixture.
    // The GUI's automatic scale must never combine overlapping assigned weeks.
    for (from, to, expected) in [
        ("2025-03-01", "2025-04-30", "day"),
        ("2020-01-01", "2025-12-31", "month"),
        ("1980-01-01", "2025-12-31", "year"),
    ] {
        let automatic = Filters {
            period: Some("custom".into()),
            from: Some(from.into()),
            to: Some(to.into()),
            ..Default::default()
        };
        let automatic = browse::activity_chart(&mut conn.transaction, &automatic, now)
            .await
            .unwrap();
        assert_eq!(automatic.grain, expected);
        assert!(!automatic.mixed_week_starts);
    }
    let weeks = Filters {
        grain: Some("week".into()),
        ..Default::default()
    };
    let chart = browse::activity_chart(&mut conn.transaction, &weeks, now)
        .await
        .unwrap();
    assert!(chart.mixed_week_starts);
    assert_eq!(chart.buckets.iter().map(|b| b.listens).sum::<i64>(), 5);
    let current = browse::activity_chart(&mut conn.transaction, &today, now)
        .await
        .unwrap();
    assert!(current.partial);
    assert!(current.buckets[0].partial);
    let yesterday = Filters {
        period: Some("yesterday".into()),
        ..Default::default()
    };
    let previous = browse::activity_chart(&mut conn.transaction, &yesterday, now)
        .await
        .unwrap();
    assert!(!previous.partial);
    assert_eq!(previous.buckets.len(), 1);
    assert_ne!(previous.buckets[0].start, current.buckets[0].start);
    drop(conn);
    // A weekly bar drills into the stored week_date, never a blanket current-calendar UTC range.
    for bucket in chart.buckets {
        let history = json_get(
            &state,
            &token,
            &format!("/api/history?bucket=week&bucket_start={}", bucket.start),
        )
        .await;
        assert_eq!(history["total"], bucket.listens);
    }
    let job = state
        .storage
        .change_calendar("UTC", 0, true)
        .await
        .unwrap()
        .unwrap();
    let lease = state.storage.claim("calendar").await.unwrap().unwrap();
    assert_eq!(job, lease.id);
    while !state.storage.calendar_step(&lease).await.unwrap() {}
    let mut view = state.storage.read_view().await.unwrap();
    let after = browse::activity_chart(&mut view.transaction, &weeks, now)
        .await
        .unwrap();
    assert!(!after.mixed_week_starts);
    assert_eq!(after.buckets.iter().map(|b| b.listens).sum::<i64>(), 5);
    assert_eq!(
        browse::ranking_page(&mut view.transaction, "tracks", &today, now)
            .await
            .unwrap()
            .total,
        0
    );
    drop(view);
    state.storage.close().await;
}
#[tokio::test]
async fn empty_buckets_partial_edges_and_chart_limits_are_explicit() {
    let (_dir, state, token) = setup().await;
    let chart = json_get(
        &state,
        &token,
        "/api/v1/consultation/activity?from=2025-01-02&to=2025-02-02&grain=month",
    )
    .await;
    assert_eq!(chart["buckets"].as_array().unwrap().len(), 2);
    assert_eq!(chart["buckets"][0]["listens"], 0);
    assert_eq!(chart["buckets"][0]["partial"], true);
    assert_eq!(chart["buckets"][1]["partial"], true);
    assert_eq!(
        get(
            &state,
            &token,
            "/api/v1/consultation/activity?from=1900-01-01&to=2025-01-01&grain=day"
        )
        .await
        .0,
        400
    );
    for path in [
        "/api/v1/consultation/activity?grain=nonsense",
        "/api/history?bucket=month&bucket_start=2025-01-02",
        "/api/history?bucket=week",
        "/api/history?from=2025-02-01&to=2025-01-01",
    ] {
        assert_eq!(get(&state, &token, path).await.0, 400, "{path}");
    }
    state.storage.close().await;
}

#[tokio::test]
async fn competition_positions_use_only_the_primary_measure_and_names_break_complete_ties() {
    let (_dir, state, token) = setup().await;
    let base = at("2025-02-01T12:00:00Z");
    let mut rows = Vec::new();
    for (index, plays, ms, name) in [
        (0, 3, 120000, "Lead"),
        (1, 2, 120000, "Beta"),
        (2, 2, 120000, "Alpha"),
        (3, 1, 240000, "Last"),
    ] {
        for n in 0..plays {
            let mut row = event(
                index,
                base + n * 500000,
                Some(ms),
                DurationKind::Actual,
                &[("one", "One")],
            );
            row.track.title = name.into();
            rows.push(row);
        }
    }
    save(&state.storage, &rows).await;
    let plays = json_get(&state, &token, "/api/v1/consultation/rankings/tracks").await;
    assert_eq!(
        plays["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["position"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        vec![1, 2, 2, 4]
    );
    assert_eq!(plays["items"][1]["name"], "Alpha");
    assert_eq!(plays["items"][2]["name"], "Beta");
    let time = json_get(
        &state,
        &token,
        "/api/v1/consultation/rankings/tracks?sort=time",
    )
    .await;
    assert_eq!(
        time["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["position"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        vec![1, 2, 2, 2]
    );
    assert_eq!(time["items"][1]["name"], "Alpha");
    assert_eq!(time["items"][3]["name"], "Last");
    state.storage.close().await;
}

#[tokio::test]
async fn library_search_groups_editions_and_orders_by_counted_listens() {
    let (_dir, state, token) = setup().await;
    let mut rows = Vec::new();
    for (index, title, plays) in [(1, "Normal", 1), (2, "Normal", 3), (3, "Normal (Live)", 2)] {
        for n in 0..plays {
            let mut row = event(
                index,
                at("2025-01-01T12:00:00Z") + n * 300000,
                Some(180000),
                DurationKind::Actual,
                &[("a", "Artist")],
            );
            row.track.title = title.into();
            rows.push(row);
        }
    }
    save(&state.storage, &rows).await;
    let found = json_get(
        &state,
        &token,
        "/api/v1/consultation/search/tracks?q=Normal",
    )
    .await;
    assert_eq!(
        found.as_array().unwrap().len(),
        2,
        "same song across albums must appear once"
    );
    assert_eq!(found[0]["name"], "Normal");
    assert_eq!(found[0]["plays"], 4);
    assert_eq!(found[0]["editions"].as_array().unwrap().len(), 2);
    assert_eq!(found[0]["editions"][0]["plays"], 3);
    assert_eq!(found[0]["id"], found[0]["editions"][0]["id"]);
    assert!(
        found[0]["cover_url"]
            .as_str()
            .unwrap()
            .starts_with("/api/v1/artwork/albums/")
    );
    assert_eq!(found[1]["name"], "Normal (Live)");
    assert_eq!(found[1]["plays"], 2);
    let albums = json_get(&state, &token, "/api/v1/consultation/search/albums?q=Album").await;
    assert_eq!(albums[0]["name"], "Album 002");
    assert_eq!(albums[0]["plays"], 3);
    assert_eq!(albums[1]["plays"], 2);
    let artists = json_get(
        &state,
        &token,
        "/api/v1/consultation/search/artists?q=Artist",
    )
    .await;
    assert_eq!(artists[0]["plays"], 6);
    let mut other = event(
        4,
        at("2025-01-01T12:00:00Z"),
        Some(180000),
        DurationKind::Actual,
        &[("other", "Other artist")],
    );
    other.track.title = "Normal".into();
    save(&state.storage, &[other]).await;
    let found = json_get(
        &state,
        &token,
        "/api/v1/consultation/search/tracks?q=Normal",
    )
    .await;
    assert_eq!(
        found.as_array().unwrap().len(),
        3,
        "same title by a different artist stays separate"
    );
    assert_eq!(found[0]["editions"].as_array().unwrap().len(), 2);
    state.storage.close().await;
}

#[tokio::test]
async fn album_search_and_choices_share_grouped_identities_and_corrected_subtitles() {
    let (_dir, state, token) = setup().await;
    let mut rows = Vec::new();
    for (index, album_id) in [(1, "album-a"), (2, "album-b")] {
        let mut row = event(
            index,
            at("2025-01-01T12:00:00Z") + index as i64 * 300000,
            Some(180000),
            DurationKind::Actual,
            &[("a", "Shared Artist")],
        );
        row.track.album_id = Some(format!("spotify:album:{album_id}"));
        row.track.album = Some("Shared Album".into());
        row.track.title = format!("Shared Track {index}");
        rows.push(row);
    }
    let mut corrected = event(
        3,
        at("2025-01-01T12:00:00Z"),
        Some(180000),
        DurationKind::Actual,
        &[("a", "Shared Artist")],
    );
    corrected.track.album_id = Some("spotify:album:corrected".into());
    corrected.track.album = Some("Corrected Album".into());
    corrected.track.title = "Original title".into();
    rows.push(corrected);
    save(&state.storage, &rows).await;

    let found = json_get(
        &state,
        &token,
        "/api/v1/consultation/search/albums?q=Shared",
    )
    .await;
    assert_eq!(found.as_array().unwrap().len(), 1);
    assert_eq!(found[0]["name"], "Shared Album");
    assert_eq!(found[0]["plays"], 2);
    assert_eq!(found[0]["subtitle"], "Shared Artist");
    assert_eq!(found[0]["editions"].as_array().unwrap().len(), 1);
    let choices = json_get(
        &state,
        &token,
        "/api/v1/consultation/choices/albums?q=Shared",
    )
    .await;
    assert_eq!(choices.as_array().unwrap().len(), 1);
    assert_eq!(choices[0]["id"], found[0]["id"]);
    assert_eq!(choices[0]["name"], found[0]["name"]);
    assert_eq!(choices[0]["subtitle"], "2 tracks");

    let track: String =
        sqlx::query_scalar("SELECT id FROM main.tracks WHERE title='Original title'")
            .fetch_one(&state.read_db)
            .await
            .unwrap();
    sqlx::query("INSERT INTO local_corrections(entity_kind,entity_id,field,value_json) VALUES('track',?,'name','\"Corrected title\"')")
        .bind(track)
        .execute(&state.db)
        .await
        .unwrap();
    let corrected = json_get(
        &state,
        &token,
        "/api/v1/consultation/choices/albums?q=Corrected",
    )
    .await;
    assert_eq!(corrected.as_array().unwrap().len(), 1);
    assert_eq!(corrected[0]["subtitle"], "Corrected title");
    state.storage.close().await;
}

#[tokio::test]
async fn library_search_is_bounded_and_validates_categories_and_queries() {
    let (_dir, state, token) = setup().await;
    let events: Vec<_> = (0..55)
        .map(|index| {
            event(
                index,
                at("2025-01-01T12:00:00Z"),
                Some(180000),
                DurationKind::Actual,
                &[("a", "Artist")],
            )
        })
        .collect();
    save(&state.storage, &events).await;
    let matches = json_get(&state, &token, "/api/v1/consultation/search/tracks?q=Track").await;
    assert_eq!(matches.as_array().unwrap().len(), 50);
    assert_eq!(matches[0]["name"], "Track 000");
    assert_eq!(matches[49]["name"], "Track 049");
    assert_eq!(
        get(
            &state,
            &token,
            "/api/v1/consultation/search/unknown?q=Track"
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        get(
            &state,
            &token,
            &format!("/api/v1/consultation/search/tracks?q={}", "a".repeat(501))
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    state.storage.close().await;
}

#[tokio::test]
async fn library_search_finds_corrected_music_with_short_listens_and_excludes_trash() {
    let (_dir, state, token) = setup().await;
    save(
        &state.storage,
        &[event(
            1,
            at("2025-01-01T12:00:00Z"),
            Some(29000),
            DurationKind::Actual,
            &[("short", "Short % artist")],
        )],
    )
    .await;
    let artist = json_get(&state, &token, "/api/v1/consultation/search/artists?q=%25").await;
    assert_eq!(artist.as_array().unwrap().len(), 1);
    assert_eq!(artist[0]["name"], "Short % artist");
    let album = json_get(&state, &token, "/api/v1/consultation/search/albums?q=Album").await;
    assert_eq!(album[0]["subtitle"], "Short % artist");
    let tracks = json_get(&state, &token, "/api/v1/consultation/search/tracks?q=Track").await;
    assert_eq!(tracks.as_array().unwrap().len(), 1);
    assert_eq!(tracks[0]["subtitle"], "Short % artist · Album 001");
    let track = tracks[0]["id"].as_str().unwrap();
    let music = json_get(
        &state,
        &token,
        &format!("/api/v1/consultation/music/tracks/{track}"),
    )
    .await;
    assert_eq!(music["name"], tracks[0]["name"]);
    assert_eq!(
        get(
            &state,
            "missing",
            "/api/v1/consultation/search/tracks?q=Track"
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    sqlx::query("INSERT INTO local_corrections(entity_kind,entity_id,field,value_json) VALUES('track',?,'name','\"Corrected _ title\"')")
        .bind(track).execute(&state.db).await.unwrap();
    assert_eq!(
        json_get(&state, &token, "/api/v1/consultation/search/tracks?q=_").await[0]["name"],
        "Corrected _ title"
    );
    assert!(
        json_get(&state, &token, "/api/v1/consultation/search/tracks?q=Track")
            .await
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(
        json_get(&state, &token, "/api/v1/consultation/search/tracks?q=%20")
            .await
            .as_array()
            .unwrap()
            .is_empty()
    );
    let id: String = sqlx::query_scalar("SELECT id FROM listens")
        .fetch_one(&state.db)
        .await
        .unwrap();
    let mut tx = state.db.begin().await.unwrap();
    db::set_trashed(&mut tx, &[id], Some(auth::now_ms()))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    for kind in ["artists", "albums", "tracks"] {
        assert!(
            json_get(
                &state,
                &token,
                &format!("/api/v1/consultation/search/{kind}?q=o")
            )
            .await
            .as_array()
            .unwrap()
            .is_empty()
        );
    }
    state.storage.close().await;
}

#[tokio::test]
async fn history_typeahead_can_select_identities_with_only_short_listens_and_excludes_trash() {
    let (_dir, state, token) = setup().await;
    let row = event(
        1,
        at("2025-01-01T12:00:00Z"),
        Some(29000),
        DurationKind::Actual,
        &[("short", "Only short % artist")],
    );
    save(&state.storage, &[row]).await;
    assert_eq!(
        json_get(&state, &token, "/api/v1/consultation/rankings/artists").await["total"],
        0
    );
    let choices = json_get(&state, &token, "/api/v1/consultation/choices/artists?q=%25").await;
    assert_eq!(choices.as_array().unwrap().len(), 1);
    let artist = choices[0]["id"].as_str().unwrap();
    assert_eq!(
        json_get(&state, &token, &format!("/api/history?artist={artist}")).await["total"],
        0
    );
    assert_eq!(
        json_get(
            &state,
            &token,
            &format!("/api/history?artist={artist}&status=all")
        )
        .await["total"],
        1
    );
    let album = json_get(
        &state,
        &token,
        "/api/v1/consultation/choices/albums?q=Album%20001",
    )
    .await;
    assert_eq!(album.as_array().unwrap().len(), 1);
    assert_eq!(
        get(
            &state,
            "missing",
            "/api/v1/consultation/choices/artists?q=a"
        )
        .await
        .0,
        401
    );
    assert_eq!(
        get(&state, &token, "/api/v1/consultation/choices/tracks?q=a")
            .await
            .0,
        400
    );
    let id: String = sqlx::query_scalar("SELECT id FROM listens")
        .fetch_one(&state.read_db)
        .await
        .unwrap();
    let mut tx = state.db.begin().await.unwrap();
    db::set_trashed(&mut tx, &[id], Some(auth::now_ms()))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        json_get(&state, &token, "/api/v1/consultation/choices/artists?q=%25")
            .await
            .as_array()
            .unwrap()
            .len(),
        0
    );
    state.storage.close().await;
}

#[tokio::test]
#[ignore = "requires SCROBBL_BROWSE_BENCH_DB pointing to a read-only archive"]
async fn music_browse_latency() {
    use sqlx::{Connection, Row};
    let path = std::env::var("SCROBBL_BROWSE_BENCH_DB").expect("archive path");
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .pragma("query_only", "ON");
    let mut conn = sqlx::SqliteConnection::connect_with(&options)
        .await
        .unwrap();
    let row = sqlx::query(
        "SELECT track_id FROM listens GROUP BY track_id ORDER BY COUNT(*) DESC LIMIT 1",
    )
    .fetch_one(&mut conn)
    .await
    .unwrap();
    let track: String = row.get("track_id");
    let album: String = sqlx::query_scalar("SELECT group_id FROM name_group_members WHERE kind='albums' AND entity_id=(SELECT album_id FROM main.tracks WHERE id=?)").bind(&track).fetch_one(&mut conn).await.unwrap();
    let artist: String = sqlx::query_scalar("SELECT group_id FROM name_group_members WHERE kind='artists' AND entity_id=(SELECT artist_id FROM main.track_artists WHERE track_id=? LIMIT 1)").bind(&track).fetch_one(&mut conn).await.unwrap();
    for filters in [
        Filters {
            track: Some(track),
            ..Default::default()
        },
        Filters {
            album: Some(album),
            ..Default::default()
        },
        Filters {
            artist: Some(artist),
            ..Default::default()
        },
    ] {
        let start = std::time::Instant::now();
        let chart = browse::activity_chart(&mut conn, &filters, auth::now_ms())
            .await
            .unwrap();
        eprintln!(
            "activity: {:?}, {} buckets",
            start.elapsed(),
            chart.buckets.len()
        );
        // This opt-in benchmark reports host-dependent timings; the deterministic
        // provider-queue and delayed-navigation regressions enforce responsiveness.
        assert!(!chart.buckets.is_empty());
    }
}

async fn post(
    state: &AppState,
    token: Option<&str>,
    csrf: Option<&str>,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method("POST")
        .uri(path)
        .header("host", "127.0.0.1:3210")
        .header("origin", "http://127.0.0.1:3210")
        .header("content-type", "application/json");
    if let Some(t) = token {
        builder = builder.header("cookie", format!("scrobbl_session={t}"));
    }
    if let Some(c) = csrf {
        builder = builder.header("x-csrf-token", c);
    }
    let response = web::router(state.clone())
        .oneshot(
            builder
                .body(Body::from(serde_json::to_vec(&body).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

#[tokio::test]
async fn dashboard_layout_persistence_schema_validation_and_concurrency() {
    let (_dir, state, token) = setup().await;

    // 1. Unauthenticated request rejected
    let (status, _) = get(&state, "invalid-token", "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // 2. Unconfigured layout returns deterministic V1 default layout
    let (status, default_layout) = get(&state, &token, "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(default_layout["version"], 0);
    let widgets = default_layout["widgets"].as_array().expect("widgets array");
    assert_eq!(widgets.len(), 7);
    // Now playing lives in the sidebar card; it stays available in the catalog.
    assert!(widgets.iter().all(|w| w["type"] != "now_playing"));
    assert_eq!(widgets[0]["type"], "totals");
    assert_eq!(widgets[0]["colSpan"], 6);
    assert_eq!(widgets[1]["type"], "top_artists");
    assert_eq!(widgets[1]["colSpan"], 2);
    assert_eq!(widgets[2]["type"], "top_albums");
    assert_eq!(widgets[2]["colSpan"], 2);
    assert_eq!(widgets[3]["type"], "top_tracks");
    assert_eq!(widgets[3]["colSpan"], 2);
    assert_eq!(widgets[4]["type"], "activity_chart");
    assert_eq!(widgets[4]["colSpan"], 6);
    assert_eq!(widgets[5]["type"], "listening_patterns");
    assert_eq!(widgets[5]["colSpan"], 3);
    assert_eq!(widgets[6]["type"], "recent_listens");
    assert_eq!(widgets[6]["colSpan"], 3);

    // 3. POST without CSRF is rejected
    let (status, _) = post(
        &state,
        Some(&token),
        None,
        "/api/v1/dashboard/layout",
        default_layout.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // 4. Invalid column span (e.g. 5) is rejected
    let mut invalid_span = default_layout.clone();
    invalid_span["widgets"][0]["colSpan"] = json!(5);
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout",
        invalid_span,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 5. Unknown widget type is rejected
    let mut invalid_type = default_layout.clone();
    invalid_type["widgets"][0]["type"] = json!("non_existent_widget");
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout",
        invalid_type,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 5b. Invalid period override is rejected
    let mut invalid_period = default_layout.clone();
    invalid_period["widgets"][0]["periodOverride"] = json!("invalid_period_foo");
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout",
        invalid_period,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 6. Valid modified layout with period override persists successfully
    let mut modified = default_layout.clone();
    modified["widgets"][0]["colSpan"] = json!(3);
    modified["widgets"][0]["periodOverride"] = json!("30d");
    modified["widgets"][1]["colSpan"] = json!(3);
    let (status, saved) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout",
        modified.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["version"], 1);
    assert_eq!(saved["widgets"][0]["colSpan"], 3);
    assert_eq!(saved["widgets"][0]["periodOverride"], "30d");

    // 7. GET returns identical persisted layout
    let (status, read_back) = get(&state, &token, "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_back["version"], 1);
    assert_eq!(read_back["widgets"][0]["colSpan"], 3);
    assert_eq!(read_back["widgets"][0]["periodOverride"], "30d");
    assert_eq!(read_back["widgets"][1]["colSpan"], 3);

    // 8. Direct database check: settings table stores JSON under 'dashboard_layout'
    let stored_json: String =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='dashboard_layout'")
            .fetch_one(&state.read_db)
            .await
            .unwrap();
    let parsed: Value = serde_json::from_str(&stored_json).unwrap();
    assert_eq!(parsed["version"], 1);
    assert_eq!(parsed["widgets"][0]["colSpan"], 3);
    assert_eq!(parsed["widgets"][0]["periodOverride"], "30d");

    // 9. Stale version update rejected with 409 Conflict
    let mut stale = default_layout.clone();
    stale["version"] = json!(0); // current is 1
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout",
        stale,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn dashboard_parametric_widget_filtering_calculates_only_requested_components() {
    let (_dir, state, token) = setup().await;
    let event1 = event(
        1,
        at("2025-06-01T12:00:00Z"),
        Some(180000),
        DurationKind::Actual,
        &[("ar1", "Artist One")],
    );
    let event2 = event(
        2,
        at("2025-06-01T13:00:00Z"),
        Some(200000),
        DurationKind::Actual,
        &[("ar2", "Artist Two")],
    );
    save(&state.storage, &[event1, event2]).await;

    // 1. GET /api/dashboard?widgets=totals
    let totals_only = json_get(&state, &token, "/api/dashboard?widgets=totals").await;
    assert_eq!(totals_only["totals"]["listens"], 2);
    assert_eq!(totals_only["totals"]["actual_ms"], 380000);
    assert!(totals_only.get("rankings").is_none() || totals_only["rankings"].is_null());
    assert!(totals_only.get("recent").is_none() || totals_only["recent"].is_null());

    // 2. GET /api/dashboard?widgets=top_artists
    let artists_only = json_get(&state, &token, "/api/dashboard?widgets=top_artists").await;
    assert!(artists_only.get("totals").is_none() || artists_only["totals"].is_null());
    assert!(artists_only.get("recent").is_none() || artists_only["recent"].is_null());
    let rankings = &artists_only["rankings"];
    assert!(!rankings.is_null());
    let artists = rankings["artists"].as_array().expect("artists array");
    assert_eq!(artists.len(), 2);
    assert_eq!(artists[0]["name"], "Artist Two");
    assert_eq!(artists[1]["name"], "Artist One");
    assert!(rankings["albums"].as_array().is_none_or(|a| a.is_empty()));
    assert!(rankings["tracks"].as_array().is_none_or(|a| a.is_empty()));

    // 3. GET /api/dashboard (full / default)
    let full = json_get(&state, &token, "/api/dashboard").await;
    assert_eq!(full["totals"]["listens"], 2);
    assert_eq!(full["rankings"]["artists"].as_array().unwrap().len(), 2);
    assert_eq!(full["rankings"]["albums"].as_array().unwrap().len(), 2);
    assert_eq!(full["rankings"]["tracks"].as_array().unwrap().len(), 2);
    assert_eq!(full["recent"].as_array().unwrap().len(), 2);

    state.storage.close().await;
}

#[tokio::test]
async fn discovery_ratio_over_period_and_empty_state() {
    let (_dir, state, token) = setup().await;

    // Period 1: January 2025
    // Track 1 listened on 2025-01-10 (historical)
    // Track 2 listened on 2025-01-15 (historical)
    let historical_1 = event(
        1,
        at("2025-01-10T10:00:00Z"),
        Some(180000),
        DurationKind::Actual,
        &[("art1", "Artist 1")],
    );
    let historical_2 = event(
        2,
        at("2025-01-15T12:00:00Z"),
        Some(200000),
        DurationKind::Actual,
        &[("art2", "Artist 2")],
    );

    // Period 2: February 2025 (target period: 2025-02-01 to 2025-02-28)
    // Track 1 played again -> Repeat
    let repeat_1 = event(
        1,
        at("2025-02-10T14:00:00Z"),
        Some(180000),
        DurationKind::Actual,
        &[("art1", "Artist 1")],
    );
    // Track 3 played for the first time -> Discovery
    let discovery_3 = event(
        3,
        at("2025-02-12T09:00:00Z"),
        Some(210000),
        DurationKind::Actual,
        &[("art3", "Artist 3")],
    );
    // Track 4 played twice for the first time -> Discovery (counted once as a discovered track)
    let discovery_4a = event(
        4,
        at("2025-02-14T15:00:00Z"),
        Some(190000),
        DurationKind::Actual,
        &[("art4", "Artist 4")],
    );
    let discovery_4b = event(
        4,
        at("2025-02-15T16:00:00Z"),
        Some(190000),
        DurationKind::Actual,
        &[("art4", "Artist 4")],
    );
    // Track 5 played with short listen (<30s) -> uncounted, should be ignored
    let uncounted_5 = event(
        5,
        at("2025-02-16T18:00:00Z"),
        Some(10000),
        DurationKind::Actual,
        &[("art5", "Artist 5")],
    );

    save(
        &state.storage,
        &[
            historical_1,
            historical_2,
            repeat_1,
            discovery_3,
            discovery_4a,
            discovery_4b,
            uncounted_5,
        ],
    )
    .await;

    // Query February 2025
    let (status, body) = get(
        &state,
        &token,
        "/api/v1/consultation/discovery-ratio?from=2025-02-01&to=2025-02-28",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["discoveries"], 2); // Track 3, Track 4
    assert_eq!(body["repeats"], 1); // Track 1
    assert_eq!(body["total"], 3);
    let percent = body["discovery_percent"].as_f64().unwrap();
    assert!((percent - (2.0 / 3.0 * 100.0)).abs() < 1e-6);

    // Query an empty period (March 2025)
    let (status, empty_body) = get(
        &state,
        &token,
        "/api/v1/consultation/discovery-ratio?from=2025-03-01&to=2025-03-31",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(empty_body["discoveries"], 0);
    assert_eq!(empty_body["repeats"], 0);
    assert_eq!(empty_body["total"], 0);
    assert_eq!(empty_body["discovery_percent"], 0.0);

    // Layout validation accepts discovery_ratio widget
    let layout_with_discovery = json!({
        "version": 0,
        "widgets": [
            {
                "id": "dr-1",
                "type": "discovery_ratio",
                "colSpan": 3
            }
        ]
    });
    let (status, saved_layout) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout",
        layout_with_discovery,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_layout["widgets"][0]["type"], "discovery_ratio");
}

#[tokio::test]
async fn music_page_template_layout_persistence_matrix_validation_and_concurrency() {
    let (_dir, state, token) = setup().await;

    // 1. Unconfigured template layouts return deterministic defaults
    let (status, artist_default) =
        get(&state, &token, "/api/v1/dashboard/layout?template=artist").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(artist_default["version"], 0);
    let artist_widgets = artist_default["widgets"].as_array().expect("widgets array");
    assert_eq!(artist_widgets.len(), 6);
    assert_eq!(artist_widgets[0]["type"], "totals");
    assert_eq!(artist_widgets[0]["colSpan"], 6);
    assert_eq!(artist_widgets[1]["type"], "activity_chart");
    assert_eq!(artist_widgets[1]["colSpan"], 6);
    assert_eq!(artist_widgets[2]["type"], "listening_patterns");
    assert_eq!(artist_widgets[2]["colSpan"], 6);
    assert_eq!(artist_widgets[3]["type"], "top_albums");
    assert_eq!(artist_widgets[3]["colSpan"], 3);
    assert_eq!(artist_widgets[4]["type"], "top_tracks");
    assert_eq!(artist_widgets[4]["colSpan"], 3);
    assert_eq!(artist_widgets[5]["type"], "history");
    assert_eq!(artist_widgets[5]["colSpan"], 6);

    let (status, album_default) =
        get(&state, &token, "/api/v1/dashboard/layout?template=album").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(album_default["version"], 0);
    let album_widgets = album_default["widgets"].as_array().expect("widgets array");
    assert_eq!(album_widgets.len(), 5);
    assert_eq!(album_widgets[0]["type"], "totals");
    assert_eq!(album_widgets[0]["colSpan"], 6);
    assert_eq!(album_widgets[1]["type"], "activity_chart");
    assert_eq!(album_widgets[1]["colSpan"], 6);
    assert_eq!(album_widgets[2]["type"], "listening_patterns");
    assert_eq!(album_widgets[2]["colSpan"], 6);
    assert_eq!(album_widgets[3]["type"], "top_tracks");
    assert_eq!(album_widgets[3]["colSpan"], 6);
    assert_eq!(album_widgets[4]["type"], "history");
    assert_eq!(album_widgets[4]["colSpan"], 6);

    let (status, track_default) =
        get(&state, &token, "/api/v1/dashboard/layout?template=track").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(track_default["version"], 0);
    let track_widgets = track_default["widgets"].as_array().expect("widgets array");
    assert_eq!(track_widgets.len(), 4);
    assert_eq!(track_widgets[0]["type"], "totals");
    assert_eq!(track_widgets[0]["colSpan"], 6);
    assert_eq!(track_widgets[1]["type"], "activity_chart");
    assert_eq!(track_widgets[1]["colSpan"], 6);
    assert_eq!(track_widgets[2]["type"], "listening_patterns");
    assert_eq!(track_widgets[2]["colSpan"], 6);
    assert_eq!(track_widgets[3]["type"], "history");
    assert_eq!(track_widgets[3]["colSpan"], 6);

    // 2. Unknown template rejected with 400 Bad Request
    let (status, _) = get(&state, &token, "/api/v1/dashboard/layout?template=invalid").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=invalid",
        artist_default.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 3. Matrix validation: reject home-only widgets on artist template
    for forbidden_type in &["now_playing", "top_artists", "unified_rankings"] {
        let mut invalid_artist = artist_default.clone();
        invalid_artist["widgets"][0]["type"] = json!(forbidden_type);
        let (status, _) = post(
            &state,
            Some(&token),
            Some("test-csrf"),
            "/api/v1/dashboard/layout?template=artist",
            invalid_artist,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "Expected {forbidden_type} to be rejected on artist template"
        );
    }

    // Matrix validation: reject music-only widget (history) on home template
    let (status, home_default) = get(&state, &token, "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::OK);
    let mut invalid_home = home_default.clone();
    invalid_home["widgets"][0]["type"] = json!("history");
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout",
        invalid_home,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "Expected history widget to be rejected on home template"
    );

    // 4. Modify and persist artist template layout
    let mut modified_artist = artist_default.clone();
    modified_artist["widgets"] = json!([
        {
            "id": "totals-custom",
            "type": "totals",
            "colSpan": 6
        },
        {
            "id": "history-custom",
            "type": "history",
            "colSpan": 6
        }
    ]);
    let (status, saved_artist) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=artist",
        modified_artist.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_artist["version"], 1);
    assert_eq!(saved_artist["widgets"].as_array().unwrap().len(), 2);

    // 5. Verify direct database storage and isolation:
    // settings has 'dashboard_layout_artist', while 'dashboard_layout' and others are untouched.
    let stored_artist_json: String =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='dashboard_layout_artist'")
            .fetch_one(&state.read_db)
            .await
            .unwrap();
    let parsed_artist: Value = serde_json::from_str(&stored_artist_json).unwrap();
    assert_eq!(parsed_artist["version"], 1);

    let stored_home: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='dashboard_layout'")
            .fetch_optional(&state.read_db)
            .await
            .unwrap();
    assert!(stored_home.is_none());

    let (status, read_home) = get(&state, &token, "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_home["version"], 0);

    let (status, read_album) = get(&state, &token, "/api/v1/dashboard/layout?template=album").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_album["version"], 0);

    // 6. Optimistic concurrency conflict on artist template
    let mut stale_artist = artist_default.clone();
    stale_artist["version"] = json!(0);
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=artist",
        stale_artist,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // 7. Empty music layout is permitted and persisted (does NOT fall back to default)
    let empty_artist = json!({
        "version": 1,
        "widgets": []
    });
    let (status, saved_empty) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=artist",
        empty_artist,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_empty["version"], 2);
    assert_eq!(saved_empty["widgets"].as_array().unwrap().len(), 0);

    let (status, read_empty) =
        get(&state, &token, "/api/v1/dashboard/layout?template=artist").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_empty["version"], 2);
    assert_eq!(read_empty["widgets"].as_array().unwrap().len(), 0);

    // Empty home layout is rejected
    let empty_home = json!({
        "version": 0,
        "widgets": []
    });
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=home",
        empty_home,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn music_template_header_size_persists_and_is_rejected_on_home() {
    let (_dir, state, token) = setup().await;

    // 1. Default artist template omits headerSize
    let (status, artist_default) =
        get(&state, &token, "/api/v1/dashboard/layout?template=artist").await;
    assert_eq!(status, StatusCode::OK);
    assert!(artist_default.get("headerSize").is_none());

    // 2. Saving headerSize="large" persists and is returned on GET
    let mut with_large = artist_default.clone();
    with_large["headerSize"] = json!("large");
    let (status, saved) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=artist",
        with_large,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["headerSize"], "large");

    let (status, read_back) = get(&state, &token, "/api/v1/dashboard/layout?template=artist").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_back["headerSize"], "large");

    // 2b. Shared across album and track templates
    let (status, album_read) = get(&state, &token, "/api/v1/dashboard/layout?template=album").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(album_read["headerSize"], "large");
    let (status, track_read) = get(&state, &token, "/api/v1/dashboard/layout?template=track").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(track_read["headerSize"], "large");

    // 3. Invalid headerSize value is rejected
    let mut invalid_size = read_back.clone();
    invalid_size["headerSize"] = json!("huge");
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=artist",
        invalid_size,
    )
    .await;
    assert!(status.is_client_error());

    // 4. headerSize is rejected on the Home template
    let (status, home_default) = get(&state, &token, "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::OK);
    let mut home_with_header = home_default;
    home_with_header["headerSize"] = json!("large");
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout",
        home_with_header,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 5. Saving without headerSize restores the omitted default
    let mut back_to_default = read_back;
    back_to_default
        .as_object_mut()
        .unwrap()
        .remove("headerSize");
    let (status, reset_saved) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=artist",
        back_to_default,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(reset_saved.get("headerSize").is_none());

    let (status, final_read) =
        get(&state, &token, "/api/v1/dashboard/layout?template=artist").await;
    assert_eq!(status, StatusCode::OK);
    assert!(final_read.get("headerSize").is_none());
}

#[tokio::test]
async fn selected_period_persists_across_requests() {
    let (_dir, state, token) = setup().await;
    let (status, prefs) = get(&state, &token, "/api/v1/preferences").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(prefs["selected_period"], "all");

    let (status, saved) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/preferences/period",
        json!({"period": "30d"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["selected_period"], "30d");

    let (status, reloaded) = get(&state, &token, "/api/v1/preferences").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reloaded["selected_period"], "30d");
}

#[tokio::test]
async fn album_template_layout_persistence_matrix_validation_and_concurrency() {
    let (_dir, state, token) = setup().await;

    // 1. Unconfigured album template layout returns deterministic default
    let (status, album_default) =
        get(&state, &token, "/api/v1/dashboard/layout?template=album").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(album_default["version"], 0);
    let album_widgets = album_default["widgets"].as_array().expect("widgets array");
    assert_eq!(album_widgets.len(), 5);
    assert_eq!(album_widgets[0]["type"], "totals");
    assert_eq!(album_widgets[0]["colSpan"], 6);
    assert_eq!(album_widgets[1]["type"], "activity_chart");
    assert_eq!(album_widgets[1]["colSpan"], 6);
    assert_eq!(album_widgets[2]["type"], "listening_patterns");
    assert_eq!(album_widgets[2]["colSpan"], 6);
    assert_eq!(album_widgets[3]["type"], "top_tracks");
    assert_eq!(album_widgets[3]["colSpan"], 6);
    assert_eq!(album_widgets[4]["type"], "history");
    assert_eq!(album_widgets[4]["colSpan"], 6);

    // 2. Matrix validation: reject forbidden widgets on album template
    // forbidden: top_albums, top_artists, now_playing, unified_rankings
    for forbidden_type in &[
        "top_albums",
        "top_artists",
        "now_playing",
        "unified_rankings",
    ] {
        let mut invalid_album = album_default.clone();
        invalid_album["widgets"][0]["type"] = json!(forbidden_type);
        let (status, _) = post(
            &state,
            Some(&token),
            Some("test-csrf"),
            "/api/v1/dashboard/layout?template=album",
            invalid_album,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "Expected {forbidden_type} to be rejected on album template"
        );
    }

    // 3. Matrix validation: allow valid widgets on album template
    // allowed: totals, activity_chart, listening_patterns, recent_listens, history, top_tracks
    let valid_album = json!({
        "version": 0,
        "widgets": [
            { "id": "w1", "type": "totals", "colSpan": 6 },
            { "id": "w2", "type": "activity_chart", "colSpan": 6 },
            { "id": "w3", "type": "listening_patterns", "colSpan": 6 },
            { "id": "w4", "type": "top_tracks", "colSpan": 6 },
            { "id": "w5", "type": "recent_listens", "colSpan": 3 },
            { "id": "w6", "type": "history", "colSpan": 6 }
        ]
    });
    let (status, saved_valid) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=album",
        valid_album,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_valid["version"], 1);
    assert_eq!(saved_valid["widgets"].as_array().unwrap().len(), 6);

    // 4. Persistence isolation: settings table has 'dashboard_layout_album',
    // while 'dashboard_layout', 'dashboard_layout_artist', 'dashboard_layout_track' remain absent.
    let stored_album_json: String =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='dashboard_layout_album'")
            .fetch_one(&state.read_db)
            .await
            .unwrap();
    let parsed_album: Value = serde_json::from_str(&stored_album_json).unwrap();
    assert_eq!(parsed_album["version"], 1);

    let stored_artist: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='dashboard_layout_artist'")
            .fetch_optional(&state.read_db)
            .await
            .unwrap();
    assert!(stored_artist.is_none());

    let (status, read_home) = get(&state, &token, "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_home["version"], 0);

    let (status, read_artist) =
        get(&state, &token, "/api/v1/dashboard/layout?template=artist").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_artist["version"], 0);

    // 5. Optimistic concurrency conflict on album template
    let mut stale_album = album_default.clone();
    stale_album["version"] = json!(0);
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=album",
        stale_album,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // 6. Empty album layout is permitted and persisted (does NOT fall back to default)
    let empty_album = json!({
        "version": 1,
        "widgets": []
    });
    let (status, saved_empty) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=album",
        empty_album,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_empty["version"], 2);
    assert_eq!(saved_empty["widgets"].as_array().unwrap().len(), 0);

    let (status, read_empty) = get(&state, &token, "/api/v1/dashboard/layout?template=album").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_empty["version"], 2);
    assert_eq!(read_empty["widgets"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn track_template_layout_persistence_matrix_validation_and_concurrency() {
    let (_dir, state, token) = setup().await;

    // 1. GET default track template layout
    let (status, track_default) =
        get(&state, &token, "/api/v1/dashboard/layout?template=track").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(track_default["version"], 0);
    let widgets = track_default["widgets"].as_array().expect("widgets array");
    assert_eq!(widgets.len(), 4);
    assert_eq!(widgets[0]["type"], "totals");
    assert_eq!(widgets[0]["colSpan"], 6);
    assert_eq!(widgets[1]["type"], "activity_chart");
    assert_eq!(widgets[1]["colSpan"], 6);
    assert_eq!(widgets[2]["type"], "listening_patterns");
    assert_eq!(widgets[2]["colSpan"], 6);
    assert_eq!(widgets[3]["type"], "history");
    assert_eq!(widgets[3]["colSpan"], 6);

    // 2. Matrix validation: reject forbidden widgets on track template
    for forbidden_type in &[
        "top_albums",
        "top_tracks",
        "top_artists",
        "now_playing",
        "unified_rankings",
        "discovery_ratio",
    ] {
        let mut invalid_track = track_default.clone();
        invalid_track["widgets"][0]["type"] = json!(forbidden_type);
        let (status, _) = post(
            &state,
            Some(&token),
            Some("test-csrf"),
            "/api/v1/dashboard/layout?template=track",
            invalid_track,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "Expected '{forbidden_type}' to be rejected on track template"
        );
    }

    // 3. Matrix validation: allow all compatible widgets on track template
    let valid_track_widgets = json!([
        { "id": "totals-1", "type": "totals", "colSpan": 6 },
        { "id": "activity-1", "type": "activity_chart", "colSpan": 6 },
        { "id": "patterns-1", "type": "listening_patterns", "colSpan": 6 },
        { "id": "recent-1", "type": "recent_listens", "colSpan": 6 },
        { "id": "history-1", "type": "history", "colSpan": 6 }
    ]);
    let mut modified_track = track_default.clone();
    modified_track["widgets"] = valid_track_widgets;

    let (status, saved_track) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=track",
        modified_track,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_track["version"], 1);
    assert_eq!(saved_track["widgets"].as_array().unwrap().len(), 5);

    // 4. Persistence and isolation check in SQLite
    let stored_track_json: String =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='dashboard_layout_track'")
            .fetch_one(&state.read_db)
            .await
            .unwrap();
    let parsed_track: Value = serde_json::from_str(&stored_track_json).unwrap();
    assert_eq!(parsed_track["version"], 1);
    assert_eq!(parsed_track["widgets"].as_array().unwrap().len(), 5);

    // Isolation: home, artist, album keys are not affected
    let stored_home: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='dashboard_layout'")
            .fetch_optional(&state.read_db)
            .await
            .unwrap();
    assert!(stored_home.is_none());

    let stored_artist: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='dashboard_layout_artist'")
            .fetch_optional(&state.read_db)
            .await
            .unwrap();
    assert!(stored_artist.is_none());

    // 5. Stale version rejected with 409 Conflict
    let mut stale_track = track_default.clone();
    stale_track["version"] = json!(0);
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=track",
        stale_track,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // 6. Empty track layout is permitted and persisted without fallback to default
    let empty_track = json!({
        "version": 1,
        "widgets": []
    });
    let (status, saved_empty) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=track",
        empty_track,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_empty["version"], 2);
    assert_eq!(saved_empty["widgets"].as_array().unwrap().len(), 0);

    let (status, read_empty) = get(&state, &token, "/api/v1/dashboard/layout?template=track").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_empty["version"], 2);
    assert_eq!(read_empty["widgets"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn album_scoped_consultation_aggregations_and_cache_isolation() {
    let (_dir, state, token) = setup().await;

    let e1 = Event {
        source: "spotify_api",
        source_key: "t1:1".into(),
        source_timestamp_ms: at("2025-06-01T10:00:00Z"),
        played_at_ms: at("2025-06-01T10:00:00Z"),
        listened_ms: Some(200000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000001",
            "type": "track",
            "name": "Track One",
            "duration_ms": 200000,
            "album": { "id": "album-a", "name": "Album Alpha", "images": [] },
            "artists": [{ "id": "art-1", "name": "Artist 1" }]
        }))
        .unwrap(),
        raw: json!({}),
    };

    let e2 = Event {
        source: "spotify_api",
        source_key: "t1:2".into(),
        source_timestamp_ms: at("2025-06-01T12:00:00Z"),
        played_at_ms: at("2025-06-01T12:00:00Z"),
        listened_ms: Some(200000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000001",
            "type": "track",
            "name": "Track One",
            "duration_ms": 200000,
            "album": { "id": "album-a", "name": "Album Alpha", "images": [] },
            "artists": [{ "id": "art-1", "name": "Artist 1" }]
        }))
        .unwrap(),
        raw: json!({}),
    };

    let e3 = Event {
        source: "spotify_api",
        source_key: "t2:1".into(),
        source_timestamp_ms: at("2025-06-01T14:00:00Z"),
        played_at_ms: at("2025-06-01T14:00:00Z"),
        listened_ms: Some(180000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000002",
            "type": "track",
            "name": "Track Two",
            "duration_ms": 180000,
            "album": { "id": "album-a", "name": "Album Alpha", "images": [] },
            "artists": [{ "id": "art-1", "name": "Artist 1" }]
        }))
        .unwrap(),
        raw: json!({}),
    };

    let e4 = Event {
        source: "spotify_api",
        source_key: "t3:1".into(),
        source_timestamp_ms: at("2025-06-01T16:00:00Z"),
        played_at_ms: at("2025-06-01T16:00:00Z"),
        listened_ms: Some(150000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000003",
            "type": "track",
            "name": "Track Three",
            "duration_ms": 150000,
            "album": { "id": "album-b", "name": "Album Beta", "images": [] },
            "artists": [{ "id": "art-2", "name": "Artist 2" }]
        }))
        .unwrap(),
        raw: json!({}),
    };

    save(&state.storage, &[e1, e2, e3, e4]).await;

    let album_a_id: String = sqlx::query_scalar("SELECT id FROM albums WHERE name='Album Alpha'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();
    let album_b_id: String = sqlx::query_scalar("SELECT id FROM albums WHERE name='Album Beta'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();

    // Query Album A
    let (status, album_a) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/music/albums/{album_a_id}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(album_a["totals"]["listens"], 3);
    assert_eq!(album_a["totals"]["tracks"], 2);
    assert_eq!(album_a["totals"]["actual_ms"], 580000);

    // Rankings for tracks in Album A
    let (status, tracks_a) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/rankings/tracks?album={album_a_id}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let items_a = tracks_a["items"].as_array().expect("items array");
    assert_eq!(items_a.len(), 2);
    assert_eq!(items_a[0]["name"], "Track One");
    assert_eq!(items_a[0]["plays"], 2);
    assert_eq!(items_a[1]["name"], "Track Two");
    assert_eq!(items_a[1]["plays"], 1);

    // Query Album B
    let (status, album_b) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/music/albums/{album_b_id}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(album_b["totals"]["listens"], 1);
    assert_eq!(album_b["totals"]["tracks"], 1);
    assert_eq!(album_b["totals"]["actual_ms"], 150000);

    // Rankings for tracks in Album B
    let (status, tracks_b) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/rankings/tracks?album={album_b_id}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let items_b = tracks_b["items"].as_array().expect("items array");
    assert_eq!(items_b.len(), 1);
    assert_eq!(items_b[0]["name"], "Track Three");
    assert_eq!(items_b[0]["plays"], 1);

    // Cache isolation: Query Album A again and ensure results are identical
    let (status, album_a_cached) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/music/albums/{album_a_id}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(album_a_cached["totals"]["listens"], 3);
    assert_eq!(album_a_cached["totals"]["tracks"], 2);
    assert_eq!(album_a_cached["totals"]["actual_ms"], 580000);
}

#[tokio::test]
async fn calendar_milestones_and_discovery_ratio_layout_matrix_validation() {
    let (_dir, state, token) = setup().await;

    // 1. Default Home layout does NOT include listening_calendar or listening_milestones,
    //    but Home template allows adding and saving both.
    let (status, home_layout) = get(&state, &token, "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::OK);
    let default_types: Vec<&str> = home_layout["widgets"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|w| w["type"].as_str())
        .collect();
    assert!(!default_types.contains(&"listening_calendar"));
    assert!(!default_types.contains(&"listening_milestones"));

    let mut valid_home = home_layout.clone();
    valid_home["widgets"] = json!([
        { "id": "cal-home", "type": "listening_calendar", "colSpan": 6 },
        { "id": "ms-home", "type": "listening_milestones", "colSpan": 6 }
    ]);
    let (status, saved_home) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout",
        valid_home,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_home["widgets"].as_array().unwrap().len(), 2);

    let (status, reloaded_home) = get(&state, &token, "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reloaded_home["widgets"][0]["type"], "listening_calendar");
    assert_eq!(reloaded_home["widgets"][1]["type"], "listening_milestones");

    // 2. Artist template allows listening_calendar, listening_milestones, discovery_ratio
    let (status, artist_layout) =
        get(&state, &token, "/api/v1/dashboard/layout?template=artist").await;
    assert_eq!(status, StatusCode::OK);

    let mut valid_artist = artist_layout.clone();
    valid_artist["widgets"] = json!([
        { "id": "cal-1", "type": "listening_calendar", "colSpan": 6 },
        { "id": "ms-1", "type": "listening_milestones", "colSpan": 6 },
        { "id": "dr-1", "type": "discovery_ratio", "colSpan": 3 }
    ]);
    let (status, saved_artist) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=artist",
        valid_artist,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_artist["widgets"].as_array().unwrap().len(), 3);

    // 3. Album template allows listening_calendar, listening_milestones, discovery_ratio
    let (status, album_layout) =
        get(&state, &token, "/api/v1/dashboard/layout?template=album").await;
    assert_eq!(status, StatusCode::OK);

    let mut valid_album = album_layout.clone();
    valid_album["widgets"] = json!([
        { "id": "cal-alb", "type": "listening_calendar", "colSpan": 6 },
        { "id": "ms-alb", "type": "listening_milestones", "colSpan": 6 },
        { "id": "dr-alb", "type": "discovery_ratio", "colSpan": 3 }
    ]);
    let (status, saved_album) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=album",
        valid_album,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_album["widgets"].as_array().unwrap().len(), 3);

    // 4. Track template allows listening_calendar and listening_milestones, but REJECTS discovery_ratio
    let (status, track_layout) =
        get(&state, &token, "/api/v1/dashboard/layout?template=track").await;
    assert_eq!(status, StatusCode::OK);

    // discovery_ratio rejected on track template
    let mut invalid_track = track_layout.clone();
    invalid_track["widgets"] = json!([
        { "id": "dr-trk", "type": "discovery_ratio", "colSpan": 3 }
    ]);
    let (status, _) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=track",
        invalid_track,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "Expected discovery_ratio to be rejected on track template"
    );

    // listening_calendar and listening_milestones accepted on track template
    let mut valid_track = track_layout.clone();
    valid_track["widgets"] = json!([
        { "id": "cal-trk", "type": "listening_calendar", "colSpan": 6 },
        { "id": "ms-trk", "type": "listening_milestones", "colSpan": 6 }
    ]);
    let (status, saved_track) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=track",
        valid_track,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved_track["widgets"].as_array().unwrap().len(), 2);

    // 5. listening_milestones MUST NOT accept period_override (reject with 400 Bad Request)
    for template_name in &["home", "artist", "album", "track"] {
        let (status, base_layout) = get(
            &state,
            &token,
            &format!("/api/v1/dashboard/layout?template={template_name}"),
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        let mut invalid_override = base_layout.clone();
        invalid_override["widgets"] = json!([
            {
                "id": "ms-override",
                "type": "listening_milestones",
                "colSpan": 6,
                "periodOverride": "30d"
            }
        ]);
        let (status, _) = post(
            &state,
            Some(&token),
            Some("test-csrf"),
            &format!("/api/v1/dashboard/layout?template={template_name}"),
            invalid_override,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "Expected listening_milestones with period_override to be rejected on {template_name} template"
        );
    }
}

#[tokio::test]
async fn discovery_ratio_scoped_and_rejected_for_track() {
    let (_dir, state, token) = setup().await;

    // Seed events:
    // Artist 1 / Album 1:
    // - Track 1: historical play in Jan 2025
    // - Track 1: repeated play in Feb 2025
    // - Track 2: discovery play in Feb 2025
    // Artist 2 / Album 2:
    // - Track 3: historical play in Jan 2025
    // - Track 3: repeat in Feb 2025
    let e1 = Event {
        source: "spotify_api",
        source_key: "t1:1".into(),
        source_timestamp_ms: at("2025-01-10T10:00:00Z"),
        played_at_ms: at("2025-01-10T10:00:00Z"),
        listened_ms: Some(200000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000001",
            "type": "track",
            "name": "Track One",
            "duration_ms": 200000,
            "album": { "id": "alb-1", "name": "Album One", "images": [] },
            "artists": [{ "id": "art-1", "name": "Artist One" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    let e2 = Event {
        source: "spotify_api",
        source_key: "t1:2".into(),
        source_timestamp_ms: at("2025-02-10T10:00:00Z"),
        played_at_ms: at("2025-02-10T10:00:00Z"),
        listened_ms: Some(200000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000001",
            "type": "track",
            "name": "Track One",
            "duration_ms": 200000,
            "album": { "id": "alb-1", "name": "Album One", "images": [] },
            "artists": [{ "id": "art-1", "name": "Artist One" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    let e3 = Event {
        source: "spotify_api",
        source_key: "t2:1".into(),
        source_timestamp_ms: at("2025-02-15T12:00:00Z"),
        played_at_ms: at("2025-02-15T12:00:00Z"),
        listened_ms: Some(180000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000002",
            "type": "track",
            "name": "Track Two",
            "duration_ms": 180000,
            "album": { "id": "alb-1", "name": "Album One", "images": [] },
            "artists": [{ "id": "art-1", "name": "Artist One" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    let e4 = Event {
        source: "spotify_api",
        source_key: "t3:1".into(),
        source_timestamp_ms: at("2025-01-05T10:00:00Z"),
        played_at_ms: at("2025-01-05T10:00:00Z"),
        listened_ms: Some(220000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000003",
            "type": "track",
            "name": "Track Three",
            "duration_ms": 220000,
            "album": { "id": "alb-2", "name": "Album Two", "images": [] },
            "artists": [{ "id": "art-2", "name": "Artist Two" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    let e5 = Event {
        source: "spotify_api",
        source_key: "t3:2".into(),
        source_timestamp_ms: at("2025-02-20T10:00:00Z"),
        played_at_ms: at("2025-02-20T10:00:00Z"),
        listened_ms: Some(220000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000003",
            "type": "track",
            "name": "Track Three",
            "duration_ms": 220000,
            "album": { "id": "alb-2", "name": "Album Two", "images": [] },
            "artists": [{ "id": "art-2", "name": "Artist Two" }]
        }))
        .unwrap(),
        raw: json!({}),
    };

    save(&state.storage, &[e1, e2, e3, e4, e5]).await;

    let art1_id: String = sqlx::query_scalar("SELECT id FROM artists WHERE name='Artist One'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();
    let art2_id: String = sqlx::query_scalar("SELECT id FROM artists WHERE name='Artist Two'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();
    let alb1_id: String = sqlx::query_scalar("SELECT id FROM albums WHERE name='Album One'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();
    let trk1_id: String = sqlx::query_scalar("SELECT id FROM tracks WHERE title='Track One'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();

    // 1. Scoped to Artist One in Feb 2025: 1 discovery (Track 2), 1 repeat (Track 1)
    let (status, dr_art1) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/discovery-ratio?kind=artists&id={art1_id}&from=2025-02-01&to=2025-02-28"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(dr_art1["discoveries"], 1);
    assert_eq!(dr_art1["repeats"], 1);
    assert_eq!(dr_art1["total"], 2);
    assert_eq!(dr_art1["discovery_percent"], 50.0);

    // 2. Scoped to Artist Two in Feb 2025: 0 discoveries, 1 repeat (Track 3)
    let (status, dr_art2) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/discovery-ratio?kind=artists&id={art2_id}&from=2025-02-01&to=2025-02-28"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(dr_art2["discoveries"], 0);
    assert_eq!(dr_art2["repeats"], 1);
    assert_eq!(dr_art2["total"], 1);
    assert_eq!(dr_art2["discovery_percent"], 0.0);

    // 3. Scoped to Album One in Feb 2025
    let (status, dr_alb1) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/discovery-ratio?kind=albums&id={alb1_id}&from=2025-02-01&to=2025-02-28"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(dr_alb1["discoveries"], 1);
    assert_eq!(dr_alb1["repeats"], 1);

    // 4. Discovery ratio REJECTED for track scope (400 Bad Request)
    let (status, _) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/discovery-ratio?kind=tracks&id={trk1_id}"),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "Expected discovery ratio with kind=tracks to return 400"
    );

    let (status, _) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/discovery-ratio?track={trk1_id}"),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "Expected discovery ratio with track param to return 400"
    );

    // 5. Invalid kind rejected (400)
    let (status, _) = get(
        &state,
        &token,
        "/api/v1/consultation/discovery-ratio?kind=invalid&id=123",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 6. Kind without id rejected (400)
    let (status, _) = get(
        &state,
        &token,
        "/api/v1/consultation/discovery-ratio?kind=artists",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 7. Id without kind rejected (400)
    let (status, _) = get(
        &state,
        &token,
        "/api/v1/consultation/discovery-ratio?id=123",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn listening_calendar_scoping_zeros_dst_and_years() {
    let (_dir, state, token) = setup().await;

    // Seed listens for Artist A across June 2024:
    // - 2024-06-10: 2 counted listens
    // - 2024-06-11: 1 counted listen
    // - 2024-06-12: 0 listens (empty day)
    // - 2024-06-13: 1 counted listen
    // - 2024-06-14: 1 uncounted short listen (15s) -> count must be 0!
    // - 2024-06-15: 1 listen for Artist B (must NOT be counted for Artist A)
    // - 2025-01-15: 1 counted listen in 2025 (multi-year interval)
    let e1 = Event {
        source: "spotify_api",
        source_key: "cal:1".into(),
        source_timestamp_ms: at("2024-06-10T08:00:00Z"),
        played_at_ms: at("2024-06-10T08:00:00Z"),
        listened_ms: Some(180000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000010",
            "type": "track",
            "name": "Track A1",
            "duration_ms": 180000,
            "album": { "id": "cal-alb-a", "name": "Album Cal A", "images": [] },
            "artists": [{ "id": "cal-art-a", "name": "Artist Cal A" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    let e2 = Event {
        source: "spotify_api",
        source_key: "cal:2".into(),
        source_timestamp_ms: at("2024-06-10T20:00:00Z"),
        played_at_ms: at("2024-06-10T20:00:00Z"),
        listened_ms: Some(180000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000010",
            "type": "track",
            "name": "Track A1",
            "duration_ms": 180000,
            "album": { "id": "cal-alb-a", "name": "Album Cal A", "images": [] },
            "artists": [{ "id": "cal-art-a", "name": "Artist Cal A" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    let e3 = Event {
        source: "spotify_api",
        source_key: "cal:3".into(),
        source_timestamp_ms: at("2024-06-11T12:00:00Z"),
        played_at_ms: at("2024-06-11T12:00:00Z"),
        listened_ms: Some(180000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000010",
            "type": "track",
            "name": "Track A1",
            "duration_ms": 180000,
            "album": { "id": "cal-alb-a", "name": "Album Cal A", "images": [] },
            "artists": [{ "id": "cal-art-a", "name": "Artist Cal A" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    let e4 = Event {
        source: "spotify_api",
        source_key: "cal:4".into(),
        source_timestamp_ms: at("2024-06-13T14:00:00Z"),
        played_at_ms: at("2024-06-13T14:00:00Z"),
        listened_ms: Some(180000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000010",
            "type": "track",
            "name": "Track A1",
            "duration_ms": 180000,
            "album": { "id": "cal-alb-a", "name": "Album Cal A", "images": [] },
            "artists": [{ "id": "cal-art-a", "name": "Artist Cal A" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    // Uncounted short play (<30s)
    let e5 = Event {
        source: "spotify_api",
        source_key: "cal:5".into(),
        source_timestamp_ms: at("2024-06-14T10:00:00Z"),
        played_at_ms: at("2024-06-14T10:00:00Z"),
        listened_ms: Some(15000),
        duration_kind: DurationKind::Actual,
        counted: false,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000010",
            "type": "track",
            "name": "Track A1",
            "duration_ms": 180000,
            "album": { "id": "cal-alb-a", "name": "Album Cal A", "images": [] },
            "artists": [{ "id": "cal-art-a", "name": "Artist Cal A" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    // Play for Artist B
    let e6 = Event {
        source: "spotify_api",
        source_key: "cal:6".into(),
        source_timestamp_ms: at("2024-06-15T10:00:00Z"),
        played_at_ms: at("2024-06-15T10:00:00Z"),
        listened_ms: Some(180000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000020",
            "type": "track",
            "name": "Track B1",
            "duration_ms": 180000,
            "album": { "id": "cal-alb-b", "name": "Album Cal B", "images": [] },
            "artists": [{ "id": "cal-art-b", "name": "Artist Cal B" }]
        }))
        .unwrap(),
        raw: json!({}),
    };
    // 2025 play for Artist A
    let e7 = Event {
        source: "spotify_api",
        source_key: "cal:7".into(),
        source_timestamp_ms: at("2025-01-15T10:00:00Z"),
        played_at_ms: at("2025-01-15T10:00:00Z"),
        listened_ms: Some(180000),
        duration_kind: DurationKind::Actual,
        counted: true,
        track: parse_track(&json!({
            "uri": "spotify:track:0000000000000000000010",
            "type": "track",
            "name": "Track A1",
            "duration_ms": 180000,
            "album": { "id": "cal-alb-a", "name": "Album Cal A", "images": [] },
            "artists": [{ "id": "cal-art-a", "name": "Artist Cal A" }]
        }))
        .unwrap(),
        raw: json!({}),
    };

    save(&state.storage, &[e1, e2, e3, e4, e5, e6, e7]).await;

    let art_a_id: String = sqlx::query_scalar("SELECT id FROM artists WHERE name='Artist Cal A'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();
    let alb_a_id: String = sqlx::query_scalar("SELECT id FROM albums WHERE name='Album Cal A'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();
    let trk_a_id: String = sqlx::query_scalar("SELECT id FROM tracks WHERE title='Track A1'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();

    // 1. Global scope allowed for Overview (200 OK)
    let (status, _) = get(&state, &token, "/api/v1/consultation/calendar").await;
    assert_eq!(status, StatusCode::OK);

    // 2. Query June 10 - June 14, 2024 for Artist A
    let (status, cal) = get(
        &state,
        &token,
        &format!(
            "/api/v1/consultation/calendar?kind=artists&id={art_a_id}&from=2024-06-10&to=2024-06-14"
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cal["total_listens"], 4);
    let days = cal["days"].as_array().expect("days array");
    assert_eq!(days.len(), 5);

    // Day 0: 2024-06-10 (2 counted listens)
    assert_eq!(days[0]["date"], "2024-06-10");
    assert_eq!(days[0]["count"], 2);

    // Day 1: 2024-06-11 (1 counted listen)
    assert_eq!(days[1]["date"], "2024-06-11");
    assert_eq!(days[1]["count"], 1);

    // Day 2: 2024-06-12 (0 listens - included explicitly!)
    assert_eq!(days[2]["date"], "2024-06-12");
    assert_eq!(days[2]["count"], 0);

    // Day 3: 2024-06-13 (1 counted listen)
    assert_eq!(days[3]["date"], "2024-06-13");
    assert_eq!(days[3]["count"], 1);

    // Day 4: 2024-06-14 (1 uncounted listen -> count is 0)
    assert_eq!(days[4]["date"], "2024-06-14");
    assert_eq!(days[4]["count"], 0);

    // 3. Years list contains all active years for Artist A
    let years = cal["years"].as_array().expect("years array");
    assert_eq!(years.len(), 2);
    assert_eq!(years[0], 2025);
    assert_eq!(years[1], 2024);

    // 4. Year navigation: query year=2024
    let (status, cal_2024) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/calendar?kind=artists&id={art_a_id}&year=2024"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    // 2024 is a leap year (366 days)
    assert_eq!(cal_2024["days"].as_array().unwrap().len(), 366);
    assert_eq!(cal_2024["total_listens"], 4);

    // 5. Scoped to album
    let (status, cal_alb) = get(
        &state,
        &token,
        &format!(
            "/api/v1/consultation/calendar?kind=albums&id={alb_a_id}&from=2024-06-10&to=2024-06-14"
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cal_alb["total_listens"], 4);

    // 6. Scoped to track
    let (status, cal_trk) = get(
        &state,
        &token,
        &format!(
            "/api/v1/consultation/calendar?kind=tracks&id={trk_a_id}&from=2024-06-10&to=2024-06-14"
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cal_trk["total_listens"], 4);

    // 7. Empty entity returns totalListens = 0 and valid structure
    let (status, empty_cal) = get(
        &state,
        &token,
        "/api/v1/consultation/calendar?kind=artists&id=non-existent-artist",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(empty_cal["total_listens"], 0);
    assert_eq!(empty_cal["days"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn listening_milestones_thresholds_streaks_and_all_time() {
    let (_dir, state, token) = setup().await;

    // Seed 12 events for Artist MS:
    // First listen on 2024-01-01 10:00:00: "First Song"
    // Streaks:
    // - 2024-01-01: 1 listen
    // - 2024-01-02: 2 listens (same day - does not lengthen streak!)
    // - 2024-01-03: 1 listen -> streak is 3 days (Jan 1, Jan 2, Jan 3)
    // - Gap: Jan 4 no listens (breaks streak!)
    // - 2024-01-05: 1 listen
    // - 2024-01-06: 1 listen -> streak is 2 days
    // - Jan 7 to Jan 12: 1 listen each day to reach 12 listens total
    //   Threshold 10 reached on Jan 10!
    // Last listen on 2024-01-12: "Last Song"
    let mut events = Vec::new();

    let titles = [
        "First Song",
        "Second Song",
        "Third Song",
        "Fourth Song",
        "Fifth Song",
        "Sixth Song",
        "Seventh Song",
        "Eighth Song",
        "Ninth Song",
        "Tenth Song",
        "Eleventh Song",
        "Last Song",
    ];

    let timestamps = [
        "2024-01-01T10:00:00Z",
        "2024-01-02T09:00:00Z",
        "2024-01-02T20:00:00Z", // multiple listens on Jan 2
        "2024-01-03T10:00:00Z", // streak end (3 days)
        // gap Jan 4
        "2024-01-05T10:00:00Z",
        "2024-01-06T10:00:00Z",
        "2024-01-07T10:00:00Z",
        "2024-01-08T10:00:00Z",
        "2024-01-09T10:00:00Z",
        "2024-01-10T10:00:00Z", // 10th listen!
        "2024-01-11T10:00:00Z",
        "2024-01-12T10:00:00Z", // 12th listen!
    ];

    for i in 0..12 {
        let ts = at(timestamps[i]);
        events.push(Event {
            source: "spotify_api",
            source_key: format!("ms:{i}"),
            source_timestamp_ms: ts,
            played_at_ms: ts,
            listened_ms: Some(200000),
            duration_kind: DurationKind::Actual,
            counted: true,
            track: parse_track(&json!({
                "uri": format!("spotify:track:{:022}", i + 100),
                "type": "track",
                "name": titles[i],
                "duration_ms": 200000,
                "album": { "id": "ms-alb", "name": "Milestone Album", "images": [] },
                "artists": [{ "id": "ms-art", "name": "Artist MS" }]
            }))
            .unwrap(),
            raw: json!({}),
        });
    }

    save(&state.storage, &events).await;

    let art_ms_id: String = sqlx::query_scalar("SELECT id FROM artists WHERE name='Artist MS'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();

    // 1. Global scope allowed for Overview (200 OK)
    let (status, _) = get(&state, &token, "/api/v1/consultation/milestones").await;
    assert_eq!(status, StatusCode::OK);

    // 2. Query milestones
    let (status, ms) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/milestones?kind=artists&id={art_ms_id}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ms["total_listens"], 12);

    // First listen
    assert_eq!(ms["first_listen"]["track_title"], "First Song");
    assert_eq!(
        ms["first_listen"]["played_at_ms"],
        at("2024-01-01T10:00:00Z")
    );

    // Last listen
    assert_eq!(ms["last_listen"]["track_title"], "Last Song");
    assert_eq!(
        ms["last_listen"]["played_at_ms"],
        at("2024-01-12T10:00:00Z")
    );

    // Threshold 10
    let thresholds = ms["thresholds"].as_array().expect("thresholds array");
    assert_eq!(thresholds.len(), 1);
    assert_eq!(thresholds[0]["count"], 10);
    assert_eq!(thresholds[0]["reached_at_ms"], at("2024-01-10T10:00:00Z"));

    // Longest streak: Jan 5 - Jan 12 is 8 consecutive calendar days!
    // (Jan 1, 2, 3 was 3 days. Jan 5, 6, 7, 8, 9, 10, 11, 12 is 8 days!)
    assert_eq!(ms["longest_streak"]["days"], 8);
    assert_eq!(ms["longest_streak"]["start_date"], "2024-01-05");
    assert_eq!(ms["longest_streak"]["end_date"], "2024-01-12");

    // Current streak: ended in Jan 2024 (well before today/yesterday) -> 0 days
    assert_eq!(ms["current_streak"]["days"], 0);

    // 3. All-time behavior: passing ?period=today or custom dates still evaluates whole history!
    let (status, ms_filtered) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/milestones?kind=artists&id={art_ms_id}&period=today"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ms_filtered["total_listens"], 12);
    assert_eq!(ms_filtered["first_listen"]["track_title"], "First Song");
    assert_eq!(ms_filtered["last_listen"]["track_title"], "Last Song");

    // 4. Empty entity returns zero/None state without error
    let (status, ms_empty) = get(
        &state,
        &token,
        "/api/v1/consultation/milestones?kind=artists&id=non-existent-artist",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ms_empty["total_listens"], 0);
    assert!(ms_empty["first_listen"].is_null());
    assert!(ms_empty["last_listen"].is_null());
    assert_eq!(ms_empty["thresholds"].as_array().unwrap().len(), 0);
    assert_eq!(ms_empty["longest_streak"]["days"], 0);
    assert_eq!(ms_empty["current_streak"]["days"], 0);
}

#[tokio::test]
async fn dashboard_layout_rejects_duplicate_widget_ids_and_duplicate_widget_types() {
    let (_dir, state, token) = setup().await;

    // 1. Duplicate widget ID
    let layout_dup_id = json!({
        "version": 0,
        "widgets": [
            { "id": "dup-id", "type": "totals", "colSpan": 6 },
            { "id": "dup-id", "type": "activity_chart", "colSpan": 6 }
        ]
    });
    let (status, err) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=home",
        layout_dup_id,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        err["error"]
            .as_str()
            .unwrap_or("")
            .contains("Duplicate widget ID 'dup-id'")
    );

    // 2. Duplicate widget type
    let layout_dup_type = json!({
        "version": 0,
        "widgets": [
            { "id": "totals-1", "type": "totals", "colSpan": 6 },
            { "id": "totals-2", "type": "totals", "colSpan": 6 }
        ]
    });
    let (status, err) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=home",
        layout_dup_type,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        err["error"]
            .as_str()
            .unwrap_or("")
            .contains("Duplicate widget type 'totals'")
    );
}

#[tokio::test]
async fn music_page_selective_totals_skips_heavy_query_when_disabled() {
    let (_dir, state, token) = setup().await;
    save(
        &state.storage,
        &[event(
            1,
            at("2024-06-10T12:00:00Z"),
            Some(180_000),
            DurationKind::Actual,
            &[("art-select-totals", "Selective Artist")],
        )],
    )
    .await;
    let art_id: String = sqlx::query_scalar("SELECT id FROM artists WHERE name='Selective Artist'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();

    // Default request includes totals
    let (status, with_totals) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/music/artists/{art_id}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(with_totals["totals"]["records"], 1);
    assert_eq!(with_totals["totals"]["listens"], 1);

    // include_totals=false skips query and returns zeroed Totals
    let (status, without_totals) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/music/artists/{art_id}?include_totals=false"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(without_totals["totals"]["records"], 0);
    assert_eq!(without_totals["totals"]["listens"], 0);
    assert_eq!(without_totals["totals"]["tracks"], 0);
    assert_eq!(without_totals["totals"]["actual_ms"], 0);
}

#[tokio::test]
async fn calendar_long_history_defaults_to_most_recent_active_year_without_failing() {
    let (_dir, state, token) = setup().await;
    // 2012 and 2025 are ~13 years apart (>4700 days!)
    save(
        &state.storage,
        &[
            event(
                1,
                at("2012-01-15T12:00:00Z"),
                Some(180_000),
                DurationKind::Actual,
                &[("art-long-history", "Archive Legend")],
            ),
            event(
                2,
                at("2025-05-20T14:00:00Z"),
                Some(200_000),
                DurationKind::Actual,
                &[("art-long-history", "Archive Legend")],
            ),
        ],
    )
    .await;
    let art_id: String = sqlx::query_scalar("SELECT id FROM artists WHERE name='Archive Legend'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();

    // Initial load with default "all" and no year param must succeed, defaulting to 2025
    let (status, cal) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/calendar?kind=artists&id={art_id}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let years = cal["years"].as_array().expect("years array");
    assert_eq!(years.len(), 2);
    assert_eq!(years[0], 2025);
    assert_eq!(years[1], 2012);

    // Days are returned for the most recent year (2025)
    let days = cal["days"].as_array().expect("days array");
    assert!(!days.is_empty());
    assert!(days[0]["date"].as_str().unwrap().starts_with("2025"));
    assert_eq!(cal["total_listens"], 1);

    // Year navigation to 2012 works as expected
    let (status, cal_2012) = get(
        &state,
        &token,
        &format!("/api/v1/consultation/calendar?kind=artists&id={art_id}&year=2012"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let days_2012 = cal_2012["days"].as_array().expect("days array");
    assert!(!days_2012.is_empty());
    assert!(days_2012[0]["date"].as_str().unwrap().starts_with("2012"));
    assert_eq!(cal_2012["total_listens"], 1);
}

#[tokio::test]
async fn on_this_day_requires_auth_and_returns_prior_years_in_assigned_calendar() {
    let (_dir, state, token) = setup().await;

    // Unauthenticated request returns 401
    let unauth = web::router(state.clone())
        .oneshot(
            Request::builder()
                .uri("/api/v1/on-this-day")
                .header("host", "127.0.0.1:3210")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // Build events on today's assigned-calendar month-day in current year (excluded) and prior years (included)
    let (init_status, init_body) = get(&state, &token, "/api/v1/on-this-day").await;
    assert_eq!(init_status, StatusCode::OK);
    let today = chrono::NaiveDate::parse_from_str(init_body["today"].as_str().unwrap(), "%Y-%m-%d")
        .unwrap();
    let cur_year = chrono::Datelike::year(&today);
    let month = chrono::Datelike::month(&today);
    let day = chrono::Datelike::day(&today);
    let prev_date = |y: i32| -> chrono::NaiveDate {
        chrono::NaiveDate::from_ymd_opt(y, month, day)
            .unwrap_or_else(|| chrono::NaiveDate::from_ymd_opt(y, 2, 28).unwrap())
    };
    let d_cur = today;
    let d_y1 = prev_date(cur_year - 1);
    let d_y2 = prev_date(cur_year - 2);
    let ts_for = |d: chrono::NaiveDate, hour: u32| -> i64 {
        d.and_hms_opt(hour, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp_millis()
    };

    save(
        &state.storage,
        &[
            // Current year listen: must be excluded from On this day
            event(
                1,
                ts_for(d_cur, 12),
                Some(180_000),
                DurationKind::Actual,
                &[("art-otd-cur", "Current Year Artist")],
            ),
            // 1 year ago: 2 counted listens + 1 below-threshold uncounted listen
            event(
                2,
                ts_for(d_y1, 10),
                Some(180_000),
                DurationKind::Actual,
                &[("art-otd-1", "Memory Artist One")],
            ),
            event(
                2,
                ts_for(d_y1, 11),
                Some(200_000),
                DurationKind::Estimated,
                &[("art-otd-1", "Memory Artist One")],
            ),
            event(
                3,
                ts_for(d_y1, 12),
                Some(10_000),
                DurationKind::Actual,
                &[("art-otd-uncounted", "Uncounted Artist")],
            ),
            // 2 years ago: 1 counted listen
            event(
                4,
                ts_for(d_y2, 15),
                Some(240_000),
                DurationKind::Actual,
                &[("art-otd-2", "Memory Artist Two")],
            ),
        ],
    )
    .await;

    let (status, body) = get(&state, &token, "/api/v1/on-this-day").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["today"], d_cur.to_string());
    assert_eq!(body["month_day"], format!("{month:02}-{day:02}"));

    let years = body["years"].as_array().unwrap();
    if d_y1.month() == month && d_y1.day() == day {
        assert_eq!(years[0]["year"], cur_year - 1);
        assert_eq!(years[0]["date"], d_y1.to_string());
        assert_eq!(years[0]["listens"], 2);
        assert_eq!(years[0]["actual_ms"], 180_000);
        assert_eq!(years[0]["estimated_ms"], 200_000);
        assert_eq!(years[0]["top_tracks"][0]["plays"], 2);
        assert_eq!(years[0]["top_artists"][0]["name"], "Memory Artist One");
    }

    // Verify assigned calendar boundary via browse::on_this_day_at
    let mut view = state.storage.read_view().await.unwrap();
    let tz_now = at("2026-06-15T22:30:00Z");
    let res = browse::on_this_day_at(&mut view.transaction, tz_now)
        .await
        .unwrap();
    assert_eq!(res.today, "2026-06-16");
    assert_eq!(res.month_day, "06-16");
}

#[tokio::test]
async fn top_rated_requires_auth_and_returns_sorted_entities_with_corrections() {
    let (_dir, state, token) = setup().await;

    let unauth = web::router(state.clone())
        .oneshot(
            Request::builder()
                .uri("/api/v1/top-rated")
                .header("host", "127.0.0.1:3210")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    save(
        &state.storage,
        &[
            event(
                10,
                at("2025-01-10T10:00:00Z"),
                Some(180_000),
                DurationKind::Actual,
                &[("art-tr-a", "Alpha Artist")],
            ),
            event(
                11,
                at("2025-01-11T10:00:00Z"),
                Some(180_000),
                DurationKind::Actual,
                &[("art-tr-b", "Beta Artist")],
            ),
            event(
                11,
                at("2025-01-12T10:00:00Z"),
                Some(180_000),
                DurationKind::Actual,
                &[("art-tr-b", "Beta Artist")],
            ),
        ],
    )
    .await;

    let art_a: String = sqlx::query_scalar(
        "SELECT group_id FROM name_group_members WHERE kind='artists' AND entity_id=(SELECT id FROM artists WHERE name='Alpha Artist')",
    )
    .fetch_one(&state.read_db)
    .await
    .unwrap();
    let art_b: String = sqlx::query_scalar(
        "SELECT group_id FROM name_group_members WHERE kind='artists' AND entity_id=(SELECT id FROM artists WHERE name='Beta Artist')",
    )
    .fetch_one(&state.read_db)
    .await
    .unwrap();
    let alb_a: String = sqlx::query_scalar(
        "SELECT group_id FROM name_group_members WHERE kind='albums' AND entity_id=(SELECT id FROM albums WHERE name='Album 010')",
    )
    .fetch_one(&state.read_db)
    .await
    .unwrap();
    let trk_a: String = sqlx::query_scalar("SELECT id FROM tracks WHERE title='Track 010'")
        .fetch_one(&state.read_db)
        .await
        .unwrap();

    // Rate art_a 5.0, art_b 4.5, alb_a 4.0, trk_a 5.0 + rename art_a locally
    let mut tx = state.storage.writer.begin().await.unwrap();
    sqlx::query("INSERT INTO local_corrections VALUES ('artist', ?, 'rating', '5.0')")
        .bind(&art_a)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO local_corrections VALUES ('artist', ?, 'name', '\"Alpha Corrected\"')",
    )
    .bind(&art_a)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("INSERT INTO local_corrections VALUES ('artist', ?, 'rating', '4.5')")
        .bind(&art_b)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("INSERT INTO local_corrections VALUES ('album', ?, 'rating', '4.0')")
        .bind(&alb_a)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("INSERT INTO local_corrections VALUES ('track', ?, 'rating', '5.0')")
        .bind(&trk_a)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    let (status, body) = get(&state, &token, "/api/v1/top-rated").await;
    assert_eq!(status, StatusCode::OK);

    let artists = body["artists"].as_array().unwrap();
    assert_eq!(artists.len(), 2);
    assert_eq!(artists[0]["id"], art_a);
    assert_eq!(artists[0]["name"], "Alpha Corrected");
    assert_eq!(artists[0]["rating"], 5.0);
    assert_eq!(artists[0]["plays"], 1);
    assert_eq!(artists[1]["id"], art_b);
    assert_eq!(artists[1]["rating"], 4.5);
    assert_eq!(artists[1]["plays"], 2);

    let albums = body["albums"].as_array().unwrap();
    assert_eq!(albums.len(), 1);
    assert_eq!(albums[0]["id"], alb_a);
    assert_eq!(albums[0]["rating"], 4.0);

    let tracks = body["tracks"].as_array().unwrap();
    assert_eq!(tracks.len(), 1);
    assert_eq!(tracks[0]["id"], trk_a);
    assert_eq!(tracks[0]["rating"], 5.0);
}

#[tokio::test]
async fn home_layout_allows_on_this_day_and_top_rated_and_rejects_on_this_day_period_override() {
    let (_dir, state, token) = setup().await;

    // Default home layout remains unchanged
    let (status, default_layout) = get(&state, &token, "/api/v1/dashboard/layout").await;
    assert_eq!(status, StatusCode::OK);
    let default_types: Vec<&str> = default_layout["widgets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["type"].as_str().unwrap())
        .collect();
    assert!(!default_types.contains(&"on_this_day"));
    assert!(!default_types.contains(&"top_rated"));

    // Reject periodOverride on on_this_day
    let bad_resp = web::router(state.clone())
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/dashboard/layout")
                .header("host", "127.0.0.1:3210")
                .header("origin", "http://127.0.0.1:3210")
                .header("cookie", format!("scrobbl_session={token}"))
                .header("x-csrf-token", "test-csrf")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "version": 1,
                        "widgets": [
                            { "id": "otd", "type": "on_this_day", "colSpan": 3, "periodOverride": "30d" }
                        ]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

    // Accept on_this_day and top_rated on Home
    let ok_resp = web::router(state.clone())
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/dashboard/layout")
                .header("host", "127.0.0.1:3210")
                .header("origin", "http://127.0.0.1:3210")
                .header("cookie", format!("scrobbl_session={token}"))
                .header("x-csrf-token", "test-csrf")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "version": 0,
                        "widgets": [
                            { "id": "otd", "type": "on_this_day", "colSpan": 3 },
                            { "id": "tr", "type": "top_rated", "colSpan": 3 }
                        ]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_resp.status(), StatusCode::OK);
}

#[tokio::test]
async fn period_comparison_requires_auth_handles_all_time_and_computes_deltas() {
    let (_dir, state, token) = setup().await;

    // 1. Requires authentication
    let unauth = crate::web::router(state.clone())
        .oneshot(
            Request::builder()
                .uri("/api/v1/period-comparison?period=30d")
                .header("host", "127.0.0.1:3210")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // 2. "all" period returns comparable: false
    let (status, all_res) = get(&state, &token, "/api/v1/period-comparison?period=all").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(all_res["comparable"], false);
    assert!(all_res["reason"].as_str().is_some());
    assert!(all_res["current"].is_null());
    assert!(all_res["previous"].is_null());
    assert!(all_res["deltas"].is_null());

    // 3. Open-ended custom range returns comparable: false
    let (status, open_res) = get(
        &state,
        &token,
        "/api/v1/period-comparison?period=custom&from=2025-05-01",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(open_res["comparable"], false);

    // 4. Invalid custom range (from > to) returns 400
    let (status, _) = get(
        &state,
        &token,
        "/api/v1/period-comparison?period=custom&from=2025-05-10&to=2025-05-01",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 5. Seed listens across two adjacent 3-day windows:
    // Previous: 2025-05-04 ..= 2025-05-06
    // Current:  2025-05-07 ..= 2025-05-09
    save(
        &state.storage,
        &[
            // Previous window: 2 counted listens (1 actual 180s, 1 estimated 120s), 1 short uncounted
            Event {
                source: "spotify_api",
                source_key: "pc:p1".into(),
                source_timestamp_ms: at("2025-05-04T10:00:00Z"),
                played_at_ms: at("2025-05-04T10:00:00Z"),
                listened_ms: Some(180_000),
                duration_kind: DurationKind::Actual,
                counted: true,
                track: parse_track(&json!({
                    "uri": "spotify:track:0000000000000000000101",
                    "type": "track",
                    "name": "Prev Track 1",
                    "duration_ms": 180_000,
                    "album": { "id": "pc-alb-1", "name": "PC Album 1", "images": [] },
                    "artists": [{ "id": "pc-art-1", "name": "PC Artist 1" }]
                }))
                .unwrap(),
                raw: json!({}),
            },
            Event {
                source: "spotify_api",
                source_key: "pc:p2".into(),
                source_timestamp_ms: at("2025-05-06T12:00:00Z"),
                played_at_ms: at("2025-05-06T12:00:00Z"),
                listened_ms: Some(120_000),
                duration_kind: DurationKind::Estimated,
                counted: true,
                track: parse_track(&json!({
                    "uri": "spotify:track:0000000000000000000102",
                    "type": "track",
                    "name": "Prev Track 2",
                    "duration_ms": 120_000,
                    "album": { "id": "pc-alb-2", "name": "PC Album 2", "images": [] },
                    "artists": [{ "id": "pc-art-2", "name": "PC Artist 2" }]
                }))
                .unwrap(),
                raw: json!({}),
            },
            Event {
                source: "spotify_api",
                source_key: "pc:p3-short".into(),
                source_timestamp_ms: at("2025-05-05T12:00:00Z"),
                played_at_ms: at("2025-05-05T12:00:00Z"),
                listened_ms: Some(10_000),
                duration_kind: DurationKind::Actual,
                counted: false,
                track: parse_track(&json!({
                    "uri": "spotify:track:0000000000000000000103",
                    "type": "track",
                    "name": "Short Ignored",
                    "duration_ms": 180_000,
                    "album": { "id": "pc-alb-3", "name": "PC Album 3", "images": [] },
                    "artists": [{ "id": "pc-art-3", "name": "PC Artist 3" }]
                }))
                .unwrap(),
                raw: json!({}),
            },
            // Current window: 3 counted listens (180s actual, 200s actual, unknown duration)
            // 2 unique tracks, 1 unique artist (PC Artist 1)
            Event {
                source: "spotify_api",
                source_key: "pc:c1".into(),
                source_timestamp_ms: at("2025-05-07T09:00:00Z"),
                played_at_ms: at("2025-05-07T09:00:00Z"),
                listened_ms: Some(180_000),
                duration_kind: DurationKind::Actual,
                counted: true,
                track: parse_track(&json!({
                    "uri": "spotify:track:0000000000000000000101",
                    "type": "track",
                    "name": "Prev Track 1",
                    "duration_ms": 180_000,
                    "album": { "id": "pc-alb-1", "name": "PC Album 1", "images": [] },
                    "artists": [{ "id": "pc-art-1", "name": "PC Artist 1" }]
                }))
                .unwrap(),
                raw: json!({}),
            },
            Event {
                source: "spotify_api",
                source_key: "pc:c2".into(),
                source_timestamp_ms: at("2025-05-08T09:00:00Z"),
                played_at_ms: at("2025-05-08T09:00:00Z"),
                listened_ms: Some(200_000),
                duration_kind: DurationKind::Actual,
                counted: true,
                track: parse_track(&json!({
                    "uri": "spotify:track:0000000000000000000104",
                    "type": "track",
                    "name": "Curr Track 2",
                    "duration_ms": 200_000,
                    "album": { "id": "pc-alb-1", "name": "PC Album 1", "images": [] },
                    "artists": [{ "id": "pc-art-1", "name": "PC Artist 1" }]
                }))
                .unwrap(),
                raw: json!({}),
            },
            Event {
                source: "spotify_api",
                source_key: "pc:c3".into(),
                source_timestamp_ms: at("2025-05-09T09:00:00Z"),
                played_at_ms: at("2025-05-09T09:00:00Z"),
                listened_ms: None,
                duration_kind: DurationKind::Unknown,
                counted: true,
                track: parse_track(&json!({
                    "uri": "spotify:track:0000000000000000000104",
                    "type": "track",
                    "name": "Curr Track 2",
                    "duration_ms": 200_000,
                    "album": { "id": "pc-alb-1", "name": "PC Album 1", "images": [] },
                    "artists": [{ "id": "pc-art-1", "name": "PC Artist 1" }]
                }))
                .unwrap(),
                raw: json!({}),
            },
        ],
    )
    .await;

    let (status, cmp) = get(
        &state,
        &token,
        "/api/v1/period-comparison?period=custom&from=2025-05-07&to=2025-05-09",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cmp["comparable"], true);
    assert_eq!(cmp["current_from"], "2025-05-07");
    assert_eq!(cmp["current_to"], "2025-05-09");
    assert_eq!(cmp["previous_from"], "2025-05-04");
    assert_eq!(cmp["previous_to"], "2025-05-06");

    assert_eq!(cmp["current"]["listens"], 3);
    assert_eq!(cmp["current"]["actual_ms"], 380_000);
    assert_eq!(cmp["current"]["estimated_ms"], 0);
    assert_eq!(cmp["current"]["listened_ms"], 380_000);
    assert_eq!(cmp["current"]["unknown_durations"], 1);
    assert_eq!(cmp["current"]["artists"], 1);
    assert_eq!(cmp["current"]["tracks"], 2);

    assert_eq!(cmp["previous"]["listens"], 2);
    assert_eq!(cmp["previous"]["actual_ms"], 180_000);
    assert_eq!(cmp["previous"]["estimated_ms"], 120_000);
    assert_eq!(cmp["previous"]["listened_ms"], 300_000);
    assert_eq!(cmp["previous"]["unknown_durations"], 0);
    assert_eq!(cmp["previous"]["artists"], 2);
    assert_eq!(cmp["previous"]["tracks"], 2);

    assert_eq!(cmp["deltas"]["listens"]["delta"], 1);
    assert_eq!(cmp["deltas"]["listens"]["percent"], 50.0);
    assert_eq!(cmp["deltas"]["artists"]["delta"], -1);
    assert_eq!(cmp["deltas"]["artists"]["percent"], -50.0);
    assert_eq!(cmp["deltas"]["tracks"]["delta"], 0);
    assert_eq!(cmp["deltas"]["tracks"]["percent"], 0.0);

    // 6. Zero previous baseline: percent must be null (no NaN / division error)
    let (status, zero_base) = get(
        &state,
        &token,
        "/api/v1/period-comparison?period=custom&from=2025-05-04&to=2025-05-06",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(zero_base["comparable"], true);
    assert_eq!(zero_base["previous"]["listens"], 0);
    assert_eq!(zero_base["current"]["listens"], 2);
    assert_eq!(zero_base["deltas"]["listens"]["delta"], 2);
    assert!(zero_base["deltas"]["listens"]["percent"].is_null());

    // 7. Bounded relative periods (7d, 30d, month, year, today)
    for period in ["today", "yesterday", "week", "month", "year", "7d", "30d"] {
        let (status, res) = get(
            &state,
            &token,
            &format!("/api/v1/period-comparison?period={period}"),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "period={period}");
        assert_eq!(res["comparable"], true, "period={period}");
        assert!(res["current_from"].as_str().is_some());
        assert!(res["previous_from"].as_str().is_some());
    }
}

#[tokio::test]
async fn period_comparison_layout_validation() {
    let (_dir, state, token) = setup().await;

    // Allowed on Home with periodOverride
    let (status, saved) = post(
        &state,
        Some(&token),
        Some("test-csrf"),
        "/api/v1/dashboard/layout?template=home",
        json!({
            "version": 0,
            "widgets": [
                { "id": "pc-1", "type": "period_comparison", "colSpan": 4, "periodOverride": "30d" }
            ]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["widgets"][0]["type"], "period_comparison");
    assert_eq!(saved["widgets"][0]["periodOverride"], "30d");

    // Rejected on music templates
    for template in ["artist", "album", "track"] {
        let (status, _) = post(
            &state,
            Some(&token),
            Some("test-csrf"),
            &format!("/api/v1/dashboard/layout?template={template}"),
            json!({
                "version": 1,
                "widgets": [
                    { "id": "pc-1", "type": "period_comparison", "colSpan": 4 }
                ]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "template={template}");
    }

    // Default home layout remains untouched
    let default_home = scrobbl_rs::dashboard_layout::DashboardLayout::default_home();
    assert!(
        !default_home
            .widgets
            .iter()
            .any(|w| w.widget_type == "period_comparison")
    );
}

#[tokio::test]
async fn track_rankings_and_dashboard_expose_canonical_album_id() {
    let (_dir, state, token) = setup().await;
    save(
        &state.storage,
        &[
            event(
                1,
                at("2024-06-10T12:00:00Z"),
                Some(180_000),
                DurationKind::Actual,
                &[("art-rank", "Ranking Artist")],
            ),
            event(
                1,
                at("2024-06-10T12:10:00Z"),
                Some(180_000),
                DurationKind::Actual,
                &[("art-rank", "Ranking Artist")],
            ),
        ],
    )
    .await;
    let album_id: String = sqlx::query_scalar(
        "SELECT group_id FROM name_group_members WHERE kind='albums' AND entity_id=(SELECT id FROM albums WHERE name='Album 001')",
    )
    .fetch_one(&state.read_db)
    .await
    .unwrap();

    // 1. Standalone track rankings endpoint
    let (status, tracks_page) = get(
        &state,
        &token,
        "/api/v1/consultation/rankings/tracks?period=all",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let track_item = &tracks_page["items"][0];
    assert_eq!(track_item["name"], "Track 001");
    assert_eq!(track_item["subtitle"], "Album 001");
    assert_eq!(track_item["album_id"], album_id);

    // 2. Artist/album rankings keep album_id as null
    let (status, artists_page) = get(
        &state,
        &token,
        "/api/v1/consultation/rankings/artists?period=all",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(artists_page["items"][0]["album_id"], Value::Null);

    let (status, albums_page) = get(
        &state,
        &token,
        "/api/v1/consultation/rankings/albums?period=all",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(albums_page["items"][0]["album_id"], Value::Null);

    // 3. Dashboard endpoint exposes album_id on tracks
    let (status, dashboard) = get(
        &state,
        &token,
        "/api/dashboard?period=all&widgets=top_tracks,top_artists,top_albums",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(dashboard["rankings"]["tracks"][0]["album_id"], album_id);
    assert_eq!(dashboard["rankings"]["artists"][0]["album_id"], Value::Null);
    assert_eq!(dashboard["rankings"]["albums"][0]["album_id"], Value::Null);
}

#[tokio::test]
async fn overview_global_listening_calendar_and_milestones() {
    let (_dir, state, token) = setup().await;

    let mut events = Vec::new();
    for (idx, (day, art_id, art_name, trk_id, trk_name)) in [
        (
            "2024-07-01T10:00:00Z",
            "ov-art-1",
            "Overview Artist 1",
            "spotify:track:0000000000000000000031",
            "Overview Track 1",
        ),
        (
            "2024-07-02T10:00:00Z",
            "ov-art-2",
            "Overview Artist 2",
            "spotify:track:0000000000000000000032",
            "Overview Track 2",
        ),
        (
            "2024-07-03T10:00:00Z",
            "ov-art-1",
            "Overview Artist 1",
            "spotify:track:0000000000000000000031",
            "Overview Track 1",
        ),
    ]
    .iter()
    .enumerate()
    {
        events.push(Event {
            source: "spotify_api",
            source_key: format!("ov-cal:{idx}"),
            source_timestamp_ms: at(day),
            played_at_ms: at(day),
            listened_ms: Some(180_000),
            duration_kind: DurationKind::Actual,
            counted: true,
            track: parse_track(&json!({
                "uri": trk_id,
                "type": "track",
                "name": trk_name,
                "duration_ms": 180_000,
                "album": { "id": format!("ov-alb-{idx}"), "name": format!("Overview Album {idx}"), "images": [] },
                "artists": [{ "id": art_id, "name": art_name }]
            }))
            .unwrap(),
            raw: json!({}),
        });
    }
    save(&state.storage, &events).await;

    let (status, cal) = get(
        &state,
        &token,
        "/api/v1/consultation/calendar?period=custom&from=2024-07-01&to=2024-07-03",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cal["total_listens"], 3);
    assert_eq!(cal["years"], json!([2024]));

    let (status, ms) = get(&state, &token, "/api/v1/consultation/milestones").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ms["total_listens"], 3);
    assert_eq!(ms["longest_streak"]["days"], 3);
    assert_eq!(ms["first_listen"]["track_title"], "Overview Track 1");
    assert_eq!(ms["last_listen"]["track_title"], "Overview Track 1");
}

#[tokio::test]
async fn consultation_cache_survives_selected_period_and_invalidates_on_edits() {
    let (_dir, state, token) = setup().await;
    let csrf = "test-csrf";

    save(
        &state.storage,
        &[Event {
            source: "spotify_import",
            source_key: "cache-ev-1".into(),
            source_timestamp_ms: 1_719_835_200_000,
            played_at_ms: 1_719_835_200_000,
            listened_ms: Some(180_000),
            duration_kind: DurationKind::Actual,
            counted: true,
            track: parse_track(&json!({
                "uri": "spotify:track:0000000000000000000091",
                "type": "track",
                "name": "Original Track Name",
                "duration_ms": 180_000,
                "album": { "id": "cache-alb-1", "name": "Cache Album", "images": [] },
                "artists": [{ "id": "cache-art-1", "name": "Cache Artist" }]
            }))
            .unwrap(),
            raw: json!({}),
        }],
    )
    .await;

    // Prime consultation caches across multiple endpoints.
    let (status, dash1) = get(&state, &token, "/api/dashboard?period=all").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(dash1["totals"]["listens"], 1);
    let (status, patterns1) = get(&state, &token, "/api/v1/consultation/patterns?period=all").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(patterns1["total"], 1);

    let (status, rated_empty) = get(&state, &token, "/api/v1/top-rated").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rated_empty["artists"].as_array().unwrap().len(), 0);

    // Changing only selected_period must NOT evict cached consultation entries.
    let cache_len_before = state.consultation_cache_len().await;
    assert!(cache_len_before >= 3);
    let (status, _) = post(
        &state,
        Some(&token),
        Some(csrf),
        "/api/v1/preferences/period",
        json!({ "period": "month", "from": null, "to": null }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let cache_len_after = state.consultation_cache_len().await;
    assert!(cache_len_after >= cache_len_before);
    // Re-requesting /api/dashboard?period=all must reuse the exact same cache entry count.
    let (status, dash2) = get(&state, &token, "/api/dashboard?period=all").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(dash2["totals"]["listens"], 1);
    assert_eq!(state.consultation_cache_len().await, cache_len_after);

    // Editing an entity (e.g. rating) must clear the consultation cache so top-rated updates.
    let artist_id: String = sqlx::query_scalar("SELECT id FROM artists LIMIT 1")
        .fetch_one(&state.db)
        .await
        .unwrap();
    let (status, _) = post(
        &state,
        Some(&token),
        Some(csrf),
        &format!("/api/v1/library/artists/{artist_id}"),
        json!({ "name": "Renamed Cache Artist", "rating": 4.5 }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(state.consultation_cache_len().await, 0);

    let (status, rated_after) = get(&state, &token, "/api/v1/top-rated").await;
    assert_eq!(status, StatusCode::OK);
    let rated_artists = rated_after["artists"].as_array().unwrap();
    assert_eq!(rated_artists.len(), 1);
    assert_eq!(rated_artists[0]["name"], "Renamed Cache Artist");
    assert_eq!(rated_artists[0]["rating"], 4.5);
}

#[tokio::test]
async fn listening_patterns_handles_empty_single_and_conflicting_contexts() {
    let (_dir, state, token) = setup().await;
    let base_ts = 1_719_835_200_000i64; // 2024-07-01T12:00:00Z (Monday)

    save(
        &state.storage,
        &[
            // 1. Empty context (non-spotify_import / empty JSON object)
            Event {
                source: "spotify_recent",
                source_key: "pat-empty".into(),
                source_timestamp_ms: base_ts,
                played_at_ms: base_ts,
                listened_ms: Some(120_000),
                duration_kind: DurationKind::Estimated,
                counted: true,
                track: parse_track(&json!({
                    "uri": "spotify:track:0000000000000000000092",
                    "type": "track",
                    "name": "Pattern Track 1",
                    "duration_ms": 120_000,
                    "album": { "id": "pat-alb", "name": "Pattern Album", "images": [] },
                    "artists": [{ "id": "pat-art", "name": "Pattern Artist" }]
                }))
                .unwrap(),
                raw: json!({}),
            },
            // 2. Single rich Spotify export context
            Event {
                source: "spotify_import",
                source_key: "pat-single".into(),
                source_timestamp_ms: base_ts + 3_600_000,
                played_at_ms: base_ts + 3_600_000,
                listened_ms: Some(180_000),
                duration_kind: DurationKind::Actual,
                counted: true,
                track: parse_track(&json!({
                    "uri": "spotify:track:0000000000000000000093",
                    "type": "track",
                    "name": "Pattern Track 2",
                    "duration_ms": 180_000,
                    "album": { "id": "pat-alb", "name": "Pattern Album", "images": [] },
                    "artists": [{ "id": "pat-art", "name": "Pattern Artist" }]
                }))
                .unwrap(),
                raw: json!({
                    "platform": "iOS",
                    "conn_country": "IT",
                    "shuffle": true,
                    "skipped": false,
                    "offline": true,
                    "reason_start": "clickrow",
                    "reason_end": "trackdone"
                }),
            },
        ],
    )
    .await;

    // Insert a second conflicting observation variant on the second listen.
    let listen_id: String = sqlx::query_scalar("SELECT id FROM listens WHERE played_at_ms = ?")
        .bind(base_ts + 3_600_000)
        .fetch_one(&state.db)
        .await
        .unwrap();
    let (obs_id, payload_id): (String, i64) = sqlx::query_as(
        "SELECT id, payload_id FROM observations WHERE listen_id = ? AND source = 'spotify_import' LIMIT 1",
    )
    .bind(&listen_id)
    .fetch_one(&state.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO observation_variants(id, observation_id, fingerprint, payload_id, played_at_ms, listened_ms, duration_kind, counted, policy_version, context_json) VALUES(?,?,?,?,?,?,?,?,1,?)",
    )
    .bind(scrobbl_rs::db::new_id())
    .bind(&obs_id)
    .bind("pat-conflict-fp")
    .bind(payload_id)
    .bind(base_ts + 3_600_000)
    .bind(180_000i64)
    .bind("actual")
    .bind(true)
    .bind(json!({"platform": "Android", "conn_country": "IT", "shuffle": false}).to_string())
    .execute(&state.db)
    .await
    .unwrap();

    let (status, patterns) = get(&state, &token, "/api/v1/consultation/patterns?period=all").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(patterns["total"], 2);
    assert_eq!(patterns["coverage"]["devices"]["unknown"], 1);
    assert_eq!(patterns["coverage"]["devices"]["conflicting"], 1);
    assert_eq!(patterns["coverage"]["devices"]["known"], 0);
    assert_eq!(patterns["coverage"]["countries"]["known"], 1);
    assert_eq!(patterns["coverage"]["countries"]["unknown"], 1);
    assert_eq!(patterns["coverage"]["shuffle"]["conflicting"], 1);
    assert_eq!(patterns["coverage"]["offline"]["known"], 1);
    assert_eq!(patterns["series"]["hours"].as_array().unwrap().len(), 24);
    assert_eq!(patterns["series"]["weekdays"].as_array().unwrap().len(), 7);
}
