import { createHash, randomBytes } from "node:crypto";
import type { MemberRecord, Role, TeamRecord } from "../../auth/session.ts";
import { newId } from "../../db/ids.ts";
import type { Db } from "../../db/types.ts";
import { type Access, getAccess, isController, type RpcContext, requireRole } from "../context.ts";
import { forbidden, notAllowed, refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const VALID_ROLES = new Set<Role>(["admin", "editor", "viewer", "guest"]);

export interface InviteRow {
  id: string;
  team_id: string;
  email: string;
  role: Role;
  token_hash: string;
  expires_at: number;
  invited_by: string | null;
  inviter_name: string | null;
  grant_folder_id: string | null;
  grant_file_id: string | null;
  grant_expires_at: number | null;
  sent_at: number;
  revoked_at: number | null;
  accepted_at: number | null;
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isInviteLive(
  invite: Pick<InviteRow, "revoked_at" | "accepted_at" | "expires_at">,
  now = Date.now(),
): boolean {
  return invite.revoked_at === null && invite.accepted_at === null && invite.expires_at > now;
}

function orgTargetTeam(ctx: RpcContext, access: Access, rawTeamId?: unknown): TeamRecord {
  if (!rawTeamId || rawTeamId === access.team.id) return access.team;
  const team = ctx.db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [String(rawTeamId)]);
  if (!team || team.kind !== "client" || team.managed_by !== access.team.id || !isController(ctx.db, access.userId)) {
    notAllowed("Only admins can do that.");
  }
  return team;
}

export function acceptInviteRow(db: Db, invite: InviteRow, userId: string, email: string, name: string): void {
  const now = Date.now();
  if (!isInviteLive(invite, now)) refuse("That invite has expired or was revoked.");
  const team = db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [invite.team_id]);
  if (!team) refuse("That workspace no longer exists.");

  db.transaction(() => {
    const existing = db.get<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND user_id = ?", [team.id, userId]);
    if (!existing) {
      if (invite.role !== "guest" && team.seat_limit !== null) {
        const seated = db.get<{ count: number }>(
          "SELECT COUNT(*) AS count FROM members WHERE team_id = ? AND role != 'guest' AND pinned = 0",
          [team.id],
        );
        if ((seated?.count ?? 0) >= team.seat_limit) {
          refuse(`${team.name} has used all ${team.seat_limit} of its seats.`);
        }
      }
      db.run(
        "INSERT INTO members (id, team_id, user_id, email, name, role, pinned, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
        [newId("mem"), team.id, userId, email.toLowerCase(), name, invite.role, now, now],
      );
      if (invite.role !== "guest") {
        const hasScratch = db.get<{ id: string }>(
          "SELECT id FROM files WHERE owner_id = ? AND team_id = ? AND is_scratchpad = 1 LIMIT 1",
          [userId, team.id],
        );
        if (!hasScratch) {
          db.run(
            "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, owner_id, access, created_at) VALUES (?, ?, 'Scratchpad', ?, ?, 1, ?, 'team', ?)",
            [newId("file"), team.id, userId, now, userId, now],
          );
        }
      }
      db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, detail, at) VALUES (?, ?, 'member.joined', ?, ?, ?, ?, ?)",
        [newId("evt"), team.id, userId, name, email.toLowerCase(), invite.role, now],
      );
    }

    if (invite.grant_file_id || invite.grant_folder_id) {
      db.run(
        "INSERT INTO grants (id, team_id, user_id, folder_id, file_id, granted_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [
          newId("grt"),
          team.id,
          userId,
          invite.grant_folder_id,
          invite.grant_file_id,
          invite.invited_by ?? userId,
          invite.grant_expires_at,
          now,
        ],
      );
    }

    db.run("UPDATE invites SET accepted_at = ? WHERE id = ?", [now, invite.id]);
    db.run(
      "INSERT INTO workspace_choices (user_id, team_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET team_id = excluded.team_id",
      [userId, team.id],
    );
  });
}

function refreshInviteLink(ctx: RpcContext, inviteId: string): string {
  const access = requireRole(ctx, "admin");
  const invite = ctx.db.get<InviteRow>("SELECT * FROM invites WHERE id = ?", [inviteId]);
  if (!invite) refuse("That invite no longer exists.");
  const team = orgTargetTeam(ctx, access, invite.team_id);
  if (invite.team_id !== team.id || invite.accepted_at !== null || invite.revoked_at !== null) {
    refuse("That invite is no longer active.");
  }
  const rawToken = randomBytes(24).toString("base64url");
  const now = Date.now();
  ctx.db.run("UPDATE invites SET token_hash = ?, expires_at = ?, sent_at = ? WHERE id = ?", [
    hashInviteToken(rawToken),
    now + INVITE_TTL_MS,
    now,
    invite.id,
  ]);
  ctx.events.emit(team.id, "invites");
  return `${ctx.siteUrl.replace(/\/+$/, "")}/join/${rawToken}`;
}

export const invitesModule: Record<string, RpcHandler> = {
  lookup(ctx, args) {
    const token = String(args.token ?? "");
    if (token.length < 20 || token.length > 100) {
      return { status: "expired", email: null, inviterName: null, sentAt: null };
    }
    const invite = ctx.db.get<InviteRow>("SELECT * FROM invites WHERE token_hash = ?", [hashInviteToken(token)]);
    if (!invite) return { status: "expired", email: null, inviterName: null, sentAt: null };
    if (invite.accepted_at !== null) return { status: "used", email: invite.email };
    const team = ctx.db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [invite.team_id]);
    if (!team || !isInviteLive(invite)) {
      return { status: "expired", email: invite.email, inviterName: invite.inviter_name, sentAt: invite.sent_at };
    }
    return {
      status: "valid",
      email: invite.email,
      role: invite.role,
      teamName: team.name,
      inviterName: invite.inviter_name,
      expiresAt: invite.expires_at,
    };
  },

  list(ctx, args) {
    const access = requireRole(ctx, "admin");
    const team = orgTargetTeam(ctx, access, args.teamId);
    const now = Date.now();
    const rows = ctx.db.all<InviteRow>(
      "SELECT * FROM invites WHERE team_id = ? AND revoked_at IS NULL AND accepted_at IS NULL ORDER BY sent_at DESC",
      [team.id],
    );
    return rows.map((invite) => ({
      _id: invite.id,
      email: invite.email,
      role: invite.role,
      expiresAt: invite.expires_at,
      expired: invite.expires_at <= now,
      delivery: null,
    }));
  },

  create(ctx, args) {
    const access = requireRole(ctx, "admin");
    const team = orgTargetTeam(ctx, access, args.teamId);
    const email = String(args.email ?? "")
      .trim()
      .toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) refuse("Enter a valid email address.");

    const role = (args.role ?? "editor") as Role;
    if (!VALID_ROLES.has(role) || role === "guest") refuse("Choose admin, editor, or viewer.");

    const existingMember = ctx.db.get<{ id: string }>("SELECT id FROM members WHERE team_id = ? AND LOWER(email) = ?", [
      team.id,
      email,
    ]);
    if (existingMember) refuse("They're already on the team.");

    const rawToken = randomBytes(24).toString("base64url");
    const now = Date.now();
    const id = newId("inv");

    ctx.db.transaction(() => {
      const prior = ctx.db.all<InviteRow>(
        "SELECT * FROM invites WHERE team_id = ? AND email = ? AND revoked_at IS NULL AND accepted_at IS NULL",
        [team.id, email],
      );
      for (const p of prior) {
        ctx.db.run("UPDATE invites SET revoked_at = ? WHERE id = ?", [now, p.id]);
      }
      ctx.db.run(
        "INSERT INTO invites (id, team_id, email, role, token_hash, expires_at, invited_by, inviter_name, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          id,
          team.id,
          email,
          role,
          hashInviteToken(rawToken),
          now + INVITE_TTL_MS,
          access.userId,
          access.member.name,
          now,
        ],
      );
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, detail, at) VALUES (?, ?, 'invite.sent', ?, ?, ?, ?, ?)",
        [newId("evt"), team.id, access.userId, access.member.name, email, role, now],
      );
    });

    ctx.events.emit(team.id, "invites");
    const link = `${ctx.siteUrl.replace(/\/+$/, "")}/join/${rawToken}`;
    return { id, link, email, role };
  },

  copyLink(ctx, args) {
    return refreshInviteLink(ctx, String(args.inviteId ?? ""));
  },

  resend(ctx, args) {
    const link = refreshInviteLink(ctx, String(args.inviteId ?? ""));
    return { link };
  },

  revoke(ctx, args) {
    const access = requireRole(ctx, "admin");
    const invite = ctx.db.get<InviteRow>("SELECT * FROM invites WHERE id = ?", [String(args.inviteId ?? "")]);
    if (!invite) refuse("That invite no longer exists.");
    const team = orgTargetTeam(ctx, access, invite.team_id);
    if (invite.team_id !== team.id) refuse("That invite no longer exists.");
    if (invite.accepted_at !== null) refuse("They already joined.");

    const now = Date.now();
    ctx.db.transaction(() => {
      ctx.db.run("UPDATE invites SET revoked_at = ? WHERE id = ?", [now, invite.id]);
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, at) VALUES (?, ?, 'invite.revoked', ?, ?, ?, ?)",
        [newId("evt"), team.id, access.userId, access.member.name, invite.email, now],
      );
    });
    ctx.events.emit(team.id, "invites", "guests");
    return null;
  },

  accept(ctx, args) {
    const access = getAccess(ctx);
    if (!access) forbidden();
    let invite: InviteRow | undefined;
    if (typeof args.token === "string" && args.token) {
      invite = ctx.db.get<InviteRow>("SELECT * FROM invites WHERE token_hash = ?", [hashInviteToken(args.token)]);
    } else if (typeof args.inviteId === "string" && args.inviteId) {
      invite = ctx.db.get<InviteRow>("SELECT * FROM invites WHERE id = ?", [args.inviteId]);
      if (invite && invite.email !== access.user.email.toLowerCase()) {
        refuse("That invite belongs to another email address.");
      }
    }
    if (!invite) refuse("That invite no longer exists.");

    acceptInviteRow(ctx.db, invite, access.userId, access.user.email, access.user.name);
    ctx.events.emit(invite.team_id, "members", "invites", "workspaces", "guests", "auth");
    return invite.team_id;
  },
};
