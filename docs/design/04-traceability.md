# 04 — Traceability Matrix & Incremental Workflow

This document closes the loop of the **scrobbl.rs** living design suite by mapping every functional requirement (`FR-xx`) and quality requirement (`QR-xx`) from [`01-requirements.md`](01-requirements.md) to its realizing components in [`02-architecture-and-design.md`](02-architecture-and-design.md), its communication contracts (`C-xx`) in [`03-communication-contracts.md`](03-communication-contracts.md), its governing Architecture Decision Records in [`docs/adr/`](../adr/), and its concrete verification target.

It also defines lightweight rules for linking future GitHub Issues and Pull Requests to these stable identifiers without duplicating issue-tracker state inside static Markdown tables.

---

## 1. Functional Requirements Traceability (`FR-01`–`FR-34`)

| ID | Realizing Component(s) | Contracts (`C-xx`) | ADRs | Verification | Concrete Verification Target |
| --- | --- | --- | --- | --- | --- |
| `FR-01` | Spotify Worker (`src/spotify.rs`), Private Auth Storage Boundary (`src/storage.rs`) | `C-60`, `C-61`, `C-62`, `C-63`, `C-64`, `C-65`, `C-66`, `C-67`, `C-69`, `C-93` | `ADR-0007`, `ADR-0010` | `Test` | `tests/spotify_import.rs`, `tests/doc_consistency.rs` |
| `FR-02` | Spotify Worker (`src/spotify.rs`), Security Middleware & Owner Router (`src/web.rs`) | `C-60`, `C-65`, `C-66`, `C-67`, `C-68`, `C-93` | `ADR-0005` | `Test` | `tests/spotify_import.rs`, Playwright E2E specs |
| `FR-03` | Spotify Import Worker (`src/import_worker.rs`, `src/imports.rs`), Archive Storage Boundary (`src/ingest.rs`) | `C-50`, `C-51`, `C-52` | `ADR-0001`, `ADR-0010` | `Test` | `tests/spotify_import.rs`, `tests/compact_retention.rs` |
| `FR-04` | ListenBrainz Worker (`src/listenbrainz.rs`), Archive Storage Boundary (`src/ingest.rs`) | `C-55`, `C-56`, `C-57`, `C-58`, `C-59`, `C-94` | `ADR-0001`, `ADR-0010` | `Test` | `tests/listenbrainz.rs` |
| `FR-05` | Background Workers (`src/jobs.rs`, `src/activities.rs`), Boot Gate & Lifecycle | `C-02`, `C-03`, `C-04`, `C-39`, `C-45`, `C-46`, `C-47`, `C-48`, `C-49`, `C-56`, `C-76`, `C-77`, `C-81`, `C-85`, `C-94`, `C-96`, `C-98` | `ADR-0005`, `ADR-0010` | `Test` | `tests/archive.rs`, `tests/listenbrainz.rs`, `tests/recovery.rs` |
| `FR-06` | Retention Worker (`src/retention.rs`), Spotify Import Worker, ListenBrainz Worker | `C-51`, `C-52`, `C-53`, `C-54`, `C-57`, `C-58`, `C-59` | `ADR-0001` | `Test` | `tests/compact_retention.rs`, `tests/storage_space.rs` |
| `FR-07` | Consultation & Counting (`src/browse.rs`, `src/consultation/`), External Read API Router (`src/read_api.rs`) | `C-17`, `C-88` | `ADR-0001`, `ADR-0009` | `Test` | `tests/consultation.rs`, `tests/read_api.rs` |
| `FR-08` | Consultation & Counting (`src/browse.rs`, `src/consultation/`) | `C-16`, `C-17`, `C-21`, `C-26` | `ADR-0003`, `ADR-0009` | `Test` | `tests/consultation.rs`, `tests/foundations.rs` |
| `FR-09` | Calendar Worker (`src/calendar.rs`), Consultation & Counting, Preferences (`src/preferences.rs`) | `C-14`, `C-25`, `C-27`, `C-28` | `ADR-0009` | `Test` | `tests/consultation.rs`, `tests/foundations.rs` |
| `FR-10` | Reconciliation, Review & Trash (`src/review/`), Archive Storage Boundary (`src/ingest.rs`) | `C-41` | `ADR-0001` | `Test` | `tests/archive.rs`, `tests/spotify_import.rs` |
| `FR-11` | Reconciliation, Review & Trash (`src/review/`) | `C-41`, `C-44` | `ADR-0001`, `ADR-0009` | `Test` | `tests/archive.rs`, `tests/foundations.rs` |
| `FR-12` | Reconciliation, Review & Trash (`src/review/`), Imports Admin (`src/imports_admin.rs`) | `C-41`, `C-42`, `C-43`, `C-53`, `C-54` | `ADR-0001` | `Test` | `tests/archive.rs`, `tests/compact_retention.rs` |
| `FR-13` | Consultation & Counting (`src/dashboard_layout.rs`, `src/browse.rs`) | `C-16`, `C-18`, `C-23`, `C-24`, `C-28`, `C-29`, `C-30` | `ADR-0002`, `ADR-0004`, `ADR-0006` | `Test` | `tests/consultation.rs`, Playwright E2E specs |
| `FR-14` | Consultation & Counting (`src/browse.rs`, `src/preferences.rs`) | `C-14`, `C-15`, `C-16`, `C-23`, `C-24`, `C-30` | `ADR-0002`, `ADR-0006` | `Test` | `tests/consultation.rs`, Playwright E2E specs |
| `FR-15` | Consultation & Counting (`src/browse.rs`, `src/web.rs`) | `C-17`, `C-19` | `ADR-0009` | `Test` | `tests/consultation.rs`, Playwright E2E specs |
| `FR-16` | Consultation & Counting (`src/browse.rs`) | `C-21` | `ADR-0009` | `Test` | `tests/consultation.rs`, Playwright E2E specs |
| `FR-17` | Consultation & Counting (`src/browse.rs`, `src/dashboard_layout.rs`) | `C-22`, `C-25`, `C-26` | `ADR-0003`, `ADR-0004`, `ADR-0006` | `Test` | `tests/consultation.rs`, Playwright E2E specs |
| `FR-18` | Consultation & Counting (`src/listening_patterns.rs`) | `C-27` | `ADR-0003`, `ADR-0009` | `Test` | `tests/consultation.rs`, Playwright E2E specs |
| `FR-19` | Consultation & Counting (`src/browse.rs`) | `C-19`, `C-20` | `ADR-0009` | `Test` | `tests/consultation.rs` |
| `FR-20` | Library Curation & Name Groups (`src/library.rs`) | `C-31` | `ADR-0003`, `ADR-0009` | `Test` | `tests/library.rs` |
| `FR-21` | Library Curation & Name Groups (`src/library.rs`), Consultation & Counting (`src/browse.rs`) | `C-22`, `C-29`, `C-31` | `ADR-0009` | `Test` | `tests/library.rs`, `tests/consultation.rs` |
| `FR-22` | Library Curation & Name Groups (`src/library.rs`) | `C-31` | `ADR-0003`, `ADR-0009` | `Test` | `tests/library.rs` |
| `FR-23` | Library Curation & Name Groups (`src/name_groups.rs`) | `C-32` | `ADR-0009` | `Test` | `tests/library.rs` |
| `FR-24` | Artwork Worker (`src/artwork.rs`, `src/artwork_http.rs`, `src/artwork_sources.rs`, `src/artwork_settings.rs`) | `C-33`, `C-34`, `C-35`, `C-36`, `C-37`, `C-38`, `C-39`, `C-40`, `C-95` | `ADR-0010` | `Test` | `tests/library.rs`, `tests/deployment.rs` |
| `FR-25` | Ask Projection & SQL Sandbox (`src/ask/projection.rs`), Local AI Worker (`src/ai/mod.rs`) | `C-73`, `C-74` | `ADR-0007`, `ADR-0008` | `Test` | `tests/ask_projection_lifecycle.rs`, `tests/ask_projection_parity.rs` |
| `FR-26` | Ask Projection & SQL Sandbox (`src/ask/parser.rs`, `src/ask/runtime.rs`), Local AI Worker (`src/ai/`) | `C-70`, `C-71`, `C-73`, `C-74`, `C-75`, `C-76`, `C-77`, `C-78`, `C-79`, `C-80`, `C-96`, `C-97` | `ADR-0008` | `Test` | `tests/ai.rs`, `tests/ask.rs`, `tests/ask_runtime.rs` |
| `FR-27` | Ask Projection & SQL Sandbox (`src/ask/sandbox.rs`) | `C-70`, `C-72` | `ADR-0008` | `Test` | `tests/ask.rs`, `tests/sandbox_adversarial.rs` |
| `FR-28` | External Read API Router (`src/read_api.rs`), Security Middleware (`src/web.rs`) | `C-87`, `C-88`, `C-89`, `C-92` | `ADR-0007`, `ADR-0009` | `Test` | `tests/read_api.rs` |
| `FR-29` | Private Auth Storage Boundary (`src/api_keys.rs`), External Read API Router (`src/read_api.rs`) | `C-90`, `C-91`, `C-92` | `ADR-0007` | `Test` | `tests/read_api.rs` |
| `FR-30` | Recovery Worker (`src/recovery.rs`, `src/recovery_http.rs`, `src/exports.rs`) | `C-81`, `C-82` | `ADR-0001`, `ADR-0009` | `Test` | `tests/recovery.rs` |
| `FR-31` | Recovery Worker (`src/recovery.rs`, `src/recovery_http.rs`) | `C-81`, `C-82` | `ADR-0001`, `ADR-0007` | `Test` | `tests/recovery.rs` |
| `FR-32` | Recovery Worker (`src/recovery.rs`, `src/recovery_http.rs`), Archive Storage Boundary (`src/storage.rs`) | `C-83`, `C-84`, `C-85`, `C-86` | `ADR-0001`, `ADR-0007`, `ADR-0010` | `Test` | `tests/recovery.rs`, `tests/deployment.rs` |
| `FR-33` | Security Middleware & Owner Router (`src/web.rs`), Private Auth Storage Boundary (`src/auth.rs`, `src/account.rs`) | `C-05`, `C-06`, `C-07`, `C-08`, `C-09`, `C-10`, `C-11`, `C-12`, `C-13` | `ADR-0007`, `ADR-0010` | `Test` | `tests/deployment.rs`, `tests/foundations.rs` |
| `FR-34` | Boot Gate & Lifecycle (`src/boot.rs`, `src/main.rs`), Account/App Control (`src/account.rs`) | `C-01`, `C-02` | `ADR-0005` | `Test` | `tests/deployment.rs`, Playwright E2E specs |

---

## 2. Quality Requirements Traceability (`QR-01`–`QR-20`)

| ID | Realizing Component(s) | Contracts (`C-xx`) | ADRs | Verification | Concrete Verification Target |
| --- | --- | --- | --- | --- | --- |
| `QR-01` | Ask Projection & SQL Sandbox (`src/ask/sandbox.rs`) | `C-70`, `C-71`, `C-72` | `ADR-0008` | `Test` | `tests/ask.rs`, `tests/sandbox_adversarial.rs` |
| `QR-02` | Ask Projection & SQL Sandbox (`src/ask/sandbox.rs`) | `C-72` | `ADR-0008` | `Test` | `tests/ask.rs`, `tests/sandbox_adversarial.rs` |
| `QR-03` | Security Middleware & Owner Router (`src/web.rs`), External Read API Router (`src/read_api.rs`) | `C-12`, `C-34`, `C-50`, `C-51`, `C-55`, `C-83`, `C-88` | `ADR-0009` | `Test` | `tests/read_api.rs`, `tests/recovery.rs`, `tests/deployment.rs` |
| `QR-04` | Archive Storage Boundary (`src/storage.rs`) | `—` | `ADR-0010` | `Test` | `tests/foundations.rs`, `tests/storage_space.rs` |
| `QR-05` | Recovery Worker (`src/recovery.rs`), Archive Storage Boundary (`src/storage.rs`) | `C-83`, `C-84`, `C-86` | `ADR-0007`, `ADR-0010` | `Test` | `tests/recovery.rs`, `tests/foundations.rs` |
| `QR-06` | Boot Gate & Lifecycle (`src/boot.rs`, `src/main.rs`) | `C-01` | `ADR-0005` | `Test` | `tests/deployment.rs` |
| `QR-07` | Security Middleware & Owner Router (`src/web.rs`), Private Auth Storage Boundary (`src/auth.rs`) | `C-05`, `C-07` | `ADR-0010` | `Test` | `tests/deployment.rs`, `tests/read_api.rs` |
| `QR-08` | Private Auth Storage Boundary (`src/storage.rs`, `src/auth.rs`, `src/api_keys.rs`), Recovery Worker | `C-10`, `C-11`, `C-62`, `C-74`, `C-90` | `ADR-0007` | `Test` | `tests/recovery.rs`, `tests/read_api.rs`, `tests/ask_projection_lifecycle.rs` |
| `QR-09` | Security Middleware & Owner Router (`src/web.rs`), Boot Gate & Lifecycle (`src/boot.rs`) | `C-01` | `ADR-0005`, `ADR-0010` | `Test` | `tests/deployment.rs`, `tests/read_api.rs` |
| `QR-10` | Artwork Worker (`src/artwork_http.rs`), Local AI Worker (`src/ai/models.rs`, `src/ai/download.rs`), Update Check Worker (`src/update_check.rs`) | `C-04`, `C-33`, `C-36`, `C-37`, `C-75`, `C-76`, `C-78`, `C-95`, `C-96`, `C-98` | `ADR-0008`, `ADR-0010` | `Test` | `tests/ai.rs`, `tests/deployment.rs` |
| `QR-11` | Ask Projection & SQL Sandbox (`src/ask/sandbox.rs`, `src/ask/parser.rs`) | `C-70`, `C-72`, `C-97` | `ADR-0008` | `Test` | `tests/sandbox_adversarial.rs`, `tests/ask.rs` |
| `QR-12` | Spotify Import Worker, ListenBrainz Worker, External Read API Router, Recovery Worker | `C-51`, `C-57`, `C-87`, `C-88`, `C-89`, `C-94` | `ADR-0009` | `Test` | `tests/spotify_import.rs`, `tests/listenbrainz.rs`, `tests/read_api.rs`, `tests/recovery.rs` |
| `QR-13` | Embedded React SPA (`frontend/src/`) | `—` | `ADR-0002`, `ADR-0004`, `ADR-0006` | `Test` | Playwright E2E mobile viewport specs (`tests/*.spec.cjs`) |
| `QR-14` | Embedded React SPA (`frontend/src/style.css`, `dashboard.css`) | `—` | `ADR-0002`, `ADR-0003`, `ADR-0004`, `ADR-0005`, `ADR-0006` | `Inspection` | CSS `@container` & `prefers-reduced-motion` inspection in `frontend/src/` |
| `QR-15` | Embedded React SPA (`frontend/src/`), Preferences (`src/preferences.rs`) | `C-14` | `ADR-0005` | `Demonstration` | Live UI theme & segmented control verification in Settings & Overview |
| `QR-16` | Browser DTO Contract Layer (`src/dto.rs`, `frontend/src/generated.ts`) | `C-14`..`C-30` | `ADR-0009` | `Test` | `cargo test --locked browser_contract_is_current` |
| `QR-17` | Rust Workspace (`Cargo.toml`, `clippy.toml`, `src/ask/projection.rs`) | `—` | `ADR-0008`, `ADR-0010` | `Test` | `cargo clippy --locked --all-targets -- -D warnings`, `the_checked_in_projection_document_matches_the_generated_schema` |
| `QR-18` | Living Design Suite (`docs/design/`, `docs/adr/`, `tests/doc_consistency.rs`) | `—` | `ADR-0010` | `Test` | `cargo test --locked --test doc_consistency` |
| `QR-19` | Single-Binary Build & Packaging (`Cargo.toml`, `Dockerfile`, `src/main.rs`) | `C-03` | `ADR-0008`, `ADR-0010` | `Test` | CI `Backend` / `Docker` workflows, `cargo build --locked --no-default-features` |
| `QR-20` | Recovery Worker (`src/recovery.rs`), Archive & Private Auth Storage Boundaries | `C-84` | `ADR-0007` | `Test` | `tests/recovery.rs` |

---

## 3. Incremental Workflow & GitHub Issues Integration

Static Markdown tables must **never** duplicate the live issue backlog or sprint roadmap. [GitHub Issues](https://github.com/itsmrma/scrobbl-rs/issues) (anchored by the [development map](https://github.com/itsmrma/scrobbl-rs/issues/1)) is the single source of truth for upcoming work, prioritization, and release milestones.

When planning or implementing any new increment:

1. **Reference stable IDs in Issues & Specs:** Every new feature or change issue should list the impacted `FR-xx`, `QR-xx`, `CON-xx`, `OUT-xx`, `C-xx`, and `ADR-xxxx` identifiers (or propose new sequential IDs if adding a capability).
2. **Never silently guess on gaps:** If an issue or implementation uncovers an ambiguous behavior, undocumented state transition, or missing contract, stop and either record an open question on the issue or update the relevant requirement, contract, or ADR **before** writing code.
3. **Update docs in the same PR:** Any PR that adds, renames, or removes an HTTP route, SQLite table, state transition, or architectural boundary must update the corresponding `docs/design/` file(s), `docs/adr/` record(s), and `04-traceability.md` in the same PR (`Closes #<issue>`).
4. **Verify locally before handoff:** Every PR must pass `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, and `cargo test --locked --all-targets` (which executes [`tests/doc_consistency.rs`](../../tests/doc_consistency.rs)).
