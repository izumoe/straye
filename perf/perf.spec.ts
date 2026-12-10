import { type Browser, type BrowserContext, expect, type Page, type TestInfo, test } from "@playwright/test";
import { authFile, budgets, dragMs, marks, network4g, readSeed, runs, type Seed, warmups } from "./config";
import { attach, median, metric, quantile, timeNavigation } from "./measure";
import { installProbe, type ProbeArgs, startFrames, stopFrames } from "./probe";

// Straye's speed targets, each a test with a budget (perf/config.ts). Every target runs `warmups` times unmeasured
// and then `runs` times; the median is judged and every run is reported (perf-results.json). Measurements never
// retry: a slow run is a result, not a flake. One worker runs them in order, so no two measure at once, and one
// failing doesn't skip the rest (no serial mode).

const viewport = { width: 1440, height: 900 };
const settleMs = Number(process.env.PERF_SETTLE_MS ?? 1000);

const probeArgs = (seed: Seed): ProbeArgs => ({
  dashboardNames: seed.dashboard.map((file) => file.name),
  canvasNodeIds: [...seed.artboards.artboardIds, seed.layers.artboardId, seed.animated.artboardId],
  signInSelector: "#dev-email",
});

async function signedIn(browser: Browser, seed: Seed): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ storageState: authFile, viewport });
  await context.addInitScript(installProbe, probeArgs(seed));
  return { context, page: await context.newPage() };
}

/** Runs `measure` for the warm-ups, throws those away, then for the measured runs. */
async function sample(measure: (run: number) => Promise<number>): Promise<number[]> {
  const samples: number[] = [];
  for (let run = 0; run < warmups + runs; run++) {
    const ms = await measure(run);
    if (run >= warmups) samples.push(ms);
  }
  return samples;
}

test("repeat dashboard open with data", async ({ browser }, testInfo) => {
  const seed = readSeed();
  const { context, page } = await signedIn(browser, seed);
  // The first open fills the caches; every open after it is a repeat open.
  await timeNavigation(page, "/files", marks.dashboard);
  const sources = new Set<string>();
  const samples = await sample(async () => {
    await page.waitForTimeout(settleMs);
    const { ms, source } = await timeNavigation(page, "/files", marks.dashboard);
    sources.add(source);
    return ms;
  });
  await context.close();
  const result = metric({
    id: "dashboard.repeat-open",
    title: `Repeat dashboard open, ${seed.dashboard.length} files showing`,
    unit: "ms",
    budget: budgets.dashboardMs,
    samples,
    source: [...sources].join(", "),
  });
  await attach(testInfo, [result]);
  expect(result.value, "median repeat dashboard open").toBeLessThanOrEqual(result.budget);
});

test("file reopen to first paint", async ({ browser }, testInfo) => {
  const seed = readSeed();
  const file = `/file/${seed.artboards.fileId}`;
  const { context, page } = await signedIn(browser, seed);
  // The first open loads the editor and the file; let it store what it keeps before leaving.
  await timeNavigation(page, file, marks.canvas);
  await page.waitForTimeout(settleMs * 2);
  const sources = new Set<string>();
  const samples = await sample(async () => {
    await timeNavigation(page, "/files", marks.dashboard);
    await page.waitForTimeout(settleMs);
    const { ms, source } = await timeNavigation(page, file, marks.canvas);
    sources.add(source);
    await page.waitForTimeout(settleMs);
    return ms;
  });
  await context.close();
  const result = metric({
    id: "file.reopen-first-paint",
    title: `File reopen to first artboard painted (${seed.artboards.artboardIds.length} artboards)`,
    unit: "ms",
    budget: budgets.reopenMs,
    samples,
    source: [...sources].join(", "),
  });
  await attach(testInfo, [result]);
  expect(result.value, "median file reopen to first paint").toBeLessThanOrEqual(result.budget);
});

test("first visit on 4G", async ({ browser }, testInfo) => {
  const seed = readSeed();
  const transferred: number[] = [];
  const samples = await sample(async () => {
    // A new context each time: no cache, no storage, no session, as on someone's first visit.
    const context = await browser.newContext({ viewport, storageState: { cookies: [], origins: [] } });
    await context.addInitScript(installProbe, probeArgs(seed));
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", network4g);
    const { ms } = await timeNavigation(page, "/");
    // What crossed the throttled network by then (compressed bytes; the document's own included).
    transferred.push(
      await page.evaluate(() =>
        [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")].reduce(
          (sum, entry) => sum + ((entry as PerformanceResourceTiming).transferSize ?? 0),
          0,
        ),
      ),
    );
    await context.close();
    return ms;
  });
  const result = metric({
    id: "first-visit.4g",
    title: `First visit on 4G (${network4g.downloadThroughput / 125_000} Mbps down, ${network4g.latency} ms RTT) to the sign-in form`,
    unit: "ms",
    budget: budgets.firstVisitMs,
    samples,
    source: "dom",
    extra: { transferredKb: Math.round(median(transferred.slice(warmups)) / 1024) },
  });
  await attach(testInfo, [result]);
  expect(result.value, "median first visit on 4G").toBeLessThanOrEqual(result.budget);
});

/**
 * Drags a layer on a 5,000-layer page and times the frames. Run on the plain page, and again on the same page with 50
 * of the drag artboard's layers playing endless animations (motion must not cost the drag its frames).
 */
async function dragTest(
  browser: Browser,
  testInfo: TestInfo,
  file: Seed["layers"],
  id: string,
  title: string,
  extraInfo: Record<string, unknown> = {},
) {
  const seed = readSeed();
  const { context, page } = await signedIn(browser, seed);
  await timeNavigation(page, `/file/${file.fileId}`, marks.canvas);
  const target = page.locator(`[data-world] [data-node-id="${file.dragId}"]`);
  // The file opens fitted, below the zoom where artboards are drawn as pictures (canvas/board-plan.ts): its artboard
  // is live only once the pointer goes over it, as it is for someone about to drag a layer in it.
  const board = file.artboardId;
  const asDrawn = page.locator(`[data-board-picture="${board}"], [data-board-placeholder="${board}"]`);
  if (!(await target.isVisible()) && (await asDrawn.count())) await asDrawn.first().hover();
  await expect(target).toBeVisible();
  // Let the page finish what opening started (fonts, the room's first sync, layout) before measuring frames.
  await page.waitForTimeout(settleMs * 3);

  const medians: number[] = [];
  const p95s: number[] = [];
  const perRun: { frames: number; over33: number; positions: number; inputMs: number }[] = [];
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, Math.max(0, ms)));
  // The drag swings the layer 300 canvas px (PERF_DRAG_CANVAS_PX) either way, which keeps it inside its artboard at
  // any zoom, so it is never dropped into another one; on screen that is 300 × the zoom the file opened at.
  const swing = Number(process.env.PERF_DRAG_CANVAS_PX ?? 300);
  for (let run = 0; run < warmups + runs; run++) {
    const box = await target.boundingBox();
    if (!box) throw new Error("The drag target isn't on screen.");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const amplitude = swing * (box.width / 640);
    await page.mouse.move(x, y);
    await page.evaluate(startFrames, file.dragId);
    await page.mouse.down();
    // Two swings right and left over dragMs, a move every 16 ms on the clock like a real hand, whether or not the
    // page has caught up: each move is sent without waiting for the last to be handled, so a slow frame doesn't slow
    // the input down (which would pad the run with idle frames and flatter it). It ends where it started.
    const steps = Math.round(dragMs / 16);
    const started = Date.now();
    const sent: Promise<void>[] = [];
    for (let step = 1; step <= steps; step++) {
      await sleep(started + (dragMs * step) / steps - Date.now());
      const offset = amplitude * Math.sin((4 * Math.PI * step) / steps);
      sent.push(page.mouse.move(x + offset, y + offset / 3));
    }
    await Promise.all(sent);
    // How long the page took to take in the drag's input, against the dragMs it was sent over.
    const inputMs = Date.now() - started;
    await page.mouse.up();
    const { deltas, styles } = await page.evaluate(stopFrames);
    // The layer must have followed (its style changed as it moved), or there was nothing to measure.
    if (styles < 5) throw new Error(`The layer didn't follow the drag (${styles} positions).`);
    if (run >= warmups) {
      medians.push(median(deltas));
      p95s.push(quantile(deltas, 0.95));
      perRun.push({ frames: deltas.length, over33: deltas.filter((d) => d > 33.4).length, positions: styles, inputMs });
    }
    await page.waitForTimeout(settleMs);
  }
  await context.close();
  const extra = { layers: file.nodeCount, dragMs, perRun, ...extraInfo };
  const results = [
    metric({
      id: `${id}.median-frame`,
      title: `${title}, median frame time`,
      unit: "ms",
      budget: budgets.dragMedianMs,
      samples: medians,
      source: "raf",
      extra,
    }),
    metric({
      id: `${id}.p95-frame`,
      title: `${title}, p95 frame time`,
      unit: "ms",
      budget: budgets.dragP95Ms,
      samples: p95s,
      source: "raf",
      extra,
    }),
  ];
  await attach(testInfo, results);
  for (const result of results) expect.soft(result.value, result.title).toBeLessThanOrEqual(result.budget);
}

test(`60 fps drag on a 5,000-layer page`, async ({ browser }, testInfo) => {
  const seed = readSeed();
  await dragTest(browser, testInfo, seed.layers, "drag.5000", `Drag on ${seed.layers.nodeCount} layers`);
});

test(`60 fps drag on a 5,000-layer page with 50 animated layers`, async ({ browser }, testInfo) => {
  const seed = readSeed();
  await dragTest(
    browser,
    testInfo,
    seed.animated,
    "drag.5000.animated50",
    `Drag on ${seed.animated.nodeCount} layers, ${seed.animated.animatedCount} animated`,
    { animated: seed.animated.animatedCount },
  );
});
