# ADR-0008: Ask (Local SQL) via Local GGUF or Opt-In OpenAI-Compatible Endpoint Inside a Read-Only SQL Sandbox

- **Status:** Accepted
- **Date:** 2026-12-03
- **Related:** `FR-25`, `FR-26`, `FR-27`, `QR-01`, `QR-02`, `QR-10`, `QR-11`, `CON-07`, `OUT-03`, `OUT-04`, `OUT-07`, `C-70`, `C-71`, `C-72`, `C-73`, `C-74`, `C-75`, `C-76`, `C-79`, `C-80`, `C-96`, `C-97`, `ADR-0007`

## Context

Owners want to query their personal listening archive in natural language without surrendering privacy, introducing an external Model Context Protocol (MCP) server, or allowing an LLM to execute arbitrary SQL or mutate archive records.

## Alternatives

- **MCP server or tool-calling agent over `archive.db`:** Expose archive query tools or an MCP server to external AI clients. Rejected (`OUT-03`, `OUT-04`, `CON-07`) because it transmits archive data externally and widens the attack surface.
- **Proprietary guided DSL or direct SQL against `archive.db`:** Either restricts questions to rigid templates or exposes internal archive and `settings` tables to model-generated SQL.

## Decision

Implement **Ask (SQL locale)** (*Ask (SQL locale)*) as natural-language-to-SQL translation executed exclusively inside the *SQL sandbox* (*sandbox SQL*) against the read-only *Ask projection* (*proiezione per Ask*, `ask_projection.db`, `ADR-0007`):

1. **Inference boundary:** Run by default on a local GGUF model on CPU (or optional Vulkan/Metal GPU offload) via `llama-cpp-2`—using either the curated SHA-256-verified Nanbeige4.3 3B (`Q4_K_M` / `Q6_K`) models or a validated custom local `.gguf` file (`validate_gguf_file` enforcing regular non-symlink `.gguf` file, `>= 64` bytes, `b"GGUF"` magic header)—or via an explicit administrator opt-in OpenAI-compatible endpoint. In every mode, prompts include only the projection schema (`projection::TABLES`), counting rules, today's date, the question text, and sanitized SQLite error classes/query identifiers—never archive row values, library names, query results, or credentials.
2. **Execution boundary (`src/ask/sandbox.rs::execute`):** Every model-generated or user-edited SQL query executes solely through `ask::sandbox::execute` on `ask_projection.db` opened with `SQLITE_OPEN_READ_ONLY`, `query_only = ON`, `trusted_schema = OFF`, `DEFENSIVE`, and disabled extensions. Static UTF-8-safe pre-checks enforce a single `SELECT`/`WITH` statement, `<= 8 KiB` SQL length, no NUL bytes, no bound parameters, and explicit CTE tracking. A strict SQLite authorizer allowlists only `projection::TABLES` columns, declared CTEs, and pure functions, rejecting `sqlite_*`, `pragma_*`, `_projection_meta`, and `dbstat`.
3. **Resource bounds:** Enforce configurable execution timeout (`SCROBBL_ASK_SQL_TIMEOUT_MS`, default `3000 ms`), VDBE instruction progress budget, `1,000`-row and `1 MiB` output caps, `BLOB` rejection, and execution on a dedicated `tokio::task::spawn_blocking` worker.

## Consequences

- **Positive:** Zero archive row leakage to external AI providers (`QR-11`), deterministic protection against SQL injection and resource exhaustion (`QR-01`, `QR-02`), and transparent, editable SQL for every answer (`FR-26`).
- **Negative:** Query accuracy depends on the configured model's SQL generation capability, and `ask_projection.db` must be rebuilt asynchronously when archive revisions or assigned calendars change.
