import { randomBytes } from "node:crypto";
import {
  MAX_RIVE_BYTES,
  MAX_SPLINE_BYTES,
  RIVE_TYPE,
  riveFileProblem,
  SPLINE_TYPE,
  splineFileProblem,
} from "@straye/doc";

export const ASSET_KEY = /^(assets|thumbnails|exports|fonts)\/[\w-]+\/[a-f0-9]{24}\.[a-z0-9]+$/;

export type AssetKind = "assets" | "thumbnails" | "exports" | "fonts";

export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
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

export const VIDEO_TYPES: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm" };
export const RIVE_TYPES: Record<string, string> = { [RIVE_TYPE]: "riv" };
export const SPLINE_TYPES: Record<string, string> = { [SPLINE_TYPE]: "splinecode" };
export const THUMBNAIL_TYPES: Record<string, string> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
};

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
  json: "application/json",
  pdf: "application/pdf",
};

export const bareType = (type: string) => type.split(";")[0]?.trim().toLowerCase() ?? "";

export function assetLimit(type: string): { maxBytes: number; tooBig: string } | null {
  if (IMAGE_TYPES[type]) return { maxBytes: MAX_ASSET_BYTES, tooBig: "Images can be up to 25 MB." };
  if (VIDEO_TYPES[type]) return { maxBytes: MAX_VIDEO_BYTES, tooBig: "Videos can be up to 50 MB." };
  if (RIVE_TYPES[type]) return { maxBytes: MAX_RIVE_BYTES, tooBig: "Rive files can be up to 20 MB." };
  if (SPLINE_TYPES[type]) return { maxBytes: MAX_SPLINE_BYTES, tooBig: "Spline scenes can be up to 25 MB." };
  return null;
}

export function sniffVideo(type: string, body: Uint8Array): boolean {
  if (body.length < 12) return false;
  if (type === "video/webm") return body[0] === 0x1a && body[1] === 0x45 && body[2] === 0xdf && body[3] === 0xa3;
  return String.fromCharCode(...body.subarray(4, 8)) === "ftyp";
}

export function sniffRive(head: Uint8Array): string | null {
  return riveFileProblem(head);
}

export function sniffSpline(head: Uint8Array): string | null {
  return splineFileProblem(head);
}

export function newAssetKey(kind: AssetKind, owner: string, extension: string): string {
  const hex = randomBytes(12).toString("hex");
  return `${kind}/${owner}/${hex}.${extension}`;
}

export function assetUrl(key: string): string {
  return `/assets/${key.split("/").map(encodeURIComponent).join("/")}`;
}

export function assetKeyFromUrl(url: string, extraBases: string[] = []): string | null {
  const value = url.trim();
  let rest: string | null = null;
  for (const base of extraBases) {
    const clean = base.replace(/\/+$/, "");
    if (clean && value.startsWith(`${clean}/`)) {
      rest = value.slice(clean.length + 1);
      break;
    }
  }
  if (rest === null && value.startsWith("/assets/")) {
    rest = value.slice("/assets/".length);
  }
  if (rest === null) {
    try {
      const parsed = new URL(value);
      if (parsed.pathname.startsWith("/assets/")) {
        rest = parsed.pathname.slice("/assets/".length);
      }
    } catch {
      // Not a full URL.
    }
  }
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
