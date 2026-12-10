import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { themeBootScript } from "./packages/ui/src/theme";
import { riveRuntime } from "./scripts/rive-runtime";
import { routePreload } from "./scripts/route-preload";
import { serviceWorker } from "./scripts/service-worker";
import { splineRuntime } from "./scripts/spline-runtime";

/**
 * This build's id: the service worker's cache names and the persisted dashboard cache's buster
 * (src/lib/query-persist.ts) carry it, so a deploy never shows data shaped for the one before. Base 36 of the build
 * time, which sorts in build order (the service worker keeps the newest two builds' files).
 */
const BUILD_ID = Date.now().toString(36);

// The app is a static single-page app: `vite build` writes index.html and hashed assets to dist/, served either by
// the Node server (server/index.ts) or a CDN. The browser reads the session (src/lib/session.ts) and talks to /api.

// Pre-bundled up front. When Vite discovers a dependency at request time it re-optimizes and reloads the page, and a
// cache left by another branch (or a new import) can miss some, which once loaded two copies of yjs ("Yjs was already
// imported"). Listing every bare import keeps the dep cache rebuilt at startup whenever one is missing.
const deps = [
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "@tanstack/react-router > @tanstack/react-store",
  // Reads uploaded font files in the browser.
  "fontkit",
  "@base-ui/react/alert-dialog",
  "@base-ui/react/context-menu",
  "@base-ui/react/dialog",
  "@base-ui/react/menu",
  "@base-ui/react/popover",
  "@base-ui/react/select",
  "@base-ui/react/toggle",
  "@base-ui/react/toggle-group",
  "@base-ui/react/tooltip",
  "@hocuspocus/provider",
  "@hugeicons/react",
  "@hugeicons/core-free-icons",
  "@tanstack/react-query",
  // The editor's live doc. One copy of yjs matters: two break its type checks ("Yjs was already imported").
  "yjs",
  "y-indexeddb",
  "y-protocols/sync",
  "y-protocols/awareness",
  "lib0/decoding",
  "lib0/encoding",
  "fractional-indexing",
  "modern-screenshot",
  // Boolean operations (packages/doc/src/boolean.ts).
  "paper/dist/paper-core",
  // Shader fills (Paper Shaders) and video export's muxer.
  "@paper-design/shaders",
  "@paper-design/shaders-react",
  "mediabunny",
  // Outline stroke's "paper" import (below).
  "paper",
];

// Outline stroke uses paperjs-offset, loaded by the editor when it is used. Its import of "paper" (the full build,
// whose Node branch drags in jsdom) is pointed at the headless core the booleans already use (see resolve.alias), and
// it stays out of the dep cache: pre-bundled, it would carry a paper.js of its own and refuse the editor's paths
// (it checks instanceof). The editor imports "paper" too, which the cache holds once for both.
const excluded = ["paperjs-offset"];

/** Writes the theme script (@straye/ui) into index.html, so it runs before first paint: no white flash in dark mode. */
function themeBoot(): Plugin {
  return {
    name: "straye-theme-boot",
    transformIndexHtml: (html) => html.replace("<!-- theme-boot -->", `<script>${themeBootScript}</script>`),
  };
}

export default defineConfig({
  plugins: [
    // File routes in src/routes, generated into src/routeTree.gen.ts. Each route's component is split into a chunk of
    // its own, as TanStack Start did, and the editor is a further lazy chunk (src/editor/load-editor.ts).
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    tsconfigPaths({ projects: ["./tsconfig.json"] }),
    tailwindcss(),
    viteReact(),
    themeBoot(),
    routePreload(),
    serviceWorker(BUILD_ID),
    // The Rive runtime's wasm and script, from this origin (scripts/rive-runtime.ts).
    riveRuntime(),
    // The Spline runtime as a classic script, with the files it loads, from this origin (scripts/spline-runtime.ts).
    splineRuntime(),
  ],
  define: { "import.meta.env.VITE_STRAYE_BUILD": JSON.stringify(BUILD_ID) },
  // Yjs checks its own identity at import time, so a second copy (a nested install, or a dep that Vite discovers
  // mid-session and re-bundles) breaks the doc with "Yjs was already imported". Pin one copy everywhere.
  resolve: {
    dedupe: ["yjs", "y-protocols", "y-indexeddb", "lib0"],
    alias: [{ find: /^paper$/, replacement: "paper/dist/paper-core.js" }],
  },
  optimizeDeps: { include: deps, exclude: excluded },
  // The icon search worker (src/editor/icon-library/worker.ts) loads each icon set as a chunk of its own on first use;
  // the default iife format can't split, and would put both sets (four megabytes) in the worker itself.
  worker: { format: "es" },
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    // the marketing site owns 5173. Canvas stays on 5174 so both can run at once.
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": { target: process.env.VITE_API_ORIGIN || "http://127.0.0.1:3001", changeOrigin: true },
      "/assets": { target: process.env.VITE_API_ORIGIN || "http://127.0.0.1:3001", changeOrigin: true },
      "/docs": { target: process.env.VITE_API_ORIGIN || "http://127.0.0.1:3001", changeOrigin: true },
      "/mcp": { target: process.env.VITE_API_ORIGIN || "http://127.0.0.1:3001", changeOrigin: true },
      "/ws": { target: process.env.VITE_API_ORIGIN || "http://127.0.0.1:3001", ws: true, changeOrigin: true },
      "/sync": { target: process.env.VITE_API_ORIGIN || "http://127.0.0.1:3001", ws: true, changeOrigin: true },
    },
    // Agent worktrees live under .claude/; their config files must not trigger reloads here.
    watch: { ignored: ["**/.claude/**"] },
  },
  preview: { port: 5174, strictPort: true },
});
