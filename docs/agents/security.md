# Agent Security and Anti-Slop Guardrails

This document defines the security guarantees of **scrobbl.rs** and the deterministic architectural constraints that every agent and developer **must** follow before modifying or adding functionality.

No change may bypass these boundaries (no unjustified `#[allow(...)]`, no direct database file access outside designated modules, no unfiltered HTTP or SQL calls).

---

## 1. Attack Surface and Security Invariants

### 1.1 MCP Server (`/mcp`) and Privacy Consent
- **Disabled by default with explicit consent:** The Streamable HTTP MCP server (`2025-03-26`, JSON-RPC 2.0) at `/mcp` rejects every request until the owner explicitly accepts the privacy notice (`MCP_PRIVACY_VERSION = "2026-12"`) in **Settings → MCP server**. Both `POST /api/v1/mcp/settings` (with `enabled: true`) and `POST /api/v1/mcp/tokens` reject with `400 Bad Request` when consent is missing.
- **Authentication separation and scopes:** `/mcp` accepts **only** `Authorization: Bearer <token>` (never web session cookies). Tokens (`scrobbl_mcp_<64-hex>`) are displayed once and stored exclusively as SHA-256 digests in `data/private/auth.db` (`mcp_tokens`). `read` tokens see and execute only the 20 read-only tools; `read_write` tokens add the 3 reversible curation/sync tools (`set_entity_rating`, `set_local_name`, `trigger_spotify_sync`).
- **Narrow surface and rate limits:** Body limit `64 KiB`, maximum batch size `20`, max `32` tokens, max `128` in-memory sessions (`24h` TTL), rate limits of `20/min` on auth failures and `120/min` per token. No arbitrary SQL, no access to `private/auth.db`, and no destructive/administrative actions.

### 1.2 Non-MCP HTTP Isolation
- On every route other than `/mcp` (`/api/*`, `/auth/*`, SPA), the presence of an `Authorization` header remains unconditionally rejected with `403 Forbidden`.
- During pre-boot (`src/boot.rs`), `/mcp` returns `503 Service Unavailable` with `Retry-After: 1`.

### 1.3 HTTP, Authentication, CSRF, and Lock Ordering (`src/web.rs`, `src/auth.rs`, `src/account.rs`, `src/boot.rs`)
- **Check order in the `security` middleware (`src/web.rs`):**
  1. For `/mcp`: validate `Host`, validate `Origin` if present, block while `recovery.pending`, then delegate Bearer auth, privacy consent, rate limiting, and `storage.requests.read()` to `src/mcp/protocol.rs`.
  2. For all other routes: reject `Authorization` (`403 Forbidden`), strictly validate the `Host` header (and `Origin` on mutations), then verify session + CSRF (`auth::require_write`) **before** acquiring the global request lock (`storage.requests`).
- **Sessions and passwords:**
  - Login/setup attempts and password changes use independent rate-limiting buckets (`auth_attempts` and `password_attempts` in `AppState`).
  - Session lookup checks **all** `Cookie` headers on the request (`session_cookies`), uses constant-time CSRF comparison, and caps active sessions at 64 per user.
- **Security headers:**
  - Every HTTP response—including errors and pre-boot pages in `src/boot.rs`—applies `Content-Security-Policy` (with `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin-allow-popups` (`unsafe-none` only on the OAuth popup return routes `/auth/spotify/callback` and `/spotify/connect-result/*`), `Cross-Origin-Resource-Policy: same-origin`, a restrictive `Permissions-Policy` (`camera=(), microphone=(), geolocation=()`), and `Strict-Transport-Security` when serving over HTTPS (`secure_cookies`).
  - No inline HTML event handlers (`onclick="..."`) and no raw error messages leaking internal system details at startup (`src/main.rs`).

### 1.4 Outbound Networking & Anti-SSRF (`src/artwork_http.rs`, `src/artwork_sources.rs`)
- No external HTTP call uses unfiltered system DNS resolution or unbounded redirects: `PublicResolver` validates public IP addresses, caps redirects, enforces explicit timeouts, and applies rate limits **before** resolving DNS for remote hosts.
- Text and credits fetched from third-party sources are normalized server-side (`strip_html_tags` + entity decoding in `src/artwork_sources.rs`) and client-side (`plainCredit` in `frontend/src/image-credit.tsx`).

### 1.5 Backup and Restore (`src/recovery.rs`)
- MCP tokens (`mcp_tokens` in `private/auth.db`) are excluded from portable backups and exports.
- During restore preparation and validation (`sanitized_manifest`, `prepare_restore_job`), both legacy AI keys (`ai_*`) and MCP settings (`mcp_enabled`, `mcp_privacy_accepted_version`, `mcp_privacy_accepted_at_ms`) are cleared (`SCRUBBED_INTEGRATION_SETTINGS_SQL`) so that a restored instance always starts with MCP disabled and requires fresh privacy consent.

---

## 2. Anti-Slop Hotspots and Deterministic Guardrails

This section documents the 5 areas of the codebase where architectural ambiguity could easily lead an AI agent to introduce bugs, workarounds, or brittle code ("slop"), together with the deterministic rule that blocks it locally and in CI.

### 2.1 `.unwrap()` in production code and direct byte slicing on UTF-8

- **The nuance / risk:**
  Several test areas in the repository (`src/activities.rs`, `src/artwork.rs`, `tests/*.rs`) use `.unwrap()` heavily. Agents can easily copy `.unwrap()` or direct byte slicing `&s[a..b]` into production code (for example, HTTP parsing, mutex locks, UTF-8 header parsing in `src/auth.rs`, or query lexing). On track or artist names containing multi-byte UTF-8 characters (for example, `Björk`, Japanese, emoji) or malformed HTTP inputs, `.unwrap()` or an unaligned byte index causes an **instant thread/server panic (DoS)**.

- **Architectural solution (API / abstraction):**
  - Always propagate errors structurally with `?` / `AppError`, `.ok_or_else(...)`, or `.unwrap_or_default()`.
  - For in-memory `std::sync::Mutex` values, use `.unwrap_or_else(|e| e.into_inner())` or handle `LockResult`.
  - For lexical scanning or text truncation (parsers/names), operate exclusively via `char_indices()`, `.chars()`, `.starts_with(...)`, or `.floor_char_boundary(...)`, never via manually computed byte indices.

- **Deterministic block (linter rule):**
  In `Cargo.toml` and `clippy.toml`:
  ```toml
  # Cargo.toml
  [lints.clippy]
  unwrap_used = "deny"
  fallible_impl_from = "deny"

  # clippy.toml
  allow-unwrap-in-tests = true
  ```
  CI runs `cargo clippy --locked --all-targets -- -D warnings`. Any `.unwrap()` in production code deterministically fails the build with `clippy::unwrap_used`.

---

### 2.2 Ad-hoc SQLite opens (`Connection::open*`) outside storage boundaries

- **The nuance / risk:**
  `rusqlite` is exposed in the crate because ingestion and maintenance modules (`src/ingest.rs`, `src/imports_admin.rs`, `src/name_groups.rs`) need low-level access. An agent needing a quick read might be tempted to call `rusqlite::Connection::open(path)` or `Connection::open_with_flags(...)` directly inside a web handler or helper, creating connections without defense-in-depth flags (`SQLITE_OPEN_READ_ONLY`, `query_only = ON`, `trusted_schema = OFF`, `DEFENSIVE`, disabled `load_extension`) or opening the wrong database outside the primary pool.

- **Architectural solution (API / abstraction):**
  - For the primary archive database (`archive.db`) and authentication database (`auth.db`), **always** use the async layer and pools managed by `src/storage.rs` / `AppState`.
  - Never open ad-hoc `rusqlite` connections outside approved seams.

- **Deterministic block (linter rule):**
  In `Cargo.toml` (`disallowed_methods = "deny"`) and `clippy.toml`:
  ```toml
  disallowed-methods = [
    { path = "rusqlite::Connection::open", reason = "Use crate::storage::open(...) or annotate the approved seam directly; never open ad-hoc SQLite connections without security PRAGMAs." },
    { path = "rusqlite::Connection::open_with_flags", reason = "Use crate::storage::open(...) or annotate the approved seam directly; never open ad-hoc SQLite connections without security PRAGMAs." },
  ]
  ```
  Only verified infrastructure entry points may explicitly annotate `#[expect(clippy::disallowed_methods)]`.

---

### 2.3 Unconfigured outbound HTTP clients (`reqwest::Client::new` / `reqwest::get`)

- **The nuance / risk:**
  Adding an external HTTP call with `reqwest::get(url)` or `reqwest::Client::new()` (as previously happened in the CLI healthcheck or new fetchers) is a tempting shortcut for an agent, but it silently disables SSRF protection (`PublicResolver`), leaves unexpected system proxies enabled, follows redirects toward `file://` or private networks (`127.0.0.1`, `169.254.169.254`, RFC 1918), and omits connection/read timeouts, stalling Tokio workers.

- **Architectural solution (API / abstraction):**
  - For fetches to third-party services/URLs, go through the shared DNS-pinned client in `src/artwork_http.rs` (or extend its builder with `PublicResolver`).
  - For strictly local clients (for example, loopback `--healthcheck` in `src/main.rs`), always use `reqwest::Client::builder()` with explicit `.no_proxy()`, `.timeout(...)`, `.connect_timeout(...)`, and `.redirect(reqwest::redirect::Policy::none())` (or a validated custom policy).

- **Deterministic block (linter rule):**
  In `clippy.toml`:
  ```toml
  disallowed-methods = [
    { path = "reqwest::Client::new", reason = "Use reqwest::Client::builder() with explicit .timeout(...), .connect_timeout(...), .no_proxy(), and redirect / SSRF validation (see src/artwork_http.rs)." },
    { path = "reqwest::get", reason = "Never use unconfigured reqwest::get; build an explicit reqwest::Client with timeouts, redirect limits, and .no_proxy()." },
  ]
  ```

---

### 2.4 Scattered `fetch()` calls and unsafe DOM sinks in React components (`frontend/src/*`)

- **The nuance / risk:**
  In React/TS components (`frontend/src/lifecycle-screen.tsx`, `frontend/src/main.tsx`, `frontend/src/image-credit.tsx`), direct `fetch("/api/boot-status")` calls and DOM manipulation via `template.innerHTML = value` previously existed. When creating a new screen or widget, an agent tends to copy `fetch(...)` into `useEffect` (bypassing automatic `X-CSRF-Token` headers, uniform `SessionExpired` handling, and unmount aborting) or use `.innerHTML` / `dangerouslySetInnerHTML` to "clean" third-party strings, exposing the UI to XSS and DOM clobbering.

- **Architectural solution (API / abstraction):**
  - Every HTTP request to the backend must go through a typed function in [`frontend/src/api.ts`](../../frontend/src/api.ts) (`api.bootStatus()`, `request`, `post`).
  - Text from external metadata must be sanitized with pure string helpers such as `plainCredit()` in [`frontend/src/image-credit.tsx`](../../frontend/src/image-credit.tsx), and external `<a href>` links must always pass through `safeExternalUrl()` in [`frontend/src/ui.tsx`](../../frontend/src/ui.tsx) (allowing only `http:` and `https:`).
  - Uploads and internal links must validate MIME/size (`frontend/src/music-edit.tsx`) and safe relative paths without protocols or `//` (`frontend/src/navigation.tsx`), respectively.

- **Deterministic block (linter rule):**
  In [`scripts/lint-frontend.cjs`](../../scripts/lint-frontend.cjs) (invoked by `npm run lint:web`, `npm run build`, and the Browser job in `.github/workflows/checks.yml`):
  - `[no-raw-fetch]` blocks any `\bfetch\s*\(` outside `frontend/src/api.ts`.
  - `[no-unsafe-dom-sink]` blocks `.innerHTML`, `.outerHTML`, `insertAdjacentHTML(`, `dangerouslySetInnerHTML`, and `eval(`.

---

### 2.5 Direct `MAP[key]` indexing on constant lookups in TypeScript (`Object.prototype` pollution / leak)

- **The nuance / risk:**
  In TypeScript it is natural to define constant maps `const DEVICES: Record<string, string> = { ... }` (`frontend/src/ui.tsx`, `review.tsx`, `startup-screen.tsx`, `image-credit.tsx`, `mcp-settings.tsx`) and read them with `DEVICES[key] || fallback`. However, if `key` comes from an external provider, the backend, or a DB field (for example, `provider = "constructor"` or `error_code = "toString"`), `DEVICES[key]` is not `undefined`: it returns the native `Object.prototype` function, breaking JSX rendering or bypassing fallback branches. A similar issue occurs when indexing tuples/arrays like `WEEKDAYS[n]` without bounds checking.

- **Architectural solution (API / abstraction):**
  - Always use `lookupRecord(MAP, key)` exported from [`frontend/src/ui.tsx`](../../frontend/src/ui.tsx), which checks `Object.hasOwn(map, key)` before reading the value.
  - For numerically indexed arrays (for example, `WEEKDAYS` in [`frontend/src/activities.tsx`](../../frontend/src/activities.tsx)), use `.at(index) ?? fallback`.

- **Deterministic block (linter rule):**
  In [`scripts/lint-frontend.cjs`](../../scripts/lint-frontend.cjs), the `[no-unchecked-uppercase-map-index]` rule rejects any direct `UPPER_CASE_NAME[...]` access across all `frontend/src/**/*.{ts,tsx}` files, instructing the agent to replace it with `lookupRecord(NAME, key)` or `.at(index)`.

---

## 3. Pre-PR Checklist

1. **MCP server & privacy consent:** no enabling MCP without explicit consent, no cookie fallback on `/mcp`, no `Authorization` header accepted outside `/mcp`, tokens stored only as SHA-256 in `private/auth.db`, and scope verified on every tool call.
2. **Database & networking:** zero `rusqlite::Connection::open*` outside Storage, zero `reqwest::Client::new`/`get`, zero unvalidated filesystem access (no symlinks, confined relative paths).
3. **Frontend & validation:** zero `fetch()` outside `frontend/src/api.ts`, zero `.innerHTML`/`dangerouslySetInnerHTML`/`eval()`, all external URLs passed through `safeExternalUrl()`, all `Record` maps read with `lookupRecord()`.
4. **Mandatory local checks before push:**
   ```sh
   npm run build
   cargo fmt --check
   cargo clippy --locked --all-targets -- -D warnings
   cargo test --locked --all-targets
   ```
