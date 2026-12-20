# ADR-0010: Single-Writer SQLite WAL Architecture and Deterministic Anti-Slop Security Guardrails

- **Status:** Accepted
- **Date:** 2026-12-03
- **Related:** `FR-03`, `FR-05`, `QR-04`, `QR-07`, `QR-09`, `QR-10`, `QR-17`, `CON-04`, `CON-05`, `ASM-01`, `ASM-02`, `C-37`, `C-45`, `C-51`, `C-57`, `C-93`, `C-94`, `C-95`, `C-98`, `C-102`, `ADR-0007`, `ADR-0009`, `ADR-0011`

## Context

**scrobbl.rs** runs concurrent HTTP request handlers and nine background workers inside a single Rust process backed by SQLite. Uncoordinated writers cause `SQLITE_BUSY` contention, while ad-hoc `.unwrap()` calls, unguarded `rusqlite::Connection::open*` calls, unconfigured `reqwest` clients, raw `fetch()`, or unsafe DOM/object lookups can silently introduce panics, SSRF, or XSS vulnerabilities.

## Alternatives

- **Multi-connection SQLite write pool with retry loops:** Increases lock contention and `SQLITE_BUSY` failures under concurrent import and background worker load.
- **Advisory code-review guidelines without automated linter enforcement:** Relies solely on human or agent vigilance, which degrades across rapid changes.

## Decision

1. **Single-writer SQLite WAL with batched synchronous ingestion:** `storage::open` enforces an OS-level `instance.lock`, SQLite `>= 3.51.3`, `WAL` mode, `synchronous = FULL`, a single-connection `writer` pool (`max_connections = 1`, `32 MiB` page cache, `256 MiB` mmap, disk-backed `temp_store`), and a warm non-blocking `query_only = ON` `readers` pool (`max_connections = 8`, `min_connections = 2`, `16 MiB` page cache, `256 MiB` shared mmap, `temp_store = MEMORY`). High-throughput ingestion (`db::ingest`) borrows the underlying SQLite handle inside the caller's exclusive SQLx transaction and executes bounded batches (`<= 1,000` rows) synchronously via `rusqlite` (sharing `libsqlite3-sys` 0.37), eliminating per-row async channel overhead while keeping Tokio responsive. Periodic maintenance keeps warm page caches intact; explicit memory reclamation runs only after bulk imports and recovery.
2. **Deterministic anti-slop and security lint boundaries ([`docs/agents/security.md`](../agents/security.md)):**
   - **Rust (`Cargo.toml` + `clippy.toml` with `-D warnings`):** Deny `unwrap_used` in production (`allow-unwrap-in-tests = true`), deny `fallible_impl_from`, and deny `disallowed_methods` for `rusqlite::Connection::open`, `rusqlite::Connection::open_with_flags`, `reqwest::Client::new`, and `reqwest::get` outside explicitly annotated storage/HTTP-pinning seams.
   - **Frontend (`scripts/lint-frontend.cjs`):** Deterministically block raw `fetch()` outside `frontend/src/api.ts`, unsafe DOM sinks (`.innerHTML`, `dangerouslySetInnerHTML`, `eval`), and unchecked `UPPER_CASE[key]` record indexing (requiring `lookupRecord`).

## Consequences

- **Positive:** Predictable SQLite write serialization without `SQLITE_BUSY` races (`QR-04`), high-throughput batched imports, and machine-enforced panic and security invariants (`QR-17`).
- **Negative:** Long exclusive write operations (such as `VACUUM INTO` backups) temporarily pause concurrent archive commits while readers continue, and any new legitimate low-level SQLite or HTTP seam requires explicit `#[expect(clippy::disallowed_methods)]` justification.
