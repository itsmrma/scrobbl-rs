import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

/**
 * Compile-time-gated topbar slot for the demo build's Demo popover control
 * (ticket #335). The self-hosted production build keeps the registry empty
 * and dead-code-eliminates the gated mount in the app shell, so nothing
 * renders here and these identifiers are tree-shaken out of the bundle (the
 * zero-leakage check enforces it). The demo entry (ticket #336+) registers
 * the control before or after the app mounts; the store notifies live.
 */

let control: ReactNode | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setTopbarDemoControl(node: ReactNode | null): void {
  control = node;
  listeners.forEach((listener) => listener());
}

export function TopbarDemoSlot(): ReactNode {
  const node = useSyncExternalStore(subscribe, () => control);
  return __DEMO_MODE__ ? node : null;
}
