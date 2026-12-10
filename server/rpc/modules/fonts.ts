import type { TeamRecord } from "../../auth/session.ts";
import type { Db } from "../../db/types.ts";
import { assetUrl, featureOn, isPaused, requireRole } from "../context.ts";
import { notAllowed, refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

interface FontRow {
  id: string;
  team_id: string;
  family: string;
  weight: number;
  style: "normal" | "italic";
  blob_key: string;
  format: "woff2" | "woff" | "ttf" | "otf";
  file_name: string;
  size: number;
  uploaded_by: string;
  created_at: number;
}

export function listTeamFonts(db: Db, teamId: string) {
  const own = db.all<FontRow>("SELECT * FROM fonts WHERE team_id = ?", [teamId]);
  const ownFamilies = new Set(own.map((f) => f.family));

  const shares = db.all<{ from_team_id: string; font_family: string }>(
    "SELECT from_team_id, font_family FROM team_shares WHERE to_team_id = ? AND font_family IS NOT NULL",
    [teamId],
  );
  const sharedRows: FontRow[] = [];
  for (const share of shares) {
    if (ownFamilies.has(share.font_family)) continue;
    const faces = db.all<FontRow>("SELECT * FROM fonts WHERE team_id = ? AND family = ?", [
      share.from_team_id,
      share.font_family,
    ]);
    sharedRows.push(...faces);
  }

  const sharedIds = new Set(sharedRows.map((r) => r.id));
  return [...own, ...sharedRows]
    .sort(
      (a, b) =>
        a.family.localeCompare(b.family) ||
        a.weight - b.weight ||
        (a.style === b.style ? 0 : a.style === "normal" ? -1 : 1),
    )
    .map((row) => ({
      _id: row.id,
      family: row.family,
      weight: row.weight,
      style: row.style,
      format: row.format,
      url: assetUrl(row.blob_key),
      fileName: row.file_name,
      size: row.size,
      shared: sharedIds.has(row.id),
    }));
}

export const fontsModule: Record<string, RpcHandler> = {
  list(ctx) {
    const access = requireRole(ctx, "guest");
    return listTeamFonts(ctx.db, access.team.id);
  },

  shared(ctx, args) {
    const slug = String(args.slug ?? "");
    if (!/^[\w]{6,40}$/.test(slug)) return [];
    const file = ctx.db.get<{ team_id: string; access: string | null; is_scratchpad: number }>(
      "SELECT team_id, access, is_scratchpad FROM files WHERE share_slug = ? AND archived_at IS NULL",
      [slug],
    );
    if (!file) return [];
    const team = ctx.db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [file.team_id]);
    if (!team || isPaused(team)) return [];
    const effective = file.access ?? (file.is_scratchpad === 1 ? "team" : team.default_file_access);
    if (effective !== "link") return [];
    return listTeamFonts(ctx.db, team.id);
  },

  async remove(ctx, args) {
    const access = requireRole(ctx, "editor");
    if (!featureOn(access.team, "fontUploads") && access.member.pinned !== 1) {
      notAllowed("Font uploads are off for this workspace. Ask the team that manages this workspace to turn them on.");
    }
    const family = typeof args.family === "string" ? args.family : undefined;
    const fontId = typeof args.fontId === "string" ? args.fontId : undefined;
    if (!family && !fontId) refuse("Say which font to remove.");

    const rows = ctx.db.all<FontRow>("SELECT * FROM fonts WHERE team_id = ?", [access.team.id]);
    const doomed = rows.filter((row) => (fontId ? row.id === fontId : row.family === family));
    for (const row of doomed) {
      await ctx.blobs.delete(row.blob_key);
    }

    const leftFamilies = new Set(rows.filter((row) => !doomed.includes(row)).map((row) => row.family));
    ctx.db.transaction(() => {
      for (const row of doomed) {
        ctx.db.run("DELETE FROM fonts WHERE id = ?", [row.id]);
      }
      const shares = ctx.db.all<{ id: string; font_family: string | null }>(
        "SELECT id, font_family FROM team_shares WHERE from_team_id = ? AND font_family IS NOT NULL",
        [access.team.id],
      );
      for (const share of shares) {
        if (share.font_family && !leftFamilies.has(share.font_family)) {
          ctx.db.run("DELETE FROM team_shares WHERE id = ?", [share.id]);
        }
      }
    });

    ctx.events.emit(access.team.id, "fonts");
    return doomed.length;
  },
};
