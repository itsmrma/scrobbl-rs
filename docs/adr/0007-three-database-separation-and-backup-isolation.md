# ADR-0007: Physical Separation of Three SQLite Databases and Secret Isolation in Backups

- **Status:** Accepted
- **Date:** 2026-12-03
- **Related:** `FR-01`, `FR-25`, `FR-29`, `FR-31`, `FR-32`, `FR-33`, `QR-08`, `QR-20`, `CON-01`, `C-05`, `C-06`, `C-07`, `C-11`, `C-62`, `C-74`, `C-81`, `C-84`, `C-90`, `C-91`, `ADR-0001`, `ADR-0008`

## Context

**scrobbl.rs** persists three distinct categories of data with incompatible confidentiality, mutability, and portability requirements:

1. **Musical archive (`archive.db`):** Canonical music entities, *listens* (*ascolti*), *original observations* (*osservazione originale*), fingerprints, groupings, *local corrections* (*correzione locale*), *assigned calendars* (*calendario assegnato*), durable jobs, and ordinary preferences.
2. **Private authentication & credentials (`private/auth.db`):** Owner Argon2 password verifier, HTTP session tokens, Spotify OAuth state and tokens, Read API key SHA-256 digests, and optional remote AI API keys.
3. **Derived AI query surface (`ask_projection.db`):** The read-only *Ask projection* (*proiezione per Ask*) rebuilt from canonical consultation rules whenever AI is enabled.

Storing all three in a single SQLite file would risk leaking secrets into portable backups (`scrobbl-backup`), exports (`scrobbl-export`), or AI SQL queries, while coupling derived projection rebuilds to durable history storage.

## Alternatives

- **Single SQLite database with table-level separation:** Keep archive, authentication, and Ask projection tables in one `.db` file. Rejected because `VACUUM INTO` backups, filesystem copies, or SQL authorizer misconfigurations could expose secrets or bloat portable backups with derived/sensitive data.
- **Two databases (`archive.db` + `private/auth.db`) with Ask querying `archive.db` directly:** Avoids `ask_projection.db` but exposes `settings`, raw archive schemas, and unprojected state to model-generated SQL and forces Ask prompts to duplicate complex consultation, grouping, and calendar logic.

## Decision

Physically separate SQLite persistence under `SCROBBL_DATA_DIR` into three independent database files:

1. **`archive.db`** (managed by `release-migrations/`): Stores listening history, music catalog, provenance under *compact retention* (*conservazione compatta*, `ADR-0001`), jobs, and ordinary settings (`0600` file mode on Unix).
2. **`private/auth.db`** (managed by `private-migrations/`): Stores all authentication verifiers, sessions, OAuth tokens, Read API key digests, and sensitive credentials (`0700` directory, `0600` file mode on Unix). Missing `private/auth.db` on an existing instance blocks startup.
3. **`ask_projection.db`**: Built asynchronously via atomic rename from canonical consultation selection only when AI is enabled, deleted when AI is disabled, and opened read-only by Ask (`ADR-0008`).

Portable `scrobbl-backup` v1 ZIP packages (`manifest.json`, `archive.db` via `VACUUM INTO`, and referenced `spool/` files) and `scrobbl-export` v2 outputs strictly exclude `private/auth.db`, `ask_projection.db`, and `.gguf` models. Restoring a portable backup provisions fresh `private/auth.db` storage with a new owner password and sanitizes host-dependent AI settings. Local pre-upgrade safety snapshots (`backups/pre-upgrade-<id>/`) retain both `archive.db` and `private/auth.db` strictly for local rollback.

## Consequences

- **Positive:** Physical defense-in-depth isolating secrets (`QR-08`), portable host-independent backups (`QR-20`), and zero AI projection overhead when AI is disabled (`FR-25`).
- **Negative:** Cross-database state transitions (such as Spotify OAuth intent completion or archive restore with a new owner password) require explicit recoverable coordination, and restoring a portable backup on a new host requires re-authorizing Spotify and recreating Read API keys.
