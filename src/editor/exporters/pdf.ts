import { paths as P } from "@straye/doc";
import {
  isIdentity,
  type Matrix,
  num,
  type Paint,
  type RGBA,
  type Scene,
  type SceneItem,
  type Shape,
  type Stroke,
  shapePath,
  type Word,
} from "./scene";

// Scene to PDF, written by hand: one page per scene, sized in points one to one with CSS pixels (the A4
// frame preset is 595 x 842). Boxes and paths are vector paths, gradients are PDF shadings, text is drawn as the font's
// own glyph outlines (so any web font, variable weights included, looks exactly as on the canvas) with an invisible
// text layer on top, so the text stays searchable and selectable. Pictures (image fills, and the few effects PDF
// can't draw) are embedded as images.

export type PdfImage =
  | { kind: "jpeg"; width: number; height: number; data: Uint8Array }
  | { kind: "rgba"; width: number; height: number; rgb: Uint8Array; alpha?: Uint8Array };

export type PdfAssets = {
  /** Decoded pictures by the href the scene uses. */
  images: Map<string, PdfImage>;
  /** Glyph outlines for a word, as path data in scene coordinates, when its font could be read. */
  outline?: (item: Extract<SceneItem, { kind: "text" }>, word: Word) => string | null;
};

export type PdfOptions = {
  title?: string;
  /** Deflate for streams. Left out, streams are stored as they are (tests read them). */
  deflate?: (data: Uint8Array) => Promise<Uint8Array>;
};

const encoder = new TextEncoder();

/** PDF literal string in Latin-1, with the three characters that need escaping escaped. */
function pdfString(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 63;
    const c = code === 0x2019 || code === 0x2018 ? 39 : code === 0x201c || code === 0x201d ? 34 : code;
    if (c > 255) out += "?";
    else if (c === 40 || c === 41 || c === 92) out += `\\${String.fromCharCode(c)}`;
    else if (c < 32) out += " ";
    else out += String.fromCharCode(c);
  }
  return `(${out})`;
}

function latin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

// Helvetica's advance widths (per 1000 units) for printable ASCII, from its AFM. The invisible text layer is sized
// with them so a search hit highlights the word it found.
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
];

export function helveticaWidth(text: string, size: number): number {
  let units = 0;
  for (const char of text) {
    const code = char.charCodeAt(0);
    units += code >= 32 && code <= 126 ? (HELVETICA[code - 32] as number) : 556;
  }
  return (units / 1000) * size;
}

const BLEND: Record<string, string> = {
  multiply: "Multiply",
  screen: "Screen",
  overlay: "Overlay",
  darken: "Darken",
  lighten: "Lighten",
  "color-dodge": "ColorDodge",
  "color-burn": "ColorBurn",
  "hard-light": "HardLight",
  "soft-light": "SoftLight",
  difference: "Difference",
  exclusion: "Exclusion",
  hue: "Hue",
  saturation: "Saturation",
  color: "Color",
  luminosity: "Luminosity",
};

/** SVG path data to PDF path operators. */
export function pathOps(d: string): string {
  const ops: string[] = [];
  for (const sub of P.parsePath(d)) {
    const [first] = sub.anchors;
    if (!first) continue;
    ops.push(`${num(first.x)} ${num(first.y)} m`);
    const segments = P.segments(sub);
    segments.forEach((s, i) => {
      // A closed path's straight closing segment is what h draws.
      if (sub.closed && s.line && i === segments.length - 1) return;
      if (s.line) ops.push(`${num(s.p3.x)} ${num(s.p3.y)} l`);
      else ops.push(`${num(s.p1.x)} ${num(s.p1.y)} ${num(s.p2.x)} ${num(s.p2.y)} ${num(s.p3.x)} ${num(s.p3.y)} c`);
    });
    if (sub.closed) ops.push("h");
  }
  return ops.join("\n");
}

const rgb = (c: RGBA) => `${num(c.r / 255)} ${num(c.g / 255)} ${num(c.b / 255)}`;

type Resources = {
  gstates: Map<string, string>;
  shadings: Map<string, { name: string; paint: Extract<Paint, { kind: "linear" | "radial" }> }>;
  images: Map<string, string>;
  usedHelvetica: boolean;
};

class Page {
  readonly ops: string[] = [];
  constructor(
    private readonly res: Resources,
    private readonly assets: PdfAssets,
  ) {}

  private gstate(fillAlpha: number, strokeAlpha: number, blend?: string): string | null {
    const bm = blend ? BLEND[blend] : undefined;
    if (fillAlpha >= 1 && strokeAlpha >= 1 && !bm) return null;
    const key = `${num(fillAlpha)}|${num(strokeAlpha)}|${bm ?? ""}`;
    let name = this.res.gstates.get(key);
    if (!name) {
      name = `GS${this.res.gstates.size + 1}`;
      this.res.gstates.set(key, name);
    }
    return name;
  }

  private shading(paint: Extract<Paint, { kind: "linear" | "radial" }>): string {
    const key = JSON.stringify(paint);
    let entry = this.res.shadings.get(key);
    if (!entry) {
      entry = { name: `Sh${this.res.shadings.size + 1}`, paint };
      this.res.shadings.set(key, entry);
    }
    return entry.name;
  }

  private image(href: string): string | null {
    if (!this.assets.images.has(href)) return null;
    let name = this.res.images.get(href);
    if (!name) {
      name = `Im${this.res.images.size + 1}`;
      this.res.images.set(href, name);
    }
    return name;
  }

  /** Fills a path with a paint. `alpha` is the opacity inherited from groups. */
  private fill(path: string, paint: Paint, alpha: number, evenOdd = false) {
    if (paint.kind === "color") {
      const a = paint.color.a * alpha;
      if (a <= 0) return;
      const gs = this.gstate(a, 1);
      this.ops.push("q");
      if (gs) this.ops.push(`/${gs} gs`);
      this.ops.push(`${rgb(paint.color)} rg`, path, evenOdd ? "f*" : "f", "Q");
      return;
    }
    // Shadings have no alpha of their own; the stops' average opacity stands in for it.
    const average = paint.stops.reduce((sum, stop) => sum + stop.color.a, 0) / Math.max(1, paint.stops.length);
    const gs = this.gstate(average * alpha, 1);
    const name = this.shading(paint);
    this.ops.push("q");
    if (gs) this.ops.push(`/${gs} gs`);
    this.ops.push(path, evenOdd ? "W* n" : "W n");
    // PDF's radial shading is circular: an elliptical gradient is that circle (radius rx) drawn in a space squashed
    // to ry / rx about its centre, set up after the clip so the clip keeps its own shape.
    if (paint.kind === "radial" && Math.abs(paint.ry - paint.rx) > 1e-6 && paint.rx > 0) {
      const s = paint.ry / paint.rx;
      this.ops.push(`1 0 0 ${num(s)} 0 ${num(paint.cy * (1 - s))} cm`);
    }
    this.ops.push(`/${name} sh`, "Q");
  }

  private stroke(path: string, stroke: Stroke, alpha: number) {
    const color =
      stroke.paint.kind === "color" ? stroke.paint.color : (stroke.paint.stops[0]?.color ?? { r: 0, g: 0, b: 0, a: 1 });
    const a = color.a * alpha;
    if (a <= 0 || stroke.width <= 0) return;
    const gs = this.gstate(1, a);
    this.ops.push("q");
    if (gs) this.ops.push(`/${gs} gs`);
    this.ops.push(`${rgb(color)} RG`, `${num(stroke.width)} w`);
    if (stroke.dash?.length) this.ops.push(`[${stroke.dash.map(num).join(" ")}] 0 d`);
    this.ops.push(`${stroke.cap === "round" ? 1 : stroke.cap === "square" ? 2 : 0} J`);
    this.ops.push(`${stroke.join === "round" ? 1 : stroke.join === "bevel" ? 2 : 0} j`);
    this.ops.push(path, "S", "Q");
  }

  private clip(shape: Shape) {
    this.ops.push(pathOps(shapePath(shape)), shape.kind === "path" && shape.evenOdd ? "W* n" : "W n");
  }

  private drawImage(href: string, x: number, y: number, width: number, height: number, alpha: number) {
    const name = this.image(href);
    if (!name || width <= 0 || height <= 0) return;
    const gs = this.gstate(alpha, alpha);
    this.ops.push("q");
    if (gs) this.ops.push(`/${gs} gs`);
    // The page is flipped to CSS's y-down, so the unit square is flipped back for the picture.
    this.ops.push(`${num(width)} 0 0 ${num(-height)} ${num(x)} ${num(y + height)} cm`, `/${name} Do`, "Q");
  }

  private text(item: Extract<SceneItem, { kind: "text" }>, alpha: number) {
    const size = item.font.size;
    for (const word of item.words) {
      const outline = this.assets.outline?.(item, word) ?? null;
      if (outline) {
        const path = pathOps(outline);
        if (path) {
          this.fill(path, item.fill, alpha);
          if (item.stroke) this.stroke(path, item.stroke, alpha);
        }
      }
      // The text layer: invisible over outlines, visible Helvetica when the font couldn't be read.
      if (!word.text.trim()) continue;
      this.res.usedHelvetica = true;
      const natural = helveticaWidth(word.text, size);
      const scale = natural > 0 && word.width > 0 ? (word.width / natural) * 100 : 100;
      const color =
        item.fill.kind === "color" ? item.fill.color : (item.fill.stops[0]?.color ?? { r: 0, g: 0, b: 0, a: 1 });
      this.ops.push("BT", `/F1 ${num(size)} Tf`, `${outline ? 3 : 0} Tr`, `${num(scale)} Tz`);
      if (!outline) this.ops.push(`${rgb(color)} rg`);
      this.ops.push(`1 0 0 -1 ${num(word.x)} ${num(word.y)} Tm`, `${pdfString(word.text)} Tj`, "ET");
    }
    for (const line of item.decorations) {
      const path = `${num(line.x1)} ${num(line.y - line.thickness / 2)} ${num(line.x2 - line.x1)} ${num(line.thickness)} re`;
      this.fill(path, { kind: "color", color: line.color }, alpha);
    }
  }

  draw(node: SceneItem, alpha: number) {
    switch (node.kind) {
      case "group": {
        const opacity = alpha * (node.opacity ?? 1);
        if (opacity <= 0) return;
        this.ops.push("q");
        if (node.transform && !isIdentity(node.transform)) this.ops.push(`${node.transform.map(num).join(" ")} cm`);
        const gs = node.blend ? this.gstate(1, 1, node.blend) : null;
        if (gs) this.ops.push(`/${gs} gs`);
        if (node.clip) this.clip(node.clip);
        for (const child of node.children) this.draw(child, opacity);
        this.ops.push("Q");
        return;
      }
      case "shape": {
        const path = pathOps(shapePath(node.shape));
        const evenOdd = node.shape.kind === "path" && !!node.shape.evenOdd;
        if (node.fill) this.fill(path, node.fill, alpha, evenOdd);
        if (node.stroke) this.stroke(path, node.stroke, alpha);
        return;
      }
      case "image": {
        this.ops.push("q");
        if (node.clip) this.clip(node.clip);
        this.drawImage(node.href, node.x, node.y, node.width, node.height, alpha);
        this.ops.push("Q");
        return;
      }
      case "text":
        this.text(node, alpha);
        return;
      case "svg": {
        if (!node.paths) return;
        for (const shape of node.paths) {
          const a = alpha * shape.opacity;
          this.ops.push("q", `${shape.transform.map(num).join(" ")} cm`);
          const path = pathOps(shape.d);
          if (shape.fill) this.fill(path, shape.fill, a, shape.fillRule === "evenodd");
          if (shape.stroke) this.stroke(path, shape.stroke, a);
          this.ops.push("Q");
        }
        return;
      }
      case "raster":
        this.drawImage(node.href, node.x, node.y, node.width, node.height, alpha);
        return;
    }
  }
}

function stopsFunction(paint: Extract<Paint, { kind: "linear" | "radial" }>): string {
  const stops = [...paint.stops].sort((a, b) => a.offset - b.offset);
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) return "<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0] /C1 [0 0 0] /N 1 >>";
  // Pad to 0 and 1 so the shading's domain is covered.
  if (first.offset > 0) stops.unshift({ offset: 0, color: first.color });
  if (last.offset < 1) stops.push({ offset: 1, color: last.color });
  const pieces: string[] = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i] as (typeof stops)[number];
    const b = stops[i + 1] as (typeof stops)[number];
    pieces.push(`<< /FunctionType 2 /Domain [0 1] /C0 [${rgb(a.color)}] /C1 [${rgb(b.color)}] /N 1 >>`);
  }
  if (pieces.length === 1) return pieces[0] as string;
  const bounds = stops.slice(1, -1).map((stop) => num(Math.min(1, Math.max(0, stop.offset))));
  const encode = pieces.map(() => "0 1").join(" ");
  return `<< /FunctionType 3 /Domain [0 1] /Functions [${pieces.join(" ")}] /Bounds [${bounds.join(" ")}] /Encode [${encode}] >>`;
}

function shadingDict(paint: Extract<Paint, { kind: "linear" | "radial" }>): string {
  const fn = stopsFunction(paint);
  if (paint.kind === "linear") {
    return `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${[paint.x1, paint.y1, paint.x2, paint.y2].map(num).join(" ")}] /Function ${fn} /Extend [true true] >>`;
  }
  // A circle of the horizontal radius; the page squashes it to the ellipse's height where it is painted (fill()).
  return `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [${[paint.cx, paint.cy, 0, paint.cx, paint.cy, paint.rx].map(num).join(" ")}] /Function ${fn} /Extend [true true] >>`;
}

/** Writes one PDF with a page per scene. */
export async function scenesToPdf(scenes: Scene[], assets: PdfAssets, options: PdfOptions = {}): Promise<Uint8Array> {
  const objects: (Uint8Array | null)[] = [];
  const reserve = () => {
    objects.push(null);
    return objects.length;
  };
  const set = (id: number, body: string | Uint8Array) => {
    objects[id - 1] = typeof body === "string" ? latin1(body) : body;
  };
  const stream = async (dict: string, data: Uint8Array, compress = true) => {
    const packed = compress && options.deflate ? await options.deflate(data) : data;
    const filter = compress && options.deflate ? " /Filter /FlateDecode" : "";
    const head = latin1(`<< ${dict} /Length ${packed.byteLength}${filter} >>\nstream\n`);
    const tail = latin1("\nendstream");
    const out = new Uint8Array(head.byteLength + packed.byteLength + tail.byteLength);
    out.set(head, 0);
    out.set(packed, head.byteLength);
    out.set(tail, head.byteLength + packed.byteLength);
    return out;
  };

  const catalog = reserve();
  const pagesId = reserve();
  const res: Resources = { gstates: new Map(), shadings: new Map(), images: new Map(), usedHelvetica: false };
  const pageIds: number[] = [];
  const contents: { id: number; content: number; width: number; height: number }[] = [];

  for (const scene of scenes) {
    const page = new Page(res, assets);
    // Flip to CSS's y-down, so every coordinate is written as measured.
    page.ops.push(`1 0 0 -1 0 ${num(scene.height)} cm`);
    if (scene.background && scene.background.a > 0) {
      page.draw(
        {
          kind: "shape",
          shape: { kind: "rect", x: 0, y: 0, width: scene.width, height: scene.height },
          fill: { kind: "color", color: scene.background },
        },
        1,
      );
    }
    for (const node of scene.items) page.draw(node, 1);
    const id = reserve();
    const content = reserve();
    set(content, await stream("", encoder.encode(page.ops.join("\n"))));
    pageIds.push(id);
    contents.push({ id, content, width: scene.width, height: scene.height });
  }

  // Shared resources: every page gets the same dictionary.
  const gstateEntries: string[] = [];
  for (const [key, name] of res.gstates) {
    const [ca, CA, bm] = key.split("|");
    const id = reserve();
    set(id, `<< /Type /ExtGState /ca ${ca} /CA ${CA}${bm ? ` /BM /${bm}` : ""} >>`);
    gstateEntries.push(`/${name} ${id} 0 R`);
  }
  const shadingEntries: string[] = [];
  for (const { name, paint } of res.shadings.values()) {
    const id = reserve();
    set(id, shadingDict(paint));
    shadingEntries.push(`/${name} ${id} 0 R`);
  }
  const imageEntries: string[] = [];
  for (const [href, name] of res.images) {
    const image = assets.images.get(href);
    if (!image) continue;
    const id = reserve();
    if (image.kind === "jpeg") {
      set(
        id,
        await stream(
          `/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
          image.data,
          false,
        ),
      );
    } else {
      let smask = "";
      if (image.alpha) {
        const maskId = reserve();
        set(
          maskId,
          await stream(
            `/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceGray /BitsPerComponent 8`,
            image.alpha,
          ),
        );
        smask = ` /SMask ${maskId} 0 R`;
      }
      set(
        id,
        await stream(
          `/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8${smask}`,
          image.rgb,
        ),
      );
    }
    imageEntries.push(`/${name} ${id} 0 R`);
  }
  let fontEntry = "";
  if (res.usedHelvetica) {
    const id = reserve();
    set(id, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    fontEntry = `/Font << /F1 ${id} 0 R >>`;
  }
  const resources = `<< /ProcSet [/PDF /Text /ImageC] ${fontEntry} ${gstateEntries.length ? `/ExtGState << ${gstateEntries.join(" ")} >>` : ""} ${shadingEntries.length ? `/Shading << ${shadingEntries.join(" ")} >>` : ""} ${imageEntries.length ? `/XObject << ${imageEntries.join(" ")} >>` : ""} >>`;

  for (const page of contents) {
    set(
      page.id,
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Resources ${resources} /Contents ${page.content} 0 R >>`,
    );
  }
  set(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
  set(catalog, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  const info = reserve();
  set(info, `<< /Producer (Nollie) /Title ${pdfString(options.title ?? scenes[0]?.name ?? "Export")} >>`);

  // Assemble with byte offsets for the cross-reference table.
  const chunks: Uint8Array[] = [latin1("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")];
  let offset = chunks[0]?.byteLength ?? 0;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    const head = latin1(`${i + 1} 0 obj\n`);
    const tail = latin1("\nendobj\n");
    offsets.push(offset);
    const payload = body ?? latin1("null");
    chunks.push(head, payload, tail);
    offset += head.byteLength + payload.byteLength + tail.byteLength;
  });
  const xref = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f ",
    ...offsets.map((value) => `${String(value).padStart(10, "0")} 00000 n `),
    "trailer",
    `<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>`,
    "startxref",
    String(offset),
    "%%EOF\n",
  ].join("\n");
  chunks.push(latin1(`${xref}`));
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** Browser deflate for PDF streams (zlib format, which is what FlateDecode reads). */
export async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export type { Matrix };
