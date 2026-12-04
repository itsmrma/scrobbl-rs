# 03 — Communication Contracts

This document defines the shared HTTP protocol rules, the exhaustive catalog of server HTTP contracts (`C-xx`), and the outbound integration contracts for **scrobbl.rs**.

- Contract identifiers (`C-xx`) are permanent and never reused.
- Every `/api/...` and `/auth/...` route registered in [`src/boot.rs`](../../src/boot.rs) and [`src/web.rs`](../../src/web.rs) is mapped to a `C-xx` contract and verified deterministically by [`tests/doc_consistency.rs`](../../tests/doc_consistency.rs).
- Browser DTO schemas are owned by Rust ([`src/dto.rs`](../../src/dto.rs) and domain modules) and verified against [`frontend/src/generated.ts`](../../frontend/src/generated.ts); external Read API schemas are defined in [Read API & Application Keys](../read-api.md). This catalog references those sources without duplicating their schemas.
- Domain terms follow [`GLOSSARY.md`](../../GLOSSARY.md), with exact glossary terms cited in parentheses on first mention.

---

## 1. Shared HTTP Protocol Specifications

### 1.1 Protocol Versioning & Transport

- **Transport:** HTTP/1.1 (and HTTP/2 when terminated by a reverse proxy) served by a single Axum/Hyper binary (`CON-02`). Non-loopback deployments require TLS termination at a trusted reverse proxy (`ASM-03`, `CON-03`).
- **API Versioning:**
  - Owner/SPA endpoints live under `/api/...` and `/api/v1/...` and evolve alongside the embedded SPA (`CON-02`).
  - External Read API endpoints (`GET /api/v1/info`, `/api/v1/listens`, `/api/v1/changes`) declare `api_version: 1` in every payload; clients must reject unsupported versions (`FR-28`, `QR-12`).

### 1.2 Security Middleware Ordering (`src/web.rs::security` & `src/boot.rs`)

Requests pass through strict ordered checks before any handler executes (`QR-07`):

1. **Pre-boot Gate (`src/boot.rs`):** While `BootManager::ready_router()` is `None`, `/api/boot-status` returns `200 OK` (`BootStatus`), `/healthz` and `/api/*` return `503 Service Unavailable` with `Retry-After: 1`, and all other paths return `200 OK` *startup loading screen* (*schermata di caricamento di avvio*) HTML (`FR-34`, `QR-06`).
2. **Authorization Header Isolation:** Any request to an internal route (`!read_api::is_external(path)`) carrying an `Authorization` header is immediately rejected with `403 Forbidden`, even if a valid owner cookie is present (`FR-28`, `QR-07`).
3. **Host Validation:** The `Host` header must match `Config::host()` exactly; otherwise the server returns `403 Forbidden` (`QR-07`).
4. **External Read API Branch (`read_api::is_external`):**
   - Acquires a read lock on `storage.requests`, rejects non-`GET`/`HEAD` if `recovery.pending` exists, and delegates to `read_api::security`.
   - Enforces exact owner-configured CORS origins (`origin_not_allowed`), `OPTIONS` preflight rules, `GET`/`HEAD` only (`read_only`), `Authorization: Bearer <64-hex-char-secret>` SHA-256 digest lookup in `private/auth.db`, and persistent `120` requests/minute/key rate limiting (`FR-28`, `FR-29`).
5. **Internal Mutation Origin, Session & CSRF (Before Global Locks):** For internal routes with `method != GET && method != HEAD`:
   - `Origin` header must match `Config::origin()` (`403 Forbidden`).
   - Except for `/api/login` and `/api/setup`, `auth::require_write` validates the `scrobbl_session` cookie and constant-time `X-CSRF-Token` header **before** acquiring `storage.requests` (`FR-33`, `QR-07`).
6. **Recovery Request Gate:** Acquires `storage.requests` (`write` lock for `POST /api/v1/recovery/restore`, bypassed for `/api/v1/activities*` read/cancel control, `read` lock for all other routes). If `recovery.pending` exists, mutations and `/auth/spotify/callback` return `409 Conflict` (`FR-32`).

### 1.3 Authentication Boundary Isolation & Security Headers

- **Owner Session (`private/auth.db`):** `scrobbl_session` cookie (`HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`, plus `Secure` when `secure_cookies` is enabled) paired with `X-CSRF-Token` on mutations. Active sessions are capped at `64` per owner (`FR-33`, `QR-08`).
- **Read API Keys (`private/auth.db`):** `Authorization: Bearer <secret>` (64 hex chars). Owner cookies alone never authorize `/api/v1/info`, `/api/v1/listens`, or `/api/v1/changes` (`FR-28`, `QR-08`).
- **Security Headers (`apply_security_headers` / `boot_security_headers`):** Every HTTP response (including errors, Read API responses, and pre-boot pages) sets `Content-Security-Policy` (`object-src 'none'; frame-ancestors 'none'; base-uri 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Permissions-Policy`, `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: no-store` (unless overridden for static assets), and `Strict-Transport-Security` when `secure_cookies` is enabled (`QR-09`).

### 1.4 Body Size Limits & Rate Limiting

- **Default Body Limit:** `16 KiB` (`DefaultBodyLimit::max(16 * 1024)`) on all standard JSON routes (`QR-03`).
- **Explicit Upload Overrides:**
  - `POST /api/v1/account/avatar` & `POST /api/v1/artwork/{kind}/{id}/upload`: `5 MiB`.
  - `POST /api/v1/recovery/upload`: `PACKED_LIMIT + 64 KiB` (`PACKED_LIMIT = 2 GiB`).
  - `POST /api/import/spotify`: `config.import_limits.upload_bytes + config.import_limits.files * 1024`.
  - `POST /api/v1/listenbrainz/upload`: streaming upload (`DefaultBodyLimit::disable()`, validated in handler).
- **Rate Limits:**
  - `POST /api/login`, `POST /api/setup`, and `POST /api/v1/account/password`: independent 60-second sliding-window buckets (`login_attempts`, `password_attempts` in `AppState`, returning `429 Too Many Requests`) (`FR-33`).
  - External Read API: `120` authenticated requests per minute per key in `api_rate_limits` (`429 rate_limited`, `Retry-After: 60`) (`FR-28`).

### 1.5 Error Envelopes, Time Units & Optimistic Concurrency

- **Owner / Internal Error Envelope (`src/error.rs::AppError`):** `{"error": "<message>"}` with status `400`, `401`, `403`, `404`, `409`, `429`, `500`, or `502`.
- **Pre-Boot Error Envelope (`src/boot.rs`):** `{"error": "Server is starting up", "ready": false, "stage": "<stage>", "details": <nullable>}` with `503` and `Retry-After: 1`.
- **External Read API Error Envelope (`src/read_api.rs::ApiError`):** `{"error": {"code": "<code>", "message": "<message>"}}` with `Retry-After: 60` on `429` / `503`.
- **Time & Duration Conventions:** Instants are signed `i64` UTC Unix milliseconds (`unix_ms_utc`); durations are `i64` milliseconds (`ms`). Listen (*ascolto*) durations preserve `duration_kind` (`actual` / *tempo ascoltato effettivo*, `estimated` / *tempo ascoltato stimato*, `unknown` / *tempo ascoltato sconosciuto* with `listened_ms: null`) (`FR-07`, `QR-12`).
- **Optimistic Concurrency (`version`):** `Preferences` (`src/preferences.rs`) and `DashboardLayout` (`src/dashboard_layout.rs`) carry a monotonic `version: i64`; stale writes fail with `409 Conflict`.

---

## 2. HTTP Contracts Catalog (`C-xx`)

### 2.1 Boot & Lifecycle

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-01` | `GET` | `/api/boot-status` | Pre-boot splash & SPA; `Host` check, public | `BootStatus` (`boot.rs`) | `403`, `503` | `FR-34`, `QR-06` |
| `C-02` | `GET, POST` | `/api/v1/application` | Owner SPA; Session cookie (+ CSRF on `POST`) | `ApplicationInfo` / `ApplicationControl` (`account.rs`, `dto.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-34`, `FR-05` |
| `C-03` | `GET` | `/api/v1/application/update` | Owner SPA; Session cookie | `UpdateStatus` (`update_check.rs`) | `401`, `403`, `500` | `FR-05`, `QR-19` |
| `C-04` | `POST` | `/api/v1/application/update/check` | Owner SPA; Session cookie + CSRF | Empty / `UpdateStatus` (`update_check.rs`) | `401`, `403`, `500`, `502` | `FR-05`, `QR-10` |

### 2.2 Auth, Account & Preferences

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-05` | `GET` | `/api/session` | SPA; `Host` check, optional Session cookie | Session status JSON (`auth.rs`) | `403`, `500` | `FR-33`, `QR-07` |
| `C-06` | `POST` | `/api/setup` | SPA initial setup; `Origin` check, rate-limited | `PasswordForm` / Session JSON + `Set-Cookie` (`auth.rs`) | `400`, `403`, `409`, `429`, `500` | `FR-33`, `CON-01` |
| `C-07` | `POST` | `/api/login` | SPA login; `Origin` check, rate-limited | `PasswordForm` / Session JSON + `Set-Cookie` (`auth.rs`) | `400`, `401`, `403`, `429`, `500` | `FR-33`, `QR-07` |
| `C-08` | `POST` | `/api/logout` | Owner SPA; Session cookie + CSRF | Empty / JSON + cleared `Set-Cookie` (`auth.rs`) | `401`, `403`, `500` | `FR-33` |
| `C-09` | `POST` | `/api/owner/username` | Owner SPA; Session cookie + CSRF | Username JSON (`auth.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-33`, `CON-01` |
| `C-10` | `GET, POST` | `/api/v1/account` | Owner SPA; Session cookie (+ CSRF on `POST`) | `AccountProfile` / `EditProfile` (`account.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-33`, `QR-08` |
| `C-11` | `POST` | `/api/v1/account/password` | Owner SPA; Session cookie + CSRF, rate-limited | Password change form (`account.rs`) | `400`, `401`, `403`, `429`, `500` | `FR-33`, `QR-08` |
| `C-12` | `GET, POST` | `/api/v1/account/avatar` | Owner SPA; Session cookie (+ CSRF on `POST`, 5 MiB limit) | Binary image (`GET`) / Multipart upload (`POST`, `account.rs`) | `400`, `401`, `403`, `404`, `413`, `500` | `FR-33`, `QR-03` |
| `C-13` | `POST` | `/api/v1/account/avatar/remove` | Owner SPA; Session cookie + CSRF | Empty / `AccountProfile` (`account.rs`) | `401`, `403`, `500` | `FR-33` |
| `C-14` | `GET, POST` | `/api/v1/preferences` | Owner SPA; Session cookie (+ CSRF on `POST`) | `dto::Preferences` / `dto::SavePreferences` -> `dto::SavedPreferences` (optimistic `version`) | `400`, `401`, `403`, `409`, `500` | `FR-09`, `FR-14` |
| `C-15` | `POST` | `/api/v1/preferences/period` | Owner SPA; Session cookie + CSRF | `dto::SaveSelectedPeriod` -> `dto::Preferences` | `400`, `401`, `403`, `500` | `FR-14` |

### 2.3 Consultation, Overview, Rankings, Music & Patterns

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-16` | `GET` | `/api/dashboard` | Owner SPA; Session cookie | `Filters` query -> `dto::Dashboard` (`web.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-13`, `FR-14`, `FR-08` |
| `C-17` | `GET` | `/api/history` | Owner SPA; Session cookie | `Filters` query -> `dto::History` (`web.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-15`, `FR-07`, `FR-08` |
| `C-18` | `GET, POST` | `/api/v1/dashboard/layout` | Owner SPA; Session cookie (+ CSRF on `POST`) | `DashboardLayout` (optimistic `version`, `dashboard_layout.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-13` |
| `C-19` | `GET` | `/api/v1/consultation/choices/{kind}` | Owner SPA; Session cookie | `Vec<dto::EntityChoice>` (`browse.rs`) | `400`, `401`, `403`, `500` | `FR-15`, `FR-19` |
| `C-20` | `GET` | `/api/v1/consultation/search/{kind}` | Owner SPA; Session cookie | Search query -> `SearchResponse` (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-19` |
| `C-21` | `GET` | `/api/v1/consultation/rankings/{kind}` | Owner SPA; Session cookie | `Filters` -> `RankingsPage` (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-16`, `FR-08` |
| `C-22` | `GET` | `/api/v1/consultation/music/{kind}/{id}` | Owner SPA; Session cookie | `Filters` -> `MusicPage` (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `404`, `500` | `FR-17`, `FR-21` |
| `C-23` | `GET` | `/api/v1/consultation/activity` | Owner SPA; Session cookie | `Filters` -> `ActivityChart` (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-13`, `FR-14` |
| `C-24` | `GET` | `/api/v1/consultation/discovery-ratio` | Owner SPA; Session cookie | `Filters` -> `DiscoveryRatio` (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-13`, `FR-14` |
| `C-25` | `GET` | `/api/v1/consultation/calendar` | Owner SPA; Session cookie | Listening calendar (*calendario degli ascolti*) DTO (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-17`, `FR-09` |
| `C-26` | `GET` | `/api/v1/consultation/milestones` | Owner SPA; Session cookie | Listening milestones (*traguardo di ascolto*) DTO (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-17`, `FR-08` |
| `C-27` | `GET` | `/api/v1/consultation/patterns` | Owner SPA; Session cookie | `Filters` -> `ListeningPatterns` (`listening_patterns.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-18`, `FR-09` |
| `C-28` | `GET` | `/api/v1/on-this-day` | Owner SPA; Session cookie | `OnThisDay` (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-13`, `FR-09` |
| `C-29` | `GET` | `/api/v1/top-rated` | Owner SPA; Session cookie | `TopRated` (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-21`, `FR-13` |
| `C-30` | `GET` | `/api/v1/period-comparison` | Owner SPA; Session cookie | `PeriodComparison` (`browse.rs`, `dto.rs`) | `400`, `401`, `403`, `500` | `FR-14`, `FR-13` |

### 2.4 Library, Curation, Artwork & Name Groups

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-31` | `GET, POST` | `/api/v1/library/{kind}/{id}` | Owner SPA; Session cookie (+ CSRF on `POST`) | Local corrections (*correzione locale*), personal ratings (*voto personale*), edition grouping (*raggruppamento di brani* / *raggruppamento di album*), identity merge (*unione di identità*), provisional identity (*identità provvisoria*), cleaning rules (*regola di pulizia*) (`library.rs`) | `400`, `401`, `403`, `404`, `409`, `500` | `FR-20`, `FR-21`, `FR-22` |
| `C-32` | `GET, POST` | `/api/v1/library/{kind}/{id}/group` | Owner SPA; Session cookie (+ CSRF on `POST`) | Name grouping (*raggruppamento per nome*) & separation from group (*separazione dal gruppo*) (`name_groups.rs`) | `400`, `401`, `403`, `404`, `409`, `500` | `FR-23` |
| `C-33` | `GET, POST` | `/api/v1/artwork/{kind}/{id}` | Owner SPA; Session cookie (+ CSRF on `POST`) | Binary image (`GET`) / Remote URL selection (`POST`, `library.rs`) | `400`, `401`, `403`, `404`, `500`, `502` | `FR-24`, `QR-10` |
| `C-34` | `POST` | `/api/v1/artwork/{kind}/{id}/upload` | Owner SPA; Session cookie + CSRF (5 MiB limit) | Multipart image upload (`library.rs`) | `400`, `401`, `403`, `404`, `413`, `500` | `FR-24`, `QR-03` |
| `C-35` | `GET` | `/api/v1/artwork/{kind}/{id}/credit` | Owner SPA; Session cookie | `ImageCredit` (`artwork_sources.rs`) | `400`, `401`, `403`, `404`, `500` | `FR-24` |
| `C-36` | `GET` | `/api/v1/artwork/{kind}/{id}/candidates` | Owner SPA; Session cookie | Candidate artwork list (`artwork_sources.rs`) | `400`, `401`, `403`, `404`, `500`, `502` | `FR-24`, `QR-10` |
| `C-37` | `GET` | `/api/v1/artwork-preview` | Owner SPA; Session cookie | Proxied candidate preview via `PublicResolver` (`library.rs`) | `400`, `401`, `403`, `502` | `FR-24`, `QR-10` |
| `C-38` | `GET, POST` | `/api/v1/artwork-providers` | Owner SPA; Session cookie (+ CSRF on `POST`) | `ArtworkProviderSettings` (`artwork_settings.rs`) | `400`, `401`, `403`, `500` | `FR-24` |
| `C-39` | `POST` | `/api/v1/artwork/backfill` | Owner SPA; Session cookie + CSRF | Backfill job trigger (`artwork.rs`) | `401`, `403`, `409`, `500` | `FR-24`, `FR-05` |
| `C-40` | `GET` | `/api/v1/artwork/unavailable` | Owner SPA; Session cookie | Unavailable artwork list (`artwork.rs`) | `401`, `403`, `500` | `FR-24` |

### 2.5 Duplicate Review & Trash

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-41` | `GET, POST` | `/api/v1/review` | Owner SPA; Session cookie (+ CSRF on `POST`) | Possible duplicate listen (*possibile duplicato di ascolto*) queue & decision (`review.rs`) | `400`, `401`, `403`, `404`, `409`, `500` | `FR-10`, `FR-11`, `FR-12` |
| `C-42` | `POST` | `/api/v1/review/{id}/undo` | Owner SPA; Session cookie + CSRF | Restore from trash (*cestino*) (`review.rs`) | `400`, `401`, `403`, `404`, `409`, `500` | `FR-12` |
| `C-43` | `GET` | `/api/v1/review/trash` | Owner SPA; Session cookie | Trashed listens list (`review.rs`) | `401`, `403`, `500` | `FR-12` |
| `C-44` | `GET, POST` | `/api/v1/review/automatic` | Owner SPA; Session cookie (+ CSRF on `POST`) | Conservative automatic review preview (`GET`) & execute (`POST`, `review.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-11` |

### 2.6 Import, Activities & ListenBrainz

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-45` | `GET` | `/api/v1/activities` | Owner SPA; Session cookie (bypasses `requests` gate) | `ActivitiesList` (`activities.rs`) | `401`, `403`, `500` | `FR-05` |
| `C-46` | `GET, POST` | `/api/v1/activities/{id}` | Owner SPA; Session cookie (+ CSRF on `POST`) | `ActivityDetail` / retry or action (`activities.rs`) | `400`, `401`, `403`, `404`, `409`, `500` | `FR-05` |
| `C-47` | `POST` | `/api/v1/activities/acknowledge-all` | Owner SPA; Session cookie + CSRF | Acknowledge all completed/failed jobs (`activities.rs`) | `401`, `403`, `500` | `FR-05` |
| `C-48` | `POST` | `/api/v1/activities/{id}/acknowledge` | Owner SPA; Session cookie + CSRF | Acknowledge single activity (`activities.rs`) | `401`, `403`, `404`, `500` | `FR-05` |
| `C-49` | `POST` | `/api/v1/activities/{id}/cancel` | Owner SPA; Session cookie + CSRF (bypasses `requests` gate) | Cancel active job (`activities.rs`) | `401`, `403`, `404`, `409`, `500` | `FR-05` |
| `C-50` | `GET` | `/api/v1/import/limits` | Owner SPA; Session cookie | `ImportLimits` (`imports.rs`) | `401`, `403`, `500` | `FR-03`, `QR-03` |
| `C-51` | `POST` | `/api/import/spotify` | Owner SPA; Session cookie + CSRF (configured upload limit) | Multipart Spotify ZIP/JSON upload -> job (`imports.rs`) | `400`, `401`, `403`, `409`, `413`, `500` | `FR-03`, `FR-06`, `QR-03` |
| `C-52` | `GET` | `/api/v1/imports` | Owner SPA; Session cookie | Imported files & source occurrences (*occorrenza sorgente*, `imports_admin.rs`) | `401`, `403`, `500` | `FR-03`, `FR-06` |
| `C-53` | `POST` | `/api/v1/imports/delete-all` | Owner SPA; Session cookie + CSRF | Delete all imported source records (`imports_admin.rs`) | `401`, `403`, `409`, `500` | `FR-06`, `FR-12` |
| `C-54` | `POST` | `/api/v1/imports/{file_id}/delete` | Owner SPA; Session cookie + CSRF | Delete single imported file (`imports_admin.rs`) | `401`, `403`, `404`, `409`, `500` | `FR-06`, `FR-12` |
| `C-55` | `GET` | `/api/v1/listenbrainz/limits` | Owner SPA; Session cookie | ListenBrainz upload/fetch limits (`listenbrainz.rs`) | `401`, `403`, `500` | `FR-04`, `QR-03` |
| `C-56` | `POST` | `/api/v1/listenbrainz/fetch` | Owner SPA; Session cookie + CSRF | Start remote ListenBrainz fetch job (`listenbrainz.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-04`, `FR-05` |
| `C-57` | `POST` | `/api/v1/listenbrainz/upload` | Owner SPA; Session cookie + CSRF (streaming, body limit disabled) | Multipart JSON/JSONL/ZIP upload -> job (`listenbrainz.rs`) | `400`, `401`, `403`, `409`, `413`, `500` | `FR-04`, `FR-06` |
| `C-58` | `GET` | `/api/v1/listenbrainz/jobs/{id}/originals` | Owner SPA; Session cookie | Job original observations (*osservazione originale*) summary (`listenbrainz.rs`) | `401`, `403`, `404`, `500` | `FR-04`, `FR-06` |
| `C-59` | `GET` | `/api/v1/listenbrainz/jobs/{id}/files/{file_id}` | Owner SPA; Session cookie | Download retained spool file for active job (`listenbrainz.rs`) | `401`, `403`, `404`, `500` | `FR-04`, `FR-06` |

### 2.7 Spotify Integration

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-60` | `GET` | `/api/spotify/status` | Owner SPA (connection status card / *scheda di stato del collegamento*); Session cookie | `SpotifyStatus` (`spotify.rs`) | `401`, `403`, `500` | `FR-01`, `FR-02` |
| `C-61` | `POST` | `/api/spotify/intervals` | Owner SPA; Session cookie + CSRF | Polling interval config (`spotify.rs`) | `400`, `401`, `403`, `500` | `FR-01`, `CON-03` |
| `C-62` | `POST` | `/api/spotify/credentials` | Owner SPA; Session cookie + CSRF | Spotify Client ID/Secret saved to `private/auth.db` (`spotify.rs`) | `400`, `401`, `403`, `500` | `FR-01`, `QR-08` |
| `C-63` | `POST` | `/api/spotify/connect` | Owner SPA; Session cookie + CSRF | Initiates OAuth PKCE/state attempt -> authorize URL (`spotify.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-01`, `CON-03` |
| `C-64` | `GET, POST` | `/api/spotify/connect/{attempt}` | Owner SPA; Session cookie (+ CSRF on `POST`) | OAuth attempt status (`GET`) / cancel attempt (`POST`, `spotify.rs`) | `401`, `403`, `404`, `500` | `FR-01` |
| `C-65` | `POST` | `/api/spotify/disconnect` | Owner SPA; Session cookie + CSRF | Clears Spotify tokens in `private/auth.db` (`spotify.rs`) | `401`, `403`, `500` | `FR-01`, `FR-02` |
| `C-66` | `POST` | `/api/spotify/sync` | Owner SPA; Session cookie + CSRF | Triggers immediate Spotify recent-plays poll (`spotify.rs`) | `401`, `403`, `409`, `500`, `502` | `FR-02`, `FR-01` |
| `C-67` | `POST` | `/api/spotify/retry-now` | Owner SPA; Session cookie + CSRF | Clears backoff and retries Spotify poll (`spotify.rs`) | `401`, `403`, `500`, `502` | `FR-01`, `FR-02` |
| `C-68` | `GET` | `/api/spotify/now-playing` | Owner SPA; Session cookie | `NowPlaying` (`spotify.rs`) | `401`, `403`, `500`, `502` | `FR-02` |
| `C-69` | `GET` | `/auth/spotify/callback` | Spotify OAuth redirect; `Host` check + OAuth `state` verification (blocked on `recovery.pending`) | Query `code` & `state` -> redirect to `/spotify/connect-result/{attempt}` (`spotify.rs`) | `400`, `403`, `409`, `500`, `502` | `FR-01`, `CON-03` |

### 2.8 Ask (SQL locale) & Local AI

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-70` | `POST` | `/api/v1/ask` | Owner SPA; Session cookie + CSRF | Natural-language question -> generated SQL + *SQL sandbox* (*sandbox SQL*) result (`ask/mod.rs`) | `400`, `401`, `403`, `409`, `500`, `502` | `FR-26`, `FR-27`, `QR-01`, `QR-11` |
| `C-71` | `POST` | `/api/v1/ask/cancel` | Owner SPA; Session cookie + CSRF | Cancels active *Ask (SQL locale)* generation/query (`ask/mod.rs`) | `401`, `403`, `500` | `FR-26`, `QR-01` |
| `C-72` | `POST` | `/api/v1/ask/sql` | Owner SPA; Session cookie + CSRF | Direct SQL execution in *SQL sandbox* over *Ask projection* (*proiezione per Ask*, `ask/mod.rs`) | `400`, `401`, `403`, `500` | `FR-27`, `QR-01`, `QR-02`, `QR-11` |
| `C-73` | `GET` | `/api/v1/ask/status` | Owner SPA; Session cookie | `AskStatus` (`ai/mod.rs`) | `401`, `403`, `500` | `FR-25`, `FR-26` |
| `C-74` | `GET, POST` | `/api/v1/ai/settings` | Owner SPA; Session cookie (+ CSRF on `POST`) | `AiSettings` / `AiSettingsForm` (OpenAI key write-only in `private/auth.db`, `ai/mod.rs`) | `400`, `401`, `403`, `500` | `FR-25`, `FR-26`, `QR-08` |
| `C-75` | `GET` | `/api/v1/ai/catalog` | Owner SPA; Session cookie | Curated SHA-256-pinned GGUF catalog & installed models (`ai/mod.rs`, `ai/catalog.rs`) | `401`, `403`, `500` | `FR-26`, `QR-10` |
| `C-76` | `POST` | `/api/v1/ai/models/{id}/download` | Owner SPA; Session cookie + CSRF | Starts durable GGUF download job (`ai/mod.rs`) | `400`, `401`, `403`, `404`, `409`, `500` | `FR-26`, `FR-05`, `QR-10` |
| `C-77` | `POST` | `/api/v1/ai/models/{id}/cancel` | Owner SPA; Session cookie + CSRF | Cancels active model download job (`ai/mod.rs`) | `401`, `403`, `404`, `500` | `FR-26`, `FR-05` |
| `C-78` | `DELETE` | `/api/v1/ai/models/{id}` | Owner SPA; Session cookie + CSRF | Safely deletes installed model files (`ai/mod.rs`, `ai/models.rs`) | `400`, `401`, `403`, `404`, `409`, `500` | `FR-26`, `QR-10` |
| `C-79` | `POST` | `/api/v1/ai/models/{id}/select` | Owner SPA; Session cookie + CSRF | Selects active local GGUF model (`ai/mod.rs`) | `400`, `401`, `403`, `404`, `500` | `FR-26` |
| `C-80` | `POST` | `/api/v1/ai/test` | Owner SPA; Session cookie + CSRF | Smoke-tests active local GGUF or OpenAI-compatible endpoint (`ai/mod.rs`) | `400`, `401`, `403`, `500`, `502` | `FR-26`, `CON-07` |

### 2.9 Recovery & Exports

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-81` | `GET, POST` | `/api/v1/recovery` | Owner SPA; Session cookie (+ CSRF on `POST`) | List (`GET`) / start `scrobbl-export` v2 (JSON/CSV) or `scrobbl-backup` v1 ZIP job (`POST`, `recovery_http.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-30`, `FR-31`, `FR-05` |
| `C-82` | `GET, POST` | `/api/v1/recovery/{id}` | Owner SPA; Session cookie (+ CSRF on `POST`) | Stream backup/export artifact (`GET`) / delete or retry (`POST`, `recovery_http.rs`) | `400`, `401`, `403`, `404`, `409`, `500` | `FR-30`, `FR-31` |
| `C-83` | `POST` | `/api/v1/recovery/upload` | Owner SPA; Session cookie + CSRF (`PACKED_LIMIT + 64 KiB` limit) | Multipart `scrobbl-backup` v1 ZIP upload & validation (`recovery_http.rs`) | `400`, `401`, `403`, `409`, `413`, `500` | `FR-32`, `QR-03`, `QR-05` |
| `C-84` | `POST` | `/api/v1/recovery/restore` | Owner SPA; Session cookie + CSRF (exclusive `requests` write lock) | Stages verified restore + `recovery.pending` marker (`recovery_http.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-32`, `QR-05`, `QR-20` |
| `C-85` | `POST` | `/api/v1/recovery/resume` | Owner SPA; Session cookie + CSRF | Resumes interrupted recovery job (`recovery_http.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-32`, `FR-05` |
| `C-86` | `POST` | `/api/v1/recovery/reset` | Owner SPA; Session cookie + CSRF | Resets archive state (`recovery_http.rs`) | `400`, `401`, `403`, `409`, `500` | `FR-32`, `QR-05` |

### 2.10 Read API & API Keys

| ID | Method(s) | Path | Caller & Auth / CSRF | Request / Response DTO | Error Codes | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-87` | `GET` | `/api/v1/info` | External Read API client; `Authorization: Bearer <secret>` + CORS allowlist (no owner cookie) | `Info` (`read_api.rs`, [Read API](../read-api.md)) | `401 invalid_key`, `403 origin_not_allowed`, `405 read_only`, `429 rate_limited`, `500 server_error` | `FR-28`, `QR-12`, `OUT-07` |
| `C-88` | `GET` | `/api/v1/listens` | External Read API client; `Authorization: Bearer <secret>` + CORS allowlist | Query (`from_ms`, `until_ms`, `counted_only`, `limit`, `cursor`) -> `Page` (`read_api.rs`, [Read API](../read-api.md)) | `400 invalid_request`, `401 invalid_key`, `403`, `405`, `409 cursor_invalid`, `429`, `503 snapshot_unavailable`, `500` | `FR-28`, `FR-07`, `QR-03`, `QR-12` |
| `C-89` | `GET` | `/api/v1/changes` | External Read API client; `Authorization: Bearer <secret>` + CORS allowlist | Query (`cursor`, `limit`) -> incremental `Page` (`read_api.rs`, [Read API](../read-api.md)) | `400 invalid_request`, `401 invalid_key`, `403`, `405`, `409 cursor_invalid`, `429`, `503 snapshot_unavailable`, `500` | `FR-28`, `QR-12`, `OUT-07` |
| `C-90` | `GET, POST` | `/api/v1/api-keys` | Owner SPA; Session cookie (+ CSRF on `POST`) | List keys (`GET`) / create key returning one-time secret (`POST`, `api_keys.rs`) | `400`, `401`, `403`, `500` | `FR-29`, `QR-08` |
| `C-91` | `POST` | `/api/v1/api-keys/{id}/revoke` | Owner SPA; Session cookie + CSRF | Revokes key immediately in `private/auth.db` (`api_keys.rs`) | `401`, `403`, `404`, `500` | `FR-29` |
| `C-92` | `POST` | `/api/v1/api-keys/cors` | Owner SPA; Session cookie + CSRF | Saves exact allowed browser CORS origins (`api_keys.rs`) | `400`, `401`, `403`, `500` | `FR-29`, `FR-28` |

---

## 3. Outbound Integration Contracts

All outbound HTTP integrations use explicit `reqwest::Client::builder()` configurations (never `reqwest::get` or `reqwest::Client::new`, enforced by `clippy::disallowed_methods` in [`docs/agents/security.md`](../agents/security.md)).

| ID | External System & Module | Endpoint(s) & Auth | Transport, Anti-SSRF & Timeouts | Retry / Backoff & Rate-Limit | Invalid Payload & Failure Handling | Requirements |
| --- | --- | --- | --- | --- | --- | --- |
| `C-93` | **Spotify Web API** (`src/spotify.rs`) | `https://accounts.spotify.com/authorize`, `/api/token`, `https://api.spotify.com/v1/*`; OAuth 2.0 Authorization Code + Bearer token from `private/auth.db` | `timeout = 20s`, `redirect = Policy::none()` | Respects `Retry-After` on `429` without shortening; exponential backoff on transient failures; background worker + manual `retry-now` | Refreshes expired access tokens; revocations/invalid responses surface on connection status card (*scheda di stato del collegamento*) without losing archived listens | `FR-01`, `FR-02`, `CON-03`, `ASM-06` |
| `C-94` | **ListenBrainz API** (`src/listenbrainz.rs`) | `https://api.listenbrainz.org/1/user/{user}/listens`; public HTTPS GET with `scrobbl.rs/<version>` User-Agent | `connect_timeout = 10s`, `timeout = 30s`, `pool_idle_timeout = 60s`, `redirect = Policy::none()` | Honors `X-RateLimit-*` / `429` via `listenbrainz_rate_wait` durable job pause | Malformed JSON/lines recorded in job diagnostics without aborting valid listens; partial/failed state visible in Activities | `FR-04`, `FR-05`, `QR-12`, `ASM-06` |
| `C-95` | **Artwork Providers** (`src/artwork_http.rs`, `src/artwork_sources.rs`) | MusicBrainz, Cover Art Archive, Deezer, iTunes, Wikidata, Wikimedia Commons, and owner-selected image URLs | Pooled `https_only(true)`, `.no_proxy()`, `PublicResolver` (blocks private, loopback, link-local, CGNAT, and non-public IPv4/IPv6), `connect_timeout = 5s`, `timeout = 12s`, max `5` HTTPS redirects (upgrades `archive.org` HTTP redirects), `5 MiB` image / `2 MiB` JSON cap | Per-host in-memory pacing (`1.1s` MusicBrainz, `3s` iTunes, `120ms` Deezer, `200ms` CAA/Wikidata/Wikimedia); per-host cooldown `5s * 2^n` capped at `10m` (`Retry-After` capped at `1h`) | `404`/`410` treated as `Missing`; HTML/credits sanitized via `strip_html_tags` + `plainCredit`; provider errors surface `ArtworkWait` (`502`) without crashing backfill | `FR-24`, `QR-10`, `ASM-06` |
| `C-96` | **Hugging Face Hub (Curated GGUF Models)** (`src/ai/catalog.rs`, `src/ai/download.rs`) | Compile-time pinned `https://huggingface.co/<repo>/resolve/<rev>/<file>` URLs only (no user-supplied URLs) | `connect_timeout = 30s`; pre-flight free-space check via `fs2::available_space`; HTTP `Range` resume into `.gguf.part` | Up to `5` attempts with exponential backoff (`1s * 2^attempt`, capped at `60s`) on transient HTTP/network errors | Verifies exact byte length and SHA-256 before atomic rename to `.gguf`; `416` restarts partial; `model_disk_full` / `model_source_rejected` fail cleanly in Activities | `FR-26`, `FR-05`, `QR-10`, `ASM-05`, `ASM-06` |
| `C-97` | **Optional OpenAI-Compatible Ask Endpoint** (`src/ask/parser.rs`, `src/ai/mod.rs`) | Admin-configured `ai_openai_base_url` (`/chat/completions`, `/models`) with optional Bearer `ai_openai_api_key` in `private/auth.db` | `.no_proxy()`, `connect_timeout = 10s`, configurable request timeout, `redirect = Policy::none()`, cancellation polling (`50ms`) | Single bounded request + bounded sanitized SQL repair rounds (`temperature = 0`, `max_tokens = 1024`) | Sends **only** projection schema, counting rules, current date, question, and sanitized SQL error classes (`CON-07`, `OUT-04`); never sends archive rows or credentials (`QR-11`) | `FR-26`, `QR-11`, `CON-07`, `OUT-04` |
| `C-98` | **GitHub Releases Update Check** (`src/update_check.rs`) | `https://api.github.com/repos/itsmrma/scrobbl-rs/releases/latest` | Explicit `reqwest::Client::builder()` with timeouts and `scrobbl.rs` User-Agent | Periodic `24h` (`86,400,000 ms`) background check + manual `POST /api/v1/application/update/check` | Validates `release_url` prefix (`https://github.com/itsmrma/scrobbl-rs/`) and SemVer parsing; network/parse errors stored in `UpdateStatus::error` without affecting core operation | `FR-05`, `QR-10`, `OUT-06` |
