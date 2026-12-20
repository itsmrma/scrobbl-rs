pub mod account;
pub mod activities;
pub mod artwork;
pub(crate) mod artwork_http;
pub mod artwork_settings;
pub mod artwork_sources;
pub mod auth;
pub mod boot;
pub mod browse;
pub mod calendar;
pub mod config;
pub mod consultation;
pub mod dashboard_layout;
pub mod db;
pub mod dto;
pub mod error;
pub mod exports;
pub mod import_worker;
pub mod imports;
pub mod imports_admin;
mod ingest;
pub mod jobs;
pub mod library;
pub mod listenbrainz;
pub mod listening_patterns;
pub mod mcp;
pub mod name_groups;
pub mod preferences;
pub mod recovery;
pub mod recovery_http;
pub mod retention;
pub mod review;
pub mod spotify;
pub mod storage;
pub mod update_check;
pub mod web;

use config::Config;
use sqlx::SqlitePool;
use std::{collections::VecDeque, sync::Arc, time::Instant};
use tokio::sync::Mutex;

const CONSULTATION_CACHE_CAP: usize = 128;

#[derive(Clone)]
pub struct AppState {
    pub application: account::Application,
    pub db: SqlitePool,
    pub private_db: SqlitePool,
    pub read_db: SqlitePool,
    pub storage: storage::Storage,
    pub config: Config,
    pub spotify: spotify::Spotify,
    pub mcp: mcp::McpState,
    pub(crate) artwork_gate:
        Arc<Mutex<std::collections::HashMap<String, std::sync::Weak<Mutex<()>>>>>,
    pub(crate) artwork_fetches: Arc<tokio::sync::Semaphore>,
    pub login_attempts: Arc<Mutex<VecDeque<Instant>>>,
    pub password_attempts: Arc<Mutex<VecDeque<Instant>>>,
    pub(crate) dashboard_cache: Arc<Mutex<VecDeque<(String, serde_json::Value)>>>,
}
impl AppState {
    pub fn new(storage: storage::Storage, config: Config) -> Self {
        Self {
            application: account::Application::new(),
            db: storage.writer.clone(),
            private_db: storage.private.clone(),
            read_db: storage.readers.clone(),
            storage,
            config,
            spotify: spotify::Spotify::new(),
            mcp: mcp::McpState::new(),
            login_attempts: Default::default(),
            password_attempts: Default::default(),
            artwork_gate: Default::default(),
            // Concurrent provider lookups; each host keeps its own pace.
            artwork_fetches: Arc::new(tokio::sync::Semaphore::new(8)),
            dashboard_cache: Default::default(),
        }
    }

    /// Build a revision-keyed consultation cache key using only preference fields
    /// that affect consultation output (deliberately omitting `selected_period`,
    /// `selected_from`, and `selected_to` so period persistence never invalidates cache).
    pub(crate) fn consultation_cache_key<P: serde::Serialize>(
        endpoint: &str,
        identity: &consultation::Identity,
        preferences: &dto::Preferences,
        params: &P,
        time_bucket: Option<i64>,
    ) -> Option<String> {
        serde_json::to_string(&(
            endpoint,
            identity,
            (
                &preferences.timezone,
                preferences.week_start,
                preferences.version,
            ),
            params,
            time_bucket,
        ))
        .ok()
    }

    pub(crate) async fn cached_consultation_get<T: serde::de::DeserializeOwned>(
        &self,
        key: &str,
    ) -> Option<T> {
        let mut cache = self.dashboard_cache.lock().await;
        let pos = cache.iter().position(|(stored, _)| stored == key)?;
        let entry = cache.remove(pos)?;
        let parsed = serde_json::from_value(entry.1.clone()).ok();
        cache.push_back(entry);
        parsed
    }

    pub(crate) async fn cached_consultation_put<T: serde::Serialize>(
        &self,
        key: String,
        value: &T,
    ) {
        let Ok(json) = serde_json::to_value(value) else {
            return;
        };
        let mut cache = self.dashboard_cache.lock().await;
        if let Some(pos) = cache.iter().position(|(stored, _)| stored == &key) {
            cache.remove(pos);
        } else if cache.len() >= CONSULTATION_CACHE_CAP {
            cache.pop_front();
        }
        cache.push_back((key, json));
    }

    pub(crate) async fn clear_consultation_cache(&self) {
        self.dashboard_cache.lock().await.clear();
    }

    #[doc(hidden)]
    pub async fn consultation_cache_len(&self) -> usize {
        self.dashboard_cache.lock().await.len()
    }
}
