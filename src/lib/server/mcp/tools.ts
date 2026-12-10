import { SPLINE_TYPE } from "@straye/doc";
import { type DocOp, pagedHost, type StoreImage } from "../paged-host";
import { type PagedOutcome, pagedCommentContext, renderGroups, runPagedCall } from "../paged-mcp";
import { NO_RENDERER, type Renderer } from "../render/page";
import { OUT_OF_TIME } from "./batch";
import {
  base64,
  imageToJpeg,
  OutOfTime,
  renderImages,
  renderPdf,
  SOCIAL_IMAGE_SIZE,
  screenshot,
  socialImage,
} from "./browser";
import { pinnedNodeIds, shapeCommentResult } from "./comments";
import { RIVE_TYPE, readRiveContents, resolveRive } from "./embed-place";
import { fontFamilyInfo } from "./fonts";
import { GUIDES, IMAGE_GENERATION_OFF } from "./guides";
import { searchIconsTool } from "./icon-tools";
import type { FileRef, Identity } from "./identity";
import { joinRenderHtml } from "./render-html";
import { type Content, data, errorResult, fileHeader, ToolError, type ToolResult, text } from "./results";
import type { RenderFont } from "./room-rpc";
import type { ExportItem, RenderJob, RoomOutcome } from "./room-tools";
import { readSplineContents, resolveSpline } from "./spline-place";
import { readOnly, TOOL_DEFINITIONS, TOOL_TIMEOUT_MS } from "./tool-definitions";
import { invalidArgsMessage, validateArgs } from "./validate";
import { renderVideo } from "./video";

// What each MCP tool does, once handler.ts has checked the bearer and counted the call. Runs in a Node action in
// Convex (convex/mcpTools.ts), which hands in a ToolHost: Convex's own functions, called directly.
//
// Where each tool runs:
//   Convex        list_files, open_file, create_file, the comment tools (file and team data, convex/mcp.ts)
//   Convex docs   node, page and token tools, on the live docs (convex/docOps.ts ops), so open editors see changes
//                 at once: shell tools on the file's shell doc, the rest on the page they target, one page at a time
//                 (paged-mcp.ts, paged-host.ts)
//   Renderer      get_screenshot, export, export_combined_pdf, get_fill_image and social images: the render page's
//                 HTML drawn by the deployment's renderer (src/lib/server/render)
//   Here          get_guide, search_icons, get_font_family_info (with the team's uploaded fonts)

/** The convex/mcp.ts functions the tools call, by name (convex/lib/mcpOps.ts). */
export type McpOp =
  | "identify"
  | "begin"
  | "listFiles"
  | "file"
  | "openFile"
  | "createFile"
  | "listCommentThreads"
  | "getCommentThread"
  | "listCommentThreadAuthors"
  | "setCommentThreadStatus"
  | "teamFonts"
  | "fileFonts";

/** What the tools need from the deployment. */
export type ToolHost = {
  /** A convex/mcp.ts function. Refusals come back as ToolErrors, a refused key as KeyRefused. */
  op<T>(op: McpOp, args: Record<string, unknown>): Promise<T>;
  /** An operation on a file's docs (convex/docOps.ts). */
  docOp: DocOp;
  /** Stores a data: URL image an agent passed with the file (convex/assets.ts). */
  storeImage: StoreImage;
  /** Stores bytes the server made (a social image) with the file's uploads; answers the asset URL. */
  storeAsset(fileId: string, keyId: string, bytes: Uint8Array, contentType: string): Promise<string>;
  /** Deletes an asset storeAsset stored, by its URL, for a call that failed after storing it. */
  deleteAsset?(url: string): Promise<void>;
  /** Stores an export download; answers a link that lasts an hour. */
  storeExport(
    fileId: string,
    keyId: string,
    name: string,
    extension: string,
    contentType: string,
    bytes: Uint8Array,
  ): Promise<{ url: string; fileName: string }>;
  /**
   * A stored upload's bytes by the URL a fill names: "missing" when it is one of this deployment's asset URLs but
   * nothing is stored there, null when it isn't one (it is then fetched).
   */
  readAsset(url: string): Promise<{ bytes: Uint8Array; contentType: string } | "missing" | null>;
  /** What draws screenshots and exports, or null when the deployment has none. */
  renderer: Renderer | null;
  /** Whether the server may fetch a URL an agent gave (public internet only, render/network.ts). Node only. */
  mayFetch?: (url: string) => Promise<boolean>;
  /**
   * What fetches those URLs: one that checks every address it connects to (render/network.ts publicFetch), since
   * mayFetch's own lookup can answer differently from the fetch's. Node only.
   */
  fetcher?: typeof fetch;
  /** The app's origin (SITE_URL), for file URLs. */
  appOrigin: string;
  /** The Convex site (CONVEX_SITE_URL), where render pages resolve relative URLs. */
  siteOrigin: string;
};

/** An export stops drawing this long before the call times out, to store its files and answer. */
const EXPORT_ANSWER_MS = 8_000;
/** And starts no new artboard this long before that: one page load takes a few seconds, at worst about twenty. */
const EXPORT_LAST_START_MS = 15_000;
const BY_NAME = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

const COMMENT_TOOLS = new Set([
  "list_comment_threads",
  "get_comment_thread",
  "list_comment_thread_authors",
  "set_comment_thread_status",
]);
const canWrite = (identity: Identity) => identity.role !== "viewer";

/** A file ID from a bare ID, a /file/<id> path or a full URL, plus a page ID when the URL carries one. */
export function parseFileRef(value: string): { fileId: string; pageId?: string } | null {
  const trimmed = value.trim();
  const path = /\/file\/([\w-]+)(?:\/([\w-]+))?/.exec(trimmed);
  if (path?.[1]) return { fileId: path[1], ...(path[2] ? { pageId: path[2] } : {}) };
  return /^[\w-]+$/.test(trimmed) ? { fileId: trimmed } : null;
}

export type Context = {
  host: ToolHost;
  identity: Identity;
  hash: string;
  /** The app's origin, for file URLs. */
  origin: string;
  /** When the call in progress times out (ms since the epoch). */
  deadline?: number;
  /** The team fonts render pages use, read once per call. */
  fonts?: Promise<RenderFont[]>;
};

async function fileFor(context: Context, fileId: unknown): Promise<FileRef> {
  return context.host.op<FileRef>("file", {
    hash: context.hash,
    ...(typeof fileId === "string" && fileId ? { fileId } : {}),
  });
}

/** Where a file's nodes are, from the call that named them. */
type Located = Pick<PagedOutcome, "pageOf" | "page" | "order">;

/** A file's docs, for its MCP calls. */
function pagedFor(context: Context, fileId: string) {
  return pagedHost(context.host.docOp, fileId, { agent: agentOf(context) }, context.host.storeImage);
}

async function roomCall(
  context: Context,
  file: FileRef,
  tool: string,
  args: Record<string, unknown>,
): Promise<RoomOutcome & { located: Located }> {
  const call = {
    tool,
    args,
    file: { id: file.id, name: file.name },
    focus: file.focus ? { pageId: file.focus.pageId, selection: file.focus.selection } : null,
    origin: context.origin,
    agent: agentOf(context),
  };
  // No doc holds the whole file, so the call goes to the pages holding what it names (paged-mcp.ts).
  const { pageOf, page, order, ...outcome } = await runPagedCall(pagedFor(context, file.id), call);
  return { ...outcome, located: { pageOf, page, order } };
}

/** The agent a key shows as in the file, named after the key, as version history and comments name it. */
function agentOf(context: Context) {
  return { keyId: context.identity.keyId, name: context.identity.keyName };
}

/** A page with nothing on it: a render of nodes no page holds finds none of them, as a missing node should. */
const EMPTY_PAGE = '<!doctype html><html><head></head><body><div id="world"></div></body></html>';

/**
 * The render page for nodes, drawn from the live docs: one page by its id, several one after another, joined. Its
 * relative URLs resolve on the Convex site, and the team's uploaded fonts are in it.
 */
async function renderHtml(context: Context, fileId: string, nodeIds: string[], located: Located): Promise<string> {
  if (!context.host.renderer) throw new ToolError(NO_RENDERER);
  const groups = renderGroups(nodeIds, located);
  if (!groups.length) return EMPTY_PAGE;
  // A missing font list draws the page with fallbacks rather than failing the screenshot.
  context.fonts ??= context.host.op<RenderFont[]>("fileFonts", { fileId }).catch((error: unknown) => {
    console.warn("render: team fonts unavailable", error);
    return [];
  });
  const fonts = await context.fonts;
  const parts: string[] = [];
  for (const group of groups)
    parts.push(
      await context.host.docOp<string>(fileId, "renderHtml", {
        pageId: group.pageId,
        nodeIds: group.nodeIds,
        origin: context.host.siteOrigin,
        fonts,
      }),
    );
  return joinRenderHtml(parts);
}

/**
 * Exported files are stored under exports/<fileId>/ and download for an hour through a signed link
 * (convex/assets.ts), since a remote server can't write to the agent's disk.
 */
async function storeExport(
  context: Context,
  fileId: string,
  name: string,
  extension: string,
  contentType: string,
  bytes: Uint8Array,
) {
  const stored = await context.host.storeExport(fileId, context.identity.keyId, name, extension, contentType, bytes);
  return { filePath: stored.url, fileName: stored.fileName };
}

const RASTER_PDF_NOTE =
  "PDF pages are pictures of the nodes at 2x, because the browser on this deployment can't print vector PDFs.";

const suffix = (scale: string) => (scale === "1x" ? "" : `@${scale.replace(/x$/, "x")}`);

/** The files an export made, in the order its items were asked for; items that failed are left out. */
export function inRequestOrder<I, E>(items: I[], made: Map<I, E>): E[] {
  return items.flatMap((item) => {
    const done = made.get(item);
    return done ? [done] : [];
  });
}

async function runJob(context: Context, file: FileRef, job: RenderJob, located: Located): Promise<ToolResult> {
  const env = { renderer: context.host.renderer };
  if (job.kind === "screenshot") {
    try {
      const shot = await screenshot(
        env,
        await renderHtml(context, file.id, [job.nodeId], located),
        job.nodeId,
        job.scale,
        job.time,
      );
      const content: Content[] = [{ type: "image", data: shot.data, mimeType: "image/jpeg" }];
      if (shot.resized)
        content.push(text(`Note: Image was resized to ${shot.width}x${shot.height}px to fit size limits.`));
      if (shot.imagesPending)
        content.push(text("Note: Some images did not finish loading before the screenshot was taken."));
      return { content };
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError(
        `Failed to capture screenshot of node "${job.nodeId}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (job.kind === "socialImage") {
    // The frame drawn at 1200 by 630 and kept for good with the file's uploads (assets/, purged with the file), so
    // the page's head can point at it; then the page's SEO takes it, as the editor's Render frame does.
    let bytes: Uint8Array;
    try {
      bytes = await socialImage(env, await renderHtml(context, file.id, [job.sourceId], located), job.sourceId);
    } catch (error) {
      if (error instanceof ToolError && !context.host.renderer) throw error;
      throw new ToolError(
        `Failed to render frame "${job.sourceId}" as the social image: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const url = await context.host.storeAsset(file.id, context.identity.keyId, bytes, "image/png");
    const image = {
      url,
      frameId: job.sourceId,
      width: SOCIAL_IMAGE_SIZE.width,
      height: SOCIAL_IMAGE_SIZE.height,
      renderedAt: Date.now(),
      ...(job.alt ? { alt: job.alt } : {}),
    };
    const outcome = await roomCall(context, file, "set_page_seo", {
      fileId: file.id,
      nodeId: job.pageId,
      seo: { socialImage: image },
    });
    if (!outcome.result) throw new ToolError("Storing the social image didn't go through. Try again.");
    return outcome.result;
  }
  if (job.kind === "fill") {
    const source = await fetchImage(context, job.url);
    if (!source)
      throw new ToolError(
        `Failed to fetch image from node "${job.nodeId}". The image URL may be expired or inaccessible.`,
      );
    const image = await imageToJpeg(env, source.dataUrl);
    const originalUrl = job.url.startsWith("/") ? `${context.host.siteOrigin}${job.url}` : job.url;
    return {
      content: [
        { type: "image", data: image.data, mimeType: "image/jpeg" },
        text(
          JSON.stringify({
            originalUrl,
            mimeType: "image/jpeg",
            width: image.width,
            height: image.height,
            ...(image.resized ? { note: "Image was resized to fit size limits." } : {}),
          }),
        ),
      ],
    };
  }
  if (job.kind === "pdf") {
    if (!job.nodeIds.length) return { content: [data({ exports: [] })] };
    const pdf = await renderPdf(env, await renderHtml(context, file.id, job.nodeIds, located), job.nodeIds);
    if (!pdf.included.length) return { content: [data({ exports: [] })] };
    const stored = await storeExport(context, file.id, job.name, "pdf", "application/pdf", pdf.bytes);
    return {
      content: [
        data({
          ...(pdf.raster ? { note: RASTER_PDF_NOTE } : {}),
          exports: pdf.included.map((nodeId) => ({ nodeId, ...stored })),
        }),
      ],
    };
  }
  // Images and single-node PDFs, one page load per artboard. Files come back in the order they were asked for, so
  // agents can match them to their request, although SVGs and PDFs are made before the pictures.
  const made = new Map<ExportItem, { nodeId: string; filePath: string; fileName: string }>();
  let rasterPdf = false;
  const errors = [...job.errors];
  const raster = job.items.filter((item) => ["png", "jpg", "webp"].includes(item.format));
  // A big batch answers in time with what it made: drawing stops before the call's timeout, and the nodes it didn't
  // reach are listed in errors, to export again (batch.ts).
  const stopAt = (context.deadline ?? Date.now() + TOOL_TIMEOUT_MS) - EXPORT_ANSWER_MS;
  const startBy = stopAt - EXPORT_LAST_START_MS;
  const outOfTime = (item: ExportItem) => errors.push({ nodeId: item.nodeId, error: OUT_OF_TIME });
  for (const item of job.items) {
    const drawn = item.format === "pdf" || item.format === "mp4" || item.format === "webm" || item.format === "gif";
    if (drawn && Date.now() >= startBy) {
      outOfTime(item);
      continue;
    }
    if (item.format === "svg" && item.svg) {
      made.set(item, {
        nodeId: item.nodeId,
        ...(await storeExport(
          context,
          file.id,
          `${item.name}${suffix(item.scale)}`,
          "svg",
          "image/svg+xml",
          new TextEncoder().encode(item.svg),
        )),
      });
    } else if (item.format === "pdf") {
      const pdf = await renderPdf(env, await renderHtml(context, file.id, [item.nodeId], located), [item.nodeId]);
      if (pdf.raster) rasterPdf = true;
      if (pdf.included.length)
        made.set(item, {
          nodeId: item.nodeId,
          ...(await storeExport(context, file.id, item.name, "pdf", "application/pdf", pdf.bytes)),
        });
      else errors.push({ nodeId: item.nodeId, error: "Cannot export node as pdf" });
    } else if (item.format === "avif") {
      errors.push({
        nodeId: item.nodeId,
        error: "AVIF export isn't available in Nollie yet. Try png, jpg or webp.",
      });
    } else if (item.format === "mp4" || item.format === "webm" || item.format === "gif") {
      try {
        const video = await renderVideo(
          env,
          await renderHtml(context, file.id, [item.nodeId], located),
          {
            nodeId: item.nodeId,
            format: item.format,
            scale: item.scale,
            durationSeconds: item.durationSeconds ?? 10,
            fps: 30,
          },
          item.background ?? "#F4F4F5",
        );
        made.set(item, {
          nodeId: item.nodeId,
          ...(await storeExport(context, file.id, item.name, item.format, video.contentType, video.bytes)),
        });
      } catch (error) {
        errors.push({ nodeId: item.nodeId, error: error instanceof Error ? error.message : String(error) });
      }
    } else if (!["png", "jpg", "webp"].includes(item.format)) {
      errors.push({ nodeId: item.nodeId, error: `Unsupported export format: ${item.format}` });
    }
  }
  if (raster.length) {
    const groups = new Map<string, ExportItem[]>();
    for (const item of raster) groups.set(item.nodeId, [...(groups.get(item.nodeId) ?? []), item]);
    const jobs = await Promise.all(
      [...groups.entries()].map(async ([nodeId, items]) => ({
        html: await renderHtml(context, file.id, [nodeId], located),
        items,
      })),
    );
    const rendered = await renderImages(env, jobs, { startBy, stopAt });
    // Stored side by side rather than one after another: dozens of writes in a row added seconds to a big batch.
    await Promise.all(
      raster.map(async (item) => {
        const result = rendered.get(`${item.nodeId}|${item.format}|${item.scale}`);
        if (result instanceof OutOfTime) {
          outOfTime(item);
          return;
        }
        if (!result || result instanceof Error) {
          errors.push({
            nodeId: item.nodeId,
            error: result
              ? `No DOM element found for node ${item.nodeId}: ${result.message}`
              : `No DOM element found for node ${item.nodeId}`,
          });
          return;
        }
        made.set(item, {
          nodeId: item.nodeId,
          ...(await storeExport(
            context,
            file.id,
            `${item.name}${suffix(item.scale)}`,
            result.extension,
            result.contentType,
            result.bytes,
          )),
        });
      }),
    );
  }
  const exports = inRequestOrder(job.items, made);
  return {
    content: [data({ ...(rasterPdf ? { note: RASTER_PDF_NOTE } : {}), exports, ...(errors.length ? { errors } : {}) })],
  };
}

/**
 * place_rive's arguments for the page: its .riv stored with the file (embed-place.ts) and named by its asset URL,
 * and what the file holds as the deployment's renderer reads it (artboards, state machines, inputs), for sizing the
 * frame and checking the names given. A file the renderer can't read still places; the result says why.
 */
async function placeRiveArgs(
  context: Context,
  file: FileRef,
  args: Record<string, unknown>,
): Promise<{ args: Record<string, unknown>; stored: string | null }> {
  const resolved = await resolveRive(file.id, args, {
    store: (bytes) => context.host.storeAsset(file.id, context.identity.keyId, bytes, RIVE_TYPE),
    read: async (url) => {
      const stored = await context.host.readAsset(url);
      return stored === "missing" || stored === null ? stored : { bytes: stored.bytes };
    },
    ...(context.host.mayFetch ? { mayFetch: context.host.mayFetch } : {}),
    ...(context.host.fetcher ? { fetcher: context.host.fetcher } : {}),
  });
  let contents: unknown = null;
  let unread: string | null = null;
  if (context.host.renderer) {
    try {
      contents = await readRiveContents({ renderer: context.host.renderer }, resolved.asset, context.host.appOrigin);
    } catch (error) {
      unread = error instanceof Error ? error.message : String(error);
    }
  }
  const { file: _bytes, url: _url, ...rest } = args;
  return {
    args: {
      ...rest,
      asset: resolved.asset,
      ...(resolved.name ? { fileName: resolved.name } : {}),
      ...(contents ? { contents } : {}),
      ...(unread ? { unread } : {}),
    },
    stored: resolved.stored ? resolved.asset : null,
  };
}

/**
 * place_spline's arguments for the page: its scene kept with the file (spline-place.ts) and named by its asset URL,
 * with its code export URL as sourceUrl, and what the scene holds as the deployment's renderer reads it (variables,
 * events), for checking the variables given. A scene the renderer can't read still places; the result says why.
 */
async function placeSplineArgs(
  context: Context,
  file: FileRef,
  args: Record<string, unknown>,
): Promise<{ args: Record<string, unknown>; stored: string | null }> {
  const resolved = await resolveSpline(file.id, args, {
    store: (bytes) => context.host.storeAsset(file.id, context.identity.keyId, bytes, SPLINE_TYPE),
    read: async (url) => {
      const stored = await context.host.readAsset(url);
      return stored === "missing" || stored === null ? stored : { bytes: stored.bytes };
    },
    ...(context.host.mayFetch ? { mayFetch: context.host.mayFetch } : {}),
    ...(context.host.fetcher ? { fetcher: context.host.fetcher } : {}),
  });
  let contents: unknown = null;
  let unread: string | null = null;
  if (context.host.renderer) {
    try {
      contents = await readSplineContents({ renderer: context.host.renderer }, resolved.scene, context.host.appOrigin);
    } catch (error) {
      unread = error instanceof Error ? error.message : String(error);
    }
  }
  const { url: _url, asset: _asset, ...rest } = args;
  return {
    args: {
      ...rest,
      scene: resolved.scene,
      ...(resolved.sourceUrl ? { sourceUrl: resolved.sourceUrl } : {}),
      ...(contents ? { contents } : {}),
      ...(unread ? { unread } : {}),
    },
    stored: resolved.stored ? resolved.scene : null,
  };
}

/** An image fill's bytes as a data: URL: uploads straight from storage, anything else fetched. */
async function fetchImage(context: Context, url: string): Promise<{ dataUrl: string } | null> {
  if (url.startsWith("data:")) return { dataUrl: url };
  let bytes: Uint8Array;
  let type: string;
  const stored = await context.host.readAsset(url);
  if (stored === "missing") return null;
  if (stored) {
    bytes = stored.bytes;
    type = stored.contentType || "image/png";
  } else if (/^https?:\/\//.test(url)) {
    const response = await fetch(url).catch(() => null);
    if (!response?.ok) return null;
    bytes = new Uint8Array(await response.arrayBuffer());
    type = response.headers.get("Content-Type")?.split(";")[0] ?? "image/png";
  } else return null;
  return { dataUrl: `data:${type};base64,${base64(bytes)}` };
}

export async function callTool(context: Context, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const tool = BY_NAME.get(name);
  if (!tool) return errorResult(`Unknown tool: ${name}`);
  const issues = validateArgs(tool.inputSchema, args);
  if (issues.length) return errorResult(invalidArgsMessage(name, issues));
  if (!readOnly(tool) && !canWrite(context.identity))
    return errorResult(
      context.identity.kind === "oauth"
        ? "You're a viewer on this team, so this agent can read files but not change them."
        : "This access key belongs to a viewer, so it can read files but not change them.",
    );

  if (name === "get_guide") {
    const topic = String(args.topic ?? "");
    if (topic === "image-generation") return { content: [text(IMAGE_GENERATION_OFF)] };
    const guide = GUIDES[topic];
    // An unknown topic is an error that lists the topics there are, so the agent can retry with a real one.
    if (!guide)
      return errorResult(`Unknown guide topic: "${topic}". Available topics: ${Object.keys(GUIDES).join(", ")}`);
    return { content: [text(guide.text)] };
  }
  // The icon library is the same for every file, so searching it needs none.
  if (name === "search_icons") return searchIconsTool(args);
  if (name === "get_font_family_info") {
    const names = Array.isArray(args.familyNames) ? args.familyNames.map(String) : [];
    const teamFonts = await context.host.op<RenderFont[]>("teamFonts", { hash: context.hash });
    return { content: [data(await fontFamilyInfo(names, teamFonts))] };
  }
  if (name === "list_files") {
    const limit = typeof args.limit === "number" ? args.limit : 50;
    type Listed = { id: string; name: string; updatedAt: number; createdAt: number; open?: boolean; active?: boolean };
    const listed = await context.host.op<{ teamId: string; teamName: string; files: Listed[]; count: number }>(
      "listFiles",
      { hash: context.hash, limit },
    );
    const take = Math.min(Math.max(Math.floor(limit), 1), 200);
    // Convex hands objects back with sorted keys; rebuild them in the fixed field order agents rely on.
    return {
      content: [
        data({
          teamId: listed.teamId,
          teamName: listed.teamName,
          files: listed.files.map((file) => ({
            id: file.id,
            name: file.name,
            updatedAt: Math.round(file.updatedAt),
            createdAt: Math.round(file.createdAt),
            ...(file.open ? { open: true } : {}),
            ...(file.active ? { active: true } : {}),
          })),
          count: listed.count,
          ...(listed.count > listed.files.length
            ? {
                truncated: true,
                truncatedMessage: `Showing first ${take} of ${listed.count} files. Pass a larger limit (up to 200) to see more.`,
              }
            : {}),
        }),
      ],
    };
  }
  if (name === "create_file") {
    const created = await context.host.op<{ id: string; name: string; clonedFrom: string | null }>("createFile", {
      hash: context.hash,
      ...(typeof args.name === "string" ? { name: args.name } : {}),
      ...(typeof args.cloneFileId === "string" && args.cloneFileId
        ? { cloneFileId: parseFileRef(args.cloneFileId)?.fileId ?? args.cloneFileId }
        : {}),
    });
    // A copy's docs are filled from its original in Convex (convex/docClone.ts), scheduled by createFile.
    return { content: [data({ fileId: created.id, url: `${context.origin}/file/${created.id}` })] };
  }
  if (name === "open_file") {
    const ref = parseFileRef(String(args.fileId ?? ""));
    if (!ref) return errorResult("Could not parse a file ID from the provided value");
    await context.host.op("openFile", { hash: context.hash, fileId: ref.fileId }).catch((error: unknown) => {
      if (error instanceof ToolError) throw new ToolError(`File not found: ${ref.fileId}`);
      throw error;
    });
    const file = await fileFor(context, ref.fileId);
    const pageId = typeof args.pageId === "string" && args.pageId.trim() ? args.pageId.trim() : ref.pageId;
    const outcome = await roomCall(context, file, "open_file", pageId ? { pageId } : {});
    return outcome.result ?? errorResult("Nollie couldn't open that file.");
  }

  // Everything else acts on one file: the one named, or the one the key's owner is looking at.
  const file = await fileFor(context, args.fileId);
  if (COMMENT_TOOLS.has(name)) {
    // Threads and docs both live in Convex: the shell gives the page order for sorting, and afterwards the page
    // names and pinned nodes the results carry, read from the file's shell and, for each pinned node, the page it
    // is on.
    const paged = pagedFor(context, file.id);
    const stub = {
      tokensHash: async () =>
        (
          await paged.shell.mcp({
            tool: "get_tokens",
            args: {},
            file: { id: file.id, name: file.name },
            focus: null,
            origin: context.origin,
            agent: agentOf(context),
          })
        ).header,
      commentContext: (nodeIds: string[], agent?: { keyId: string; name: string }) =>
        pagedCommentContext(paged, nodeIds, agent),
    };
    const hash = await stub.tokensHash();
    const header = typeof hash === "string" ? fileHeader({ id: file.id, name: file.name }, hash) : hash;
    const op =
      name === "list_comment_threads"
        ? "listCommentThreads"
        : name === "get_comment_thread"
          ? "getCommentThread"
          : name === "list_comment_thread_authors"
            ? "listCommentThreadAuthors"
            : "setCommentThreadStatus";
    const pages = name === "list_comment_threads" ? (await stub.commentContext([])).pages : [];
    const payload =
      name === "list_comment_threads"
        ? { query: { ...args, fileId: undefined }, pageOrder: pages.map((page) => page.id) }
        : name === "list_comment_thread_authors"
          ? typeof args.pageId === "string"
            ? { pageId: args.pageId }
            : {}
          : name === "get_comment_thread"
            ? { commentThreadId: String(args.commentThreadId ?? "") }
            : { commentThreadId: String(args.commentThreadId ?? ""), status: String(args.status ?? "") };
    try {
      const result = await context.host.op<unknown>(op, { hash: context.hash, fileId: file.id, ...payload });
      const nodeIds = pinnedNodeIds(name, result);
      const pinned = nodeIds.length ? await stub.commentContext(nodeIds, agentOf(context)) : { pages: [], nodes: {} };
      return { content: [header, data(shapeCommentResult(name, result, pinned))] };
    } catch (error) {
      if (error instanceof ToolError) return errorResult(error.message, header);
      throw error;
    }
  }

  // place_rive and place_spline store their file first, so the page can read it; a call that then fails deletes it
  // again, rather than leave a file nothing uses counted against the workspace's storage.
  const placing =
    name === "place_rive"
      ? await placeRiveArgs(context, file, args)
      : name === "place_spline"
        ? await placeSplineArgs(context, file, args)
        : null;
  const discard = async () => {
    if (placing?.stored) await context.host.deleteAsset?.(placing.stored).catch(() => {});
  };
  let outcome: Awaited<ReturnType<typeof roomCall>>;
  try {
    outcome = await roomCall(context, file, name, placing?.args ?? args);
  } catch (error) {
    // A refusal means the page took nothing. Any other failure (the transport) may come after the page took the
    // call, with the new layer already pointing at the file, so the file stays.
    if (error instanceof ToolError) await discard();
    throw error;
  }
  if (outcome.result?.isError) await discard();
  if (outcome.result)
    return {
      content: [outcome.header, ...outcome.result.content],
      ...(outcome.result.isError ? { isError: true } : {}),
    };
  if (!outcome.job) return { content: [outcome.header, text("Unexpected result format")], isError: true };
  try {
    const result = await runJob(context, file, outcome.job, outcome.located);
    return { content: [outcome.header, ...result.content], ...(result.isError ? { isError: true } : {}) };
  } catch (error) {
    if (error instanceof ToolError) return errorResult(error.message, outcome.header);
    throw error;
  }
}
