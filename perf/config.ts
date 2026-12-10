import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Everything the perf suite is told from outside: where the app is, who signs in, how many runs, and the budgets.
// Budgets default to Straye's targets; a slower CI machine can raise them (PERF_BUDGET_* in ms, or PERF_BUDGET_SCALE
// to multiply them all) without touching the tests.

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const cacheDir = join(root, "perf", ".cache");
export const seedFile = join(cacheDir, "seed.json");
export const authFile = join(cacheDir, "auth.json");
export const resultsFile = process.env.PERF_RESULTS ?? join(root, "perf-results.json");

const number = (name: string, fallback: number) => {
  const raw = process.env[name];
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, got ${raw}.`);
  return value;
};

export const port = number("PERF_PORT", 5175);
export const baseURL = process.env.PERF_BASE_URL ?? `http://localhost:${port}`;
export const email = process.env.PERF_EMAIL ?? "perf-admin@straye.test";
/** Measured runs per target (the median is what is judged), and runs before them that are thrown away. */
export const runs = Math.max(1, Math.round(number("PERF_RUNS", 5)));
export const warmups = Math.max(0, Math.round(number("PERF_WARMUP", 1)));

const scale = number("PERF_BUDGET_SCALE", 1);
export const budgets = {
  dashboardMs: number("PERF_BUDGET_DASHBOARD_MS", 300) * scale,
  reopenMs: number("PERF_BUDGET_REOPEN_MS", 500) * scale,
  firstVisitMs: number("PERF_BUDGET_FIRST_VISIT_MS", 1500) * scale,
  dragMedianMs: number("PERF_BUDGET_DRAG_MEDIAN_MS", 16.7) * scale,
  // At most two display refreshes. rAF intervals come in whole refreshes of 16.67 ms with timer jitter, so two of them
  // measure 33.3 to 33.4 ms: a budget of 33 would fail exactly what it means to allow.
  dragP95Ms: number("PERF_BUDGET_DRAG_P95_MS", 33.5) * scale,
};

/** Performance marks the app may set when a screen is painted; the suite falls back to watching the DOM. */
export const marks = {
  dashboard: (
    process.env.PERF_MARK_DASHBOARD ?? "straye:dashboard-grid-painted,straye:dashboard-painted,straye:dashboard"
  ).split(","),
  canvas: (process.env.PERF_MARK_CANVAS ?? "straye:canvas-first-paint,straye:canvas-painted,straye:canvas").split(","),
};

/** 4G as the target defines it: 9 Mbps down, 1.5 Mbps up, 60 ms round trip. */
export const network4g = {
  offline: false,
  latency: number("PERF_4G_RTT_MS", 60),
  downloadThroughput: (number("PERF_4G_DOWN_MBPS", 9) * 1_000_000) / 8,
  uploadThroughput: (number("PERF_4G_UP_MBPS", 1.5) * 1_000_000) / 8,
};

export const dragMs = number("PERF_DRAG_MS", 2000);

export type Seed = {
  dashboard: { fileId: string; name: string }[];
  artboards: { fileId: string; pageId: string; artboardIds: string[] };
  layers: { fileId: string; pageId: string; nodeCount: number; artboardId: string; dragId: string };
  /** The same file with layers of its first artboard animated (scripts/seed-perf.ts). */
  animated: {
    fileId: string;
    pageId: string;
    nodeCount: number;
    artboardId: string;
    dragId: string;
    animatedCount: number;
  };
};

export function readSeed(): Seed {
  if (!existsSync(seedFile)) throw new Error(`No ${seedFile}: run \`bun scripts/seed-perf.ts\` (or \`bun run perf\`).`);
  return JSON.parse(readFileSync(seedFile, "utf8")) as Seed;
}
