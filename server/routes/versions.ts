import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { MANIFEST_FORMAT } from "../../src/lib/server/version-manifest.ts";
import { readSessionTokenFromHeaders } from "../auth/routes.ts";
import { SESSION_COOKIE } from "../auth/session.ts";
import type { BlobStore } from "../blobs/types.ts";
import type { Db } from "../db/types.ts";
import { authenticateDocAccess } from "../sync/access.ts";

export function createVersionRoutes(deps: { db: Db; blobs: BlobStore; roomSecret: string }): Hono {
  const app = new Hono();

  app.get("/", async (c) => {
    const key = c.req.query("key") ?? "";
    const page = c.req.query("page");
    const match = /^snapshots\/([^/]+)\/\d+-[a-f0-9]{16}\.json$/.exec(key);
    if (!match?.[1]) return c.json({ ok: false, error: "Not found." }, 404);
    const fileId = match[1];

    const token =
      getCookie(c, SESSION_COOKIE) ??
      readSessionTokenFromHeaders(c.req.header("cookie"), c.req.header("authorization"));
    try {
      authenticateDocAccess(deps.db, { sessionToken: token, fileId, roomSecret: deps.roomSecret });
    } catch {
      return c.json({ ok: false, error: "Not allowed." }, 401);
    }

    const stored = await deps.blobs.get(key);
    if (!stored) return c.json({ ok: false, error: "That version is gone." }, 404);

    const headers = {
      "Content-Type": "application/json",
      "Cache-Control": "private, max-age=31536000, immutable",
    };
    const body = await stored.bytes();
    if (page === undefined) {
      return new Response(new Blob([body.slice().buffer as ArrayBuffer]), { status: 200, headers });
    }

    if (stored.meta.format !== MANIFEST_FORMAT) {
      return c.json({ ok: false, error: "That version holds the whole file: open it without a page." }, 400);
    }

    const manifest = JSON.parse(new TextDecoder().decode(body)) as { pageKeys?: Record<string, string> };
    const pageKey = manifest.pageKeys?.[page];
    const prefix = `snapshots/${fileId}/`;
    if (!pageKey?.startsWith(`${prefix}pages/`)) {
      return c.json({ ok: false, error: "That page isn't in this version." }, 404);
    }
    const part = await deps.blobs.get(pageKey);
    if (!part) return c.json({ ok: false, error: "That page of the version is gone." }, 404);
    const partBytes = await part.bytes();
    return new Response(new Blob([partBytes.slice().buffer as ArrayBuffer]), { status: 200, headers });
  });

  return app;
}
