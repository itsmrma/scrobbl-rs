// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
//
// Bundles the third-party license notices for the demo build (ticket #336).
// The demo shell's footer Licenses link (licensesUrl in demo/src/api.ts)
// points at this document, served as a static asset under /demo/. Mirrors
// scripts/frontend-notices.cjs for the self-hosted bundle, with demo-scoped
// header copy: the static site has no server-rendered /license route, so the
// full license links to the repository LICENSE on GitHub.
const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const outDir = join(root, "site", "public", "demo");
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const sections = [
  "scrobbl.rs demo — GPL-3.0-or-later\n" +
    "Copyright (c) 2026 itsmrma and contributors.\n" +
    "GNU GPL version 3 or any later version; without warranty. Full license: https://github.com/itsmrma/scrobbl-rs/blob/main/LICENSE\n" +
    "This interactive demo compiles the real scrobbl.rs frontend against a client-side demo API stub.\n" +
    "Source and build instructions: https://github.com/itsmrma/scrobbl-rs\n\n" +
    "The demo bundle also contains Vite's MIT modulepreload helper.\n",
];
const packages = Object.entries(lock.packages).filter(
  ([path, pkg]) => path && !pkg.dev,
);
// Vite injects its modulepreload helper into the distributed bundle.
packages.push(["node_modules/vite", lock.packages["node_modules/vite"]]);
for (const [path, pkg] of packages) {
  const folder = join(root, path);
  const meta = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  if (meta.version !== pkg.version)
    throw new Error(`Unexpected ${path} version`);
  const license = readFileSync(
    join(folder, meta.name === "vite" ? "LICENSE.md" : "LICENSE"),
    "utf8",
  );
  sections.push(`${meta.name} ${meta.version} — ${meta.license}\n\n${license}`);
}
mkdirSync(outDir, { recursive: true });
writeFileSync(
  join(outDir, "third-party-notices.txt"),
  sections
    .join("\n\n--------------------\n\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n"),
);
