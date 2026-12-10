import { abilities, getAccess, isController, pausedFor } from "../context.ts";
import type { RpcHandler } from "../router.ts";

export const authModule: Record<string, RpcHandler> = {
  me(ctx) {
    const access = getAccess(ctx);
    if (!access) return null;
    return {
      userId: access.user.id,
      name: access.user.name,
      email: access.user.email,
      verified: true,
      team: {
        id: access.team.id,
        name: access.team.name,
        role: access.member.role,
        kind: access.team.kind,
        pinned: access.member.pinned === 1,
        paused: pausedFor(access.member, access.team),
        can: abilities(access.team, access.member),
      },
      controller: isController(ctx.db, access.user.id),
    };
  },
};
