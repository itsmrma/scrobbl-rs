/// <reference types="vite/client" />

// Compile-time demo seam flag (ticket #335). The self-hosted production
// build defines it as false in vite.config.mts so esbuild dead-code-eliminates
// every gated demo branch; the demo build (ticket #336+) defines it as true.
declare const __DEMO_MODE__: boolean;