// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/// <reference types="vite/client" />

// Compile-time demo seam flag (ticket #335). The demo build defines it as
// true in vite.demo.config.mts; the self-hosted production build keeps false
// in vite.config.mts. This mirrors frontend/src/env.d.ts for the isolated
// demo TypeScript project (ticket #336), which typechecks the frontend
// sources pulled in through the API contract gate.
declare const __DEMO_MODE__: boolean;
