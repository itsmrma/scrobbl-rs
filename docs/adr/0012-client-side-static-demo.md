# ADR-0012: Client-Side Static Interactive Demo at `/demo/`

- **Status:** Accepted
- **Date:** 2026-12-21
- **Related:** `ADR-0002`, `ADR-0003`, `ADR-0004`, `ADR-0006`, `ADR-0009`, `ADR-0011`

## Context

Prospective self-hosters visiting the **scrobbl.rs** public website previously saw only static HTML mockups. Because the real application is a private single-owner server requiring local runtime setup, Spotify credentials, and years of listening history to feel alive, visitors could not explore the modular dashboard, rankings, collages, music page templates, duplicate review, or mobile responsiveness before deploying their own instance.

## Alternatives

- **Host a live Rust server with a shared SQLite database:** Adds operational cost, abuse/moderation risk, shared mutable state across visitors, and backend compute on Cloudflare. Rejected in favor of a pure static client-side bundle.
- **Build a separate simplified mockup app:** Duplicates UI code, drifts immediately from the real React/TypeScript frontend, and fails to prove real layout, theming, and responsiveness parity. Rejected in favor of compiling the real frontend with an aliased API boundary.
- **Ship demo code inside the self-hosted binary:** Bloats the embedded production bundle and risks leaking demo strings or assets into private servers. Rejected in favor of strict compile-time elimination verified by `scripts/verify-no-demo-leak.cjs`.

## Decision

1. **API boundary swap with strict contract parity (`ADR-0009`):** Live under `demo/`, compiled via `vite.demo.config.mts` (`base: "/demo/"`) into committed static assets at `site/public/demo/`. Alias `frontend/src/api.ts` to `demo/src/api.ts`; `demo/src/api-contract.ts` enforces identical exported keys and types against `frontend/src/api.ts` and Rust-owned DTOs (`frontend/src/generated.ts`).
2. **Minimal compile-time seams & zero leakage:** Gate the only non-API demo seams behind `__DEMO_MODE__` (`false` in production): hash-based routing under `/demo/` (so deep links return HTTP 200), synchronous artwork resolution, base-URL-relative assets and `licensesUrl()`, local Blob download hooks, and the top-bar `Demo` popover slot (`ADR-0006`). `npm run build` asserts zero demo identifiers or assets leak into `static/dist/`.
3. **Deterministic synthetic archive & compact `localStorage` overlay:** Generate ~36,000 listens across 42 real artists over a dynamically anchored 4-year timeline (**BTS #1**, **Ado #2**, **LiSA** vs. **LISA** kept distinct, `spotify_url: null`), honoring real counting and duration transparency rules. Persist only a compact mutation overlay (seed, anchor, edits, ratings, name groups, duplicate review/trash, simulated imports/backups, MCP settings/tokens, layouts) under `scrobbl.demo.overlay.v1` with graceful in-memory fallback.
4. **Copyright-safe minimal SVG placeholders:** Use three deterministic `512×512` self-contained SVG templates paired with the six design-system accent presets on dark slate (`#1c1f27`), ensuring untainted `<canvas>` PNG collage downloads across Chromium, Firefox, and WebKit and zero external image requests.
5. **Scoped `/demo/*` CSP & zero-storage legal pages:** Preserve the strict global `/*` Content Security Policy on `/`, `/privacy`, and `/404`. Override only `/demo/*` in `site/public/_headers` to permit `style-src 'self' 'unsafe-inline'` and `img-src 'self' data: blob:` while keeping `script-src 'self'`, `connect-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'none'`, and `form-action 'none'`. Update `/privacy` to disclose strictly functional, device-local storage inside `/demo/` while keeping `/privacy` itself zero-script, zero-inline-style, and zero-storage.
6. **Zero-config Cloudflare deployment & CI freshness gate:** Keep `site/public/demo/` committed so Cloudflare Workers Builds deploys with no build command. The CI `Checks` workflow triggers `site` whenever `frontend/`, `demo/`, `vite.demo.config.mts`, or root `package*.json` change, runs `npm run build:demo` freshness verification (`git diff --exit-code site/public/demo`), `npm run test:web`, and the cross-browser Playwright suite.

## Consequences

- **Positive:** Visitors experience the authentic **scrobbl.rs** UI (`ADR-0002`, `ADR-0003`, `ADR-0004`, `ADR-0006`, `ADR-0011`) with zero server cost, zero third-party network calls, zero copyrighted assets, and zero demo leakage into the self-hosted binary.
- **Negative:** Committed compiled assets under `site/public/demo/` must be rebuilt whenever `frontend/` or `demo/` sources change (enforced automatically by CI).
