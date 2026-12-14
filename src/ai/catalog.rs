//! Curated local SQL model catalog.
//!
//! Every downloadable entry is pinned to a repository revision, a file name,
//! its exact byte size and its LFS SHA-256. The values below were read from the
//! Hugging Face API when this module was written; never replace them with a
//! guessed checksum. URLs are derived from the pinned fields, never supplied by
//! a client.
use std::sync::{LazyLock, Mutex};

const GIB: u64 = 1024 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct License {
    pub name: String,
    pub url: String,
}

#[derive(Clone, Debug)]
pub struct DownloadSource {
    pub repo: String,
    pub revision: String,
    pub file: String,
    pub sha256: String,
    pub size_bytes: u64,
    /// Only used by tests that serve a synthetic file from a local HTTP server.
    /// Production entries derive their URL from the pinned repository fields.
    pub source_url: Option<String>,
}

impl DownloadSource {
    pub fn url(&self) -> String {
        self.source_url.clone().unwrap_or_else(|| {
            format!(
                "https://huggingface.co/{}/resolve/{}/{}",
                self.repo, self.revision, self.file
            )
        })
    }
}

#[derive(Clone, Debug)]
pub struct Requirements {
    pub disk_bytes: u64,
    pub ram_min_bytes: u64,
    pub ram_recommended_bytes: u64,
    pub cpu_cores: u32,
    pub gpu_optional: bool,
    pub context_tokens: u32,
}

#[derive(Clone, Debug)]
pub struct MeasuredSpeed {
    pub p50_ms: u32,
    pub p95_ms: u32,
    pub ttft_ms: u32,
    pub decode_tokens_per_second: f64,
    pub prefill_tokens_per_second: f64,
    pub measured_on: String,
}

#[derive(Clone, Debug)]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    pub tier: String,
    pub status: String,
    pub description: String,
    pub download: DownloadSource,
    pub license: License,
    pub requirements: Requirements,
    pub speed: Option<MeasuredSpeed>,
    pub backend: String,
    pub selectable: bool,
}

impl CatalogModel {
    pub fn is_available(&self) -> bool {
        self.selectable && self.status == "available"
    }
}

fn repo_license(repo: &str) -> License {
    License {
        name: "Apache-2.0".to_string(),
        url: format!("https://huggingface.co/{repo}"),
    }
}

#[allow(clippy::too_many_arguments)]
fn curated_model(
    id: &str,
    name: &str,
    tier: &str,
    status: &str,
    description: &str,
    repo: &str,
    revision: &str,
    file: &str,
    sha256: &str,
    size_bytes: u64,
    ram_min_bytes: u64,
    ram_recommended_bytes: u64,
    cpu_cores: u32,
    gpu_optional: bool,
    speed: Option<MeasuredSpeed>,
) -> CatalogModel {
    CatalogModel {
        id: id.to_string(),
        name: name.to_string(),
        tier: tier.to_string(),
        status: status.to_string(),
        description: description.to_string(),
        download: DownloadSource {
            repo: repo.to_string(),
            revision: revision.to_string(),
            file: file.to_string(),
            sha256: sha256.to_string(),
            size_bytes,
            source_url: None,
        },
        license: repo_license(repo),
        requirements: Requirements {
            disk_bytes: size_bytes,
            ram_min_bytes,
            ram_recommended_bytes,
            cpu_cores,
            gpu_optional,
            context_tokens: 8192,
        },
        speed,
        backend: catalog_backend_label().to_string(),
        selectable: status == "available",
    }
}

pub fn catalog_backend_label() -> &'static str {
    match super::compiled_backend() {
        "cpu" => "llama.cpp (CPU)",
        _ => "llama.cpp (unavailable)",
    }
}

/// The curated Ask models: fine-tuned Nanbeige4.3 3B (`Q4_K_M` for CPU-only
/// hosts and `Q6_K` for higher precision, Apache-2.0) for local Ask SQL
/// generation (`docs/ask-training.md`,
/// `docs/reports/ask-eval-sql-nanbeige4.3-3b.md`).
/// Another `.gguf` (including a custom or fine-tuned build) can still be loaded
/// as a custom local model.
static BASE: LazyLock<Vec<CatalogModel>> = LazyLock::new(|| {
    vec![
        curated_model(
            "nanbeige4.3-3b-q4_k_m",
            "Nanbeige4.3 3B (Q4_K_M)",
            "default",
            "available",
            "Recommended for CPU-only hosts: fine-tuned 3B Looped Transformer model (4-bit Q4_K_M quantization) for Ask SQL generation in English and Italian.",
            "itsmrma/scrobbl-ask-nanbeige4.3-3b-sql-GGUF",
            "1dd96059e884a07b6f8e4efe37770b72821860ca",
            "scrobbl-ask-nanbeige4.3-3b-sql-Q4_K_M.gguf",
            "b51a684cbc966f3810cd3da10f9b3ff44bccfbf10eeeb96be6d5dcd18873d643",
            2_574_807_584,
            4 * GIB,
            6 * GIB,
            4,
            true,
            None,
        ),
        curated_model(
            "nanbeige4.3-3b-q6_k",
            "Nanbeige4.3 3B (Q6_K)",
            "quality",
            "available",
            "Fine-tuned 3B Looped Transformer model (6-bit Q6_K quantization) for Ask SQL generation: translates English and Italian questions into read-only SQLite queries.",
            "itsmrma/scrobbl-ask-nanbeige4.3-3b-sql-GGUF",
            "8615babf2de751ddc00034c15a6e639e495695d4",
            "scrobbl-ask-nanbeige4.3-3b-sql-Q6_K.gguf",
            "70e5a38b6b1755e64bdb9ffe817630e54de30b7e5831aad8e181de46d19e3f3c",
            3_424_946_720,
            6 * GIB,
            8 * GIB,
            4,
            true,
            None,
        ),
    ]
});

static TEST_MODELS: LazyLock<Mutex<Vec<CatalogModel>>> = LazyLock::new(|| Mutex::new(Vec::new()));

/// Replaces the curated list for a test id. Integration tests use it to point a
/// download at a local HTTP server instead of downloading a real model.
#[doc(hidden)]
pub fn register_test_model(model: CatalogModel) {
    if let Ok(mut models) = TEST_MODELS.lock() {
        models.retain(|existing| existing.id != model.id);
        models.push(model);
    }
}

#[doc(hidden)]
pub fn clear_test_models() {
    if let Ok(mut models) = TEST_MODELS.lock() {
        models.clear();
    }
}

pub fn all() -> Vec<CatalogModel> {
    let mut models = BASE.clone();
    if let Ok(tests) = TEST_MODELS.lock() {
        models.extend(tests.iter().cloned());
    }
    models
}

pub fn find(id: &str) -> Option<CatalogModel> {
    if let Ok(tests) = TEST_MODELS.lock()
        && let Some(model) = tests.iter().find(|model| model.id == id)
    {
        return Some(model.clone());
    }
    BASE.iter().find(|model| model.id == id).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_entry_has_a_pinned_checksum_and_size() {
        for model in all() {
            assert_eq!(
                model.download.sha256.len(),
                64,
                "{} must carry a SHA-256",
                model.id
            );
            assert!(model.download.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
            assert!(model.download.size_bytes > 0);
            assert_eq!(model.requirements.disk_bytes, model.download.size_bytes);
            assert!(!model.download.revision.is_empty());
            assert!(model.download.url().starts_with("https://huggingface.co/"));
        }
    }

    #[test]
    fn the_catalog_offers_only_nanbeige_3b_models() {
        let ids: Vec<String> = all()
            .into_iter()
            .filter(|model| model.is_available())
            .map(|model| model.id)
            .collect();
        assert_eq!(ids, ["nanbeige4.3-3b-q4_k_m", "nanbeige4.3-3b-q6_k"]);
        assert!(all().iter().all(|model| model.status == "available"));
    }
}
