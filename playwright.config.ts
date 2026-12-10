import { defineConfig, devices } from "@playwright/test";
import { baseURL } from "./perf/config";

// The perf suite (perf/) only; vitest keeps the unit tests. `bun run perf` (perf/run.ts) builds the app, starts the
// local Nollie server with dev sign-in, seeds it, then runs this. To run against a server you started and seeded
// yourself: `bunx playwright test` (PERF_BASE_URL, default http://localhost:5175).
//
// Chromium: Playwright's own in CI (`bunx playwright install --with-deps chromium`); set PERF_CHROME to use another
// build, e.g. PERF_CHROME=/usr/bin/google-chrome.

const executablePath = process.env.PERF_CHROME || undefined;

export default defineConfig({
  testDir: "perf",
  outputDir: "perf/test-results",
  // One worker, in file order: measurements never share the machine with each other.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  timeout: 5 * 60_000,
  reporter: [["list"], ["./perf/reporter.ts"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    viewport: { width: 1440, height: 900 },
    launchOptions: { ...(executablePath ? { executablePath } : {}) },
    // Tracing and video cost frames; turn tracing on to debug a run with PERF_TRACE=1.
    trace: process.env.PERF_TRACE ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [
    // Setup may retry (a backend still warming up); measurements never do.
    { name: "setup", testMatch: /auth\.setup\.ts/, retries: 2 },
    {
      name: "perf",
      testMatch: /perf\.spec\.ts/,
      dependencies: ["setup"],
      retries: 0,
    },
  ],
});
