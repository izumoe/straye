import { createHash, randomBytes } from "node:crypto";
import type { MemberRecord, Role } from "../../auth/session.ts";
import { newId } from "../../db/ids.ts";
import { cleanName, featureOn, hasRole, requireRole } from "../context.ts";
import { notAllowed, refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

export const KEY_PREFIX = "pk_live_";

interface AccessKeyRow {
  id: string;
  team_id: string;
  name: string;
  hash: string;
  prefix: string;
  last4: string;
  last_used_at: number | null;
  created_by: string;
  revoked_at: number | null;
  role: Role | null;
  call_count: number;
  client_name: string | null;
  created_at: number;
}

function weekStartDay(at = Date.now()): string {
  const date = new Date(at);
  const offset = (date.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - offset))
    .toISOString()
    .slice(0, 10);
}

export const accessKeysModule: Record<string, RpcHandler> = {
  list(ctx) {
    const access = requireRole(ctx, "viewer");
    const admin = hasRole(access.member.role, "admin");
    const keys = ctx.db.all<AccessKeyRow>(
      "SELECT * FROM access_keys WHERE team_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
      [access.team.id],
    );
    const members = ctx.db.all<MemberRecord>("SELECT * FROM members WHERE team_id = ?", [access.team.id]);
    const byUser = new Map(members.map((m) => [m.user_id, m]));

    return keys
      .filter((key) => admin || key.created_by === access.userId)
      .map((key) => {
        const creator = byUser.get(key.created_by);
        return {
          _id: key.id,
          name: key.name,
          prefix: key.prefix,
          last4: key.last4,
          lastUsedAt: key.last_used_at ?? null,
          createdAt: key.created_at,
          role: key.role ?? creator?.role ?? "viewer",
          callCount: key.call_count ?? 0,
          createdByName: creator?.name ?? "Former member",
          mine: key.created_by === access.userId,
        };
      });
  },

  create(ctx, args) {
    const access = requireRole(ctx, "viewer");
    if (!featureOn(access.team, "agents")) {
      notAllowed("Agents are off for this workspace. Ask the team that manages this workspace to turn them on.");
    }
    const name = cleanName(String(args.name ?? ""), 60);
    if (!name) refuse("Name the key after where it will run, like CI or Tamsin laptop.");

    const secret = `${KEY_PREFIX}${randomBytes(24).toString("base64url")}`;
    const hash = createHash("sha256").update(secret).digest("hex");
    const id = newId("key");

    ctx.db.run(
      "INSERT INTO access_keys (id, team_id, name, hash, prefix, last4, created_by, role, call_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
      [id, access.team.id, name, hash, KEY_PREFIX, secret.slice(-4), access.userId, access.member.role, Date.now()],
    );
    ctx.events.emit(access.team.id, "accessKeys");
    return { secret };
  },

  revoke(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const keyId = String(args.keyId ?? "");
    const key = ctx.db.get<AccessKeyRow>("SELECT * FROM access_keys WHERE id = ?", [keyId]);
    if (!key || key.team_id !== access.team.id || key.revoked_at !== null) {
      refuse("That key no longer exists.");
    }
    if (key.created_by !== access.userId && !hasRole(access.member.role, "admin")) {
      refuse("Only admins can revoke someone else's key.");
    }
    ctx.db.run("UPDATE access_keys SET revoked_at = ? WHERE id = ?", [Date.now(), key.id]);
    ctx.events.emit(access.team.id, "accessKeys");
    return null;
  },

  weeklyToolCalls(ctx) {
    const access = requireRole(ctx, "viewer");
    const row = ctx.db.get<{ total: number | null }>(
      "SELECT SUM(count) AS total FROM mcp_usage WHERE team_id = ? AND day >= ?",
      [access.team.id, weekStartDay()],
    );
    return row?.total ?? 0;
  },
};
