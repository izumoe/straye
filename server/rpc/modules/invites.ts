import { randomBytes } from "node:crypto";
import {
  acceptInviteRow,
  hashInviteToken,
  type InviteRow,
  isInviteExpired,
  isInviteLive,
  type Role,
  type TeamRecord,
} from "../../auth/session.ts";
import { newId } from "../../db/ids.ts";
import { type Access, getAccess, isController, type RpcContext, requireRole } from "../context.ts";
import { forbidden, notAllowed, refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

export { acceptInviteRow, hashInviteToken, type InviteRow, isInviteExpired, isInviteLive };

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const INVITE_DURATIONS_DAYS = new Set([7, 30, 90]);
const VALID_ROLES = new Set<Role>(["admin", "editor", "viewer", "guest"]);

export function resolveInviteExpiry(
  expiresInDays: unknown,
  defaultDays: number | null,
  now = Date.now(),
): { noExpiry: 0 | 1; expiresAt: number } {
  if (expiresInDays === null) return { noExpiry: 1, expiresAt: 0 };
  if (expiresInDays === undefined) {
    return defaultDays === null
      ? { noExpiry: 1, expiresAt: 0 }
      : { noExpiry: 0, expiresAt: now + defaultDays * DAY_MS };
  }
  const days = Number(expiresInDays);
  if (!INVITE_DURATIONS_DAYS.has(days)) {
    refuse("Invites can last 7, 30, or 90 days, or never expire.");
  }
  return { noExpiry: 0, expiresAt: now + days * DAY_MS };
}

function orgTargetTeam(ctx: RpcContext, access: Access, rawTeamId?: unknown): TeamRecord {
  if (!rawTeamId || rawTeamId === access.team.id) return access.team;
  const team = ctx.db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [String(rawTeamId)]);
  if (!team || team.kind !== "client" || team.managed_by !== access.team.id || !isController(ctx.db, access.userId)) {
    notAllowed("Only admins can do that.");
  }
  return team;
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
  const nextExpiry = invite.no_expiry === 1 ? 0 : now + INVITE_TTL_MS;
  ctx.db.run("UPDATE invites SET token_hash = ?, expires_at = ?, sent_at = ? WHERE id = ?", [
    hashInviteToken(rawToken),
    nextExpiry,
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
    const now = Date.now();
    if (!invite || invite.revoked_at !== null || isInviteExpired(invite, now)) {
      return {
        status: "expired",
        email: invite?.email ?? null,
        inviterName: invite?.inviter_name ?? null,
        sentAt: invite?.sent_at ?? null,
      };
    }
    const team = ctx.db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [invite.team_id]);
    if (!team || team.suspended_at !== null) {
      return {
        status: "expired",
        email: invite.email,
        inviterName: invite.inviter_name,
        sentAt: invite.sent_at,
      };
    }
    if (invite.accepted_at !== null) {
      if (invite.reusable === 1) {
        const member = ctx.db.get<{ id: string }>(
          "SELECT m.id FROM members m JOIN users u ON u.id = m.user_id WHERE m.team_id = ? AND LOWER(u.email) = ? LIMIT 1",
          [invite.team_id, invite.email.toLowerCase()],
        );
        if (!member) {
          return {
            status: "expired",
            email: invite.email,
            inviterName: invite.inviter_name,
            sentAt: invite.sent_at,
          };
        }
        return {
          status: "reusable",
          email: invite.email,
          role: invite.role,
          teamName: team.name,
          inviterName: invite.inviter_name,
          expiresAt: invite.no_expiry ? null : invite.expires_at,
          reusable: true,
        };
      }
      return { status: "used", email: invite.email };
    }
    return {
      status: "valid",
      email: invite.email,
      role: invite.role,
      teamName: team.name,
      inviterName: invite.inviter_name,
      expiresAt: invite.no_expiry ? null : invite.expires_at,
      reusable: invite.reusable === 1,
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
      expiresAt: invite.no_expiry ? null : invite.expires_at,
      expired: isInviteExpired(invite, now),
      reusable: invite.reusable === 1,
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

    const now = Date.now();
    const { noExpiry, expiresAt } = resolveInviteExpiry(args.expiresInDays, 7, now);
    const reusable = args.reusable === true ? 1 : 0;
    const rawToken = randomBytes(24).toString("base64url");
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
        "INSERT INTO invites (id, team_id, email, role, token_hash, expires_at, reusable, no_expiry, invited_by, inviter_name, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          id,
          team.id,
          email,
          role,
          hashInviteToken(rawToken),
          expiresAt,
          reusable,
          noExpiry,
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
