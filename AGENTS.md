## Agent skills

### Project context

Before planning or changing behavior, read the
[development map](https://github.com/itsmrma/scrobbl-rs/issues/1)
for requirements, confirmed choices, prototype status and open decisions.

### Issue tracker

Track issues and specs in GitHub Issues for `itsmrma/scrobbl-rs`.
For ticket operations, read `docs/agents/issue-tracker.md`.

### Pull requests

Create PRs ready for review, without `--draft`. Before calling a PR ready to
merge, verify that required checks pass and GitHub reports no merge blockers.

Link every PR to its ticket through GitHub's native Development relationship.
For a PR resolving the ticket, include `Closes #<number>` in the PR body.
Before handoff, verify the native link appears on the ticket.

### Triage labels

Use the five default triage labels.
Before triaging, read `docs/agents/triage-labels.md`.

### Language & living documentation

Write **all** documentation, GitHub issues, pull requests, and specifications in
**English**, matching the UI and code.

- `GLOSSARY.md` at the repo root remains the authoritative domain vocabulary
  (currently written in Italian). When referencing a glossary concept in English
  prose, use its clear English equivalent and cite the exact `GLOSSARY.md` term
  in parentheses or italics on first mention (for example, *compact retention*
  (*conservazione compatta*) or *listen reconciliation* (*riconciliazione di
  ascolti*)), following the glossary's `_Avoid_` rules.
- Treat `docs/design/` (starting at [`docs/design/README.md`](docs/design/README.md)) as binding project
  context alongside [`GLOSSARY.md`](GLOSSARY.md) and [`docs/adr/`](docs/adr/).

### Two-Way Loop (Living Documentation)

Design documents and code stay synchronized through a strict two-way loop:

1. **Read before changing:** Consult the relevant requirements (`FR-xx`/`QR-xx`), architecture & data model, communication contracts (`C-xx`), and ADRs in `docs/design/` and `docs/adr/` before planning or editing behavior.
2. **Never silently guess on gaps:** When an ambiguity, missing contract, or undocumented edge case surfaces, do not invent behavior silently—record an open question on the issue or update the requirement, contract, or ADR **before** writing code.
3. **Update docs in the same PR:** Any PR that changes HTTP routes, SQLite schemas, state machines, or architectural decisions must update the corresponding `docs/design/` files (including `04-traceability.md`) and `docs/adr/` records in the same PR.
4. **Verify locally:** Run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, and `cargo test --locked --all-targets` (which enforces `tests/doc_consistency.rs`) before handoff.

### Domain docs

Use a single-context layout: root `GLOSSARY.md` and `docs/adr/`.
Before exploring the codebase, read `docs/agents/domain.md`.

### Security & anti-slop guardrails

Before adding or modifying backend routes, SQLite access, AI/Ask behavior,
outbound HTTP requests, recovery logic, or frontend code, read
`docs/agents/security.md` and follow its deterministic lint rules.
