# ADR-0006: Single-Row Header Toolbars, Compact Mobile Metrics, and Bounded Widgets

- **Status:** Accepted (partially supersedes ADR-0004; refines ADR-0002)
- **Date:** 2026-11-14
- **Related:** `FR-13`, `FR-17`, `QR-13`, `QR-14`, `C-14`, `C-15`, `C-16`, `C-22`, `ADR-0002`, `ADR-0004`

## Context

The GUI polish review in [Ticket #189](https://github.com/itsmrma/scrobbl-rs/issues/189) retained the established visual language (tokens, OKLab tinting, and the accent dot after page, artist, album, and track titles) but identified layout rules from `ADR-0004` and `ADR-0002` that left wasted vertical space, isolated controls, or stretched grid rows.

## Alternatives

- **Retain `ADR-0004` full-width mobile header buttons and stacked `28px` Totals:** Wastes vertical screen space on phones and leaves `span 2` desktop cards overly tall.
- **Leave multi-column list widgets unbounded in height:** Stretches adjacent short widgets to match long ranking lists.

## Decision

Partially supersede two rules of `ADR-0004` and refine the factory default layout of `ADR-0002`:

1. **Single-row header toolbars:** Page and music-page headers place title and subtitle on the left with a single aligned row of actions and filters (Period, Sort by); Back navigation sits above the title and never floats alone. On screens `<= 600px`, header buttons share the row with short visible labels (preserving full accessible names) rather than expanding each button to `100%` width, superseding the full-width expansion rule of `ADR-0004`.
2. **Compact metrics in narrow widgets:** When the Totals widget is `<= 480px` wide (mobile or desktop `span 2`), all three metrics remain side-by-side at `22px` directly below their left-aligned labels via `@container` query, superseding the `28px` single-column stacking rule of `ADR-0004` and reducing height to roughly one-third.
3. **Comparable heights for side-by-side widgets:** In multi-column rows, long list widgets use bounded height with internal scrolling ending on whole rows so adjacent short widgets are not stretched.
4. **Omit Now Playing from default Overview layout:** Remove Now Playing from the factory default Overview layout (`ADR-0002`) because the sidebar card already displays live playback; keep the widget in the catalog and leave existing saved layouts unchanged.

## Consequences

- **Positive:** Compact mobile headers and Totals cards, balanced multi-column dashboard rows, and less redundant default Overview chrome.
- **Negative:** Requires maintaining explicit bidirectional supersession links between `ADR-0004` and `ADR-0006`.
