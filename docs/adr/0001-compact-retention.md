# ADR-0001: Compact Retention of Listens

- **Status:** Accepted
- **Date:** 2026-10-22
- **Related:** `FR-03`, `FR-06`, `FR-10`, `FR-30`, `FR-31`, `FR-32`, `OUT-05`, `C-51`, `C-52`, `C-53`, `C-54`, `C-57`, `C-58`, `C-59`, `C-81`, `ADR-0007`

## Context

Retaining full raw JSON/CSV source row payloads in SQLite or indefinitely on disk increases storage consumption and write amplification. The project owner decided to reduce disk footprint and write overhead while preserving normalized listening history, provenance, and resumable import guarantees ([updated import contract](https://github.com/itsmrma/scrobbl-rs/issues/16#issuecomment-6340572257), [updated recovery contract](https://github.com/itsmrma/scrobbl-rs/issues/12#issuecomment-6340572663)).

## Alternatives

- **Full raw payload archival:** Store every raw source row JSON/CSV blob permanently in SQLite or `spool/`. Rejected due to unbounded storage growth and write amplification (`OUT-05`).
- **Immediate deletion of uploaded files on receipt:** Parse and discard source files before job completion. Rejected because pending, failed, or partial import jobs could not resume and active backup snapshots could lose referenced files.

## Decision

Adopt *compact retention* (*conservazione compatta*) for archived *listens* (*ascolti*):

1. Store normalized listens, canonical SHA-256 fingerprints, *original variants* (*variante originale*), *original observations* (*osservazione originale*), and *source occurrences* (*occorrenza sorgente*), forgoing exact reconstruction of unmodeled raw row payloads.
2. Retain received source files in content-addressed `spool/<sha256>` while any job is pending, failed, or partial; release them after successful completion only when no other active job or backup snapshot needs them.
3. Schema upgrades create a verified pre-upgrade backup. New technical and portable `scrobbl-backup` copies retain their own required files autonomously so live spool cleanup does not invalidate recovery, while older copies that depend on live spool continue to protect it. Saved backups and prior restore states are never deleted automatically.
4. JSON exports (`scrobbl-export` v2) explicitly declare `original_retention: "compact"` and the absence of raw payloads; re-importing raw fields not modeled by the application requires re-uploading the original source file.

## Consequences

- **Positive:** Bounded database growth, lower SQLite write amplification, deterministic fingerprint-based deduplication, and self-contained portable backups.
- **Negative:** Raw source fields not modeled by scrobbl.rs cannot be reconstructed from the archive alone; owners must keep original export archives if they ever wish to re-import unmodeled fields.
