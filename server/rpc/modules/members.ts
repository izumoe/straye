import type { MemberRecord, Role } from "../../auth/session.ts";
import { newId } from "../../db/ids.ts";
import type { Db } from "../../db/types.ts";
import { isController, requireRole } from "../context.ts";
import { refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

const SEEN_EVERY = 60_000;
const RANK: Record<Role, number> = { admin: 0, editor: 1, viewer: 2, guest: 3 };
const VALID_ROLES = new Set<Role>(["admin", "editor", "viewer", "guest"]);

function markSeen(db: Db, member: MemberRecord): void {
  const now = Date.now();
  if (now - member.last_seen_at <= SEEN_EVERY) return;
  db.run("UPDATE members SET last_seen_at = ? WHERE id = ?", [now, member.id]);
}

function ensureScratchpadRow(db: Db, teamId: string, userId: string): void {
  const existing = db.get<{ id: string }>(
    "SELECT id FROM files WHERE owner_id = ? AND team_id = ? AND is_scratchpad = 1 LIMIT 1",
    [userId, teamId],
  );
  if (existing) return;
  const now = Date.now();
  db.run(
    "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, owner_id, access, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, 'team', ?)",
    [newId("file"), teamId, "Scratchpad", userId, now, userId, now],
  );
}

function loadTeammate(db: Db, teamId: string, userId: string, memberId: string): MemberRecord {
  const member = db.get<MemberRecord>("SELECT * FROM members WHERE id = ?", [memberId]);
  if (!member || member.team_id !== teamId) refuse("They're no longer on the team.");
  if (member.pinned === 1 && !isController(db, userId)) {
    refuse(`${member.name} is here for the team that manages this workspace. Only that team can change it.`);
  }
  return member;
}

export const membersModule: Record<string, RpcHandler> = {
  list(ctx) {
    const access = requireRole(ctx, "viewer");
    const rows = ctx.db.all<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND role != 'guest'", [
      access.team.id,
    ]);
    rows.sort((a, b) => RANK[a.role] - RANK[b.role] || a.name.localeCompare(b.name));
    return rows.map((member) => ({
      _id: member.id,
      userId: member.user_id,
      name: member.name,
      email: member.email,
      role: member.role,
      lastSeenAt: member.last_seen_at,
      isMe: member.user_id === access.userId,
      pinned: member.pinned === 1,
    }));
  },

  mentionable(ctx) {
    const access = requireRole(ctx, "guest");
    const rows = ctx.db.all<MemberRecord>("SELECT * FROM members WHERE team_id = ?", [access.team.id]);
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return rows.map((member) => ({
      userId: member.user_id,
      name: member.name,
      guest: member.role === "guest",
    }));
  },

  seen(ctx) {
    const access = requireRole(ctx, "guest");
    markSeen(ctx.db, access.member);
    return null;
  },

  touch(ctx) {
    const access = requireRole(ctx, "guest");
    markSeen(ctx.db, access.member);
    if (access.member.role !== "guest") {
      ensureScratchpadRow(ctx.db, access.team.id, access.userId);
    }
    return null;
  },

  changeRole(ctx, args) {
    const access = requireRole(ctx, "admin");
    const memberId = String(args.memberId ?? "");
    const nextRole = args.role as Role;
    if (!VALID_ROLES.has(nextRole)) refuse("Invalid role.");

    const member = loadTeammate(ctx.db, access.team.id, access.userId, memberId);
    if (member.role === nextRole) return null;
    if (member.user_id === access.userId) {
      refuse("You cannot demote yourself. Add another admin first if you need to change your role.");
    }

    if (member.role === "admin") {
      const admins = ctx.db.all<{ id: string }>("SELECT id FROM members WHERE team_id = ? AND role = 'admin'", [
        access.team.id,
      ]);
      if (admins.length <= 1) refuse("You're the last admin.");
    }

    if (member.role === "guest" && nextRole !== "guest" && access.team.seat_limit !== null) {
      const seated = ctx.db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM members WHERE team_id = ? AND role != 'guest' AND pinned = 0",
        [access.team.id],
      );
      if ((seated?.count ?? 0) >= access.team.seat_limit) {
        refuse(`${access.team.name} has used all ${access.team.seat_limit} of its seats.`);
      }
    }

    ctx.db.transaction(() => {
      ctx.db.run("UPDATE members SET role = ? WHERE id = ?", [nextRole, member.id]);
      if (member.role === "guest" && nextRole !== "guest") {
        ctx.db.run("DELETE FROM grants WHERE team_id = ? AND user_id = ?", [access.team.id, member.user_id]);
      }
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, detail, at) VALUES (?, ?, 'member.role_changed', ?, ?, ?, ?, ?)",
        [newId("evt"), access.team.id, access.userId, access.member.name, member.name, nextRole, Date.now()],
      );
    });

    ctx.events.emit(access.team.id, "members", "guests", "auth");
    return null;
  },

  remove(ctx, args) {
    const access = requireRole(ctx, "admin");
    const memberId = String(args.memberId ?? "");
    const member = loadTeammate(ctx.db, access.team.id, access.userId, memberId);
    if (member.user_id === access.userId) refuse("You can't remove yourself from the team.");

    if (member.role === "admin") {
      const admins = ctx.db.all<{ id: string }>("SELECT id FROM members WHERE team_id = ? AND role = 'admin'", [
        access.team.id,
      ]);
      if (admins.length <= 1) refuse("You're the last admin.");
    }

    ctx.db.transaction(() => {
      const now = Date.now();
      ctx.db.run("DELETE FROM members WHERE id = ?", [member.id]);
      ctx.db.run("DELETE FROM grants WHERE team_id = ? AND user_id = ?", [access.team.id, member.user_id]);
      ctx.db.run("UPDATE invites SET revoked_at = ? WHERE team_id = ? AND LOWER(email) = ? AND revoked_at IS NULL", [
        now,
        access.team.id,
        member.email.toLowerCase(),
      ]);
      ctx.db.run("DELETE FROM workspace_choices WHERE user_id = ? AND team_id = ?", [member.user_id, access.team.id]);
      ctx.db.run("DELETE FROM favorites WHERE user_id = ? AND file_id IN (SELECT id FROM files WHERE team_id = ?)", [
        member.user_id,
        access.team.id,
      ]);
      ctx.db.run("DELETE FROM opens WHERE user_id = ? AND team_id = ?", [member.user_id, access.team.id]);
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, at) VALUES (?, ?, 'member.removed', ?, ?, ?, ?)",
        [newId("evt"), access.team.id, access.userId, access.member.name, member.name, now],
      );
    });

    ctx.events.emit(access.team.id, "members", "guests", "workspaces", "auth");
    return null;
  },
};
