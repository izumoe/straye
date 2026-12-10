import type { TeamRecord } from "../../auth/session.ts";
import { cleanName, requireRole } from "../context.ts";
import { refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

export const teamsModule: Record<string, RpcHandler> = {
  get(ctx) {
    const access = requireRole(ctx, "viewer");
    const controller = access.team.managed_by
      ? ctx.db.get<TeamRecord>("SELECT name FROM teams WHERE id = ?", [access.team.managed_by])
      : undefined;
    return {
      _id: access.team.id,
      name: access.team.name,
      defaultFileAccess: access.team.default_file_access,
      kind: access.team.kind,
      managedBy: controller?.name ?? null,
    };
  },

  update(ctx, args) {
    const access = requireRole(ctx, "admin");
    const updates: string[] = [];
    const params: (string | number)[] = [];

    if (args.name !== undefined) {
      const name = cleanName(String(args.name), 60);
      if (!name) refuse("Give the team a name.");
      updates.push("name = ?");
      params.push(name);
    }

    if (args.defaultFileAccess !== undefined) {
      const val = args.defaultFileAccess;
      if (val !== "link" && val !== "team") refuse("Invalid defaultFileAccess.");
      updates.push("default_file_access = ?");
      params.push(val);
    }

    if (updates.length > 0) {
      params.push(access.team.id);
      ctx.db.run(`UPDATE teams SET ${updates.join(", ")} WHERE id = ?`, params);
      ctx.events.emit(access.team.id, "teams", "auth", "workspaces");
    }
    return null;
  },

  async remove(ctx, args) {
    const access = requireRole(ctx, "admin");
    const team = access.team;
    if (team.kind === "client") refuse("The managing team deletes organisations, from its Organisations page.");
    if (String(args.confirmName ?? "").trim() !== team.name) refuse("Type the team name exactly to delete it.");

    const files = ctx.db.all<{ id: string }>("SELECT id FROM files WHERE team_id = ?", [team.id]);
    for (const file of files) {
      await ctx.blobs.deletePrefix(`assets/${file.id}`);
      await ctx.blobs.deletePrefix(`thumbnails/${file.id}`);
    }
    await ctx.blobs.deletePrefix(`fonts/${team.id}`);

    ctx.db.run("DELETE FROM teams WHERE id = ?", [team.id]);
    ctx.events.emit(team.id, "teams", "auth", "workspaces");
    return null;
  },
};
