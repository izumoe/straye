// Team font uploads: what a font file is and what to call it. Pure, shared by server and editor.

export type FontFormat = "woff2" | "woff" | "ttf" | "otf";
export type FontStyle = "normal" | "italic";
export type FontMeta = { family: string; weight: number; style: FontStyle };

export const MAX_FONT_BYTES = 10 * 1024 * 1024;

export const FONT_TYPES: Record<FontFormat, string> = {
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
};

/** The format from the file's first bytes, never its name or declared type. Null for anything else. */
export function sniffFontFormat(bytes: Uint8Array): FontFormat | null {
  if (bytes.length < 4) return null;
  const tag = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0);
  if (tag === "wOF2") return "woff2";
  if (tag === "wOFF") return "woff";
  if (tag === "OTTO") return "otf";
  if (tag === "true" || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)) return "ttf";
  return null;
}

/**
 * A family name safe to write into CSS and show in the UI: no quotes, braces, semicolons or commas (which could
 * break out of a font-family or @font-face rule), single spaces, at most 64 characters.
 */
export function cleanFamily(name: string): string {
  return name
    .replace(/[^\p{L}\p{N} \-_.&+]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
}

const WEIGHT_WORDS: [RegExp, number][] = [
  [/hairline|thin/i, 100],
  [/extra\s*-?light|ultra\s*-?light/i, 200],
  [/semi\s*-?bold|demi\s*-?bold/i, 600],
  [/extra\s*-?bold|ultra\s*-?bold|heavy/i, 800],
  [/black/i, 900],
  [/light/i, 300],
  [/medium/i, 500],
  [/bold/i, 700],
  [/regular|normal|book|roman/i, 400],
];

/** A weight from a style name like "SemiBold Italic". Order matters: "ExtraBold" is checked before "Bold". */
export function weightFromName(name: string): number | null {
  for (const [pattern, weight] of WEIGHT_WORDS) if (pattern.test(name)) return weight;
  return null;
}

export function clampWeight(weight: number): number {
  if (!Number.isFinite(weight)) return 400;
  return Math.min(1000, Math.max(1, Math.round(weight)));
}

/** "Satoshi-BoldItalic.woff2" to Satoshi, 700, italic: the fallback when a file has no readable names. */
export function metaFromFileName(fileName: string): FontMeta {
  const base = fileName.replace(/\.[^.]+$/, "");
  const [familyPart = base, stylePart = ""] = base.split(/[-_](?=[^-_]*$)/);
  const styleWords = stylePart.replace(/([a-z])([A-Z])/g, "$1 $2");
  const known = weightFromName(styleWords) !== null || /italic|oblique/i.test(styleWords);
  const family = cleanFamily((known ? familyPart : base).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " "));
  return {
    family: family || "Untitled font",
    weight: (known && weightFromName(styleWords)) || 400,
    style: /italic|oblique/i.test(styleWords) ? "italic" : "normal",
  };
}

export type FontNames = {
  family?: string;
  subfamily?: string;
  /** Name IDs 16 and 17: the family and style that group weights under one name. */
  typographicFamily?: string;
  typographicSubfamily?: string;
  /** OS/2 usWeightClass. */
  weightClass?: number;
  italic?: boolean;
};

/**
 * What to call an uploaded font, from the names inside the file: the typographic family (so "Satoshi Bold" and
 * "Satoshi Light" land in one family), the OS/2 weight class, and italic from the style bits or the style name.
 * Falls back to the file name for anything missing.
 */
export function fontMeta(names: FontNames, fileName: string): FontMeta {
  const fallback = metaFromFileName(fileName);
  const family = cleanFamily(names.typographicFamily || names.family || "") || fallback.family;
  const styleName = names.typographicSubfamily || names.subfamily || "";
  const weight =
    names.weightClass && names.weightClass > 0
      ? clampWeight(names.weightClass)
      : (weightFromName(styleName) ?? fallback.weight);
  const italic = names.italic ?? (/italic|oblique/i.test(styleName) || fallback.style === "italic");
  return { family, weight, style: italic ? "italic" : "normal" };
}
