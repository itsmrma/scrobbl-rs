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
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::Instant,
};
use tokio::sync::Mutex;

const CONSULTATION_CACHE_CAP: usize = 128;

/// Pre-serialized consultation responses with O(1) lookup and LRU eviction.
#[derive(Default)]
pub(crate) struct ConsultationCache {
    entries: HashMap<String, Arc<[u8]>>,
    order: VecDeque<String>,
}

impl ConsultationCache {
    fn touch(&mut self, key: &str) {
        if let Some(pos) = self.order.iter().position(|stored| stored == key) {
            self.order.remove(pos);
        }
        self.order.push_back(key.to_owned());
    }
}

#[derive(Clone)]
pub struct AppState {
    pub application: account::Application,
    pub db: SqlitePool,
    pub private_db: SqlitePool,
    pub private_read_db: SqlitePool,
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
    pub(crate) dashboard_cache: Arc<Mutex<ConsultationCache>>,
}
impl AppState {
    pub fn new(storage: storage::Storage, config: Config) -> Self {
        Self {
            application: account::Application::new(),
            db: storage.writer.clone(),
            private_db: storage.private.clone(),
            private_read_db: storage.private_readers.clone(),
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
        let bytes = cache.entries.get(key).cloned()?;
        cache.touch(key);
        serde_json::from_slice(&bytes).ok()
    }

    pub(crate) async fn cached_consultation_put<T: serde::Serialize>(
        &self,
        key: String,
        value: &T,
    ) {
        let Ok(bytes) = serde_json::to_vec(value) else {
            return;
        };
        let mut cache = self.dashboard_cache.lock().await;
        if cache
            .entries
            .insert(key.clone(), Arc::from(bytes))
            .is_none()
            && cache.order.len() >= CONSULTATION_CACHE_CAP
            && let Some(evicted) = cache.order.pop_front()
        {
            cache.entries.remove(&evicted);
        }
        cache.touch(&key);
    }

    pub(crate) async fn clear_consultation_cache(&self) {
        let mut cache = self.dashboard_cache.lock().await;
        cache.entries.clear();
        cache.order.clear();
    }

    #[doc(hidden)]
    pub async fn consultation_cache_len(&self) -> usize {
        self.dashboard_cache.lock().await.entries.len()
    }
}
