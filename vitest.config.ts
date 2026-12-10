import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Kept separate from vite.config.ts so tests never load the Cloudflare and TanStack Start plugins.
export default defineConfig({
  // The app's own "~/" imports (tsconfig paths), for Worker code under test that shares editor modules.
  // "paper" is the headless core in tests too, as in vite.config.ts (outline stroke's paperjs-offset imports it).
  resolve: {
    dedupe: ["paper"],
    alias: [
      { find: "~", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      { find: /^paper$/, replacement: "paper/dist/paper-core.js" },
    ],
  },
  test: {
    include: [
      "src/components/files/**/*.test.ts",
      "src/lib/**/*.test.ts",
      "src/editor/exporters/**/*.test.ts",
      "src/editor/tools/**/*.test.ts",
      "src/editor/canvas/**/*.test.ts",
      "src/editor/figma/**/*.test.ts",
      "src/editor/shaders/**/*.test.ts",
      "src/editor/prototype/**/*.test.ts",
      "src/editor/inspect/**/*.test.ts",
      "src/editor/icon-library/**/*.test.ts",
      "src/editor/motion/**/*.test.ts",
      "src/editor/embeds/**/*.test.ts",
      "src/editor/*.test.ts",
      "packages/*/src/**/*.test.ts",
      "deploy/**/*.test.ts",
      "scripts/**/*.test.ts",
      "server/**/*.test.ts",
    ],
    environment: "edge-runtime",
    setupFiles: ["./vitest.setup.ts"],
    // paperjs-offset is run through Vite so its "paper" import takes the alias above (Node would load the full build).
    server: { deps: { inline: ["paperjs-offset", "paper"] } },
  },
});
