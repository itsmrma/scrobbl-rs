// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Demo build entry (ticket #349).
 *
 * vite.demo.config.mts prepends this module to the shared frontend shell
 * (frontend/src/main.tsx), so the demo registers its topbar control against
 * the compile-time-gated slot seam (frontend/src/topbar-slot.tsx) before the
 * app renders; the slot store notifies live, so registration order is
 * forgiving either way. The self-hosted production build never loads this
 * file, and the __DEMO_MODE__ gate keeps the slot empty there (zero-leakage
 * check, ticket #335).
 */
import { setTopbarDemoControl } from "../../frontend/src/topbar-slot";
import { DemoPopover } from "./demo-popover";

setTopbarDemoControl(<DemoPopover />);
