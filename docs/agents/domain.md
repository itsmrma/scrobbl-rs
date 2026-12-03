# Domain docs

This repo uses a single-context layout.

## Before exploring

- Read `GLOSSARY.md` at the repo root.
- Read relevant decisions in `docs/adr/`.
- Read `docs/agents/security.md` before changing routes, SQLite queries, Ask/AI,
  outbound network calls, recovery, or frontend components.

If these files do not exist, proceed silently. Domain modeling creates
them when terms or decisions are resolved.

## Layout

- `GLOSSARY.md`: shared domain vocabulary.
- `docs/adr/NNNN-decision-title.md`: architectural decision records.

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
