// Zero demo leakage check (ticket #335). Scans the compiled self-hosted
// production output (static/dist) and fails when any demo-only identifier,
// string, or asset path appears. This proves the __DEMO_MODE__ compile-time
// flag was replaced during the Vite build and that every gated demo branch
// was dead-code-eliminated and tree-shaken out of the embedded bundle.
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_DIST = path.join(__dirname, "..", "static", "dist");

// Tokens that must never appear in the self-hosted production bundle.
// __DEMO_MODE__ must be replaced by the Vite define in vite.config.mts; the
// topbar slot identifiers exist only behind the compile-time demo gate and
// must be tree-shaken. Demo engine identifiers from the demo source area
// (tickets #336+) are appended here as they land.
const FORBIDDEN_TOKENS = [
  "__DEMO_MODE__",
  "setTopbarDemoControl",
  "TopbarDemoSlot",
];

function collectFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...collectFiles(full));
    else if (entry.isFile()) results.push(full);
  }
  return results;
}

function isDemoAssetPath(relativePath) {
  return relativePath
    .split(/[\\/]/)
    .some((segment) => segment === "demo" || /^demo[.-]/.test(segment));
}

function scanDemoLeaks(distDir) {
  const root = path.resolve(distDir);
  if (!fs.existsSync(root))
    throw new Error(`Production output directory not found: ${root}`);
  const files = collectFiles(root);
  if (files.length === 0)
    throw new Error(`Production output is empty: ${root}`);
  const violations = [];
  for (const file of files) {
    const rel = path.relative(root, file).replace(/\\/g, "/");
    if (isDemoAssetPath(rel))
      violations.push(
        `${rel}: demo-only asset must not ship in the production bundle`,
      );
    const content = fs.readFileSync(file, "utf8");
    for (const token of FORBIDDEN_TOKENS) {
      if (content.includes(token))
        violations.push(`${rel}: contains demo-only token ${token}`);
    }
  }
  return violations;
}

function main() {
  const distDir = path.resolve(process.argv[2] ?? DEFAULT_DIST);
  const violations = scanDemoLeaks(distDir);
  if (violations.length > 0) {
    console.error("Zero demo leakage check failed:\n");
    for (const violation of violations) console.error(`  - ${violation}`);
    process.exitCode = 1;
    return;
  }
  const count = collectFiles(distDir).length;
  console.log(
    `Zero demo leakage verified in ${path.relative(path.join(__dirname, ".."), distDir)} (${count} files scanned).`,
  );
}

if (require.main === module) main();

module.exports = { FORBIDDEN_TOKENS, scanDemoLeaks };
