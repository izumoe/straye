import { useCallback, useEffect, useMemo } from "react";
import { api } from "~/lib/api";
import { FONT_TYPES, type FontMeta, fontMeta, MAX_FONT_BYTES, sniffFontFormat } from "~/lib/font-meta";
import { useMutation, useQuery } from "~/lib/live";
import { fontFaceCss, setTeamFonts, type TeamFont } from "./fonts";
import { useEditor } from "./store";
import { readable } from "./uploads";

// Team fonts in the editor: the list from Convex becomes @font-face rules in the document (so the canvas, image
// exports and thumbnails, which read the document's stylesheets, all draw them), and uploads go straight to storage
// and are registered in Convex (convex/fonts.ts), like images.

const STYLE_ID = "straye-team-fonts";

/**
 * Keeps the team's fonts in the document. Mount once inside the editor. Someone opening a share link signed out is
 * on no team, so their list comes through the link (`shareSlug`) instead.
 */
export function TeamFonts({ shareSlug }: { shareSlug?: string }) {
  const store = useEditor();
  const members = useQuery(api.fonts.list, shareSlug ? "skip" : {});
  const visitors = useQuery(api.fonts.shared, shareSlug ? { slug: shareSlug } : "skip");
  const list = shareSlug ? visitors : members;
  const fonts = useMemo<TeamFont[]>(
    () =>
      (list ?? []).map((font) => ({
        id: font._id,
        family: font.family,
        weight: font.weight,
        style: font.style,
        url: font.url,
      })),
    [list],
  );
  useEffect(() => {
    setTeamFonts(fonts);
    let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement("style");
      style.id = STYLE_ID;
      document.head.appendChild(style);
    }
    style.textContent = fontFaceCss(fonts);
    // Weight lists and text measurements depend on these: let the panels and overlays catch up.
    store.set((view) => ({ layoutTick: view.layoutTick + 1 }));
  }, [fonts, store]);
  return null;
}

export function useTeamFontList() {
  return useQuery(api.fonts.list, {});
}

/** Names read out of the file itself (fontkit handles WOFF2, WOFF, TTF and OTF), else from its file name. */
export async function readFontMeta(file: File, bytes: Uint8Array): Promise<FontMeta> {
  try {
    const fontkit = await import("fontkit");
    const font = fontkit.create(bytes as unknown as Buffer) as unknown as {
      familyName?: string;
      subfamilyName?: string;
      getName?: (key: string) => string | null;
      "OS/2"?: { usWeightClass?: number; fsSelection?: { italic?: boolean } };
      italicAngle?: number;
    };
    const os2 = font["OS/2"];
    return fontMeta(
      {
        family: font.familyName,
        subfamily: font.subfamilyName,
        typographicFamily: font.getName?.("preferredFamily") ?? undefined,
        typographicSubfamily: font.getName?.("preferredSubfamily") ?? undefined,
        weightClass: os2?.usWeightClass,
        italic: os2?.fsSelection?.italic ?? (font.italicAngle ? font.italicAngle !== 0 : undefined),
      },
      file.name,
    );
  } catch {
    return fontMeta({}, file.name);
  }
}

/** Upload and remove, for editors and admins. Throws with a message for the person. */
export function useTeamFontActions() {
  const removeFamily = useMutation(api.fonts.remove);
  const upload = useCallback(async (files: File[]): Promise<FontMeta[]> => {
    const done: FontMeta[] = [];
    for (const file of files) {
      if (file.size > MAX_FONT_BYTES) throw new Error(`${file.name} is over 10 MB.`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const format = sniffFontFormat(bytes);
      if (!format) throw new Error(`${file.name} isn't a WOFF2, WOFF, TTF or OTF font.`);
      const meta = await readFontMeta(file, bytes);
      const form = new FormData();
      form.append("file", new File([bytes.buffer as ArrayBuffer], file.name, { type: FONT_TYPES[format] }));
      form.append("family", meta.family);
      form.append("weight", String(meta.weight));
      form.append("style", meta.style);
      form.append("fileName", file.name);
      const response = await fetch("/api/uploads/font", {
        method: "POST",
        credentials: "include",
        body: form,
      });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!response.ok || !body?.ok) {
        throw new Error(body?.error ?? `Uploading ${file.name} didn't work.`);
      }
      done.push(meta);
    }
    return done;
  }, []);
  const remove = useCallback(
    async (family: string) => {
      try {
        await removeFamily({ family });
      } catch (error) {
        throw readable(error, "Removing the font didn't work.");
      }
    },
    [removeFamily],
  );
  return { upload, remove };
}
