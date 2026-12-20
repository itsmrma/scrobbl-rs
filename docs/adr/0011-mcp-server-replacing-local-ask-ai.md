# ADR-0011: Replace Local Ask/AI with a Privacy-Gated Streamable HTTP MCP Server

- **Status:** Accepted
- **Date:** 2026-12-20
- **Supersedes:** `ADR-0008`
- **Related:** `FR-35`, `FR-36`, `FR-37`, `QR-21`, `QR-22`, `QR-23`, `CON-08`, `OUT-09`, `OUT-10`, `C-99`, `C-100`, `C-101`, `C-102`, `ADR-0007`, `ADR-0008`, `ADR-0010`

## Context

The embedded local Ask/AI subsystem (`llama-cpp-2`, GGUF model downloads, `ask_projection.db`, and SQL sandbox) carried heavy build/runtime complexity (CMake, Clang, `libstdc++6`, GPU variants, model management, and training pipelines) while small local models remained less capable than modern external AI agents the owner already uses. The owner decided to remove the entire local Ask/AI subsystem and replace it with an exhaustive, secure, privacy-gated Model Context Protocol (MCP) server so external AI agents can connect directly to **scrobbl.rs**.

## Alternatives

- **Keep local Ask/AI alongside MCP:** Doubles maintenance burden, keeps `llama-cpp-2` and C++/GPU toolchains in CI and Docker images, and leaves two competing AI surfaces. Rejected in favor of a single clean MCP integration.
- **Unauthenticated or cookie-only MCP endpoint:** Weakens isolation and breaks headless external MCP clients. Rejected in favor of dedicated Bearer tokens stored as SHA-256 hashes in `private/auth.db`.
- **Expose raw SQL over MCP:** Increases query-surface risk and leaks internal database schemas. Rejected in favor of typed domain tools, resources, and prompts reusing canonical consultation and library helpers.

## Decision

1. **Complete removal of local Ask/AI:** Remove `llama-cpp-2`, `[features]`, `src/ai/`, `src/ask/`, `src/bin/ask-*`, `evals/ask/`, `scripts/ask-training/`, Ask/AI UI screens, routes, docs, upstream llama/CUDA licenses, and CMake/Clang/`libstdc++6` build/runtime dependencies.
2. **Streamable HTTP MCP server at `/mcp` (`src/mcp/`):** Implement MCP protocol `2025-03-26` (JSON-RPC 2.0) using existing Rust dependencies with zero new crates. Expose 20 read-only tools, 3 opt-in `read_write` curation/sync tools (`set_entity_rating`, `set_local_name`, `trigger_spotify_sync`), 5 static resources, 1 resource template, and 4 prompts built on shared canonical helpers.
3. **Explicit privacy consent gate (`FR-35`, `CON-08`):** Keep MCP disabled by default. Require explicit acceptance of the privacy disclosure (`MCP_PRIVACY_VERSION = "2026-12"`)—warning that tool results sent to cloud models leave the server—before enabling `/mcp` or creating tokens. Scrub MCP consent/enabled settings on portable backup restore.
4. **Physical & auth isolation (`FR-36`, `QR-21`, `QR-22`):** Store MCP token SHA-256 digests in `private/auth.db` (`mcp_tokens`), excluded from portable backups and exports. Require `Authorization: Bearer <token>` on `/mcp` only (never cookies), keep `Authorization` unconditionally rejected (`403`) on all other routes, validate `Host` and optional `Origin`, and enforce body (`64 KiB`), session (`128`), auth-failure (`20/min`), and per-token (`120/min`) limits.

## Consequences

- **Positive:** Eliminates `llama.cpp`/C++/GPU build dependencies, shrinks Docker images and compile times, simplifies SQLite persistence to two databases (`archive.db` and `private/auth.db`), and lets owners connect any capable MCP agent with explicit privacy consent and scoped revocable tokens.
- **Negative:** Owners who connect cloud AI models share returned listening data with those providers, explicitly acknowledged via the mandatory privacy gate.
