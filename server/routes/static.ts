import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { Hono } from "hono";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".riv": "application/x-rive",
  ".splinecode": "application/x-splinecode",
};

const NON_SPA_PREFIXES = ["/api/", "/docs/", "/mcp", "/ws", "/sync", "/health", "/.well-known/"];
const ASSET_EXT_RE =
  /\.(?:js|mjs|cjs|css|map|svg|png|jpe?g|webp|gif|avif|ico|wasm|woff2?|ttf|otf|json|txt|xml|webmanifest|riv|splinecode|mp4|webm|pdf|zip)$/i;

function isBackendPath(pathname: string): boolean {
  return NON_SPA_PREFIXES.some((prefix) => pathname === prefix.replace(/\/$/, "") || pathname.startsWith(prefix));
}

function contentTypeFor(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function cacheControlFor(pathname: string, filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".html" || pathname === "/sw.js") {
    return "no-cache";
  }
  if (pathname.startsWith("/assets/")) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=3600";
}

export function createStaticRoutes(staticDir: string): Hono {
  const app = new Hono();
  const root = resolve(staticDir);
  const indexPath = join(root, "index.html");

  app.get("/*", async (c, next) => {
    const pathname = c.req.path;
    if (isBackendPath(pathname)) {
      return next();
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return c.text("Bad request", 400);
    }
    if (decoded.includes("\0")) {
      return c.text("Bad request", 400);
    }

    const rel = decoded.replace(/^\/+/, "");
    const candidate = rel ? resolve(root, rel) : indexPath;

    if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
      return c.text("Not found", 404);
    }

    let resolvedPath: string | null = null;
    try {
      const info = await stat(candidate);
      if (info.isFile()) {
        resolvedPath = candidate;
      } else if (info.isDirectory()) {
        const dirIndex = join(candidate, "index.html");
        const indexInfo = await stat(dirIndex).catch(() => null);
        if (indexInfo?.isFile()) resolvedPath = dirIndex;
      }
    } catch {
      // Missing file: fall through to SPA fallback unless this was an asset request.
    }

    if (resolvedPath) {
      const body = await readFile(resolvedPath);
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": contentTypeFor(resolvedPath),
          "Cache-Control": cacheControlFor(pathname, resolvedPath),
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (pathname.startsWith("/assets/") || ASSET_EXT_RE.test(pathname)) {
      return c.text("Not found", 404);
    }

    try {
      const html = await readFile(indexPath);
      return new Response(html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return c.text("Not found", 404);
    }
  });

  return app;
}
