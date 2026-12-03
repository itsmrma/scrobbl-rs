# scrobbl.rs Living Design Suite

This directory holds the versioned, deterministically verified **living project documentation** for **scrobbl.rs**. It acts as the unified structural layer above the codebase, Architecture Decision Records, and specialist guides so both maintainers and AI agents share an exact, testable contract of what the system must do, how it is structured, and what it deliberately excludes.

## English-Only Documentation Policy

All documentation, GitHub issues, pull requests, and specifications in this repository **must be written in English**, matching the application UI and source code.

Because the domain vocabulary in [`GLOSSARY.md`](../../GLOSSARY.md) is written in Italian, English documents preserve precision by:
1. Using the clear English equivalent in prose (e.g., *compact retention*, *listen reconciliation*, *assigned calendar*, *Ask projection*, *SQL sandbox*).
2. Citing the exact `GLOSSARY.md` term in parentheses on first mention in a document or section (e.g., *compact retention* (*conservazione compatta*)), while strictly respecting every `_Avoid_` distinction defined in the glossary.

## Reading Order (4 Core Project Documents)

1. [**01 — Requirements Catalog**](01-requirements.md) (`FR-xx`, `QR-xx`, `CON-xx`, `ASM-xx`, `OUT-xx`): Functional expectations, ISO/IEC 25010 quality targets, external constraints, environmental assumptions, and explicit scope exclusions.
2. [**02 — Architecture & Unified Data Model**](02-architecture-and-design.md): System architecture, component responsibilities, communication matrix, unified data model (archive & private auth databases), and filesystem layout.
3. [**03 — Communication Contracts**](03-communication-contracts.md) (`C-xx`): Shared HTTP protocol rules, exhaustive server route contracts (`C-xx`), and outbound integration contracts.
4. [**04 — Traceability Matrix & Incremental Workflow**](04-traceability.md): End-to-end traceability matrix (`FR/QR -> Components -> Contracts -> ADRs -> Verification`) and lightweight rules for linking GitHub Issues/PRs to stable IDs.

## Consistency & Verification Rules

- **Permanent, non-reusable IDs:** Once an identifier (`FR-xx`, `QR-xx`, `CON-xx`, `ASM-xx`, `OUT-xx`, `C-xx`) is assigned, it is never reused for a different requirement or contract.
- **Single expectation per requirement:** Every `FR-xx` and `QR-xx` states one observable behavior or measurable quality target, cites its source, defines an acceptance criterion, and declares one verification method (`Test`, `Inspection`, `Analysis`, or `Demonstration`).
- **Two-way loop:** Design documents guide implementation; when an ambiguity or gap is discovered during development, resolve it in the design suite (open question, requirement, contract, or ADR) before coding rather than guessing silently.
- **Automated enforcement:** `cargo test --locked --all-targets` runs [`tests/doc_consistency.rs`](../../tests/doc_consistency.rs) to verify ID uniqueness and formatting, required fields, cross-reference resolution, relative Markdown links, and balanced Mermaid fences.

## Related Authoritative References

- **Domain Vocabulary:** [`GLOSSARY.md`](../../GLOSSARY.md)
- **Architecture Decision Records:** [`docs/adr/`](../adr/)
- **Agent Guidelines:** [`docs/agents/domain.md`](../agents/domain.md) and [`docs/agents/security.md`](../agents/security.md)
- **Specialist Guides:**
  - [Archive Foundations](../archive-foundations.md)
  - [Spotify Setup](../spotify-setup.md) & [Spotify Import & Timing](../spotify-import.md)
  - [ListenBrainz Integration](../listenbrainz.md)
  - [Consultation & Counting](../consultation.md)
  - [Image Providers](../image-providers.md)
  - [Frontend Architecture](../frontend.md)
  - [Ask Projection & SQL Sandbox](../ask-projection.md), [Local AI Settings](../ai.md), & [Ask SQL Training](../ask-training.md)
  - [Read API & Application Keys](../read-api.md)
  - [Export, Backup & Recovery](../recovery.md)
  - [Docker Deployment](../docker.md) & [CI Workflow](../ci.md)
