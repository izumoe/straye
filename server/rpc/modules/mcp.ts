import { requireFile, requireRole } from "../context.ts";
import type { RpcHandler } from "../router.ts";

export const mcpModule: Record<string, RpcHandler> = {
  focus(ctx, args) {
    const access = requireRole(ctx, "guest");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const pageId = typeof args.pageId === "string" ? args.pageId : null;
    const selection = Array.isArray(args.selection) ? args.selection.map(String).slice(0, 200) : [];

    ctx.db.run(
      "INSERT INTO editor_focus (user_id, team_id, file_id, page_id, selection_json, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET team_id = excluded.team_id, file_id = excluded.file_id, page_id = excluded.page_id, selection_json = excluded.selection_json, at = excluded.at",
      [access.userId, access.team.id, file.id, pageId, JSON.stringify(selection), Date.now()],
    );
    return null;
  },
};
