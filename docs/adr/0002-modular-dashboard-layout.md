# ADR-0002: Modular Dashboard Layout and SQLite Persistence

- **Status:** Accepted (refined by ADR-0006)
- **Date:** 2026-10-30
- **Related:** `FR-13`, `FR-14`, `QR-13`, `QR-14`, `C-16`, `C-18`, `C-23`, `C-24`, `C-28`, `C-29`, `C-30`, `ADR-0003`, `ADR-0004`, `ADR-0006`

## Context

The primary consultation page (**Overview**) evolved from a fixed, monolithic view into a customizable analytics surface. To keep the layout synchronized across desktop, tablet, and mobile devices while minimizing unnecessary database scans, the dashboard needed a modular grid persisted centrally ([Spec #116](https://github.com/itsmrma/scrobbl-rs/issues/116)).

## Alternatives

- **Fixed monolithic dashboard:** Keep a hardcoded layout. Rejected because owners cannot hide, reorder, or resize widgets to match their consultation habits.
- **Browser `localStorage` persistence:** Store widget layout only in client browser storage. Rejected because layout preferences would diverge across devices for the single owner (`CON-01`).

## Decision

Implement **Overview** as a 6-column modular grid of composable widgets persisted in SQLite:

1. Store the user-configured layout (widget visibility, ordering, column span among `2`, `3`, `4`, `6`, and optional period lock) in the `settings` table (`dashboard_layout` key) of `archive.db`, with a deterministic factory layout fallback (refined by `ADR-0006` to exclude Now Playing from the default factory layout).
2. Extend `/api/dashboard` to accept a parameterized query of visible widgets, executing only the required SQL sub-queries and reducing database scan time.
3. Declare `container-type: inline-size` on each widget so internal typography adapts to its assigned width, collapsing to a single column on narrow screens (`<= 600px`), while preserving the visual tokens, OKLab tinting, and components documented in [`DESIGN.md`](../../DESIGN.md).

## Consequences

- **Positive:** Synchronized Overview layout across all owner devices, lower query cost when widgets are hidden, and a reusable grid foundation extended by `ADR-0003`.
- **Negative:** Requires optimistic concurrency revision checks on layout saves and container-aware CSS for every widget.
