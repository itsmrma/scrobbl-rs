# ADR-0008: Ask (Local SQL) via Local GGUF or Opt-In OpenAI-Compatible Endpoint Inside a Read-Only SQL Sandbox

- **Status:** Superseded by `ADR-0011`
- **Date:** 2026-12-03
- **Superseded by:** `ADR-0011`
- **Related:** `ADR-0007`, `ADR-0011`

## Context

Historical record: owners previously wanted to query their personal listening archive in natural language using a local GGUF model or an opt-in OpenAI-compatible endpoint without exposing archive rows. This design has been superseded and removed by `ADR-0011`, which replaces local Ask/AI with a privacy-gated Streamable HTTP MCP server.

## Alternatives

- **MCP server over the archive:** Initially deferred in favor of local SQL, later adopted and implemented in `ADR-0011`.
- **Proprietary guided DSL or direct SQL against `archive.db`:** Rejected due to rigidity and schema-exposure risk.

## Decision

Originally implemented local natural-language-to-SQL translation via `llama-cpp-2` (or opt-in OpenAI-compatible API) against a read-only projection database inside a static/authorizer SQLite sandbox. **Superseded by `ADR-0011`**, which removes this subsystem entirely.

## Consequences

- **Positive (historical):** Preserved strict local privacy for Ask queries during the 1.0.x line.
- **Negative (led to supersession):** Heavy C++/GPU build dependencies and limited small-model SQL accuracy led to replacing it with the typed, privacy-gated MCP server in `ADR-0011`.
