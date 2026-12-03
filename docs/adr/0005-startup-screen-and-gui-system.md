# ADR-0005: Startup Screen, Application Transitions, and GUI System

- **Status:** Accepted
- **Date:** 2026-11-03
- **Related:** `FR-02`, `FR-34`, `QR-06`, `QR-09`, `QR-14`, `QR-15`, `C-01`, `C-02`, `C-60`, `C-68`, `ADR-0004`

## Context

Desktop and mobile evolution (`ADR-0004`) surfaced three UI/lifecycle gaps: unreachable instances during Docker startup migrations, lack of full-screen feedback during controlled restarts and shutdowns, and deeply nested connection settings with visually noisy controls ([Issue #156](https://github.com/itsmrma/scrobbl-rs/issues/156), [Spec #158](https://github.com/itsmrma/scrobbl-rs/issues/158)).

## Alternatives

- **Bind HTTP listener after `storage::open` completes:** Leaves browsers with connection-refused errors during slow migrations or integrity checks.
- **Keep nested Settings accordions and inline proxy guides:** Clutters frequent operational actions (pause, sync, disconnect).

## Decision

1. **Early-binding HTTP listener and lifecycle screens (`BootState`):** Bind the configured HTTP port immediately at process startup before SQLite pool initialization and migrations finish. During `BootState::Initializing`, serve a zero-dependency *startup loading screen* (*schermata di caricamento di avvio*) polling `/api/boot-status` to browsers and return `503 Service Unavailable` (`Retry-After: 1`) to `/api/*` and `/healthz`. On `BootState::Ready`, route traffic to the React SPA (sharing the same initial visual shell in `index.html`). For UI-triggered restart and shutdown, display a full-screen *application transition screen* (*schermata di transizione dell'applicazione*) confirming safe archive closure, polling for reconnect on restart, or showing shutdown confirmation.
2. **Flattened Settings and connection status card:** Keep the 8 logical Settings sections with zero internal nesting. Present Spotify status as a flat *connection status card* (*scheda di stato del collegamento*) separating immediate operational actions from reverse-proxy/DNS/HTTPS guides (moved to an on-demand modal dialog), flatten image provider toggles/licenses, and place "Refresh missing artwork" in Activities and Library tools.
3. **Uniform controls and spacing system:** Standardize view/filter switchers on neutral-contrast *segmented controls* (*controllo a segmenti*) free of neon/fluorescent outlines (reserving accent color per the Rarity Rule), enforce strict desktop max-width and mobile `14px`/`12px` spacing tokens, `4px` list row separation, and `150–180ms` transitions disabled under `prefers-reduced-motion`.

## Consequences

- **Positive:** Immediate user feedback during cold starts and migrations, safe restart/shutdown transitions, and a calmer, consistent UI hierarchy.
- **Negative:** Pre-boot splash HTML and `index.html` must stay visually aligned, and API clients must handle `503` (`Retry-After: 1`) during startup.
