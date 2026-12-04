# ADR-0004: Mobile Responsiveness and Widget Container Isolation

- **Status:** Accepted (partially superseded by ADR-0006)
- **Date:** 2026-11-01
- **Related:** `FR-13`, `FR-17`, `QR-13`, `QR-14`, `C-16`, `C-18`, `C-22`, `ADR-0002`, `ADR-0003`, `ADR-0006`

## Context

Modular dashboards (`ADR-0002`) and music page templates (`ADR-0003`) introduced composable widgets whose rendered width depends on both grid span and viewport size. Conflicting global viewport media queries caused layout breakage, horizontal overflow, and undersized touch controls on mobile devices ([Spec #133](https://github.com/itsmrma/scrobbl-rs/issues/133), Tickets `#135`–`#138`).

## Alternatives

- **Global viewport media queries per widget:** Maintain window-width breakpoints for every widget and span combination. Rejected because widgets inside narrow desktop spans (`span 2`) cannot adapt using window width alone.
- **Desktop-only grid with horizontal scrolling on mobile:** Rejected as incompatible with mobile usability.

## Decision

Formalize *widget container isolation* (*isolamento a container del widget*) and the *mobile baseline* (*baseline mobile*):

1. **Container-query widget adaptation:** Adapt internal widget layouts exclusively via CSS container queries (`@container`) using `container-type: inline-size` on grid panels, removing conflicting global viewport media queries.
2. **Mobile baseline (`<= 600px`):** Collapse grids to a single column (`grid-template-columns: 1fr;`) with zero horizontal overflow; align metric values naturally to the left directly under labels and above notes (`> strong` at `28px`, `> span`, `> small`); enforce `44px` minimum touch targets (`min-width: 44px; min-height: 44px;`), originally expanding header/filter buttons to `100%` width. *(Note: the `100%` width header button expansion and `28px` single-column Totals stacking were subsequently superseded by `ADR-0006`.)*
3. **Navigation drawer (`< 900px`):** Render the sidebar as a modal drawer with continuous vertical scrolling (`overflow-y: auto; -webkit-overflow-scrolling: touch;`), non-shrinking navigation/footer sections (`flex-shrink: 0;`), and a visible `44px` `.now-expand-toggle` button for Now Playing artwork.
4. **Mobile dashboard edit mode (`<= 600px`):** Hide multi-column span selectors (`.widget-span-button`, `.span-control`) and arrange edit toolbars and dedicated period selectors cleanly at full width.

## Consequences

- **Positive:** Deterministic widget responsiveness across both narrow desktop spans and mobile screens, ergonomic `44px` touch targets, and zero horizontal overflow.
- **Negative:** Every widget must maintain `@container` layout rules; two mobile rules (full-width header buttons and stacked `28px` Totals metrics) consumed excessive vertical space and were refined in `ADR-0006`.
