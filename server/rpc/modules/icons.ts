import { requireRole } from "../context.ts";
import { refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

const RECENT_LIMIT = 24;
const FAVORITE_LIMIT = 200;
const ICON_KEY = /^(lucide|hugeicons):[a-z0-9-]{1,80}$/;

function parseList(json: string | undefined): string[] {
  if (!json) return [];
  try {
    return JSON.parse(json) as string[];
  } catch {
    return [];
  }
}

function remember(list: string[], key: string, limit: number): string[] {
  return [key, ...list.filter((item) => item !== key)].slice(0, limit);
}

export const iconsModule: Record<string, RpcHandler> = {
  preferences(ctx) {
    const access = requireRole(ctx, "viewer");
    const row = ctx.db.get<{ recents_json: string; favorites_json: string }>(
      "SELECT recents_json, favorites_json FROM icon_preferences WHERE user_id = ?",
      [access.userId],
    );
    return {
      recents: parseList(row?.recents_json),
      favorites: parseList(row?.favorites_json),
    };
  },

  recordUse(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const raw = Array.isArray(args.icons) ? args.icons.map(String) : [];
    const keys = raw.filter((key) => ICON_KEY.test(key)).slice(0, RECENT_LIMIT);
    if (!keys.length) return null;

    const existing = ctx.db.get<{ recents_json: string; favorites_json: string }>(
      "SELECT recents_json, favorites_json FROM icon_preferences WHERE user_id = ?",
      [access.userId],
    );
    let recents = parseList(existing?.recents_json);
    for (const key of keys) recents = remember(recents, key, RECENT_LIMIT);

    ctx.db.run(
      "INSERT INTO icon_preferences (user_id, recents_json, favorites_json) VALUES (?, ?, '[]') ON CONFLICT(user_id) DO UPDATE SET recents_json = excluded.recents_json",
      [access.userId, JSON.stringify(recents)],
    );
    ctx.events.emit(access.team.id, "icons");
    return null;
  },

  toggleFavorite(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const icon = String(args.icon ?? "");
    if (!ICON_KEY.test(icon)) refuse("That isn't an icon from the library.");

    const existing = ctx.db.get<{ recents_json: string; favorites_json: string }>(
      "SELECT recents_json, favorites_json FROM icon_preferences WHERE user_id = ?",
      [access.userId],
    );
    const favorites = parseList(existing?.favorites_json);
    const on = !favorites.includes(icon);
    const next = on ? [icon, ...favorites].slice(0, FAVORITE_LIMIT) : favorites.filter((item) => item !== icon);

    ctx.db.run(
      "INSERT INTO icon_preferences (user_id, recents_json, favorites_json) VALUES (?, '[]', ?) ON CONFLICT(user_id) DO UPDATE SET favorites_json = excluded.favorites_json",
      [access.userId, JSON.stringify(next)],
    );
    ctx.events.emit(access.team.id, "icons");
    return on;
  },
};
