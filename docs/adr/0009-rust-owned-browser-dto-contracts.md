# ADR-0009: Rust-Owned Browser DTO Contracts Verified Against Generated TypeScript Declarations

- **Status:** Accepted
- **Date:** 2026-12-03
- **Related:** `FR-28`, `FR-30`, `QR-03`, `QR-12`, `QR-16`, `CON-02`, `C-14`, `C-15`, `C-16`, `C-17`, `C-20`, `C-21`, `C-22`, `C-87`, `C-88`, `C-89`, `ADR-0010`

## Context

**scrobbl.rs** distributes a single Rust binary with an embedded React/TypeScript SPA (`CON-02`). Hand-maintaining separate TypeScript interfaces in `frontend/src/` alongside Rust `serde` structs in `src/dto.rs` risks silent field renames, serialization mismatches (such as 64-bit integer timestamps vs JavaScript `number`), and runtime UI errors.

## Alternatives

- **Hand-written TypeScript interfaces:** Maintain duplicate type definitions manually in `frontend/src/`. Rejected due to inevitable drift between backend handlers and frontend consumers.
- **External OpenAPI codegen pipeline:** Generate both Rust and TypeScript from a separate OpenAPI specification. Rejected as unnecessary build-time complexity when the Rust backend is already the single authoritative owner of the embedded SPA's API.

## Decision

Designate the Rust backend (`src/dto.rs`) as the sole owner of browser Data Transfer Objects (DTOs), automatically verified against checked-in TypeScript declarations (`frontend/src/generated.ts`):

1. Derive `ts_rs::TS` alongside `serde::{Serialize, Deserialize}` on browser DTOs, configured with `large_int("number")` so `unix_ms_utc` timestamps and `ms` durations map consistently to TypeScript `number`.
2. Enforce contract parity in `cargo test --locked` via `browser_contract_is_current`, failing immediately whenever `src/dto.rs` changes without regenerating `frontend/src/generated.ts` (`UPDATE_BROWSER_TYPES=1`).
3. Enforce explicit boundary validation on incoming HTTP requests: `16 KiB` default JSON body limits (with explicit limits on upload routes), strict validation of domain invariants (e.g., `0.5–5.0` half-star ratings), explicit pagination limits without silent clamping, and typed error envelopes.

## Consequences

- **Positive:** Automated, zero-drift alignment between Rust HTTP handlers and the React frontend (`QR-16`), with no external codegen toolchain required at runtime.
- **Negative:** DTO changes require regenerating `frontend/src/generated.ts` before tests pass, and representing 64-bit integers as TypeScript `number` assumes values remain within IEEE-754 safe integer bounds (satisfied by `unix_ms_utc` timestamps and `ms` durations).
