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
- Treat `docs/design/` (starting at `docs/design/README.md`) as binding project
  context alongside `GLOSSARY.md` and `docs/adr/`. Keep `cargo test --locked
  --all-targets` passing, including `tests/doc_consistency.rs`.

### Domain docs

Use a single-context layout: root `GLOSSARY.md` and `docs/adr/`.
Before exploring the codebase, read `docs/agents/domain.md`.

### Security & anti-slop guardrails

Before adding or modifying backend routes, SQLite access, AI/Ask behavior,
outbound HTTP requests, recovery logic, or frontend code, read
`docs/agents/security.md` and follow its deterministic lint rules.
