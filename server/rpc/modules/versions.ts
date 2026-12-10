import { requireFile, requireRole } from "../context.ts";
import { refuse } from "../errors.ts";
import { createPersonResolver } from "../people.ts";
import type { RpcHandler } from "../router.ts";

const MAX_LISTED = 200;

interface VersionRow {
  id: string;
  file_id: string;
  team_id: string;
  blob_key: string;
  created_at: number;
  created_by_json: string;
  edits: number;
  name: string | null;
  named_by: string | null;
}

function parseUsers(json: string): string[] {
  try {
    return JSON.parse(json) as string[];
  } catch {
    return [];
  }
}

export const versionsModule: Record<string, RpcHandler> = {
  list(ctx, args) {
    const access = requireRole(ctx, "guest");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const rows = ctx.db.all<VersionRow>("SELECT * FROM versions WHERE file_id = ? ORDER BY created_at DESC LIMIT ?", [
      file.id,
      MAX_LISTED,
    ]);
    const who = createPersonResolver(ctx.db, file.team_id, { hideEmails: access.member.role === "guest" });

    return rows.map((row) => ({
      _id: row.id,
      key: row.blob_key,
      createdAt: row.created_at,
      name: row.name ?? null,
      namedBy: row.named_by ? who(row.named_by) : null,
      createdBy: parseUsers(row.created_by_json).map(who),
      edits: row.edits,
    }));
  },

  rename(ctx, args) {
    const access = requireRole(ctx, "editor");
    const versionId = String(args.versionId ?? "");
    const row = ctx.db.get<VersionRow>("SELECT * FROM versions WHERE id = ?", [versionId]);
    if (!row) refuse("That version no longer exists.");
    requireFile(ctx, access, row.file_id);

    const clean = String(args.name ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    if (clean) {
      ctx.db.run("UPDATE versions SET name = ?, named_by = ? WHERE id = ?", [clean, access.userId, row.id]);
    } else {
      ctx.db.run("UPDATE versions SET name = NULL, named_by = NULL WHERE id = ?", [row.id]);
    }
    ctx.events.emit(access.team.id, `versions:${row.file_id}`);
    return null;
  },
};
