import type { Role } from "../../auth/session.ts";
import { getAccess } from "../context.ts";
import { forbidden, refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";
import { acceptInviteRow, type InviteRow } from "./invites.ts";

interface PendingInviteJoinRow {
  id: string;
  team_id: string;
  team_name: string;
  role: Role;
  inviter_name: string | null;
}

export const onboardingModule: Record<string, RpcHandler> = {
  signUpMode() {
    return { mode: "oidc" as const };
  },

  pendingForMe(ctx) {
    const access = getAccess(ctx);
    if (!access) return [];
    const now = Date.now();
    const rows = ctx.db.all<PendingInviteJoinRow>(
      "SELECT i.id, i.team_id, t.name AS team_name, i.role, i.inviter_name FROM invites i JOIN teams t ON t.id = i.team_id WHERE LOWER(i.email) = LOWER(?) AND i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at > ? AND t.delete_at IS NULL ORDER BY i.sent_at DESC",
      [access.user.email, now],
    );
    return rows.map((row) => ({
      inviteId: row.id,
      teamId: row.team_id,
      teamName: row.team_name,
      role: row.role,
      inviterName: row.inviter_name,
    }));
  },

  acceptPending(ctx, args) {
    const access = getAccess(ctx);
    if (!access) forbidden();
    const now = Date.now();
    const email = access.user.email.toLowerCase();
    const specificId = typeof args.inviteId === "string" && args.inviteId ? args.inviteId : null;

    const invites = specificId
      ? ctx.db.all<InviteRow>(
          "SELECT * FROM invites WHERE id = ? AND LOWER(email) = ? AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > ?",
          [specificId, email, now],
        )
      : ctx.db.all<InviteRow>(
          "SELECT * FROM invites WHERE LOWER(email) = ? AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > ? ORDER BY sent_at DESC",
          [email, now],
        );

    if (specificId && invites.length === 0) {
      refuse("That invite no longer exists.");
    }

    let accepted = 0;
    let firstTeamId: string | null = null;
    for (const invite of invites) {
      acceptInviteRow(ctx.db, invite, access.userId, access.user.email, access.user.name);
      accepted += 1;
      if (!firstTeamId) firstTeamId = invite.team_id;
      ctx.events.emit(invite.team_id, "members", "invites", "workspaces", "guests", "auth");
    }
    return { accepted, teamId: firstTeamId };
  },
};
