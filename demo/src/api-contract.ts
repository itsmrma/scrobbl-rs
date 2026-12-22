// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Compile-time contract gate for the demo API seam (ticket #336).
 *
 * The demo Vite build aliases `frontend/src/api.ts` to `demo/src/api.ts`, so
 * every frontend module typechecks its API usage against the demo stub. This
 * file pins the seam from the other side: the stub must export exactly the
 * production module's surface — the same keys with the same types — or
 * `npm run typecheck:demo` fails before anything ships. The DTOs behind the
 * contract are the Rust-owned browser types of `frontend/src/generated.ts`
 * (ADR-0009), shared verbatim by both sides.
 *
 * This module is typecheck-only: nothing imports it, so the Vite bundle
 * never contains it.
 */
import type * as Production from "../../frontend/src/api";
import type * as Demo from "./api";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

type Expect<T extends true> = T;

type ProductionExports = typeof Production;
type DemoExports = typeof Demo;

// The stub exports exactly the production keys: nothing missing, nothing extra.
export type SurfaceParity = Expect<
  Equal<keyof ProductionExports, keyof DemoExports>
>;

// Every export keeps an identical type on both sides of the seam.
export type PerExportParity = {
  [K in keyof ProductionExports & keyof DemoExports]: Expect<
    Equal<ProductionExports[K], DemoExports[K]>
  >;
}[keyof ProductionExports & keyof DemoExports];
