import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { readSessionTokenFromHeaders } from "../auth/routes.ts";
import { getSession, SESSION_COOKIE } from "../auth/session.ts";
import type { BlobStore } from "../blobs/types.ts";
import { newId } from "../db/ids.ts";
import type { Db } from "../db/types.ts";
import {
  assetLimit,
  assetUrl,
  bareType,
  IMAGE_TYPES,
  MAX_THUMBNAIL_BYTES,
  newAssetKey,
  RIVE_TYPES,
  sniffRive,
  sniffVideo,
  THUMBNAIL_TYPES,
  VIDEO_TYPES,
} from "../lib/assets.ts";
import { clampWeight, cleanFamily, FONT_TYPES, MAX_FONT_BYTES, sniffFontFormat } from "../lib/fontMeta.ts";
import { type FileRow, featureOn, hasRole, pausedFor } from "../rpc/context.ts";
import type { EventBus } from "../rpc/events.ts";
import { hasGuestGrant } from "../sync/access.ts";

export interface UploadRoutesDeps {
  db: Db;
  blobs: BlobStore;
  events: EventBus;
}

export function createUploadRoutes(deps: UploadRoutesDeps): Hono {
  const app = new Hono();

  function requireEditor(c: {
    req: { header(name: string): string | undefined };
  }):
    | { ok: true; session: NonNullable<ReturnType<typeof getSession>> }
    | { ok: false; error: { status: 401 | 403; message: string } } {
    const token =
      getCookie(c as never, SESSION_COOKIE) ??
      readSessionTokenFromHeaders(c.req.header("cookie"), c.req.header("authorization"));
    const session = token ? getSession(deps.db, token) : null;
    if (!session) return { ok: false, error: cError(401, "Sign in to Nollie to continue.") };
    if (pausedFor(session.member, session.team)) {
      return { ok: false, error: cError(403, `${session.team.name} is paused.`) };
    }
    if (!hasRole(session.member.role, "editor")) {
      return { ok: false, error: cError(403, "Viewers can open files but not change them.") };
    }
    return { ok: true, session };
  }

  app.post("/asset", async (c) => {
    const auth = requireEditor(c);
    if (!auth.ok) return c.json({ ok: false, error: auth.error.message }, auth.error.status);
    const { session } = auth;

    let fileId = "";
    let kind: "asset" | "thumbnail" = "asset";
    let declaredType = "";
    let bytes: Uint8Array;
    let format = 1;

    const ct = c.req.header("content-type") ?? "";
    if (ct.includes("multipart/form-data")) {
      const form = await c.req.formData();
      const uploaded = form.get("file");
      if (!(uploaded instanceof File)) return c.json({ ok: false, error: "Missing file." }, 400);
      fileId = String(form.get("fileId") ?? "");
      kind = form.get("kind") === "thumbnail" ? "thumbnail" : "asset";
      declaredType = bareType(String(form.get("type") || uploaded.type));
      if (form.get("format") !== null) format = Number(form.get("format")) || 1;
      bytes = new Uint8Array(await uploaded.arrayBuffer());
    } else {
      fileId = c.req.header("x-file-id") ?? c.req.query("fileId") ?? "";
      kind = (c.req.header("x-upload-kind") ?? c.req.query("kind")) === "thumbnail" ? "thumbnail" : "asset";
      declaredType = bareType(ct);
      if (c.req.query("format")) format = Number(c.req.query("format")) || 1;
      bytes = new Uint8Array(await c.req.arrayBuffer());
    }

    const file = deps.db.get<FileRow>("SELECT * FROM files WHERE id = ?", [fileId]);
    if (
      !file ||
      file.team_id !== session.team.id ||
      (file.is_scratchpad === 1 && file.owner_id !== session.user.id) ||
      (session.member.role === "guest" && !hasGuestGrant(deps.db, session.team.id, session.user.id, file))
    ) {
      return c.json({ ok: false, error: "That file no longer exists." }, 404);
    }

    const extension =
      kind === "thumbnail"
        ? THUMBNAIL_TYPES[declaredType]
        : (IMAGE_TYPES[declaredType] ?? VIDEO_TYPES[declaredType] ?? RIVE_TYPES[declaredType]);
    if (!extension) {
      return c.json(
        {
          ok: false,
          error:
            kind === "thumbnail"
              ? "Thumbnails must be WebP, PNG or JPEG."
              : "That isn't an image, video or Rive file Nollie can place.",
        },
        400,
      );
    }

    const limit =
      kind === "thumbnail"
        ? { maxBytes: MAX_THUMBNAIL_BYTES, tooBig: "Thumbnails can be up to 2 MB." }
        : assetLimit(declaredType);
    if (limit && bytes.byteLength > limit.maxBytes) {
      return c.json({ ok: false, error: limit.tooBig }, 400);
    }
    if (VIDEO_TYPES[declaredType] && !sniffVideo(declaredType, bytes)) {
      return c.json({ ok: false, error: `That file isn't a playable ${extension.toUpperCase()} video.` }, 400);
    }
    if (RIVE_TYPES[declaredType]) {
      const problem = sniffRive(bytes);
      if (problem) return c.json({ ok: false, error: problem }, 400);
    }

    const key = newAssetKey(kind === "thumbnail" ? "thumbnails" : "assets", file.id, extension);
    await deps.blobs.put(key, bytes, {
      contentType: declaredType,
      meta: { fileId: file.id, uploadedBy: session.user.id },
    });

    if (kind === "thumbnail") {
      const prev = file.thumbnail_key;
      deps.db.run("UPDATE files SET thumbnail_key = ?, thumbnail_at = ?, thumbnail_format = ? WHERE id = ?", [
        key,
        Date.now(),
        format,
        file.id,
      ]);
      if (prev && prev !== key && prev.startsWith(`thumbnails/${file.id}/`)) {
        await deps.blobs.delete(prev);
      }
      deps.events.emit(session.team.id, "files");
    }

    return c.json({ ok: true, data: { key, url: assetUrl(key) } });
  });

  app.post("/font", async (c) => {
    const auth = requireEditor(c);
    if (!auth.ok) return c.json({ ok: false, error: auth.error.message }, auth.error.status);
    const { session } = auth;
    if (!featureOn(session.team, "fontUploads") && session.member.pinned !== 1) {
      return c.json(
        {
          ok: false,
          error: "Font uploads are off for this workspace. Ask the team that manages this workspace to turn them on.",
        },
        403,
      );
    }

    const form = await c.req.formData().catch(() => null);
    if (!form) return c.json({ ok: false, error: "Expected multipart form data." }, 400);
    const uploaded = form.get("file");
    if (!(uploaded instanceof File)) return c.json({ ok: false, error: "Missing font file." }, 400);

    const bytes = new Uint8Array(await uploaded.arrayBuffer());
    if (bytes.byteLength > MAX_FONT_BYTES) {
      return c.json({ ok: false, error: "Fonts can be up to 10 MB." }, 400);
    }
    const format = sniffFontFormat(bytes);
    if (!format) {
      return c.json({ ok: false, error: "That isn't a font Nollie can use (WOFF2, WOFF, TTF or OTF)." }, 400);
    }

    const family = cleanFamily(String(form.get("family") ?? ""));
    if (!family) return c.json({ ok: false, error: "The font needs a family name." }, 400);
    const weight = clampWeight(Number(form.get("weight") ?? 400));
    const style = form.get("style") === "italic" ? "italic" : "normal";
    const fileName = String(form.get("fileName") || uploaded.name || `font.${format}`).slice(0, 120);

    const key = newAssetKey("fonts", session.team.id, format);
    await deps.blobs.put(key, bytes, {
      contentType: FONT_TYPES[format],
      meta: { teamId: session.team.id, uploadedBy: session.user.id },
    });

    const existing = deps.db.get<{ id: string; blob_key: string }>(
      "SELECT id, blob_key FROM fonts WHERE team_id = ? AND family = ? AND weight = ? AND style = ?",
      [session.team.id, family, weight, style],
    );
    const now = Date.now();
    let id: string;
    if (existing) {
      id = existing.id;
      deps.db.run(
        "UPDATE fonts SET blob_key = ?, format = ?, file_name = ?, size = ?, uploaded_by = ?, created_at = ? WHERE id = ?",
        [key, format, fileName, bytes.byteLength, session.user.id, now, id],
      );
      if (existing.blob_key !== key) await deps.blobs.delete(existing.blob_key);
    } else {
      id = newId("fnt");
      deps.db.run(
        "INSERT INTO fonts (id, team_id, family, weight, style, blob_key, format, file_name, size, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [id, session.team.id, family, weight, style, key, format, fileName, bytes.byteLength, session.user.id, now],
      );
    }

    deps.events.emit(session.team.id, "fonts");
    return c.json({ ok: true, data: { id, key, url: assetUrl(key) } });
  });

  return app;
}

function cError(status: 401 | 403, message: string) {
  return { status, message };
}
