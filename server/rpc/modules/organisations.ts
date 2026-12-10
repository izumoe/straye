import type { MemberRecord, TeamRecord } from "../../auth/session.ts";
import { newId } from "../../db/ids.ts";
import type { Db } from "../../db/types.ts";
import { type Access, cleanName, featureOn, parseFeatures, type RpcContext, requireRole } from "../context.ts";
import { notAllowed, refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

const DELETE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SEATS = 1000;

function requireController(ctx: RpcContext): Access {
  const access = requireRole(ctx, "admin");
  if (access.team.kind !== "controller") notAllowed("Only managing team admins can do that.");
  return access;
}

function clientTeam(db: Db, controllerTeamId: string, teamId: string): TeamRecord {
  const team = db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [teamId]);
  if (!team || team.kind !== "client" || team.managed_by !== controllerTeamId) {
    refuse("That organisation no longer exists.");
  }
  return team;
}

export const organisationsModule: Record<string, RpcHandler> = {
  list(ctx) {
    const controller = requireController(ctx);
    const clients = ctx.db.all<TeamRecord>(
      "SELECT * FROM teams WHERE managed_by = ? AND kind = 'client' ORDER BY name ASC",
      [controller.team.id],
    );
    return clients.map((team) => {
      const members = ctx.db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM members WHERE team_id = ? AND role != 'guest' AND pinned = 0",
        [team.id],
      );
      const files = ctx.db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM files WHERE team_id = ? AND is_scratchpad = 0 AND archived_at IS NULL",
        [team.id],
      );
      return {
        _id: team.id,
        name: team.name,
        suspendedAt: team.suspended_at,
        deleteAt: team.delete_at,
        seatLimit: team.seat_limit,
        memberCount: members?.count ?? 0,
        fileCount: files?.count ?? 0,
      };
    });
  },

  get(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    return {
      _id: team.id,
      name: team.name,
      suspendedAt: team.suspended_at,
      deleteAt: team.delete_at,
      seatLimit: team.seat_limit,
    };
  },

  create(ctx, args) {
    const controller = requireController(ctx);
    const name = cleanName(String(args.name ?? ""), 60);
    if (!name) refuse("Give the organisation a name.");
    const teamId = newId("team");
    const now = Date.now();
    ctx.db.transaction(() => {
      ctx.db.run(
        "INSERT INTO teams (id, name, default_file_access, kind, managed_by, created_by, is_default, created_at) VALUES (?, ?, 'team', 'client', ?, ?, 0, ?)",
        [teamId, name, controller.team.id, controller.userId, now],
      );
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, at) VALUES (?, ?, 'org.created', ?, ?, ?, ?)",
        [newId("evt"), teamId, controller.userId, controller.member.name, name, now],
      );
    });
    ctx.events.emit(controller.team.id, "organisations");
    return { teamId, name };
  },

  rename(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    const name = cleanName(String(args.name ?? ""), 60);
    if (!name) refuse("Give the organisation a name.");
    if (name === team.name) return null;
    const now = Date.now();
    ctx.db.transaction(() => {
      ctx.db.run("UPDATE teams SET name = ? WHERE id = ?", [name, team.id]);
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, detail, at) VALUES (?, ?, 'org.renamed', ?, ?, ?, ?, ?)",
        [newId("evt"), team.id, controller.userId, controller.member.name, name, team.name, now],
      );
    });
    ctx.events.emit(controller.team.id, "organisations");
    ctx.events.emit(team.id, "teams", "auth", "workspaces");
    return null;
  },

  pause(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    if (team.suspended_at !== null) return null;
    const now = Date.now();
    ctx.db.transaction(() => {
      ctx.db.run("UPDATE teams SET suspended_at = ? WHERE id = ?", [now, team.id]);
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, at) VALUES (?, ?, 'org.paused', ?, ?, ?)",
        [newId("evt"), team.id, controller.userId, controller.member.name, now],
      );
    });
    ctx.events.emit(controller.team.id, "organisations");
    ctx.events.emit(team.id, "auth", "workspaces");
    return null;
  },

  resume(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    if (team.suspended_at === null) return null;
    ctx.db.transaction(() => {
      ctx.db.run("UPDATE teams SET suspended_at = NULL WHERE id = ?", [team.id]);
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, at) VALUES (?, ?, 'org.resumed', ?, ?, ?)",
        [newId("evt"), team.id, controller.userId, controller.member.name, Date.now()],
      );
    });
    ctx.events.emit(controller.team.id, "organisations");
    ctx.events.emit(team.id, "auth", "workspaces");
    return null;
  },

  scheduleDelete(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    if (String(args.confirmName ?? "").trim() !== team.name) {
      refuse("Type the organisation's name exactly to delete it.");
    }
    if (team.delete_at !== null) return team.delete_at;
    const deleteAt = Date.now() + DELETE_GRACE_MS;
    ctx.db.transaction(() => {
      ctx.db.run("UPDATE teams SET delete_at = ? WHERE id = ?", [deleteAt, team.id]);
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, detail, at) VALUES (?, ?, 'org.delete_scheduled', ?, ?, ?, ?)",
        [
          newId("evt"),
          team.id,
          controller.userId,
          controller.member.name,
          new Date(deleteAt).toISOString(),
          Date.now(),
        ],
      );
    });
    ctx.events.emit(controller.team.id, "organisations");
    ctx.events.emit(team.id, "auth", "workspaces");
    return deleteAt;
  },

  cancelDelete(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    if (team.delete_at === null) return null;
    ctx.db.transaction(() => {
      ctx.db.run("UPDATE teams SET delete_at = NULL WHERE id = ?", [team.id]);
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, at) VALUES (?, ?, 'org.delete_cancelled', ?, ?, ?)",
        [newId("evt"), team.id, controller.userId, controller.member.name, Date.now()],
      );
    });
    ctx.events.emit(controller.team.id, "organisations");
    ctx.events.emit(team.id, "auth", "workspaces");
    return null;
  },

  enter(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    const now = Date.now();
    ctx.db.transaction(() => {
      const existing = ctx.db.get<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND user_id = ?", [
        team.id,
        controller.userId,
      ]);
      if (existing) {
        ctx.db.run("UPDATE members SET pinned = 1, role = 'admin' WHERE id = ?", [existing.id]);
      } else {
        ctx.db.run(
          "INSERT INTO members (id, team_id, user_id, email, name, role, pinned, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, 'admin', 1, ?, ?)",
          [newId("mem"), team.id, controller.userId, controller.member.email, controller.member.name, now, now],
        );
        ctx.db.run(
          "INSERT INTO events (id, team_id, kind, actor_id, actor_name, at) VALUES (?, ?, 'org.entered', ?, ?, ?)",
          [newId("evt"), team.id, controller.userId, controller.member.name, now],
        );
      }
      ctx.db.run(
        "INSERT INTO workspace_choices (user_id, team_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET team_id = excluded.team_id",
        [controller.userId, team.id],
      );
    });
    ctx.events.emit(controller.team.id, "workspaces", "auth");
    ctx.events.emit(team.id, "members", "workspaces", "auth");
    return null;
  },

  members(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    const rows = ctx.db.all<MemberRecord>(
      "SELECT * FROM members WHERE team_id = ? AND role != 'guest' ORDER BY name ASC",
      [team.id],
    );
    return rows.map((m) => ({
      _id: m.id,
      userId: m.user_id,
      name: m.name,
      email: m.email,
      role: m.role,
      lastSeenAt: m.last_seen_at,
      isMe: m.user_id === controller.userId,
      pinned: m.pinned === 1,
    }));
  },

  settings(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    const shares = ctx.db.all<{ library_file_id: string | null; font_family: string | null }>(
      "SELECT library_file_id, font_family FROM team_shares WHERE to_team_id = ?",
      [team.id],
    );
    const sharedLibs = new Set(shares.map((s) => s.library_file_id).filter(Boolean));
    const sharedFonts = new Set(shares.map((s) => s.font_family).filter(Boolean));

    const libs = ctx.db.all<{ file_id: string; name: string }>(
      "SELECT l.file_id, f.name FROM libraries l JOIN files f ON f.id = l.file_id WHERE l.team_id = ? AND f.is_scratchpad = 0 ORDER BY f.name ASC",
      [controller.team.id],
    );
    const fontFamilies = ctx.db
      .all<{ family: string }>("SELECT DISTINCT family FROM fonts WHERE team_id = ? ORDER BY family ASC", [
        controller.team.id,
      ])
      .map((r) => ({ family: r.family, shared: sharedFonts.has(r.family) }));

    const seated = ctx.db.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM members WHERE team_id = ? AND role != 'guest' AND pinned = 0",
      [team.id],
    );

    return {
      agents: featureOn(team, "agents"),
      fontUploads: featureOn(team, "fontUploads"),
      seatLimit: team.seat_limit,
      seatsTaken: seated?.count ?? 0,
      libraries: libs.map((l) => ({ fileId: l.file_id, name: l.name, shared: sharedLibs.has(l.file_id) })),
      fontFamilies,
    };
  },

  setFeatures(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    const features = parseFeatures(team.features_json);
    if (typeof args.agents === "boolean") features.agents = args.agents;
    if (typeof args.fontUploads === "boolean") features.fontUploads = args.fontUploads;

    let seatLimit = team.seat_limit;
    if (args.seatLimit !== undefined) {
      if (args.seatLimit === null) seatLimit = null;
      else {
        const num = Number(args.seatLimit);
        if (!Number.isInteger(num) || num < 1 || num > MAX_SEATS) {
          refuse(`A seat limit is a whole number from 1 to ${MAX_SEATS}.`);
        }
        seatLimit = num;
      }
    }

    ctx.db.run("UPDATE teams SET features_json = ?, seat_limit = ? WHERE id = ?", [
      JSON.stringify(features),
      seatLimit,
      team.id,
    ]);
    ctx.events.emit(controller.team.id, "organisations");
    ctx.events.emit(team.id, "auth", "teams");
    return null;
  },

  setShare(ctx, args) {
    const controller = requireController(ctx);
    const team = clientTeam(ctx.db, controller.team.id, String(args.teamId ?? ""));
    const libraryFileId = typeof args.libraryFileId === "string" ? args.libraryFileId : undefined;
    const fontFamily = typeof args.fontFamily === "string" ? args.fontFamily : undefined;
    const shared = Boolean(args.shared);
    if (!libraryFileId === !fontFamily) refuse("Share a library or a font family.");

    if (libraryFileId) {
      const lib = ctx.db.get<{ file_id: string }>("SELECT file_id FROM libraries WHERE file_id = ? AND team_id = ?", [
        libraryFileId,
        controller.team.id,
      ]);
      if (!lib) refuse("That library isn't shared from the managing team any more.");
    }
    if (fontFamily) {
      const font = ctx.db.get<{ id: string }>("SELECT id FROM fonts WHERE team_id = ? AND family = ? LIMIT 1", [
        controller.team.id,
        fontFamily,
      ]);
      if (!font) refuse("That font family isn't shared from the managing team any more.");
    }

    if (shared) {
      const existing = libraryFileId
        ? ctx.db.get<{ id: string }>(
            "SELECT id FROM team_shares WHERE from_team_id = ? AND to_team_id = ? AND library_file_id = ?",
            [controller.team.id, team.id, libraryFileId],
          )
        : ctx.db.get<{ id: string }>(
            "SELECT id FROM team_shares WHERE from_team_id = ? AND to_team_id = ? AND font_family = ?",
            [controller.team.id, team.id, fontFamily ?? null],
          );
      if (!existing) {
        ctx.db.run(
          "INSERT INTO team_shares (id, from_team_id, to_team_id, library_file_id, font_family, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          [newId("shr"), controller.team.id, team.id, libraryFileId ?? null, fontFamily ?? null, Date.now()],
        );
      }
    } else {
      if (libraryFileId) {
        ctx.db.run("DELETE FROM team_shares WHERE to_team_id = ? AND library_file_id = ?", [team.id, libraryFileId]);
      } else if (fontFamily) {
        ctx.db.run("DELETE FROM team_shares WHERE to_team_id = ? AND font_family = ?", [team.id, fontFamily]);
      }
    }
    ctx.events.emit(controller.team.id, "organisations");
    ctx.events.emit(team.id, "libraries", "fonts");
    return null;
  },

  activity(ctx, args) {
    const controller = requireController(ctx);
    const teamId = typeof args.teamId === "string" ? args.teamId : undefined;
    const rows = teamId
      ? ctx.db.all<{
          id: string;
          team_id: string;
          kind: string;
          actor_name: string;
          subject: string | null;
          detail: string | null;
          at: number;
        }>("SELECT * FROM events WHERE team_id = ? ORDER BY at DESC LIMIT 60", [teamId])
      : ctx.db.all<{
          id: string;
          team_id: string;
          kind: string;
          actor_name: string;
          subject: string | null;
          detail: string | null;
          at: number;
        }>("SELECT * FROM events ORDER BY at DESC LIMIT 60");
    void controller;
    const names = new Map<string, string>();
    return rows.map((row) => {
      if (!names.has(row.team_id)) {
        const team = ctx.db.get<{ name: string }>("SELECT name FROM teams WHERE id = ?", [row.team_id]);
        names.set(row.team_id, team?.name ?? "Deleted organisation");
      }
      return {
        _id: row.id,
        teamId: row.team_id,
        teamName: names.get(row.team_id) ?? "",
        kind: row.kind,
        actorName: row.actor_name,
        subject: row.subject,
        detail: row.detail,
        at: row.at,
      };
    });
  },
};
