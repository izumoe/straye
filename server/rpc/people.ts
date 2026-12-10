import type { MemberRecord } from "../auth/session.ts";
import type { Db } from "../db/types.ts";

export interface PersonRef {
  userId: string;
  name: string;
  email: string | null;
  kind: "person" | "agent";
  guest: boolean;
}

export function createPersonResolver(db: Db, teamId: string, options: { hideEmails?: boolean } = {}) {
  const members = db.all<MemberRecord>("SELECT * FROM members WHERE team_id = ?", [teamId]);
  const byUser = new Map(members.map((m) => [m.user_id, m]));
  const agents = new Map<string, string>();
  const elsewhere = new Map<string, string | null>();

  return (userId: string): PersonRef => {
    const member = byUser.get(userId);
    if (member) {
      return {
        userId,
        name: member.name,
        email: options.hideEmails ? null : member.email,
        kind: "person",
        guest: member.role === "guest",
      };
    }
    if (userId.startsWith("agent:")) {
      if (!agents.has(userId)) {
        const keyId = userId.slice("agent:".length);
        const key = db.get<{ name: string }>("SELECT name FROM access_keys WHERE id = ?", [keyId]);
        agents.set(userId, key?.name ?? "Agent");
      }
      return { userId, name: agents.get(userId) ?? "Agent", email: null, kind: "agent", guest: false };
    }
    if (!elsewhere.has(userId)) {
      const other = db.get<{ name: string }>("SELECT name FROM members WHERE user_id = ? LIMIT 1", [userId]);
      elsewhere.set(userId, other?.name ?? null);
    }
    return {
      userId,
      name: elsewhere.get(userId) ?? "Former member",
      email: null,
      kind: "person",
      guest: false,
    };
  };
}
