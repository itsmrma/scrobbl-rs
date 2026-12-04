# Domain docs

This repo uses a single-context layout.

## Before exploring

- Read [`GLOSSARY.md`](../../GLOSSARY.md) at the repo root.
- Read [`docs/design/`](../design/README.md) (`01-requirements.md`, `02-architecture-and-design.md`, `03-communication-contracts.md`, `04-traceability.md`) as binding project context.
- Read relevant decisions in [`docs/adr/`](../adr/).
- Read [`docs/agents/security.md`](security.md) before changing routes, SQLite queries, Ask/AI,
  outbound network calls, recovery, or frontend components.

If these files do not exist, proceed silently. Domain modeling creates
them when terms or decisions are resolved.

## Layout

- [`GLOSSARY.md`](../../GLOSSARY.md): shared domain vocabulary.
- [`docs/design/`](../design/README.md): living requirements, architecture/data model, communication contracts, and traceability matrix.
- [`docs/adr/`](../adr/) (`NNNN-decision-title.md`): architectural decision records.

## Two-Way Loop

1. **Documents guide implementation:** Verify impacted `FR-xx`/`QR-xx`, `C-xx` contracts, and `ADR-xxxx` records before modifying code.
2. **No silent guessing on gaps:** If you encounter an unspecified edge case, ambiguous requirement, or missing contract, do not guess silently—open a question or update the requirement, contract, or ADR before implementing.
3. **Same-PR updates & local verification:** Update affected `docs/design/` and `docs/adr/` files in the same PR as code changes and verify `cargo test --locked --all-targets` passes.

## Use the glossary's vocabulary (English-only documents)

Write all new documentation, issue titles, proposals, hypotheses, specs, PRs,
and test names in **English**. Because `GLOSSARY.md` is currently authored in
Italian, translate concepts consistently into English and cite the exact
`GLOSSARY.md` term on first mention when precision matters (for example,
*assigned calendar* (*calendario assegnato*)), while still respecting every
`_Avoid_` distinction in `GLOSSARY.md`.

When a needed concept is missing, reconsider whether it belongs to the
project's domain; record real vocabulary gaps for `/domain-modeling`.

## Flag ADR conflicts

If a proposal contradicts an existing ADR, identify the ADR and explain
why the decision should be reconsidered.
