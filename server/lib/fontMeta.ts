export type FontFormat = "woff2" | "woff" | "ttf" | "otf";
export type FontStyle = "normal" | "italic";

export const MAX_FONT_BYTES = 10 * 1024 * 1024;

export const FONT_TYPES: Record<FontFormat, string> = {
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
};

export function sniffFontFormat(bytes: Uint8Array): FontFormat | null {
  if (bytes.length < 4) return null;
  const tag = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0);
  if (tag === "wOF2") return "woff2";
  if (tag === "wOFF") return "woff";
  if (tag === "OTTO") return "otf";
  if (tag === "true" || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)) return "ttf";
  return null;
}

export function cleanFamily(name: string): string {
  return name
    .replace(/[^\p{L}\p{N} \-_.&+]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
}

export function clampWeight(weight: number): number {
  if (!Number.isFinite(weight)) return 400;
  return Math.min(1000, Math.max(1, Math.round(weight)));
}
