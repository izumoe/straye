import { Hono } from "hono";
import type { BlobStore } from "../blobs/types.ts";

const ASSET_KEY = /^(assets|thumbnails|exports|fonts)\/[\w-]+\/[a-f0-9]{24}\.[a-z0-9]+$/;

const CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  riv: "application/x-rive",
  splinecode: "application/x-splinecode",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
  json: "application/json",
  pdf: "application/pdf",
};

const MAX_CHUNK = 8 * 1024 * 1024;
const MAX_WHOLE = 16 * 1024 * 1024;

function byteRange(
  header: string | undefined,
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

export function createAssetRoutes(blobs: BlobStore, options?: { fallthrough?: boolean }): Hono {
  const app = new Hono();
  const cors = { "Access-Control-Allow-Origin": "*", "Timing-Allow-Origin": "*" };

  app.options(
    "/*",
    () =>
      new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Range, If-None-Match",
          "Access-Control-Max-Age": "86400",
        },
      }),
  );

  app.get("/*", async (c, next) => {
    const rawPath = c.req.path.replace(/^\/assets\//, "").replace(/^\/+/, "");
    let key: string;
    try {
      key = decodeURIComponent(rawPath);
    } catch {
      if (options?.fallthrough) return next();
      return c.json({ ok: false, error: "Not found." }, 404, cors);
    }
    if (!ASSET_KEY.test(key)) {
      if (options?.fallthrough) return next();
      return c.json({ ok: false, error: "Not found." }, 404, cors);
    }
    const stored = await blobs.get(key);
    if (!stored) {
      return c.json({ ok: false, error: "Not found." }, 404, cors);
    }

    const isExport = key.startsWith("exports/");
    const extension = key.slice(key.lastIndexOf(".") + 1);
    const video = extension === "mp4" || extension === "webm";
    const etag = `"${key.slice(key.lastIndexOf("/") + 1)}"`;

    const headers = new Headers({
      ...cors,
      "Content-Type":
        (isExport ? stored.contentType : CONTENT_TYPES[extension]) ??
        CONTENT_TYPES[extension] ??
        "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cache-Control": isExport ? "private, no-store" : "public, max-age=31536000, immutable",
      ETag: etag,
    });
    if (isExport) {
      headers.set(
        "Content-Disposition",
        `attachment; filename="${(stored.meta.fileName ?? `export.${extension}`).replace(/["\\\r\n]/g, "")}"`,
      );
    }
    if (video) headers.set("Accept-Ranges", "bytes");
    if (!isExport && c.req.header("if-none-match") === etag) {
      return new Response(null, { status: 304, headers });
    }

    const wanted = video ? byteRange(c.req.header("range"), stored.size) : null;
    if (wanted === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${stored.size}`);
      return new Response(null, { status: 416, headers });
    }

    if (wanted || (video && stored.size > MAX_WHOLE)) {
      const offset = wanted?.offset ?? 0;
      const length = Math.min(wanted?.length ?? stored.size, MAX_CHUNK);
      const slice = await stored.range(offset, length);
      headers.set("Content-Range", `bytes ${offset}-${offset + slice.byteLength - 1}/${stored.size}`);
      headers.set("Content-Length", String(slice.byteLength));
      return new Response(new Blob([slice.slice().buffer as ArrayBuffer]), { status: 206, headers });
    }

    if (stored.size > MAX_WHOLE) {
      const direct = await blobs.url(key, { expiresIn: 3600 });
      if (direct) {
        return new Response(null, {
          status: 302,
          headers: { ...cors, Location: direct, "Cache-Control": "private, max-age=600" },
        });
      }
    }

    const body = await stored.bytes();
    return new Response(new Blob([body.slice().buffer as ArrayBuffer]), { status: 200, headers });
  });

  return app;
}
