import {
  type CanvasDoc,
  type GlyphFont,
  listMarkers,
  nodeRuns,
  type OutlinePiece,
  outlineRunsLayout,
  runTextStyle,
  type TextStyle,
  textLines,
  textStyle,
} from "@straye/doc";
import type { Font } from "fontkit";
import { inUnicodeRange, openFont, parseFontFaces } from "../../../editor/exporters/fonts";
import { assetKeyFromUrl } from "../assets";
import type { RenderFont } from "./room-rpc";

// Outline text in the Worker (boolean_nodes and flatten over MCP): the layer's family loaded from the team's uploads
// (R2) or Google Fonts, parsed with fontkit (MIT, the parser the editor's PDF export uses), and laid out by
// @straye/doc's text-outline.ts. Parsed fonts stay in memory for the isolate, and Google's files in the Cache API,
// so a second call doesn't download them again.

type Face = { font: GlyphFont; unicodeRange: string | null };

/** `layers` holds a path per colour when formatted runs (@straye/doc rich-text.ts) draw in more than one. */
export type TextOutline = {
  d: string;
  fill: string;
  box: { x: number; y: number; width: number; height: number };
  layers?: { d: string; fill: string }[];
};

export type FontSources = {
  /** The team's uploaded fonts, as the render page gets them. */
  teamFonts: RenderFont[];
  /** Reads an upload from R2 by its key (fonts/<teamId>/...). */
  readAsset?: (key: string) => Promise<ArrayBuffer | null>;
  /**
   * Reads a team font by its public URL instead, for callers that don't know this deployment's asset origins (the
   * local MCP server, packages/cli). Wins over readAsset.
   */
  readUrl?: (url: string) => Promise<ArrayBuffer | null>;
  /** Fetches over the network; tests pass their own. */
  fetch?: typeof fetch;
};

const parsed = new Map<string, Promise<Font | null>>();
const sheets = new Map<string, Promise<{ url: string; unicodeRange: string | null }[]>>();

/** Google answers an unknown client with whole TrueType files, one per weight and style: no subsets to stitch. */
const GOOGLE_AGENT = "Straye/1.0 (outline text)";

async function cachedFetch(url: string, sources: FontSources): Promise<ArrayBuffer | null> {
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) return hit.arrayBuffer();
  const response = await (sources.fetch ?? fetch)(url, { headers: { "User-Agent": GOOGLE_AGENT } });
  if (!response.ok) return null;
  const body = await response.arrayBuffer();
  await cache
    ?.put(url, new Response(body, { headers: { "Cache-Control": "public, max-age=2592000" } }))
    .catch(() => undefined);
  return body;
}

async function parse(key: string, load: () => Promise<ArrayBuffer | null>, weight: number): Promise<Font | null> {
  let pending = parsed.get(key);
  if (!pending) {
    pending = (async () => {
      const data = await load();
      if (!data) return null;
      const fontkit = await import("fontkit");
      // A variable font is set to the weight asked for, as the browser draws it.
      return openFont((bytes) => fontkit.create(bytes as unknown as Buffer) as Font, new Uint8Array(data), weight);
    })().catch(() => null);
    parsed.set(key, pending);
  }
  return pending;
}

/** The team upload closest to the weight and style asked for, as the browser matches @font-face rules. */
function teamFont(fonts: RenderFont[], family: string, weight: number, style: string): RenderFont | null {
  const own = fonts.filter((font) => font.family.toLowerCase() === family.toLowerCase());
  if (!own.length) return null;
  const sameStyle = own.filter((font) => font.style === style);
  const pool = sameStyle.length ? sameStyle : own;
  return [...pool].sort((a, b) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight))[0] ?? null;
}

/** The faces that draw a family at a weight and style: a team upload, or Google's files. */
async function facesFor(family: string, weight: number, style: "normal" | "italic", sources: FontSources) {
  const team = teamFont(sources.teamFonts, family, weight, style);
  if (team) {
    const { readUrl, readAsset } = sources;
    const key = readUrl ? team.url : (assetKeyFromUrl(team.url) ?? "");
    const read = readUrl ? () => readUrl(team.url) : () => readAsset?.(key) ?? Promise.resolve(null);
    const font = await parse(`team:${key}:${weight}`, read, weight);
    return font ? [{ font: font as unknown as GlyphFont, unicodeRange: null }] : [];
  }
  const name = encodeURIComponent(family).replace(/%20/g, "+");
  const sheetUrl = `https://fonts.googleapis.com/css2?family=${name}:ital,wght@${style === "italic" ? 1 : 0},${weight}`;
  let sheet = sheets.get(sheetUrl);
  if (!sheet) {
    sheet = (sources.fetch ?? fetch)(sheetUrl, { headers: { "User-Agent": GOOGLE_AGENT } })
      .then((response) => (response.ok ? response.text() : ""))
      .then((css) => parseFontFaces(css).map((face) => ({ url: face.url, unicodeRange: face.unicodeRange })))
      .catch(() => []);
    sheets.set(sheetUrl, sheet);
  }
  const faces: Face[] = [];
  for (const face of await sheet) {
    const font = await parse(`google:${face.url}:${weight}`, () => cachedFetch(face.url, sources), weight);
    if (font) faces.push({ font: font as unknown as GlyphFont, unicodeRange: face.unicodeRange });
  }
  return faces;
}

const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[\w-]+|inherit|initial)$/i;

/**
 * A text layer's glyphs as one path in its own box, with that box and the text's colour. Throws when its family
 * can't be loaded or a character has no glyph, rather than draw the wrong letters.
 */
export async function outlineTextInWorker(doc: CanvasDoc, id: string, sources: FontSources): Promise<TextOutline> {
  const node = doc.requireNode(id);
  if (node.type !== "text") throw new Error(`"${node.name}" isn't text.`);
  const base = textStyle(doc, node);
  // Each run in its own type (@straye/doc rich-text.ts), its family loaded once per weight and style.
  const loaded = new Map<
    string,
    Promise<{ fonts: (char: string) => GlyphFont; primary: GlyphFont; has: (char: string) => boolean }>
  >();
  const load = (style: TextStyle, text: string) => {
    const key = `${style.families.join(",")}|${style.weight}|${style.style}`;
    let pending = loaded.get(key);
    if (!pending) {
      pending = fontsFor(node.name, style);
      loaded.set(key, pending);
    }
    return pending.then((found) => {
      const missing = [...new Set(Array.from(text.replace(/\s/g, "")))].filter((char) => !found.has(char));
      if (missing.length)
        throw new Error(`"${style.families[0]}" has no glyph for ${missing.map((c) => `"${c}"`).join(", ")}.`);
      return found;
    });
  };
  const pieces: OutlinePiece[] = [];
  for (const run of nodeRuns(node)) {
    const text = run.text.replace(/\u200b/g, "");
    if (!text) continue;
    const style = runTextStyle(doc, base, run.styles);
    pieces.push({ text, style, fonts: (await load(style, text)).fonts, ...(run.soft ? { soft: true } : {}) });
  }
  const { primary, fonts: baseFonts } = await load(base, "");
  // List items (@straye/doc rich-text.ts): each paragraph's marker, drawn in the layer's own fonts.
  const lines = textLines(nodeRuns(node));
  const markers = listMarkers(lines);
  const lists = markers.some((marker) => marker !== null)
    ? {
        paragraphs: lines.map((line, i) => ({ marker: markers[i] ?? null, indent: line.block?.indent ?? 0 })),
        fonts: (await load(base, markers.filter(Boolean).join(""))).fonts ?? baseFonts,
      }
    : undefined;
  const layout = outlineRunsLayout(pieces, base, primary, lists);
  return {
    d: layout.d,
    fill: layout.fill,
    box: { x: 0, y: 0, width: layout.width, height: layout.height },
    ...(layout.layers.length > 1 ? { layers: layout.layers } : {}),
  };

  async function fontsFor(name: string, style: TextStyle) {
    let faces: Face[] = [];
    for (const family of style.families.filter((family) => !GENERIC.test(family))) {
      faces = await facesFor(family, style.weight, style.style, sources);
      if (faces.length) break;
    }
    // Generic families draw with the canvas's own font.
    if (!faces.length) faces = await facesFor("Inter", style.weight, style.style, sources);
    if (!faces.length)
      throw new Error(`Couldn't load the font "${style.families[0] ?? "Inter"}" to outline "${name}".`);
    const lookup = (char: string) => {
      const code = char.codePointAt(0) ?? 32;
      return (
        faces.find((face) => inUnicodeRange(face.unicodeRange, code) && face.font.hasGlyphForCodePoint(code))?.font ??
        null
      );
    };
    // Spaces fall back to the first face when a subset lacks them.
    const fonts = (char: string) => lookup(char) ?? (faces[0] as Face).font;
    return { fonts, primary: lookup("x") ?? (faces[0] as Face).font, has: (char: string) => !!lookup(char) };
  }
}
