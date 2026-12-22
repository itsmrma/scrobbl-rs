// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
import { defineConfig } from "vite";
import type { Plugin } from "vite";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = dirname(fileURLToPath(import.meta.url));
const toPosix = (value: string) => value.split("\\").join("/");
const demoApiPath = toPosix(join(rootDir, "demo", "src", "api.ts"));
const demoOutDir = resolve(rootDir, "site", "public", "demo");

const DEMO_URL = "https://scrobblrs.benassimatteo.dev/demo/";
const DEMO_SOCIAL_IMAGE = "https://scrobblrs.benassimatteo.dev/social.jpg";
const DEMO_TITLE = "scrobbl.rs — Interactive demo";
const DEMO_DESCRIPTION =
  "Explore scrobbl.rs with invented data: a self-hosted listening archive with rankings, charts, search and curation. The demo runs entirely in your browser — nothing you do is sent to a server.";

/**
 * Search-engine metadata for the demo document. The HTML entry
 * (frontend/index.html) is shared with the production build, so the tags are
 * injected here instead of the source file and can never leak into the
 * production bundle. The app replaces the title at runtime once a route
 * boots; these tags serve crawlers and the pre-boot splash.
 */
const DEMO_SEO_META = [
  `<meta name="description" content="${DEMO_DESCRIPTION}" />`,
  `<link rel="canonical" href="${DEMO_URL}" />`,
  `<meta property="og:type" content="website" />`,
  `<meta property="og:site_name" content="scrobbl.rs" />`,
  `<meta property="og:title" content="${DEMO_TITLE}" />`,
  `<meta property="og:description" content="${DEMO_DESCRIPTION}" />`,
  `<meta property="og:url" content="${DEMO_URL}" />`,
  `<meta property="og:image" content="${DEMO_SOCIAL_IMAGE}" />`,
  `<meta property="og:image:width" content="1200" />`,
  `<meta property="og:image:height" content="675" />`,
  `<meta property="og:image:alt" content="The scrobbl.rs Overview with a demo archive" />`,
  `<meta name="twitter:card" content="summary_large_image" />`,
  `<meta name="twitter:title" content="${DEMO_TITLE}" />`,
  `<meta name="twitter:description" content="${DEMO_DESCRIPTION}" />`,
  `<meta name="twitter:image" content="${DEMO_SOCIAL_IMAGE}" />`,
].join("\n    ");

/**
 * Redirect every resolution of the production API boundary
 * (frontend/src/api.ts) to the demo stub. Rewriting by resolved id keeps the
 * alias exact regardless of the importing module's relative specifier. The
 * stub's own type-only import of the production module is erased by esbuild
 * before resolution, so it never loops back here.
 *
 * enforce: "pre" is required: Vite's core resolve plugin answers resolvable
 * specifiers before un-enforced user plugins, so the hook would never run.
 */
function demoApiAlias(): Plugin {
  return {
    name: "demo-api-alias",
    enforce: "pre",
    async resolveId(source, importer, options) {
      const resolved = await this.resolve(source, importer, {
        ...options,
        skipSelf: true,
      });
      if (!resolved) return null;
      if (toPosix(resolved.id).endsWith("/frontend/src/api.ts")) {
        return { ...resolved, id: demoApiPath };
      }
      return null;
    },
  };
}

/**
 * The self-hosted web manifest does not exist on the static site, and the
 * demo document carries its own search metadata (ticket #350).
 */
function demoHtml(): Plugin {
  return {
    name: "demo-html",
    transformIndexHtml(html) {
      let out = html.replace(/\s*<link\s+rel="manifest"[^>]*>/g, "");
      const titleTag = "<title>scrobbl.rs</title>";
      if (out.includes(titleTag)) {
        out = out.replace(
          titleTag,
          `<title>${DEMO_TITLE}</title>\n    ${DEMO_SEO_META}`,
        );
      } else {
        out = out.replace("</head>", `    ${DEMO_SEO_META}\n  </head>`);
      }
      return out;
    },
  };
}

/**
 * The demo build compiles the shared frontend shell, so the demo-only topbar
 * Demo control (ticket #349) gets its own entry module: prepending its import
 * to frontend/src/main.tsx keeps a single Rollup entry and a deterministic
 * evaluation order — the control registers with the compile-time-gated slot
 * before the app mounts. The self-hosted production build never loads this
 * plugin, so demo/src/entry.tsx stays out of the production bundle.
 */
function demoEntry(): Plugin {
  return {
    name: "demo-entry",
    enforce: "pre",
    transform(code, id) {
      if (!toPosix(id).endsWith("/frontend/src/main.tsx")) return null;
      return `import "../../demo/src/entry.tsx";\n${code}`;
    },
  };
}

/**
 * The demo HTML entry resolves its favicons relative to /demo/
 * (%BASE_URL%favicon.svg and friends), so the app icons ship next to the
 * demo bundle instead of living on the Rust server.
 */
function demoIcons(): Plugin {
  return {
    name: "demo-icons",
    closeBundle() {
      mkdirSync(demoOutDir, { recursive: true });
      for (const icon of [
        "favicon.svg",
        "favicon-32x32.png",
        "icon-192.png",
        "apple-touch-icon.png",
      ]) {
        copyFileSync(resolve(rootDir, "static", icon), join(demoOutDir, icon));
      }
    },
  };
}

export default defineConfig({
  root: "frontend",
  base: "/demo/",
  // Compile-time demo seam flag (ticket #335), pinned to true for the demo
  // build so esbuild keeps every __DEMO_MODE__ branch (hash routing, the
  // topbar demo slot). The self-hosted production build (vite.config.mts)
  // defines it as false and dead-code-eliminates them.
  define: { __DEMO_MODE__: true },
  build: {
    outDir: "../site/public/demo",
    emptyOutDir: true,
    target: ["es2022", "safari16"],
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: "app.js",
        assetFileNames: (asset) =>
          asset.names.some((n) => n.endsWith(".css"))
            ? "style.css"
            : asset.names.some((n) => n.includes("material-icons-outlined"))
              ? "material-icons[extname]"
              : "assets/[name]-[hash][extname]",
      },
    },
  },
  plugins: [demoApiAlias(), demoEntry(), demoHtml(), demoIcons()],
});
