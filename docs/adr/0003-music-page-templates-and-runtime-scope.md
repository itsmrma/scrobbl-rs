# ADR-0003: Music Page Templates and Runtime Data Scope

- **Status:** Accepted
- **Date:** 2026-10-30
- **Related:** `FR-17`, `FR-20`, `FR-22`, `QR-14`, `C-22`, `C-25`, `C-26`, `C-27`, `C-31`, `ADR-0002`, `ADR-0004`, `ADR-0006`

## Context

Extending the modular grid from Overview (`ADR-0002`) to artist, album, and track pages risked duplicating layout engines or storing per-entity configurations across thousands of library records ([Spec #127](https://github.com/itsmrma/scrobbl-rs/issues/127), confirmed by the owner on 2026-10-30).

## Alternatives

- **Per-entity saved layouts:** Store a separate widget layout per artist, album, or track ID. Rejected due to unbounded configuration growth and inconsistent navigation.
- **Non-customizable music pages:** Keep artist, album, and track pages fixed. Rejected because owners expect consistent widget customization across all consultation views.

## Decision

Extend the single modular grid and configuration engine from `ADR-0002` to artist, album, and track pages using shared *music page templates* (*template di pagina musicale*):

1. Each music page type (artist, album, track) has one shared template stored independently in SQLite with its own revision and optimistic conflict control, preserving the existing Home layout.
2. Widget arrangement and options belong to the template; the displayed entity identity belongs strictly to the runtime context (`Global`, `Artist(id)`, `Album(id)`, `Track(id)`) and is never persisted into the template.
3. A widget registry declares compatible scopes, period support, and required data, reusing shared archive selection rules (groupings, *local corrections* (*correzione locale*), and consultation rules).
4. The entity header remains outside the customizable grid, while analytical widgets live inside the grid, preserving identity, navigation, and actions even when widgets are hidden or reordered.
5. Configuration uses one contextual editor (accessible from any music page or Settings) using the currently open entity as preview, clarifying that saving updates all pages of that type, preserving unsaved drafts on conflict, and keeping temporary consultation filters separate from the template.

## Consequences

- **Positive:** Zero per-entity configuration bloat, unified grid engine across Home and music pages, and guaranteed visibility of entity identity and actions.
- **Negative:** Individual artists, albums, or tracks cannot diverge from their entity type's shared template.
