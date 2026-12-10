import { requireFile, requireRole } from "../context.ts";
import type { RpcHandler } from "../router.ts";

export const favoritesModule: Record<string, RpcHandler> = {
  list(ctx) {
    const access = requireRole(ctx, "viewer");
    const rows = ctx.db.all<{ file_id: string; name: string }>(
      "SELECT f.id AS file_id, f.name FROM favorites fav JOIN files f ON f.id = fav.file_id WHERE fav.user_id = ? AND f.team_id = ? AND f.archived_at IS NULL",
      [access.userId, access.team.id],
    );
    return rows.map((row) => ({ fileId: row.file_id, name: row.name }));
  },

  toggle(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const fileId = String(args.fileId ?? "");
    requireFile(ctx, access, fileId);
    const existing = ctx.db.get<{ file_id: string }>(
      "SELECT file_id FROM favorites WHERE user_id = ? AND file_id = ?",
      [access.userId, fileId],
    );
    if (existing) {
      ctx.db.run("DELETE FROM favorites WHERE user_id = ? AND file_id = ?", [access.userId, fileId]);
      ctx.events.emit(access.team.id, "favorites", "files");
      return false;
    }
    ctx.db.run("INSERT INTO favorites (user_id, file_id) VALUES (?, ?)", [access.userId, fileId]);
    ctx.events.emit(access.team.id, "favorites", "files");
    return true;
  },
};
