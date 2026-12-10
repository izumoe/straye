import { randomBytes } from "node:crypto";
import type { MemberRecord, TeamRecord } from "../../auth/session.ts";
import { signPublicShareToken } from "../../sync/access.ts";
import { assetUrl, type FileRow, getAccess, isPaused, requireFile, requireRole } from "../context.ts";
import { notAllowed, refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

function effectiveAccess(file: FileRow, team: Pick<TeamRecord, "default_file_access">): "link" | "team" {
  if (file.access) return file.access;
  return file.is_scratchpad === 1 ? "team" : team.default_file_access;
}

function fileBySlug(
  db: { get<T>(sql: string, params?: readonly (string | number | null)[]): T | undefined },
  slug: string,
): { file: FileRow; team: TeamRecord } | null {
  if (!/^[\w]{6,40}$/.test(slug)) return null;
  const file = db.get<FileRow>("SELECT * FROM files WHERE share_slug = ? AND archived_at IS NULL", [slug]);
  if (!file) return null;
  const team = db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [file.team_id]);
  if (!team || isPaused(team)) return null;
  return { file, team };
}

export const sharingModule: Record<string, RpcHandler> = {
  get(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    return {
      access: effectiveAccess(file, access.team),
      slug: file.share_slug ?? null,
      canChange: access.member.role !== "viewer",
      teamName: access.team.name,
    };
  },

  setAccess(ctx, args) {
    const access = requireRole(ctx, "editor");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const next = args.access;
    if (next !== "link" && next !== "team") refuse("Invalid access mode.");
    ctx.db.run("UPDATE files SET access = ? WHERE id = ?", [next, file.id]);
    ctx.events.emit(access.team.id, `sharing:${file.id}`, "files");
    return null;
  },

  link(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    if (file.share_slug) return file.share_slug;
    const slug = randomBytes(9).toString("base64url").replace(/[-_]/g, "x");
    ctx.db.run("UPDATE files SET share_slug = COALESCE(share_slug, ?) WHERE id = ?", [slug, file.id]);
    const updated = ctx.db.get<{ share_slug: string }>("SELECT share_slug FROM files WHERE id = ?", [file.id]);
    ctx.events.emit(access.team.id, `sharing:${file.id}`);
    return updated?.share_slug ?? slug;
  },

  resolve(ctx, args) {
    const slug = String(args.slug ?? "");
    const found = fileBySlug(ctx.db, slug);
    if (!found) return { kind: "missing" };
    const { file, team } = found;
    const access = getAccess(ctx);
    const member = access
      ? ctx.db.get<MemberRecord>("SELECT * FROM members WHERE user_id = ? AND team_id = ?", [access.userId, team.id])
      : undefined;
    const mine = Boolean(member && !isPaused(team) && (file.is_scratchpad === 0 || file.owner_id === access?.userId));
    if (mine) return { kind: "member", fileId: file.id };
    if (effectiveAccess(file, team) === "link") return { kind: "public", name: file.name, fileId: file.id };
    return { kind: "private" };
  },

  preview(ctx, args) {
    const slug = String(args.slug ?? "");
    const found = fileBySlug(ctx.db, slug);
    if (!found || effectiveAccess(found.file, found.team) !== "link") return null;
    return {
      name: found.file.name,
      teamName: found.team.name,
      thumbnailUrl: found.file.thumbnail_key ? assetUrl(found.file.thumbnail_key) : null,
    };
  },

  publicToken(ctx, args) {
    const slug = String(args.slug ?? "");
    const found = fileBySlug(ctx.db, slug);
    if (!found || effectiveAccess(found.file, found.team) !== "link") {
      notAllowed("This file isn't shared by link any more.");
    }
    const { token, expiresAt } = signPublicShareToken(found.file.id, ctx.roomSecret);
    return { token, role: "viewer" as const, expiresAt, fileId: found.file.id };
  },
};
