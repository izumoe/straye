import { MAX_RIVE_BYTES, RIVE_RUNTIME_PATH, RIVE_TYPE, riveFileProblem } from "@straye/doc";
import { type RiveContents, riveContents } from "../../rive-scene";
import { assetKeyFromUrl, assetUrl } from "../assets";
import { fetchCapped } from "../fetch-capped";
import { nameShim } from "../render/page";
import { type BrowserEnv, withPage } from "./browser";
import { riveRuntimeSource, runtimeInstallScript, runtimeOrigin } from "./embeds";
import { ToolError } from "./results";

// place_rive's file, before the call reaches the page (embed-tools.ts): the .riv from wherever the agent gave it
// (base64, an upload of this file, or an https URL), checked (20 MB, its first bytes), stored with the file's uploads
// against the workspace's storage, and read by the renderer for its artboards, state machines and inputs.

const KEY = /^assets\/([\w-]+)\/[a-f0-9]{24}\.riv$/;

/** What the call gave for the file: exactly one of file, asset and url. */
export type RiveSource = { file?: unknown; asset?: unknown; url?: unknown };

/** The bytes of a base64 string or a data: URL. */
export function decodeRiveData(value: string): Uint8Array {
  const body = value
    .trim()
    .replace(/^data:[\w/+.-]*(?:;[\w=-]+)*;base64,/i, "")
    .replace(/\s+/g, "");
  if (!body || !/^[A-Za-z0-9+/]*={0,2}$/.test(body)) throw new ToolError("file isn't valid base64.");
  // Base64 is 4 characters for 3 bytes: refuse a body past the cap before decoding it.
  if ((body.length / 4) * 3 > MAX_RIVE_BYTES + 3) throw new ToolError("Rive files can be up to 20 MB.");
  return Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
}

/** Why bytes can't be placed as a Rive file, or null. */
export function riveBytesProblem(bytes: Uint8Array): string | null {
  if (bytes.byteLength > MAX_RIVE_BYTES) return "Rive files can be up to 20 MB.";
  if (!bytes.byteLength) return "The Rive file is empty.";
  return riveFileProblem(bytes.subarray(0, 16));
}

/**
 * Fetches a .riv from a public https URL, following up to three redirects, each checked by `mayFetch` (no hosts
 * inside the deployment's network: render/network.ts mayLoad, in the Node action), and no more than 20 MB read.
 */
export function fetchRive(
  url: string,
  mayFetch: (url: string) => Promise<boolean>,
  fetcher: typeof fetch = fetch,
): Promise<Uint8Array> {
  return fetchCapped(url, {
    mayFetch,
    fetcher,
    maxBytes: MAX_RIVE_BYTES,
    tooLarge: "Rive files can be up to 20 MB.",
    fail: (message) => {
      throw new ToolError(message);
    },
  });
}

export type RiveHost = {
  /** Stores bytes with the file's uploads, checked again and counted against storage; answers the asset URL. */
  store(bytes: Uint8Array): Promise<string>;
  /** An upload's bytes by its URL, "missing" when nothing is stored there, null when it isn't an upload. */
  read(url: string): Promise<{ bytes: Uint8Array } | "missing" | null>;
  /** Whether a URL is one the server may fetch (public internet only). Absent: URLs can't be fetched here. */
  mayFetch?: (url: string) => Promise<boolean>;
  fetcher?: typeof fetch;
};

/**
 * The asset a place_rive call plays, stored with `fileId` when it came as bytes or a URL. An `asset` must be one of
 * this file's own .riv uploads. Throws ToolErrors that say what to fix.
 */
export async function resolveRive(
  fileId: string,
  source: RiveSource,
  host: RiveHost,
): Promise<{ asset: string; stored: boolean; name?: string }> {
  const given = (["file", "asset", "url"] as const).filter(
    (key) => typeof source[key] === "string" && (source[key] as string).trim(),
  );
  if (given.length !== 1) throw new ToolError("Give the .riv as one of file (base64), asset or url.");
  if (given[0] === "asset") {
    const value = String(source.asset).trim();
    const key = KEY.test(value) ? value : assetKeyFromUrl(value);
    const owner = key ? KEY.exec(key)?.[1] : null;
    if (!key || !owner) throw new ToolError("asset must be an uploaded .riv's URL or key (assets/<fileId>/<id>.riv).");
    if (owner !== fileId) throw new ToolError("asset must be one of this file's uploads.");
    const url = KEY.test(value) ? assetUrl(key) : value;
    const found = await host.read(url);
    if (!found || found === "missing") throw new ToolError(`Nothing is stored at ${value}.`);
    const problem = riveBytesProblem(found.bytes);
    if (problem) throw new ToolError(problem);
    return { asset: url, stored: false };
  }
  if (given[0] === "url" && !host.mayFetch) throw new ToolError("This server can't fetch URLs. Give the file instead.");
  const bytes =
    given[0] === "file"
      ? decodeRiveData(String(source.file))
      : await fetchRive(String(source.url).trim(), host.mayFetch as (url: string) => Promise<boolean>, host.fetcher);
  const problem = riveBytesProblem(bytes);
  if (problem) throw new ToolError(problem);
  // Named before it is stored: a URL whose name isn't valid percent-encoding just goes unnamed.
  let name = "";
  if (given[0] === "url") {
    const last = new URL(String(source.url).trim()).pathname.split("/").pop() ?? "";
    try {
      name = decodeURIComponent(last);
    } catch {
      name = "";
    }
  }
  const asset = await host.store(bytes);
  return { asset, stored: true, ...(name.endsWith(".riv") ? { name: name.slice(0, 120) } : {}) };
}

/** Runs in an empty render page with the runtime in it: what the file at `asset` holds. */
async function readContents(read: typeof riveContents, wasm: string, asset: string): Promise<RiveContents> {
  type Runtime = Parameters<typeof riveContents>[0];
  const page = window as unknown as {
    rive: {
      RuntimeLoader: {
        setWasmUrl(url: string): void;
        setWasmFallbackUrl(url: string | null): void;
        setWasmThreadsUrl(url: string | null): void;
        awaitInstance(): Promise<Runtime>;
      };
    };
  };
  page.rive.RuntimeLoader.setWasmUrl(`${wasm}/rive.wasm`);
  page.rive.RuntimeLoader.setWasmFallbackUrl(`${wasm}/rive_fallback.wasm`);
  page.rive.RuntimeLoader.setWasmThreadsUrl(null);
  const runtime = await page.rive.RuntimeLoader.awaitInstance();
  const response = await fetch(asset);
  if (!response.ok) throw new Error(`the Rive file answered ${response.status}`);
  const file = await runtime.load(new Uint8Array(await response.arrayBuffer()), undefined, false);
  try {
    return read(runtime, file);
  } finally {
    file.unref();
  }
}

/** What a stored .riv holds, read by the deployment's renderer with the pinned runtime. */
export async function readRiveContents(
  env: BrowserEnv,
  asset: string,
  origin = runtimeOrigin(),
): Promise<RiveContents> {
  const source = await riveRuntimeSource(origin);
  return withPage(env, async (page) => {
    await page.setContent("<!doctype html><html><head></head><body></body></html>");
    await page.run(runtimeInstallScript(source));
    const code = [readContents.toString(), riveContents.toString()];
    const args = [`${origin}${RIVE_RUNTIME_PATH}`, asset].map((value) => JSON.stringify(value)).join(", ");
    return page.evaluate<RiveContents>(
      `(() => { ${nameShim(code.join("\n"))} return (${code[0]})(${code[1]}, ${args}); })()`,
    );
  });
}

export { RIVE_TYPE };
