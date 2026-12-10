import { CanvasDoc, SPLINE_RUNTIME_PATH, SPLINE_SCRIPT_INTEGRITY, type SplineEmbed } from "@straye/doc";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { fetchCapped } from "../fetch-capped";
import { DONE_ID, pageProgram } from "../render/cloudflare";
import { RENDER_CSP, renderCsp } from "../render/network";
import { EMBED_TOOL_DEFINITIONS } from "./embed-tool-definitions";
import { drawPageEmbeds } from "./embeds";
import type { Identity } from "./identity";
import { ToolError } from "./results";
import { type RoomCall, type RoomOutcome, runRoomTool } from "./room-tools";
import { hasSplineEmbeds, splineInstallScript, splinePageScript, splineScriptUrl } from "./spline-embeds";
import { resolveSpline, type SplineSceneContents, splineBytesProblem, splineFetchUrl } from "./spline-place";
import type { ToolDefinition } from "./tool-definitions";
import { callTool, type ToolHost } from "./tools";
import { validateArgs } from "./validate";

// Spline embeds over MCP (@straye/doc embed.ts): place_spline (its scene fetched once and kept first,
// spline-place.ts), set_embed_inputs on its variables and write_html's data-spline, checked in the doc's data; the
// capped fetch every agent-given URL goes through; and the runtime the render page loads (spline-embeds.ts).

const SOURCE = "https://prod.spline.design/6Wq1Q7YGyM-iab9i/scene.splinecode";
const SCENE = "https://convex.test/assets/assets/file1/0123456789abcdef01234567.splinecode";
/** The first bytes every .splinecode surveyed starts with, then some body. */
const BYTES = new Uint8Array([0xd4, 0x72, 0x40, 0x95, 0xa6, 0x73, 0x63, 0x68, 0x65, 0x6d, 0x61, 1, 2, 3, 4, 5]);

/** What the renderer reads from a scene with a variable of each kind and a mouseDown event on Cube. */
const CONTENTS: SplineSceneContents = {
  variables: { cubeScale: 1, title: "Hello", on: false },
  events: [{ name: "mouseDown", objects: [{ id: "8E8C2DDD", name: "Cube" }] }],
};

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { userId: "agent:key1" } });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Board", styles: { width: 1200, height: 900 } });
  return { doc, board, pageId };
}

async function run(doc: CanvasDoc, tool: string, args: Record<string, unknown>) {
  const call: RoomCall = {
    tool,
    args,
    file: { id: "file1", name: "Demo" },
    focus: null,
    origin: "https://canvas.test",
  };
  return read(await runRoomTool(doc, call));
}

function read(outcome: RoomOutcome) {
  const body = outcome.result?.content[0];
  const text = body?.type === "text" ? body.text : "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {}
  // biome-ignore lint/suspicious/noExplicitAny: test results are read loosely.
  return { text, json: json as Record<string, any> | null, isError: !!outcome.result?.isError };
}

const splineAt = (doc: CanvasDoc, id: string) => doc.node(id)?.embed as SplineEmbed | undefined;

describe("place_spline on the page", () => {
  it("makes an 800 by 600 frame playing the scene, keeps where it came from, and lists its variables and events", async () => {
    const { doc } = setup();
    const placed = await run(doc, "place_spline", {
      scene: SCENE,
      sourceUrl: SOURCE,
      variables: { cubeScale: 3 },
      zoom: 1.2,
      contents: CONTENTS,
    });
    expect(placed.isError).toBe(false);
    const id = placed.json?.nodeId as string;
    expect(placed.json).toMatchObject({
      created: true,
      name: "Spline scene",
      embed: { kind: "spline", scene: SCENE, sourceUrl: SOURCE, variables: { cubeScale: 3 }, zoom: 1.2 },
      variables: CONTENTS.variables,
      events: CONTENTS.events,
    });
    expect(doc.requireNode(id).styles).toMatchObject({ width: "800px", height: "600px" });
    expect(splineAt(doc, id)).toEqual({
      kind: "spline",
      scene: SCENE,
      sourceUrl: SOURCE,
      name: "Spline scene",
      variables: { cubeScale: 3 },
      zoom: 1.2,
    });
  });

  it("puts the scene on an existing frame, says when it couldn't read it, and refuses unknown variables", async () => {
    const { doc, board } = setup();
    const onBoard = await run(doc, "place_spline", { scene: SCENE, nodeId: board, unread: "no WebGL" });
    expect(onBoard.json?.created).toBe(false);
    expect(onBoard.json?.note).toMatch(/couldn't be read to list its variables and events \(no WebGL\)/);
    expect(splineAt(doc, board)?.scene).toBe(SCENE);
    const unknown = await run(doc, "place_spline", {
      scene: SCENE,
      variables: { size: 2 },
      contents: CONTENTS,
    });
    expect(unknown.text).toMatch(/has no variable "size"\. Its variables: cubeScale, title, on/);
    const text = doc.createNode({ type: "text", text: "Hi" }, { parentId: board });
    expect((await run(doc, "place_spline", { scene: SCENE, nodeId: text })).text).toMatch(
      /embeds go on frames and rectangles/,
    );
  });
});

describe("set_embed_inputs on Spline variables", () => {
  it("merges numbers, booleans and text into a scene's variables, and still refuses text for Rive", async () => {
    const { doc } = setup();
    const id = (await run(doc, "place_spline", { scene: SCENE, variables: { cubeScale: 3 } })).json?.nodeId as string;
    const merged = await run(doc, "set_embed_inputs", {
      nodeIds: [id],
      inputs: { title: "Welcome", on: true },
    });
    expect(merged.json?.updates).toEqual([{ nodeId: id, inputs: { cubeScale: 3, title: "Welcome", on: true } }]);
    expect(splineAt(doc, id)?.variables).toEqual({ cubeScale: 3, title: "Welcome", on: true });
    await run(doc, "set_embed_inputs", { nodeIds: [id], inputs: { cubeScale: null } });
    expect(splineAt(doc, id)?.variables).toEqual({ title: "Welcome", on: true });
    await run(doc, "set_embed_inputs", { nodeIds: [id], inputs: { cubeScale: 5 }, replace: true });
    expect(splineAt(doc, id)?.variables).toEqual({ cubeScale: 5 });
    const rive = await run(doc, "place_rive", {
      asset: "https://convex.test/assets/assets/file1/0123456789abcdef01234567.riv",
    });
    const wrong = await run(doc, "set_embed_inputs", {
      nodeIds: [rive.json?.nodeId as string],
      inputs: { volume: "loud" },
    });
    expect(wrong.text).toMatch(/takes a number or true or false/);
  });

  it("writes nothing when the inputs suit one layer's kind and not another's", async () => {
    const { doc } = setup();
    const spline = (await run(doc, "place_spline", { scene: SCENE, variables: { cubeScale: 3 } })).json
      ?.nodeId as string;
    const rive = (
      await run(doc, "place_rive", {
        asset: "https://convex.test/assets/assets/file1/0123456789abcdef01234567.riv",
        inputs: { volume: 1 },
      })
    ).json?.nodeId as string;
    const mixed = await run(doc, "set_embed_inputs", { nodeIds: [spline, rive], inputs: { volume: "loud" } });
    expect(mixed.isError).toBe(true);
    expect(mixed.text).toMatch(/takes a number or true or false/);
    expect(splineAt(doc, spline)?.variables).toEqual({ cubeScale: 3 });
    expect(doc.node(rive)?.embed).toMatchObject({ kind: "rive", inputs: { volume: 1 } });
  });

  it("reports the embed in get_node_info and reads data-spline in write_html", async () => {
    const { doc, board } = setup();
    const id = (await run(doc, "place_spline", { scene: SCENE, variables: { on: true } })).json?.nodeId as string;
    const info = await run(doc, "get_node_info", { nodeId: id });
    expect(info.json?.embed).toMatchObject({ kind: "spline", scene: SCENE, variables: { on: true } });
    expect(info.json?.embedSummary).toBe("Spline scene, 1 variable");
    const written = await run(doc, "write_html", {
      targetNodeId: board,
      html: `<div style="width: 400px; height: 300px" data-spline='{"scene":"${SCENE}","variables":{"title":"Hi"},"zoom":0.8}'></div>`,
    });
    expect(written.isError).toBe(false);
    const made = doc.childIds(board).find((child) => doc.node(child)?.embed?.kind === "spline");
    expect(made && splineAt(doc, made)).toEqual({
      kind: "spline",
      scene: SCENE,
      variables: { title: "Hi" },
      zoom: 0.8,
    });
    const viewer = await run(doc, "write_html", {
      targetNodeId: board,
      html: '<div data-spline="https://my.spline.design/robot-abc/"></div>',
    });
    expect(viewer.text).toMatch(/viewer link/);
  });
});

describe("place_spline's tool definition", () => {
  const tool = EMBED_TOOL_DEFINITIONS.find((entry) => entry.name === "place_spline") as ToolDefinition;

  it("takes a code export URL or an asset with a node, and validates its arguments", () => {
    expect(tool.description).toContain("https://prod.spline.design/<id>/scene.splinecode");
    expect(tool.description).toMatch(/Viewer links \(my\.spline\.design\)/);
    expect(
      validateArgs(tool.inputSchema, { fileId: "f", url: SOURCE, nodeId: "n", variables: { a: "x", b: 2, c: true } }),
    ).toEqual([]);
    expect(validateArgs(tool.inputSchema, { fileId: "f", url: SOURCE, zoom: 100 }).length).toBeGreaterThan(0);
    expect(validateArgs(tool.inputSchema, { fileId: "f", url: SOURCE, fit: "cover" }).length).toBeGreaterThan(0);
    const inputs = EMBED_TOOL_DEFINITIONS.find((entry) => entry.name === "set_embed_inputs") as ToolDefinition;
    expect(validateArgs(inputs.inputSchema, { fileId: "f", nodeIds: ["n"], inputs: { title: "Hello" } })).toEqual([]);
  });
});

describe("place_spline's scene", () => {
  const host = () => ({
    store: vi.fn(async () => SCENE),
    read: vi.fn(async (url: string) => (url === SCENE ? { bytes: BYTES } : ("missing" as const))),
    mayFetch: vi.fn(async (url: string) => !url.includes("internal")),
  });

  it("fetches a code export once, keeps it with its source, and refuses links that aren't the scene", async () => {
    const files = host();
    const fetcher = vi.fn(async () => new Response(BYTES)) as unknown as typeof fetch;
    expect(await resolveSpline("file1", { url: SOURCE }, { ...files, fetcher })).toEqual({
      scene: SCENE,
      stored: true,
      sourceUrl: SOURCE,
    });
    expect(files.store).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    await expect(
      resolveSpline("file1", { url: "https://my.spline.design/robot-abc/" }, { ...files, fetcher }),
    ).rejects.toThrow(/viewer link/);
    // A self-hosted .splinecode elsewhere is fetched too, with no source to refresh from.
    expect(splineFetchUrl("https://cdn.example.test/hero/scene.splinecode")).toEqual({
      url: "https://cdn.example.test/hero/scene.splinecode",
    });
    expect(() => splineFetchUrl("https://example.test/page.html")).toThrow(/code export URL/);
    // A web page where the scene should be is refused before it is kept.
    const page = vi.fn(async () => new Response("<!doctype html><title>Spline</title>")) as unknown as typeof fetch;
    const refused = host();
    await expect(resolveSpline("file1", { url: SOURCE }, { ...refused, fetcher: page })).rejects.toThrow(/web page/);
    expect(refused.store).not.toHaveBeenCalled();
    // A server that can't check URLs refuses them.
    await expect(resolveSpline("file1", { url: SOURCE }, { store: files.store, read: files.read })).rejects.toThrow(
      ToolError,
    );
  });

  it("takes this file's own kept scenes, and nothing else's", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://convex.test");
    const files = host();
    expect(await resolveSpline("file1", { asset: SCENE }, files)).toEqual({ scene: SCENE, stored: false });
    await expect(resolveSpline("file2", { asset: SCENE }, files)).rejects.toThrow(/this file's kept scenes/);
    await expect(
      resolveSpline("file1", { asset: "assets/file1/89abcdef0123456789abcdef.splinecode" }, files),
    ).rejects.toThrow(/Nothing is stored/);
    await expect(resolveSpline("file1", { asset: "https://elsewhere.test/x.splinecode" }, files)).rejects.toThrow(
      /kept scene's URL or key/,
    );
    await expect(resolveSpline("file1", { url: SOURCE, asset: SCENE }, files)).rejects.toThrow(/one of url/);
    vi.unstubAllEnvs();
  });

  it("checks size and first bytes", () => {
    expect(splineBytesProblem(BYTES)).toBeNull();
    const big = new Uint8Array(25 * 1024 * 1024 + 1);
    big.set(BYTES);
    expect(splineBytesProblem(big)).toMatch(/up to 25 MB/);
  });
});

describe("the capped fetch for URLs agents and pastes give", () => {
  const fail = (message: string): never => {
    throw new Error(message);
  };
  const options = (fetcher: typeof fetch, mayFetch = async (url: string) => !url.includes("internal")) => ({
    mayFetch,
    fetcher,
    maxBytes: 100,
    tooLarge: "too large",
    fail,
  });

  it("follows checked redirects and refuses an internal hop, plain http and error answers", async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      if (href.endsWith("/hop")) return new Response(null, { status: 301, headers: { location: "/scene" } });
      if (href.endsWith("/inside"))
        return new Response(null, { status: 302, headers: { location: "https://internal.test/x" } });
      if (href.endsWith("/scene")) return new Response(BYTES);
      return new Response("no", { status: 404 });
    }) as unknown as typeof fetch;
    expect(await fetchCapped("https://a.test/hop", options(fetcher))).toEqual(BYTES);
    await expect(fetchCapped("https://a.test/inside", options(fetcher))).rejects.toThrow(
      /can't fetch https:\/\/internal\.test\/x/,
    );
    await expect(fetchCapped("http://a.test/scene", options(fetcher))).rejects.toThrow(/https URL/);
    await expect(fetchCapped("https://a.test/gone", options(fetcher))).rejects.toThrow(/answered 404/);
    // A connection the fetcher refuses (an address inside) reads as a refusal, saying nothing more.
    const refusing = vi.fn(async () => {
      throw new Error("ECONNREFUSED 10.0.0.1");
    }) as unknown as typeof fetch;
    await expect(fetchCapped("https://a.test/scene", options(refusing))).rejects.toThrow(/^Straye can't fetch/);
  });

  it("stops at the cap, whether the length is announced or only streamed", async () => {
    const announced = vi.fn(
      async () => new Response(new Uint8Array(10), { headers: { "content-length": "500" } }),
    ) as unknown as typeof fetch;
    await expect(fetchCapped("https://a.test/big", options(announced))).rejects.toThrow("too large");
    let pulled = 0;
    const streamed = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              pulled++;
              controller.enqueue(new Uint8Array(40));
              if (pulled > 50) controller.close();
            },
          }),
        ),
    ) as unknown as typeof fetch;
    await expect(fetchCapped("https://a.test/endless", options(streamed))).rejects.toThrow("too large");
    expect(pulled).toBeLessThan(10);
    const loop = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: "https://a.test/again" } }),
    ) as unknown as typeof fetch;
    await expect(fetchCapped("https://a.test/again", options(loop))).rejects.toThrow(/redirected too many times/);
  });
});

describe("the render page's Spline runtime", () => {
  const origin = "https://app.example.test";

  it("is loaded by URL from the deployment's own origin with its SRI hash, not inlined", () => {
    const install = splineInstallScript(origin);
    expect(splineScriptUrl(origin)).toBe(`${origin}${SPLINE_RUNTIME_PATH}/spline.js`);
    expect(install).toContain(JSON.stringify(splineScriptUrl(origin)));
    expect(install).toContain(JSON.stringify(SPLINE_SCRIPT_INTEGRITY));
    // A few hundred bytes, against the runtime's 2.3 MB: what a REST renderer sends with every call.
    expect(install.length).toBeLessThan(3000);
    const draw = splinePageScript(origin);
    expect(draw).toContain("canvas[data-embed-layer][data-spline]");
    expect(draw).toContain(JSON.stringify(`${origin}${SPLINE_RUNTIME_PATH}`));
    expect(draw).toContain("preserveDrawingBuffer: true");
    expect(draw.length).toBeLessThan(8000);
  });

  it("lets only that path's scripts into a render page, on the self-hosted renderer", () => {
    expect(renderCsp()).toBe(RENDER_CSP);
    const csp = renderCsp([`${origin}${SPLINE_RUNTIME_PATH}`]);
    expect(csp).toContain(`script-src 'wasm-unsafe-eval' ${origin}${SPLINE_RUNTIME_PATH}/;`);
    expect(csp).toContain("default-src 'none'");
    // The runtime starts its Draco decoder, splat sorter and navmesh as blob workers, which script-src would refuse.
    expect(csp).toContain("worker-src blob:");
    expect(RENDER_CSP).not.toContain("worker-src");
    // Nothing that isn't a plain URL prefix gets in.
    expect(renderCsp(["'unsafe-inline'", "https://a.test/x; script-src *"])).toBe(RENDER_CSP);
  });

  it("adds the runtime once per page and draws on every call a REST renderer replays", async () => {
    const steps: string[] = [];
    const once = new Set<string>();
    const page = {
      live: false,
      run: async (script: string) => {
        steps.push(script);
      },
      runOnce: async (key: string, script: string) => {
        if (once.has(key)) return;
        once.add(key);
        steps.push(script);
      },
    } as never;
    const html = `<canvas data-embed-layer data-spline="{}"></canvas>`;
    expect(hasSplineEmbeds(html)).toBe(true);
    expect(await drawPageEmbeds(page, html, 2, false, origin)).toBeNull();
    expect(await drawPageEmbeds(page, html, 3, false, origin)).toBeNull();
    expect(steps.filter((step) => step.includes(SPLINE_SCRIPT_INTEGRITY))).toHaveLength(1);
    expect(steps.filter((step) => step.includes("canvas[data-embed-layer][data-spline]"))).toHaveLength(2);
    // Replayed as Browser Rendering runs it: one script, every step awaited, the runtime first.
    const program = pageProgram(steps);
    expect(program).toContain(DONE_ID);
    expect(program.indexOf(SPLINE_SCRIPT_INTEGRITY)).toBeLessThan(program.indexOf("[data-spline]"));
    expect(Buffer.byteLength(program)).toBeLessThan(15_000);
    // No origin, nothing to load from: the picture goes on without the scene.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await drawPageEmbeds(page, html, 2, false, "")).toMatchObject({ layers: -1, drawn: 0 });
    warn.mockRestore();
  });
});

describe("place_spline's kept scene after a failed call", () => {
  it("is deleted when the page refused the call, and fetched only through the host's guard", async () => {
    const deleteAsset = vi.fn(async () => {});
    const fetcher = vi.fn(async () => new Response(BYTES)) as unknown as typeof fetch;
    const mayFetch = vi.fn(async () => true);
    const host = {
      op: async () => ({ id: "file1", name: "Embeds", updatedAt: 0, createdAt: 0, focus: null }),
      docOp: async () => {
        throw new ToolError("Node not found: x");
      },
      storeAsset: async () => SCENE,
      deleteAsset,
      readAsset: async () => null,
      renderer: null,
      mayFetch,
      fetcher,
      appOrigin: "https://app.example.test",
      siteOrigin: "https://convex.test",
    } as unknown as ToolHost;
    const identity = { kind: "key", keyId: "k1", keyName: "Laptop", role: "editor" } as Identity;
    const context = { host, identity, hash: "h", origin: "https://app.example.test" };
    await expect(callTool(context, "place_spline", { fileId: "file1", url: SOURCE })).rejects.toThrow(/Node not found/);
    expect(mayFetch).toHaveBeenCalledWith(SOURCE);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(deleteAsset).toHaveBeenCalledWith(SCENE);
  });
});
