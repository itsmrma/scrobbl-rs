// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Compact top-bar Demo popover control (ticket #349).
 *
 * demo/src/entry.tsx registers this control into the compile-time-gated
 * topbar slot (frontend/src/topbar-slot.tsx), so it only exists in the demo
 * build; the self-hosted production build keeps the slot empty and never
 * bundles this module (zero-leakage check, ticket #335).
 *
 * The control mirrors the Activity and Account header menus: a compact pill
 * trigger and a native `popover="auto"` panel, which brings Escape and
 * outside-click light dismiss plus focus restoration to the trigger. Reset
 * demo wipes the demo overlay keys, the artwork curation key, and the
 * browser UI preference keys, then reloads cleanly into the initial
 * Overview under hash routing.
 */
import { useEffect, useRef, useState } from "react";
import { api } from "../../frontend/src/api";
import { Icon } from "../../frontend/src/ui";
import { clearDemoState } from "./overlay";
import "./demo-popover.css";

export function DemoPopover() {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      const el = panel.current;
      if (!rect || !el) return;
      // Right-align under the trigger, clamped like the Activity menu: the
      // pill sits left of the icon buttons, so an unclamped offset could
      // push the panel past the left edge on narrow phones.
      const menuWidth = Math.min(280, window.innerWidth - 28);
      const triggerRightOffset = window.innerWidth - rect.right;
      const right = Math.max(
        12,
        Math.min(triggerRightOffset, window.innerWidth - menuWidth - 12),
      );
      el.style.top = `${Math.round(rect.bottom + 8)}px`;
      el.style.right = `${right}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  function resetDemo() {
    // Archive-level reset (ticket #337): the next boot reseeds the
    // deterministic archive. The reload below discards this visit's
    // in-memory session, so the promise needs no continuation.
    void api.resetArchive();
    // Demo overlay + artwork keys and the browser UI preference keys
    // (ticket #349), then a clean reload into the initial Overview.
    clearDemoState();
    location.hash = "#/dashboard";
    location.reload();
  }

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="demo-trigger"
        popoverTarget="demo-menu"
        aria-expanded={open}
        onClick={(event) => event.currentTarget.focus()}
      >
        Demo
      </button>
      <div
        popover="auto"
        id="demo-menu"
        ref={panel}
        className="demo-menu"
        onToggle={(event) => setOpen(event.newState === "open")}
      >
        <p className="demo-menu-status">
          Interactive demo · changes stay in your browser
        </p>
        <nav aria-label="Demo actions">
          <button type="button" onClick={resetDemo}>
            <Icon>settings_backup_restore</Icon>Reset demo
          </button>
          <a href="/">
            <Icon>arrow_back</Icon>Back to scrobbl.rs
          </a>
        </nav>
      </div>
    </>
  );
}
