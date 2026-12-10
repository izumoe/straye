import { MAX_SPLINE_BYTES, SPLINE_RUNTIME_PATH, splineFileProblem, splineLink, splineLinkProblem } from "@straye/doc";
import { assetKeyFromUrl, assetUrl } from "../assets";
import { fetchCapped } from "../fetch-capped";
import { nameShim } from "../render/page";
import { type BrowserEnv, withPage } from "./browser";
import { runtimeOrigin } from "./embeds";
import { ToolError } from "./results";
import { splineInstallScript } from "./spline-embeds";

// place_spline's scene, before the call reaches the page (embed-tools.ts): the .splinecode from a URL (a Spline code
// export, fetched once) or one this file kept already, checked (25 MB, its first bytes), kept with the file's uploads
// against the workspace's storage, and read by the renderer for its variables and events.

const KEY = /^assets\/([\w-]+)\/[a-f0-9]{24}\.splinecode$/;

export type SplineSource = { url?: unknown; asset?: unknown };

/** What a scene holds, as the renderer reads it. */
export type SplineSceneContents = {
  variables: Record<string, number | boolean | string>;
  events: { name: string; objects: { id: string; name: string }[] }[];
};

/** Why bytes can't be kept as a Spline scene, or null. */
export function splineBytesProblem(bytes: Uint8Array): string | null {
  if (bytes.byteLength > MAX_SPLINE_BYTES) return "Spline scenes can be up to 25 MB.";
  return splineFileProblem(bytes.subarray(0, 16));
}

/**
 * Where to fetch a scene from: a Spline code export (kept as the embed's sourceUrl), or any https URL of a
 * .splinecode. Other Spline links say what to copy instead.
 */
export function splineFetchUrl(value: string): { url: string; sourceUrl?: string } {
  const link = splineLink(value);
  if (link) {
    const problem = splineLinkProblem(link);
    if (problem) throw new ToolError(problem);
    return { url: link.url, sourceUrl: link.url };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ToolError("url must be a Spline code export URL, https://prod.spline.design/<id>/scene.splinecode.");
  }
  if (parsed.protocol !== "https:" || !/\.splinecode$/i.test(parsed.pathname))
    throw new ToolError("url must be a Spline code export URL, https://prod.spline.design/<id>/scene.splinecode.");
  return { url: parsed.href };
}

export type SplineHost = {
  /** Keeps bytes with the file's uploads, checked again and counted against storage; answers the asset URL. */
  store(bytes: Uint8Array): Promise<string>;
  /** An upload's bytes by its URL, "missing" when nothing is stored there, null when it isn't an upload. */
  read(url: string): Promise<{ bytes: Uint8Array } | "missing" | null>;
  /** Whether a URL is one the server may fetch (public internet only). Absent: URLs can't be fetched here. */
  mayFetch?: (url: string) => Promise<boolean>;
  fetcher?: typeof fetch;
};

/**
 * The scene a place_spline call plays, kept with `fileId` when it came as a URL. An `asset` must be one of this
 * file's own kept scenes. Throws ToolErrors that say what to fix.
 */
export async function resolveSpline(
  fileId: string,
  source: SplineSource,
  host: SplineHost,
): Promise<{ scene: string; stored: boolean; sourceUrl?: string }> {
  const given = (["url", "asset"] as const).filter(
    (key) => typeof source[key] === "string" && (source[key] as string).trim(),
  );
  if (given.length !== 1) throw new ToolError("Give the scene as one of url (its code export URL) or asset.");
  if (given[0] === "asset") {
    const value = String(source.asset).trim();
    const key = KEY.test(value) ? value : assetKeyFromUrl(value);
    const owner = key ? KEY.exec(key)?.[1] : null;
    if (!key || !owner)
      throw new ToolError("asset must be a kept scene's URL or key (assets/<fileId>/<id>.splinecode).");
    if (owner !== fileId) throw new ToolError("asset must be one of this file's kept scenes.");
    const url = KEY.test(value) ? assetUrl(key) : value;
    const found = await host.read(url);
    if (!found || found === "missing") throw new ToolError(`Nothing is stored at ${value}.`);
    const problem = splineBytesProblem(found.bytes);
    if (problem) throw new ToolError(problem);
    return { scene: url, stored: false };
  }
  const target = splineFetchUrl(String(source.url).trim());
  if (!host.mayFetch) throw new ToolError("This server can't fetch URLs.");
  const bytes = await fetchCapped(target.url, {
    mayFetch: host.mayFetch,
    ...(host.fetcher ? { fetcher: host.fetcher } : {}),
    maxBytes: MAX_SPLINE_BYTES,
    tooLarge: "Spline scenes can be up to 25 MB.",
    fail: (message) => {
      throw new ToolError(message);
    },
  });
  const problem = splineBytesProblem(bytes);
  if (problem) throw new ToolError(problem);
  const scene = await host.store(bytes);
  return { scene, stored: true, ...(target.sourceUrl ? { sourceUrl: target.sourceUrl } : {}) };
}

/** Runs in an empty render page with the runtime in it: what the scene at `scene` holds. */
async function readContents(wasm: string, scene: string): Promise<SplineSceneContents> {
  type App = {
    load(url: string): Promise<void>;
    getVariables(): Record<string, number | boolean | string>;
    getSplineEvents(): Record<string, Record<string, unknown>>;
    findObjectById(id: string): { name: string } | undefined;
    dispose(): void;
  };
  const page = window as unknown as {
    __strayeSpline?: { Application: new (canvas: HTMLCanvasElement, options: Record<string, unknown>) => App };
    __strayeSplineError?: string;
  };
  if (!page.__strayeSpline) throw new Error(page.__strayeSplineError ?? "the Spline runtime isn't in the page");
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width: 400px; height: 300px;";
  document.body.appendChild(canvas);
  const app = new page.__strayeSpline.Application(canvas, {
    renderMode: "manual",
    renderer: "webgl",
    wasmPath: wasm,
    htmlContentMode: "none",
  });
  try {
    await Promise.race([
      app.load(scene),
      new Promise((_, reject) => setTimeout(() => reject(new Error("the Spline scene took too long to load")), 15_000)),
    ]);
    const events: SplineSceneContents["events"] = [];
    for (const [name, byObject] of Object.entries(app.getSplineEvents() ?? {})) {
      if (name === "rendered") continue;
      const objects = Object.keys(byObject ?? {}).map((id) => ({ id, name: app.findObjectById(id)?.name ?? id }));
      if (objects.length) events.push({ name, objects });
    }
    return { variables: { ...(app.getVariables() ?? {}) }, events };
  } finally {
    app.dispose();
    canvas.remove();
  }
}

/** What a kept scene holds, read by the deployment's renderer with the pinned runtime. */
export async function readSplineContents(
  env: BrowserEnv,
  scene: string,
  origin = runtimeOrigin(),
): Promise<SplineSceneContents> {
  if (!origin) throw new Error("SITE_URL isn't set, so the Spline runtime can't be loaded from this deployment");
  return withPage(env, async (page) => {
    await page.setContent("<!doctype html><html><head></head><body></body></html>");
    await page.run(splineInstallScript(origin));
    const source = readContents.toString();
    const args = [`${origin}${SPLINE_RUNTIME_PATH}`, scene].map((value) => JSON.stringify(value)).join(", ");
    return page.evaluate<SplineSceneContents>(`(() => { ${nameShim(source)} return (${source})(${args}); })()`);
  });
}
