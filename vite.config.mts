import { defineConfig } from "vite";
import type { ProxyOptions } from "vite";

const backend: ProxyOptions = {
  target: "http://127.0.0.1:3210",
  changeOrigin: true,
  configure(proxy) {
    proxy.on("proxyReq", (request, incoming) => {
      // The loopback development server has a different port; preserve the
      // backend's production Origin/Host checks instead of weakening them there.
      if (incoming.headers.origin === "http://127.0.0.1:5173") {
        request.setHeader("origin", "http://127.0.0.1:3210");
      }
    });
  },
};

export default defineConfig({
  root: "frontend",
  // Compile-time demo seam flag (ticket #335), pinned to false for the
  // self-hosted production build so esbuild folds every __DEMO_MODE__ branch
  // away. The demo build (ticket #336+) defines it as true under /demo/.
  define: { __DEMO_MODE__: false },
  build: {
    outDir: "../static/dist",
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
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": backend, "/auth": backend, "/favicon.svg": backend },
  },
});
