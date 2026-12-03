# 02 — Architecture & Unified Data Model

This document defines the system architecture, component responsibilities, communication matrix, and unified data model for **scrobbl.rs**.

- Domain concepts follow [`GLOSSARY.md`](../../GLOSSARY.md), with exact glossary terms cited in parentheses on first mention.
- All cross-references (`FR-xx`, `QR-xx`, `CON-xx`, `ASM-xx`, `OUT-xx`, `C-xx`, `ADR-xxxx`) and every table produced by the real SQLite migrations for `archive.db` and `private/auth.db` are verified deterministically by [`tests/doc_consistency.rs`](../../tests/doc_consistency.rs).
- Behavioral state machines, sequence diagrams, and counting/reconciliation flowcharts are tracked separately from this structural baseline.

---

## 1. System Architecture

**scrobbl.rs** runs as a single self-hosted Rust binary (`CON-01`, `CON-02`) with an embedded React/TypeScript SPA, nine Tokio background workers, a read-only **Ask projection** (*proiezione per Ask*) engine, three physically isolated SQLite databases (`ADR-0007`), and a local `SCROBBL_DATA_DIR` filesystem (`CON-05`, `ASM-01`, `ASM-02`).

```mermaid
flowchart LR
    subgraph Clients["External Callers"]
        Browser["Owner Browser<br/>(Embedded SPA)"]
        ReadClient["External Read API Client"]
    end

    subgraph Process["scrobbl-rs Single Binary (Axum + Tokio)"]
        BootGate["Boot Gate<br/>(src/boot.rs)"]
        SecMW["Security Middleware<br/>(Host / Origin / Auth / CSRF)"]
        WebRouter["Owner & OAuth Router<br/>(src/web.rs)"]
        ReadRouter["Read API Router<br/>(src/read_api.rs)"]
        AskEngine["Ask Engine & SQL Sandbox<br/>(src/ask/: parser, projection, sandbox)"]

        subgraph Workers["Background Workers (src/main.rs::run)"]
            WSpotify["spotify::worker<br/>(poll & Now Playing)"]
            WCalendar["calendar::worker<br/>(assigned calendar)"]
            WImport["import_worker::worker<br/>(Spotify history)"]
            WLB["listenbrainz::worker<br/>(LB fetch & upload)"]
            WRecovery["recovery::worker<br/>(backup, export, restore)"]
            WRetention["retention::worker<br/>(compact retention)"]
            WArtwork["artwork::worker<br/>(provider backfill)"]
            WAI["ai::worker<br/>(GGUF download & runtime)"]
            WUpdate["update_check::worker<br/>(24h release check)"]
        end
    end

    subgraph Storage["Local Storage (SCROBBL_DATA_DIR)"]
        ArchiveDB[("archive.db<br/>(WAL: 1 writer, 4 readers)")]
        PrivateDB[("private/auth.db<br/>(owner, sessions, tokens, keys)")]
        AskDB[("ask_projection.db<br/>(read-only in sandbox)")]
        DiskFS["Filesystem Areas<br/>(instance.lock, spool/, snapshots/,<br/>backups/, models/*.gguf, tmp/)"]
    end

    subgraph External["External Systems (Outbound HTTPS)"]
        Spotify["Spotify Web API<br/>(OAuth2 + REST)"]
        ListenBrainz["ListenBrainz API<br/>(HTTPS GET)"]
        ArtworkHosts["Artwork Providers<br/>(MB / CAA / Deezer / iTunes /<br/>Wikidata / Wikimedia)"]
        HuggingFace["Hugging Face Hub<br/>(Pinned SHA-256 GGUF)"]
        OpenAI["Optional OpenAI-Compatible<br/>Ask Endpoint"]
        GitHub["GitHub Releases<br/>(Update Check)"]
    end

    Browser -->|"HTTP/1.1+TLS<br/>Cookie + CSRF"| BootGate
    ReadClient -->|"HTTP/1.1+TLS<br/>Bearer + CORS"| BootGate
    BootGate --> SecMW
    SecMW --> WebRouter
    SecMW --> ReadRouter

    WebRouter -->|"read/write"| ArchiveDB
    WebRouter -->|"auth/secrets"| PrivateDB
    WebRouter -->|"queries"| AskEngine
    ReadRouter -->|"read-only"| ArchiveDB
    ReadRouter -->|"key/cursor/rate"| PrivateDB

    AskEngine -->|"read-only<br/>(SQLITE_OPEN_READ_ONLY)"| AskDB
    AskEngine -->|"rebuild from<br/>consultation view"| ArchiveDB
    AskEngine -->|"local GGUF"| DiskFS

    Workers -->|"writer/readers"| ArchiveDB
    WSpotify -->|"OAuth tokens"| PrivateDB
    WRecovery -->|"ZIP/spool/markers"| DiskFS
    WRetention -->|"prune spool/WAL"| DiskFS
    WAI -->|"SHA-256 GGUF"| DiskFS

    WSpotify -->|"HTTPS OAuth2/REST"| Spotify
    WLB -->|"HTTPS GET"| ListenBrainz
    WArtwork -->|"HTTPS + PublicResolver"| ArtworkHosts
    WAI -->|"HTTPS Range + SHA-256"| HuggingFace
    AskEngine -->|"HTTPS POST<br/>(schema + question only)"| OpenAI
    WUpdate -->|"HTTPS GET"| GitHub
```

---

## 2. Component Responsibility Table

The table below distinguishes runtime boundaries (process/HTTP gate, independent Tokio background workers, and physical storage boundaries) from internal logical modules.

| Component | Kind | Source / Location | Primary Responsibility | Related IDs |
| --- | --- | --- | --- | --- |
| **Boot Gate & Lifecycle** | Runtime HTTP boundary | `src/boot.rs`, `src/main.rs` | Binds TCP listener before DB init, serves *startup loading screen* (*schermata di caricamento di avvio*) and `503` pre-boot responses, and swaps to the ready router on `BootState::Ready`. | `FR-34`, `QR-06`, `ADR-0005`, `C-01` |
| **Security Middleware & Owner Router** | Runtime HTTP boundary | `src/web.rs` | Enforces `Authorization` header isolation, `Host`/`Origin` checks, session cookie + constant-time CSRF (`auth::require_write`), `storage.requests` gate, body limits, security headers, and serves embedded SPA assets. | `FR-33`, `QR-07`, `QR-09`, `CON-02`, `ADR-0009` |
| **External Read API Router** | Runtime HTTP boundary | `src/read_api.rs` | Exposes versioned read-only `/api/v1/info`, `/api/v1/listens`, `/api/v1/changes` authenticated by Bearer key digest, exact CORS origin allowlist, and persistent per-key rate limiting. | `FR-28`, `FR-29`, `QR-03`, `QR-12`, `OUT-07`, `C-87`, `C-88`, `C-89` |
| **Spotify Worker** | Independent background worker | `src/spotify.rs` (`spotify::worker`) | Polls Spotify Recently Played and Now Playing endpoints, refreshes OAuth tokens in `private/auth.db`, respects `Retry-After` backoff, and ingests listens (*ascolti*). | `FR-01`, `FR-02`, `CON-03`, `C-60`..`C-69`, `C-93` |
| **Calendar Worker** | Independent background worker | `src/calendar.rs` (`calendar::worker`) | Computes and stages *assigned calendar* (*calendario assegnato*) `local_date` / `week_date` assignments when timezone or week-start preferences change. | `FR-09`, `FR-05`, `ASM-04` |
| **Spotify Import Worker** | Independent background worker | `src/import_worker.rs`, `src/imports.rs` | Streams uploaded Spotify Extended Streaming History ZIP/JSON files from `spool/`, checkpoints `source_occurrences`, and runs idempotent batch ingestion. | `FR-03`, `FR-05`, `FR-06`, `C-50`..`C-54` |
| **ListenBrainz Worker** | Independent background worker | `src/listenbrainz.rs` (`listenbrainz::worker`) | Fetches remote ListenBrainz history (respecting `listenbrainz_gate` rate limits) or parses uploaded JSON/JSONL/ZIP into durable jobs. | `FR-04`, `FR-05`, `QR-12`, `C-55`..`C-59`, `C-94` |
| **Recovery Worker** | Independent background worker | `src/recovery.rs` (`recovery::worker`) | Builds `scrobbl-export` v2 (JSON/CSV) and `scrobbl-backup` v1 ZIPs (`VACUUM INTO` + referenced `spool/`), verifies manifests/SHA-256, and stages/rolls back restores. | `FR-30`, `FR-31`, `FR-32`, `QR-05`, `QR-20`, `C-81`..`C-86` |
| **Retention Worker** | Independent background worker | `src/retention.rs` (`retention::worker`) | Enforces *compact retention* (*conservazione compatta*) by hashing/compacting legacy payloads, pruning unreferenced `spool/` files, and running `PRAGMA wal_checkpoint`/`optimize`/`shrink_memory`. | `FR-06`, `OUT-05`, `ADR-0001` |
| **Artwork Worker** | Independent background worker | `src/artwork.rs`, `src/artwork_http.rs`, `src/artwork_sources.rs` | Runs background entity artwork backfill across configured providers via `PublicResolver` anti-SSRF HTTP client with per-host pacing and HTML sanitization. | `FR-24`, `QR-10`, `C-33`..`C-40`, `C-95` |
| **Local AI Worker** | Independent background worker | `src/ai/mod.rs`, `src/ai/download.rs`, `src/ai/models.rs` | Downloads pinned SHA-256 GGUF models from Hugging Face with `Range` resume, validates custom `.gguf` files, and manages local `llama-cpp-2` runtime lifecycle. | `FR-26`, `QR-10`, `CON-06`, `C-74`..`C-80`, `C-96` |
| **Update Check Worker** | Independent background worker | `src/update_check.rs` | Periodically (every 24h) and on manual trigger checks GitHub Releases for newer versions and surfaces validated release metadata. | `FR-05`, `QR-10`, `C-03`, `C-04`, `C-98` |
| **Ask Projection & SQL Sandbox** | Logical engine + isolated DB boundary | `src/ask/projection.rs`, `src/ask/sandbox.rs`, `src/ask/parser.rs` | Rebuilds `ask_projection.db` atomically from canonical consultation rules, generates SQL via local GGUF or opt-in OpenAI endpoint (`CON-07`), and executes queries in the read-only *SQL sandbox* (*sandbox SQL*). | `FR-25`, `FR-26`, `FR-27`, `QR-01`, `QR-02`, `QR-11`, `ADR-0008`, `C-70`..`C-73`, `C-97` |
| **Archive Storage Boundary** | Physical SQLite WAL boundary | `src/storage.rs`, `src/db.rs`, `src/ingest.rs` | Owns `instance.lock`, runs `ARCHIVE_MIGRATOR` (`./release-migrations`), enforces single-writer (`writer` pool `max=1`) and concurrent `query_only=ON` `readers` (`max=4`), plus batched `rusqlite` ingestion. | `QR-04`, `QR-05`, `CON-04`, `CON-05`, `ADR-0010` |
| **Private Auth Storage Boundary** | Physical SQLite boundary | `src/storage.rs`, `src/auth.rs`, `src/api_keys.rs` | Runs `PRIVATE_MIGRATOR` (`./private-migrations`) on `private/auth.db` (`0700` dir); isolates Argon2 owner password, sessions, OAuth state, Spotify tokens, Read API key digests, and OpenAI key. | `FR-33`, `FR-29`, `QR-08`, `ADR-0007` |
| **Consultation & Counting** | Internal logical module | `src/browse.rs`, `src/consultation/`, `src/listening_patterns.rs`, `src/dashboard_layout.rs` | Applies 30s counted-listen threshold (`FR-08`), duration classification (`FR-07`), *assigned calendar* grouping, rankings, search, patterns, and customizable Overview / *music page template* (*template di pagina musicale*) layouts. | `FR-07`, `FR-08`, `FR-13`..`FR-19`, `ADR-0002`, `ADR-0003`, `C-16`..`C-30` |
| **Library Curation & Name Groups** | Internal logical module | `src/library.rs`, `src/name_groups.rs`, `src/preferences.rs` | Manages *local corrections* (*correzione locale*), *personal ratings* (*voto personale*), *cleaning rules* (*regola di pulizia*), *track/album grouping* (*raggruppamento di brani*, *raggruppamento di album*), *identity merges* (*unione di identità*), and *name grouping* (*raggruppamento per nome*) / *separation from group* (*separazione dal gruppo*). | `FR-20`..`FR-23`, `C-31`, `C-32` |
| **Reconciliation, Review & Trash** | Internal logical module | `src/review/` | Detects cross-source *possible duplicate listens* (*possibile duplicato di ascolto*), previews/executes conservative automatic review, and moves deleted listens to recoverable *trash* (*cestino*). | `FR-10`, `FR-11`, `FR-12`, `C-41`..`C-44` |
| **Browser DTO Contract Layer** | Internal logical module | `src/dto.rs`, `frontend/src/generated.ts` | Defines Rust-owned browser API DTOs and verifies TypeScript parity via `ts-rs` (`browser_contract_is_current`). | `QR-16`, `ADR-0009` |

---

## 3. Communication Matrix

Every runtime communication path in the architecture diagram maps directly to contracts `C-01`..`C-98` in [`03-communication-contracts.md`](03-communication-contracts.md).

| Caller | Server / Target | Protocol & Auth | Contracts | Purpose |
| --- | --- | --- | --- | --- |
| **Owner Browser (SPA)** | `BootGate` / `WebRouter` | HTTP/1.1 (HTTPS via reverse proxy); `Host` check, public pre-boot | `C-01` | Poll `/api/boot-status` for *startup loading screen* and transition readiness. |
| **Owner Browser (SPA)** | `WebRouter` (`src/auth.rs`, `src/account.rs`, `src/preferences.rs`) | HTTP/1.1; `Host` + `Origin` + `scrobbl_session` cookie + `X-CSRF-Token` (rate-limited auth) | `C-02`..`C-15` | Lifecycle control, owner setup/login/logout, profile/avatar, and versioned preferences. |
| **Owner Browser (SPA)** | `WebRouter` (`src/browse.rs`, `src/dashboard_layout.rs`, `src/listening_patterns.rs`) | HTTP/1.1; `scrobbl_session` cookie (+ CSRF on `POST`) | `C-16`..`C-30` | Overview widgets, history, rankings, music pages, calendars, milestones, and patterns. |
| **Owner Browser (SPA)** | `WebRouter` (`src/library.rs`, `src/name_groups.rs`, `src/artwork*.rs`) | HTTP/1.1; `scrobbl_session` cookie (+ CSRF on `POST`, 5 MiB upload) | `C-31`..`C-40` | *Local corrections*, *personal ratings*, edition/name groups, and artwork management. |
| **Owner Browser (SPA)** | `WebRouter` (`src/review/`) | HTTP/1.1; `scrobbl_session` cookie (+ CSRF on `POST`) | `C-41`..`C-44` | Duplicate review queue, automatic review preview/apply, and *trash* undo. |
| **Owner Browser (SPA)** | `WebRouter` (`src/activities.rs`, `src/imports*.rs`, `src/listenbrainz.rs`) | HTTP/1.1; `scrobbl_session` cookie (+ CSRF on `POST`, multipart/streaming) | `C-45`..`C-59` | Activity monitoring/cancellation, Spotify ZIP/JSON uploads, and ListenBrainz imports. |
| **Owner Browser (SPA)** | `WebRouter` (`src/spotify.rs`) | HTTP/1.1; `scrobbl_session` cookie (+ CSRF on `POST`) | `C-60`..`C-68` | Spotify status, credentials, OAuth connect/disconnect, manual sync, and Now Playing. |
| **Spotify Accounts** | `WebRouter` (`/auth/spotify/callback`) | HTTPS GET redirect; `Host` + OAuth `state` verification | `C-69` | Completes Spotify OAuth 2.0 Authorization Code flow. |
| **Owner Browser (SPA)** | `WebRouter` (`src/ask/mod.rs`, `src/ai/mod.rs`) | HTTP/1.1; `scrobbl_session` cookie (+ CSRF on `POST`) | `C-70`..`C-80` | *Ask (SQL locale)* NL-to-SQL, direct sandbox SQL, AI settings, and GGUF model management. |
| **Owner Browser (SPA)** | `WebRouter` (`src/recovery_http.rs`) | HTTP/1.1; `scrobbl_session` cookie (+ CSRF on `POST`, `PACKED_LIMIT`) | `C-81`..`C-86` | `scrobbl-export` v2, `scrobbl-backup` v1 creation/download, upload, and verified restore. |
| **Owner Browser (SPA)** | `WebRouter` (`src/api_keys.rs`) | HTTP/1.1; `scrobbl_session` cookie (+ CSRF on `POST`) | `C-90`..`C-92` | Read API key creation/revocation and exact CORS origin configuration. |
| **External Read API Client** | `ReadRouter` (`src/read_api.rs`) | HTTP/1.1 (HTTPS via reverse proxy); `Authorization: Bearer` + exact CORS | `C-87`..`C-89` | Read-only `api_version: 1` info, paginated listens, and incremental revision changes. |
| **Background Workers & Ask** | External HTTPS Services | Outbound HTTPS (`reqwest::Client::builder`, `PublicResolver` anti-SSRF, timeouts) | `C-93`..`C-98` | Spotify API, ListenBrainz API, Artwork providers, Hugging Face GGUF, optional OpenAI, GitHub Releases. |

---

## 4. Unified Data Model

### 4.1 Domain Data vs. Exchanged DTOs vs. Configuration

**scrobbl.rs** strictly separates persistent domain data, wire DTOs, and configuration (`ADR-0007`, `ADR-0009`):

| Category | Storage / Definition | Mutability & Lifecycle | Examples |
| --- | --- | --- | --- |
| **Domain Data (Archive)** | `archive.db` (`writer` + `readers`) | Persistent, WAL-durable, revisioned (`changes` table), exported in `scrobbl-backup` v1 / `scrobbl-export` v2. | `listens`, `observations`, `observation_variants`, `tracks`, `albums`, `artists`, `local_corrections`, `artwork`, `jobs`. |
| **Domain Data (Private Auth)** | `private/auth.db` | Persistent, local-only, **never** exported or backed up (`QR-08`, `ADR-0007`). | `owner`, `sessions`, `oauth_states`, `spotify_tokens`, `api_keys`, `api_cursors`, `api_rate_limits`. |
| **Derived Projection Data** | `ask_projection.db` | Ephemeral read-only projection rebuilt from `archive.db`; deleted when AI is disabled (`FR-25`). | `projection::TABLES` documented in [`docs/ask-projection.md`](../ask-projection.md). |
| **Exchanged DTOs** | `src/dto.rs` -> `frontend/src/generated.ts`; `src/read_api.rs`; `src/recovery.rs` | Transient JSON/CSV/ZIP wire payloads verified by `ts-rs` and integration tests (`QR-12`, `QR-16`). | `dto::Dashboard`, `dto::History`, `dto::Preferences`, Read API `Page`, `scrobbl-export` v2, `scrobbl-backup` `manifest.json`. |
| **Static Configuration** | `src/config.rs` (env / `.env`), `src/ai/catalog.rs` | Read at startup or compiled in; never written back to disk. | `SCROBBL_PORT`, `SCROBBL_BIND`, `SCROBBL_DATA_DIR`, `SCROBBL_EXTERNAL_ORIGIN`, `SCROBBL_ASK_SQL_TIMEOUT_MS`, pinned GGUF catalog. |
| **Runtime Configuration** | `settings` tables in `archive.db` and `private/auth.db` | Mutable via owner settings endpoints (`version` optimistic concurrency on preferences/layout). | `calendar_id`, theme/accent, dashboard layout, artwork provider settings, AI enabled/model selection, Read API CORS origins. |

### 4.2 Entity-Relationship Diagram (`archive.db` & `private/auth.db`)

```mermaid
erDiagram
    calendars ||--o{ listens : "assigns local/week date"
    albums ||--o{ tracks : "contains"
    tracks ||--o{ track_artists : "credited on"
    artists ||--o{ track_artists : "credits"
    tracks ||--o{ listens : "played as"
    listens ||--o{ observations : "reconciled from"
    observations ||--o{ observation_variants : "has variants"
    original_payloads ||--o{ observations : "shared payload"
    original_payloads ||--o{ observation_variants : "shared payload"
    original_payloads ||--o{ source_occurrences : "shared payload"
    source_files ||--o{ job_inputs : "inputs"
    jobs ||--o{ job_inputs : "uses"
    jobs ||--o{ job_members : "tracks members"
    jobs ||--o{ job_identity_counts : "tracks ordinals"
    jobs ||--o{ source_occurrences : "records rows"
    jobs ||--o{ calendar_staging : "stages"
    jobs ||--o{ recovery_assets : "produces"
    jobs ||--o{ listenbrainz_pages : "fetches pages"
    observation_variants ||--o{ source_occurrences : "produced by"
    listens ||--o{ conflicts : "flags"
    entity_groups ||--o{ group_members : "groups editions"
    name_groups ||--o{ name_group_members : "groups namesakes"

    api_keys ||--o{ api_cursors : "owns cursors"
    api_keys ||--|| api_rate_limits : "rate-limited by"
```

### 4.3 Data Dictionary — Archive Database (`archive.db`)

All timestamps are signed 64-bit UTC Unix milliseconds (`unix_ms_utc`) and all durations are 64-bit milliseconds (`ms`) unless noted otherwise (`QR-12`). Every table below is created by `./release-migrations` (`ARCHIVE_MIGRATOR`).

| Table | Key Attributes & Types | Units & Formats | Constraints | Ownership | Compact Retention & Lifecycle |
| --- | --- | --- | --- | --- | --- |
| `settings` | `key TEXT PK`, `value TEXT` | UTF-8 key/JSON or scalar string | `NOT NULL` | Archive runtime config (`calendar_id`, preferences, AI non-secret settings) | Persistent; host-dependent AI paths cleared on backup restore (`FR-32`). |
| `archive_state` | `singleton INTEGER PK`, `instance_id TEXT`, `generation TEXT`, `revision INTEGER`, `retained_from INTEGER`, `maintenance INTEGER` | Monotonic integer `revision` / `retained_from`; boolean `0`/`1` `maintenance` | `CHECK(singleton=1)`, `CHECK(maintenance IN (0,1))` | Archive storage (`src/storage.rs`, `src/db.rs`) | Persistent singleton; `generation` rotates on grouping/restore to invalidate external cursors (`FR-28`). |
| `calendars` | `id TEXT PK`, `timezone TEXT`, `week_start INTEGER`, `rules_version INTEGER` | IANA timezone (`Europe/Rome`); `week_start` `0..6` (Mon=0) | `CHECK(week_start BETWEEN 0 AND 6)` | Calendar subsystem (`src/calendar.rs`) | Immutable per calendar definition; referenced by *assigned calendar* (*calendario assegnato*, `FR-09`). |
| `albums` | `id TEXT PK`, `name TEXT`, `cover_url TEXT`, `metadata_rank TEXT` | Internal UUID/hash ID; UTF-8 text | `NOT NULL` on `name`, `metadata_rank` | Archive catalog (`src/ingest.rs`, `src/library.rs`) | Persistent; display overrides live in `local_corrections`, never overwriting `name`. |
| `artists` | `id TEXT PK`, `name TEXT`, `metadata_rank TEXT` | Internal ID; UTF-8 text | `NOT NULL` | Archive catalog (`src/ingest.rs`, `src/library.rs`) | Persistent; display overrides live in `local_corrections`. |
| `tracks` | `id TEXT PK`, `title TEXT`, `album_id TEXT`, `duration_ms INTEGER`, `spotify_url TEXT`, `structured_metadata INTEGER`, `metadata_rank TEXT` | `duration_ms` in `ms` | `FK -> albums(id)`, `CHECK(duration_ms>=0)` | Archive catalog (`src/ingest.rs`, `src/library.rs`) | Persistent; represents a *listened edition* (*edizione ascoltata*, `FR-22`). |
| `track_artists` | `track_id TEXT`, `artist_id TEXT`, `ordinal INTEGER` | 0-based credit `ordinal` | `PK(track_id, artist_id)`, `FK -> tracks(id)`, `FK -> artists(id)` | Archive catalog | Persistent; preserves credited artist order (`GLOSSARY.md`). |
| `entity_links` | `kind TEXT`, `namespace TEXT`, `external_id TEXT`, `entity_id TEXT`, `provisional INTEGER`, `evidence_json TEXT` | `provisional` `0`/`1`; JSON evidence | `PK(kind, namespace, external_id)`, `CHECK(kind IN ('track','album','artist'))`, `CHECK(provisional IN (0,1))` | Identity resolution (`src/ingest.rs`, `src/library.rs`) | Persistent; tracks *provisional identity* (*identità provvisoria*) links without mutating internal IDs (`FR-22`). |
| `listens` | `id TEXT PK`, `track_id TEXT`, `played_at_ms INTEGER`, `first_acquired_at_ms INTEGER`, `calendar_id TEXT`, `local_date TEXT`, `week_date TEXT`, `policy_version INTEGER`, `anchor_source TEXT`, `listened_ms INTEGER`, `duration_kind TEXT`, `counted INTEGER`, `needs_review INTEGER`, `trashed_at_ms INTEGER`, `revision INTEGER` | `unix_ms_utc` (`played_at_ms`, `first_acquired_at_ms`, `trashed_at_ms`); `ms` (`listened_ms`); `YYYY-MM-DD` (`local_date`, `week_date`); `0`/`1` flags | `FK -> tracks(id)`, `FK -> calendars(id)`, `CHECK(duration_kind IN ('actual','estimated','unknown'))`, `CHECK((duration_kind='unknown' AND listened_ms IS NULL) OR (duration_kind!='unknown' AND listened_ms IS NOT NULL))`, `CHECK(counted IN (0,1))`, `CHECK(needs_review IN (0,1))` | Canonical listening archive (`src/ingest.rs`, `src/review/`) | Core *listen* (*ascolto*) record; soft-deleted via `trashed_at_ms` (*cestino*) and hard-deleted only on explicit trash empty (`FR-07`, `FR-08`, `FR-12`). |
| `observations` | `id TEXT UNIQUE`, `source TEXT`, `source_key TEXT`, `identity_version INTEGER`, `listen_id TEXT`, `source_timestamp_ms INTEGER`, `payload_id INTEGER` | `unix_ms_utc` (`source_timestamp_ms`) | `PK(source, source_key)`, `UNIQUE(source, listen_id)`, `FK -> listens(id)`, `FK -> original_payloads(id)` | *Listen reconciliation* (*riconciliazione di ascolti*) | Links *original observation* (*osservazione originale*) provenance to canonical `listens` (`FR-10`). |
| `observation_variants` | `id TEXT PK`, `observation_id TEXT`, `fingerprint TEXT`, `payload_id INTEGER`, `played_at_ms INTEGER`, `listened_ms INTEGER`, `duration_kind TEXT`, `counted INTEGER`, `policy_version INTEGER`, `context_json TEXT` | `unix_ms_utc` (`played_at_ms`); `ms` (`listened_ms`); SHA-256 hex `fingerprint`; JSON object `context_json` | `UNIQUE(observation_id, fingerprint)`, `FK -> observations(id)`, `FK -> original_payloads(id)`, `CHECK(json_valid(context_json) AND json_type(context_json)='object')` | *Compact retention* (*conservazione compatta*) | Retains *original variant* (*variante originale*) fingerprints & non-identifying playback context after raw payload compaction (`FR-06`). |
| `original_payloads` | `id INTEGER PK`, `raw_json TEXT`, `fingerprint TEXT` | JSON text or `'null'` after compaction; SHA-256 hex `fingerprint` | `NOT NULL` on `raw_json` | *Compact retention* (`src/retention.rs`) | Under *compact retention* (`ADR-0001`), `raw_json` is compacted to `'null'` once no active job requires it, preserving `fingerprint` (`FR-06`, `OUT-05`). |
| `source_files` | `id TEXT PK`, `content_hash TEXT UNIQUE`, `size_bytes INTEGER`, `received_at_ms INTEGER`, `retained INTEGER` | SHA-256 hex `content_hash`; bytes `size_bytes`; `unix_ms_utc` (`received_at_ms`); `0`/`1` `retained` | `CHECK(size_bytes>=0)`, `CHECK(retained IN (0,1))` | Import & spool ownership (`src/storage.rs`) | Tracks uploaded files; `retained=0` once spool bytes are released after job completion (`FR-06`). |
| `jobs` | `id TEXT PK`, `kind TEXT`, `file_id TEXT`, `filename TEXT`, `parameters_json TEXT`, `state TEXT`, `created_at_ms INTEGER`, `updated_at_ms INTEGER`, `attempt INTEGER`, `checkpoint INTEGER`, `processed INTEGER`, `added INTEGER`, `reconciled INTEGER`, `duplicates INTEGER`, `originals INTEGER`, `variants INTEGER`, `invalid INTEGER`, `skipped INTEGER`, `ambiguous INTEGER`, `cancel_requested INTEGER`, `retry_at_ms INTEGER`, `error_code TEXT`, `phase TEXT`, `outcome TEXT`, `inventory_complete INTEGER`, `below_threshold INTEGER`, `acknowledged_at_ms INTEGER` | `unix_ms_utc` timestamps; row counts | `CHECK(state IN ('queued','running','waiting','completed','failed','cancelled'))`, `CHECK(checkpoint>=0)`, `CHECK(cancel_requested IN (0,1))`, `FK -> source_files(id)` | Durable job engine (`src/jobs.rs`, `src/activities.rs`) | Durable across restarts (`FR-05`); visible in Activities until acknowledged or cleaned up. |
| `job_inputs` | `job_id TEXT`, `ordinal INTEGER`, `file_id TEXT`, `filename TEXT` | 0-based `ordinal` | `PK(job_id, ordinal)`, `FK -> jobs(id)`, `FK -> source_files(id)` | Multi-file import jobs (`src/imports.rs`) | Bound to parent `jobs` lifecycle. |
| `job_members` | `job_id TEXT`, `member TEXT`, `kind TEXT`, `state TEXT`, `expected_rows INTEGER`, `processed INTEGER`, `error_code TEXT`, `file_id TEXT`, `originals INTEGER`, `variants INTEGER`, `duplicates INTEGER`, `added INTEGER`, `reconciled INTEGER`, `invalid INTEGER`, `skipped INTEGER`, `below_threshold INTEGER`, `artwork_retry_at_ms INTEGER`, `artwork_attempts INTEGER`, `current_provider TEXT` | Row counts; `unix_ms_utc` (`artwork_retry_at_ms`) | `PK(job_id, member)`, `FK -> jobs(id)`, `FK -> source_files(id)` | Job sub-units (ZIP members, artwork entities) | Tracks per-member progress and artwork retry state (`FR-03`, `FR-24`). |
| `job_identity_counts` | `job_id TEXT`, `identity_key TEXT`, `occurrences INTEGER` | Count of identical payloads in one acquisition | `PK(job_id, identity_key)`, `FK -> jobs(id)` | ListenBrainz / import deduplication (`src/listenbrainz.rs`) | Preserves ordinals for repeated identical payloads within one job (`FR-04`). |
| `source_occurrences` | `job_id TEXT`, `file_id TEXT`, `member TEXT`, `row_number INTEGER`, `variant_id TEXT`, `payload_id INTEGER`, `outcome TEXT`, `reason TEXT` | 1-based `row_number` | `PK(job_id, member, row_number)`, `CHECK(row_number>0)`, `FK -> jobs(id)`, `FK -> source_files(id)`, `FK -> observation_variants(id)`, `FK -> original_payloads(id)` | Import provenance (`src/jobs.rs`) | Records *source occurrence* (*occorrenza sorgente*) outcome per row (`FR-03`, `FR-06`). |
| `conflicts` | `id TEXT PK`, `listen_id TEXT`, `kind TEXT`, `evidence_json TEXT`, `resolved_at_ms INTEGER` | `unix_ms_utc` (`resolved_at_ms`); JSON evidence | `UNIQUE(listen_id, kind)`, `FK -> listens(id)` | Duplicate & duration review (`src/review/`) | Tracks *possible duplicate listens* (*possibile duplicato di ascolto*) and duration conflicts until resolved (`FR-11`). |
| `local_corrections` | `entity_kind TEXT`, `entity_id TEXT`, `field TEXT`, `value_json TEXT` | JSON value (e.g. `0.5–5.0` stars for `rating`, strings for local names) | `PK(entity_kind, entity_id, field)` | Library curation (`src/library.rs`) | Stores *local corrections* (*correzione locale*), *personal ratings* (*voto personale* `0.5–5.0` in `0.5` steps, absent=`NULL`), and *cleaning rules* (*regola di pulizia*) (`FR-20`, `FR-21`). |
| `entity_groups` | `id TEXT PK`, `kind TEXT` | `'track'` or `'album'` | `CHECK(kind IN ('track','album'))` | Edition grouping (`src/library.rs`) | Persistent *track grouping* (*raggruppamento di brani*) and *album grouping* (*raggruppamento di album*) (`FR-22`). |
| `group_members` | `group_id TEXT`, `entity_id TEXT` | Internal group/entity IDs | `PK(group_id, entity_id)`, `FK -> entity_groups(id)` | Edition grouping (`src/library.rs`) | Maps editions into `entity_groups` while preserving each listen's `track_id` (`FR-22`). |
| `name_groups` | `id TEXT PK`, `kind TEXT`, `name_key TEXT`, `representative_id TEXT` | `'artists'` or `'albums'`; normalized `name_key` | `UNIQUE(kind, name_key)`, `CHECK(kind IN ('artists','albums'))` | Name grouping (`src/name_groups.rs`) | Groups namesake artists/albums (*raggruppamento per nome*) for consultation (`FR-23`). |
| `name_group_members` | `kind TEXT`, `entity_id TEXT`, `group_id TEXT`, `default_group_id TEXT` | `'artists'` or `'albums'` | `PK(kind, entity_id)`, `FK -> name_groups(id)` | Name grouping (`src/name_groups.rs`) | Supports reversible *separation from group* (*separazione dal gruppo*) via `default_group_id` (`FR-23`). |
| `identity_decisions` | `id TEXT PK`, `kind TEXT`, `from_id TEXT`, `to_id TEXT`, `evidence_json TEXT`, `created_at_ms INTEGER` | `unix_ms_utc` (`created_at_ms`); JSON audit | `NOT NULL` | *Identity merge* (*unione di identità*) audit (`src/library.rs`) | Append-only audit trail of entity identity merges (`FR-22`). |
| `changes` | `revision INTEGER`, `listen_id TEXT`, `operation TEXT`, `replacement_id TEXT` | Monotonic `revision`; `'upsert'` or `'remove'` | `PK(revision, listen_id)`, `CHECK(operation IN ('upsert','remove'))` | Read API & Ask projection sync (`src/db.rs`, `src/read_api.rs`) | Incremental revision log driving `/api/v1/changes` (`C-89`) and Ask projection invalidation (`FR-25`, `FR-28`). |
| `calendar_staging` | `job_id TEXT`, `listen_id TEXT`, `local_date TEXT`, `week_date TEXT` | `YYYY-MM-DD` | `PK(job_id, listen_id)`, `FK -> jobs(id)`, `FK -> listens(id)` | Calendar worker (`src/calendar.rs`) | Temporary staging during calendar recalculation jobs (`FR-09`). |
| `import_jobs` | `id INTEGER PK`, `filename TEXT`, `created_at_ms INTEGER`, `report_json TEXT` | `unix_ms_utc` (`created_at_ms`); JSON report | `NOT NULL` | Legacy import summary (`0001_archive.sql`) | Retained for schema compatibility alongside `jobs`. |
| `recovery_assets` | `id TEXT PK`, `job_id TEXT`, `kind TEXT`, `format TEXT`, `state TEXT`, `created_at_ms INTEGER`, `size_bytes INTEGER`, `manifest_json TEXT`, `verified_at_ms INTEGER`, `verification_error TEXT` | `unix_ms_utc` (`created_at_ms`, `verified_at_ms`); bytes `size_bytes` | `CHECK(kind IN ('backup','export','uploaded_backup'))`, `FK -> jobs(id)` | Recovery & export (`src/recovery.rs`) | Tracks generated `scrobbl-backup` v1 / `scrobbl-export` v2 artifacts and verification state (`FR-30`, `FR-31`, `FR-32`). |
| `artwork` | `kind TEXT`, `entity_id TEXT`, `source TEXT`, `bytes BLOB`, `mime TEXT`, `checked_at_ms INTEGER`, `expires_at_ms INTEGER`, `provenance_json TEXT` | `unix_ms_utc` (`checked_at_ms`, `expires_at_ms`); binary image `bytes` | `PK(kind, entity_id, source)`, `CHECK(kind IN ('artists','albums'))`, `CHECK(source IN ('spotify','custom','cover_art_archive','musicbrainz_image','wikidata','itunes','deezer','wikimedia'))`, `CHECK(mime IN ('image/png','image/jpeg','image/webp'))` | Artwork engine (`src/artwork.rs`) | Caches fetched/uploaded artwork locally; `'custom'` always takes precedence over providers (`FR-24`). |
| `artwork_misses` | `kind TEXT`, `entity_id TEXT`, `settings_version INTEGER`, `expires_at_ms INTEGER` | `unix_ms_utc` (`expires_at_ms`) | `PK(kind, entity_id)` | Artwork engine (`src/artwork.rs`) | Caches negative lookups per `settings_version` to avoid hammering providers (`FR-24`). |
| `listenbrainz_gate` | `singleton INTEGER PK`, `next_request_ms INTEGER` | `unix_ms_utc` (`next_request_ms`) | `CHECK(singleton=1)` | ListenBrainz worker (`src/listenbrainz.rs`) | Persists global ListenBrainz rate-limit backoff across restarts (`FR-04`). |
| `listenbrainz_pages` | `job_id TEXT`, `member TEXT`, `file_id TEXT` | Page identifier & `source_files` ID | `PK(job_id, member)`, `FK -> jobs(id)`, `FK -> source_files(id)` | ListenBrainz worker (`src/listenbrainz.rs`) | Tracks downloaded remote ListenBrainz page files for resumable jobs (`FR-04`). |

### 4.4 Data Dictionary — Private Auth Database (`private/auth.db`)

Every table below is created by `./private-migrations` (`PRIVATE_MIGRATOR`) inside `private/` (`0700` directory permissions on Unix) and is **excluded** from all exports, `scrobbl-backup` packages, and `ask_projection.db` (`QR-08`, `ADR-0007`).

| Table | Key Attributes & Types | Units & Formats | Constraints | Ownership | Compact Retention & Lifecycle |
| --- | --- | --- | --- | --- | --- |
| `owner` | `id INTEGER PK`, `password_hash TEXT`, `created_at_ms INTEGER` | Argon2id PHC string; `unix_ms_utc` (`created_at_ms`) | `CHECK(id=1)` (`CON-01`) | Owner auth (`src/auth.rs`) | Single-owner credential record; never exposed over HTTP (`FR-33`, `QR-08`). |
| `sessions` | `digest TEXT PK`, `csrf TEXT`, `expires_at_ms INTEGER` | SHA-256 hex `digest`; random hex `csrf`; `unix_ms_utc` (`expires_at_ms`) | `NOT NULL` | Owner auth (`src/auth.rs`) | Capped at 64 active sessions per owner; pruned on expiry/logout (`FR-33`). |
| `oauth_states` | `digest TEXT PK`, `session_digest TEXT`, `expires_at_ms INTEGER`, `outcome TEXT`, `message TEXT` | SHA-256 hex `digest`; `unix_ms_utc` (`expires_at_ms`) | `NOT NULL` (except `message`) | Spotify OAuth (`src/spotify.rs`) | Short-lived PKCE/state attempt bound to owner session (`FR-01`). |
| `spotify_tokens` | `id INTEGER PK`, `access_token TEXT`, `refresh_token TEXT`, `expires_at_ms INTEGER` | OAuth2 bearer/refresh tokens; `unix_ms_utc` (`expires_at_ms`) | `CHECK(id=1)` | Spotify worker (`src/spotify.rs`) | Refreshed automatically; deleted on `/api/spotify/disconnect` (`FR-01`, `QR-08`). |
| `settings` | `key TEXT PK`, `value TEXT` | Private key/value strings (e.g., `ai_openai_api_key`, Spotify client secret) | `NOT NULL` | Private config (`src/auth.rs`, `src/ai/mod.rs`) | Stores secret settings isolated from `archive.db` and backups (`QR-08`). |
| `api_keys` | `digest TEXT PK`, `name TEXT`, `expires_at_ms INTEGER`, `revoked_at_ms INTEGER`, `id TEXT`, `application TEXT`, `created_at_ms INTEGER`, `last_used_at_ms INTEGER` | SHA-256 hex `digest`; `unix_ms_utc` timestamps | `UNIQUE(id)` (`api_keys_id`) | Read API keys (`src/api_keys.rs`) | Secret shown once at creation; `revoked_at_ms` immediately blocks access (`FR-29`, `QR-08`). |
| `api_cursors` | `token TEXT PK`, `key_digest TEXT`, `value TEXT`, `expires_at_ms INTEGER` | Opaque cursor `token`; `unix_ms_utc` (`expires_at_ms`) | `FK -> api_keys(digest)` | Read API (`src/read_api.rs`) | Key-bound continuation cursors; expired cursors pruned automatically (`FR-28`, `FR-29`). |
| `api_rate_limits` | `key_digest TEXT PK`, `window_ms INTEGER`, `requests INTEGER` | `unix_ms_utc` window start (`window_ms`); integer `requests` | `FK -> api_keys(digest)` | Read API (`src/read_api.rs`) | Persistent 120 req/min/key sliding/fixed window counter (`FR-28`). |
| `access_operations` | `id TEXT PK`, `kind TEXT`, `completed INTEGER` | Boolean `0`/`1` `completed` | `NOT NULL` | Recovery/auth coordination (`src/storage.rs`) | Coordinates idempotent cross-DB recovery/access state transitions (`FR-32`). |

### 4.5 Ask Projection Reference (`ask_projection.db`)

The **Ask projection** (*proiezione per Ask*) schema (`projection::TABLES`) is generated directly from Rust and verified by `the_checked_in_projection_document_matches_the_generated_schema` (`QR-17`). To maintain a single source of truth without manual duplication, its full table and column definitions live in [`docs/ask-projection.md`](../ask-projection.md).

### 4.6 Filesystem Layout (`SCROBBL_DATA_DIR`)

`SCROBBL_DATA_DIR` must reside on a local filesystem supporting advisory/mandatory locks and atomic same-filesystem renames (`CON-05`, `ASM-01`, `ASM-02`).

| Path (relative to `SCROBBL_DATA_DIR`) | Purpose | Permissions / Isolation | Backup & Retention Lifecycle |
| --- | --- | --- | --- |
| `instance.lock` | Exclusive `fs2` process lock preventing concurrent instances on the same data directory (`ASM-02`). | Process-lifetime OS lock | Never backed up; recreated on startup (`src/storage.rs`). |
| `archive.db` (`-wal`, `-shm`) | Primary SQLite WAL music archive database (`QR-04`, `ADR-0010`). | Standard owner RW | Included in `scrobbl-backup` v1 via `VACUUM INTO` (`FR-31`). |
| `private/auth.db` (`-wal`, `-shm`) | Isolated private authentication, session, OAuth token, and Read API key database (`ADR-0007`). | `0700` directory on Unix | **Excluded** from all backups and exports; recreated fresh on restore (`FR-32`, `QR-08`). |
| `ask_projection.db` (`ask_projection.tmp-*`) | Read-only *Ask projection* database (`ADR-0008`). | Atomic temp-file swap | **Excluded** from backups; rebuilt when AI is enabled and deleted when AI is disabled (`FR-25`). |
| `spool/` & `spool/incoming/` | Content-addressed immutable upload/fetch files (`<sha256>`) for active import jobs. | `0700` directory on Unix | Referenced files included in `scrobbl-backup` v1; unreferenced files pruned under *compact retention* (`FR-06`). |
| `snapshots/` | Staged recovery/snapshot working area. | `0700` directory on Unix | Transient operational snapshots; excluded from portable backups. |
| `backups/` | Generated `scrobbl-backup` v1 / `scrobbl-export` v2 artifacts and `pre-upgrade-*` safety backups (`QR-05`). | `0700` directory on Unix | Managed by `recovery_assets` and upgrade pre-backup lifecycle (`FR-31`, `FR-32`). |
| `models/` | Curated SHA-256-verified `.gguf` model files and resumable `.gguf.part` downloads (`QR-10`). | Local filesystem | **Excluded** from backups (`FR-31`); host-specific paths cleared on restore (`FR-32`). |
| `tmp/` | Ephemeral scratch files; cleaned on startup (`storage::cleanup_temp_dir`). | Local filesystem | Cleared on process start; never persisted across restarts. |
| `recovery.pending`, `recovery.incomplete`, `recovery-<id>/` | Atomic restore staging markers and rollback directory (`src/recovery.rs`). | Local filesystem | Created during verified restore (`C-84`) and removed upon completion or rollback (`FR-32`). |
