import { getSession, type MemberRecord, type TeamRecord } from "../../auth/session.ts";
import { newId } from "../../db/ids.ts";
import { isController, isPaused } from "../context.ts";
import { forbidden, refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

export const workspacesModule: Record<string, RpcHandler> = {
  mine(ctx) {
    const session = ctx.sessionToken ? getSession(ctx.db, ctx.sessionToken) : null;
    if (!session) return { workspaces: [], invites: [], controller: false };

    const memberships = ctx.db.all<MemberRecord>("SELECT * FROM members WHERE user_id = ? ORDER BY created_at ASC", [
      session.user.id,
    ]);
    const workspaces = [];
    for (const member of memberships) {
      const team = ctx.db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [member.team_id]);
      if (!team) continue;
      workspaces.push({
        teamId: team.id,
        name: team.name,
        role: member.role,
        kind: team.kind,
        paused: isPaused(team),
        pinned: member.pinned === 1,
        current: session.member.id === member.id,
      });
    }

    return {
      workspaces,
      invites: [],
      controller: isController(ctx.db, session.user.id),
    };
  },

  switchTo(ctx, args) {
    const session = ctx.sessionToken ? getSession(ctx.db, ctx.sessionToken) : null;
    if (!session) forbidden();
    const teamId = String(args.teamId ?? "");
    const member = ctx.db.get<MemberRecord>("SELECT * FROM members WHERE user_id = ? AND team_id = ?", [
      session.user.id,
      teamId,
    ]);
    const team = member ? ctx.db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [teamId]) : undefined;
    if (!member || !team) refuse("You're not on that workspace.");

    ctx.db.run(
      "INSERT INTO workspace_choices (user_id, team_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET team_id = excluded.team_id",
      [session.user.id, teamId],
    );
    ctx.events.emit(session.team.id, "workspaces", "auth");
    ctx.events.emit(teamId, "workspaces", "auth");
    return null;
  },

  switchToFile(ctx, args) {
    const session = ctx.sessionToken ? getSession(ctx.db, ctx.sessionToken) : null;
    if (!session) forbidden();
    const fileId = String(args.fileId ?? "");
    const file = ctx.db.get<{ id: string; team_id: string; is_scratchpad: number; owner_id: string | null }>(
      "SELECT id, team_id, is_scratchpad, owner_id FROM files WHERE id = ?",
      [fileId],
    );
    if (!file) return null;
    if (file.is_scratchpad === 1 && file.owner_id !== session.user.id) return null;
    const member = ctx.db.get<MemberRecord>("SELECT * FROM members WHERE user_id = ? AND team_id = ?", [
      session.user.id,
      file.team_id,
    ]);
    if (!member) return null;

    ctx.db.run(
      "INSERT INTO workspace_choices (user_id, team_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET team_id = excluded.team_id",
      [session.user.id, file.team_id],
    );
    ctx.events.emit(session.team.id, "workspaces", "auth");
    ctx.events.emit(file.team_id, "workspaces", "auth");
    return file.team_id;
  },

  leave(ctx, args) {
    const session = ctx.sessionToken ? getSession(ctx.db, ctx.sessionToken) : null;
    if (!session) forbidden();
    const teamId = String(args.teamId ?? "");
    const member = ctx.db.get<MemberRecord>("SELECT * FROM members WHERE user_id = ? AND team_id = ?", [
      session.user.id,
      teamId,
    ]);
    if (!member) refuse("You're not on that workspace.");
    if (member.pinned !== 1) refuse("Ask an admin of the workspace to remove you.");

    ctx.db.transaction(() => {
      ctx.db.run("DELETE FROM members WHERE id = ?", [member.id]);
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, at) VALUES (?, ?, 'org.left', ?, ?, ?)",
        [newId("evt"), teamId, session.user.id, member.name, Date.now()],
      );
      const next = ctx.db.get<{ team_id: string }>(
        "SELECT team_id FROM members WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
        [session.user.id],
      );
      if (next) {
        ctx.db.run(
          "INSERT INTO workspace_choices (user_id, team_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET team_id = excluded.team_id",
          [session.user.id, next.team_id],
        );
      } else {
        ctx.db.run("DELETE FROM workspace_choices WHERE user_id = ?", [session.user.id]);
      }
    });

    ctx.events.emit(teamId, "members", "workspaces", "auth");
    return null;
  },
};
