import {
  MAX_RIVE_BYTES,
  MAX_SPLINE_BYTES,
  RIVE_TYPE,
  riveFileProblem,
  SPLINE_TYPE,
  splineFileProblem,
} from "@straye/doc";

// Stored files people and agents see by URL: uploaded images, clips, Rive files and kept Spline scenes
// (assets/<fileId>/), dashboard thumbnails (thumbnails/<fileId>/), team fonts (fonts/<teamId>/) and MCP exports
// (exports/<fileId>/).

/** A stored file's key: its kind, the file or team it belongs to, a random part and an extension. */
export const ASSET_KEY = /^(assets|thumbnails|exports|fonts)\/[\w-]+\/[a-f0-9]{24}\.[a-z0-9]+$/;

export type AssetKind = "assets" | "thumbnails" | "exports" | "fonts";

/** A 25 MB per-image limit. */
export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
/** Video fills (packages/doc video.ts MAX_VIDEO_BYTES). */
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

export const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

/** Video fills (packages/doc video.ts): MP4 or WebM. */
export const VIDEO_TYPES: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm" };

/** Rive embeds (packages/doc embed.ts): a .riv, sent as application/x-rive, up to 20 MB. */
export const RIVE_TYPES: Record<string, string> = { [RIVE_TYPE]: "riv" };
export { MAX_RIVE_BYTES };

/** Why bytes sent as a .riv aren't one the runtime plays (packages/doc riveFileProblem), or null when they are. */
export function sniffRive(head: Uint8Array): string | null {
  return riveFileProblem(head);
}

/** Spline embeds (packages/doc embed.ts): a scene's .splinecode, fetched from its code export, up to 25 MB. */
export const SPLINE_TYPES: Record<string, string> = { [SPLINE_TYPE]: "splinecode" };
export { MAX_SPLINE_BYTES };

/** Why bytes kept as a .splinecode aren't a Spline scene (packages/doc splineFileProblem), or null when they are. */
export function sniffSpline(head: Uint8Array): string | null {
  return splineFileProblem(head);
}

/**
 * The most bytes an asset of `type` may have, and what to say past it: Rive files 20 MB, Spline scenes 25 MB, clips
 * 50 MB, images 25 MB. Null for a type assets don't take.
 */
export function assetLimit(type: string): { bytes: number; message: string } | null {
  if (SPLINE_TYPES[type]) return { bytes: MAX_SPLINE_BYTES, message: "Spline scenes can be up to 25 MB." };
  if (RIVE_TYPES[type]) return { bytes: MAX_RIVE_BYTES, message: "Rive files can be up to 20 MB." };
  if (VIDEO_TYPES[type]) return { bytes: MAX_VIDEO_BYTES, message: "Videos can be up to 50 MB." };
  if (IMAGE_TYPES[type]) return { bytes: MAX_ASSET_BYTES, message: "Images can be up to 25 MB." };
  return null;
}

export const THUMBNAIL_TYPES: Record<string, string> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
};

/** The Content-Type an asset is served with, from its extension (what the upload was checked to be). */
export const CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  riv: RIVE_TYPE,
  splinecode: SPLINE_TYPE,
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
  pdf: "application/pdf",
  zip: "application/zip",
  json: "application/json",
  html: "text/html",
  txt: "text/plain",
};

/** A type without its parameters, lower case: "image/PNG; q=1" is "image/png". */
export function bareType(type: string | null | undefined): string {
  return (type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

/** Whether the first bytes are the container the type claims: an ISO BMFF ftyp box, or WebM's EBML header. */
export function sniffVideo(type: string, body: Uint8Array): boolean {
  if (type === "video/webm") return body[0] === 0x1a && body[1] === 0x45 && body[2] === 0xdf && body[3] === 0xa3;
  return String.fromCharCode(...body.subarray(4, 8)) === "ftyp";
}

/** 24 random hex digits: the unguessable part of a key. */
export function randomPart(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function newAssetKey(kind: AssetKind, owner: string, extension: string): string {
  return `${kind}/${owner}/${randomPart()}.${extension}`;
}

/**
 * A single byte range from a Range header ("bytes=0-", "bytes=100-199", "bytes=-500") for an object of `size`
 * bytes, or null to send it whole. Several ranges aren't asked for by video players, so they get the whole object.
 */
export function byteRange(
  header: string | null,
  size: number,
): { offset: number; length: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match || (match[1] === "" && match[2] === "")) return null;
  let start: number;
  let end: number;
  if (match[1] === "") {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start >= size || end < start) return "unsatisfiable";
  return { offset: start, length: end - start + 1 };
}

type Env = Record<string, string | undefined>;

function readEnv(): { server: Env; browser: Env } {
  const server = typeof process !== "undefined" && process.env ? (process.env as Env) : {};
  let browser: Env = {};
  try {
    browser = (import.meta as unknown as { env?: Env }).env ?? {};
  } catch {
    browser = {};
  }
  return { server, browser };
}

const trimSlash = (value: string | undefined) => value?.trim().replace(/\/+$/, "") || "";

/** Where asset URLs point: the public asset origin when there is one, else the site's /assets route. */
export function assetBase(): string {
  const { server, browser } = readEnv();
  const origin = trimSlash(server.ASSET_ORIGIN) || trimSlash(browser.VITE_ASSET_ORIGIN);
  if (origin) return origin;
  const site =
    trimSlash(server.SITE_URL) ||
    trimSlash(server.CONVEX_SITE_URL) ||
    trimSlash(browser.VITE_SITE_URL) ||
    trimSlash(browser.VITE_CONVEX_SITE_URL);
  return `${site}/assets`;
}

/** Every base an asset URL of this deployment can start with. */
export function assetBases(): string[] {
  const { server, browser } = readEnv();
  const bases = [trimSlash(server.ASSET_ORIGIN), trimSlash(browser.VITE_ASSET_ORIGIN)];
  for (const site of [
    trimSlash(server.SITE_URL),
    trimSlash(server.CONVEX_SITE_URL),
    trimSlash(browser.VITE_SITE_URL),
    trimSlash(browser.VITE_CONVEX_SITE_URL),
  ])
    if (site) bases.push(`${site}/assets`);
  return [...new Set(bases.filter(Boolean))];
}

/** The URL a blob is served at. */
export function assetUrlFor(key: string, backend: "convex" | "r2"): string {
  const { server, browser } = readEnv();
  const origin = trimSlash(server.ASSET_ORIGIN) || trimSlash(browser.VITE_ASSET_ORIGIN);
  const site =
    trimSlash(server.SITE_URL) ||
    trimSlash(server.CONVEX_SITE_URL) ||
    trimSlash(browser.VITE_SITE_URL) ||
    trimSlash(browser.VITE_CONVEX_SITE_URL);
  return assetUrl(key, backend === "r2" && origin ? origin : `${site}/assets`);
}

/** The absolute URL a stored key is served at. */
export function assetUrl(key: string, base = assetBase()): string {
  return `${base.replace(/\/+$/, "")}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * The key behind one of this deployment's asset URLs (from any of `bases`), or null for anything else: a third-party
 * link, a data: URL, a key of the wrong shape. A path on its own (`/assets/<key>`) counts too.
 */
export function assetKeyFromUrl(url: string, bases = assetBases()): string | null {
  const value = url.trim();
  let rest: string | null = null;
  for (const base of bases) {
    if (value.startsWith(`${base}/`)) {
      rest = value.slice(base.length + 1);
      break;
    }
  }
  if (rest === null && value.startsWith("/assets/")) rest = value.slice("/assets/".length);
  if (rest === null) return null;
  const path = rest.split(/[?#]/)[0] ?? "";
  let key: string;
  try {
    key = decodeURIComponent(path);
  } catch {
    return null;
  }
  return ASSET_KEY.test(key) ? key : null;
}
