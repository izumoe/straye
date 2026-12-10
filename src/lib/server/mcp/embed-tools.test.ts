import { readFileSync } from "node:fs";
import { CanvasDoc, RIVE_RUNTIME_PATH, type RiveEmbed } from "@straye/doc";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { RiveContents } from "../../rive-scene";
import { DONE_ID, pageProgram } from "../render/cloudflare";
import { decodeRiveData, fetchRive, resolveRive, riveBytesProblem } from "./embed-place";
import { EMBED_TOOL_DEFINITIONS } from "./embed-tool-definitions";
import { type EmbedPageResult, embedPageScript, hasEmbeds, riveRuntimeSource, runtimeInstallScript } from "./embeds";
import type { Identity } from "./identity";
import { ToolError } from "./results";
import { type RoomCall, type RoomOutcome, runRoomTool } from "./room-tools";
import type { ToolDefinition } from "./tool-definitions";
import { callTool, type ToolHost } from "./tools";

// Rive embeds over MCP (@straye/doc embed.ts): place_rive (its file stored and read first, embed-place.ts), set_embed_inputs,
// get_node_info and write_html's data-rive, checked in the doc's data; and the render page's runtime (embeds.ts).

const RIV = new Uint8Array(
  readFileSync(new URL("../../../editor/embeds/fixtures/digital_music_player.riv", import.meta.url)),
);
const ASSET = "https://convex.test/assets/assets/file1/0123456789abcdef01234567.riv";

/** What the renderer reads from the fixture (riveContents), as it answered for the real file. */
const CONTENTS: RiveContents = {
  artboards: [
    {
      name: "V2",
      width: 500,
      height: 500,
      animations: ["Thumbnail Loop"],
      stateMachines: [
        {
          name: "State Machine 1",
          inputs: [
            { name: "volume", type: "number", value: 0 },
            { name: "nextTrackTrig", type: "trigger", value: null },
            { name: "isPlaying", type: "boolean", value: false },
          ],
        },
      ],
    },
  ],
};

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { userId: "agent:key1" } });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Board", styles: { width: 800, height: 600 } });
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

describe("place_rive on the page", () => {
  it("makes a frame the size of the artboard, playing the file's first state machine, and lists its inputs", async () => {
    const { doc, pageId } = setup();
    const placed = await run(doc, "place_rive", {
      asset: ASSET,
      fileName: "digital_music_player.riv",
      contents: CONTENTS,
      inputs: { volume: 60 },
    });
    expect(placed.isError).toBe(false);
    const id = placed.json?.nodeId as string;
    expect(placed.json).toMatchObject({
      created: true,
      name: "digital_music_player",
      stateMachine: "State Machine 1",
      inputs: CONTENTS.artboards[0]?.stateMachines[0]?.inputs,
      artboards: [{ name: "V2", width: 500, height: 500, stateMachines: ["State Machine 1"] }],
    });
    // In the doc: a top-level frame on the page, sized to the artboard, with the embed as stored.
    const node = doc.requireNode(id);
    expect(node.parentId).toBeNull();
    expect(node.pageId).toBe(pageId);
    expect(node.styles).toMatchObject({ width: "500px", height: "500px" });
    expect(node.embed).toEqual({
      kind: "rive",
      asset: ASSET,
      name: "digital_music_player.riv",
      stateMachine: "State Machine 1",
      fit: "contain",
      alignment: "center",
      inputs: { volume: 60 },
      width: 500,
      height: 500,
    });
  });

  it("puts the embed on an existing frame, or a new frame inside one", async () => {
    const { doc, board } = setup();
    const onBoard = await run(doc, "place_rive", { asset: ASSET, nodeId: board, fit: "cover", contents: CONTENTS });
    expect(onBoard.json).toMatchObject({ nodeId: board, created: false });
    expect(doc.requireNode(board).embed).toMatchObject({ asset: ASSET, fit: "cover" });
    const inside = await run(doc, "place_rive", { asset: ASSET, parentId: board, width: 200, height: 120 });
    const child = inside.json?.nodeId as string;
    expect(doc.requireNode(child).parentId).toBe(board);
    expect(doc.requireNode(child).styles).toMatchObject({ width: "200px", height: "120px" });
    // Without a renderer to read the file, the names aren't checked, and the answer says so.
    expect(inside.json?.note).toMatch(/no renderer/);
  });

  it("refuses names the file doesn't have, and layers that can't hold an embed", async () => {
    const { doc, board, pageId } = setup();
    const missing = await run(doc, "place_rive", { asset: ASSET, stateMachine: "Nope", contents: CONTENTS });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/has no state machine "Nope". Its state machines: State Machine 1/);
    const artboard = await run(doc, "place_rive", { asset: ASSET, artboard: "V9", contents: CONTENTS });
    expect(artboard.text).toMatch(/no artboard "V9". Its artboards: V2/);
    const text = doc.createNode({ type: "text", text: "Hi" }, { parentId: null, pageId });
    const onText = await run(doc, "place_rive", { asset: ASSET, nodeId: text });
    expect(onText.text).toMatch(/embeds go on frames and rectangles/);
    const bad = await run(doc, "place_rive", { asset: ASSET, nodeId: board, fit: "stretch" });
    expect(bad.text).toMatch(/fit is one of/);
    expect(doc.requireNode(board).embed).toBeUndefined();
  });
});

describe("set_embed_inputs", () => {
  it("merges starting values, clears with null, replaces on request, and says which layers have no embed", async () => {
    const { doc, board } = setup();
    const { json } = await run(doc, "place_rive", { asset: ASSET, contents: CONTENTS, inputs: { volume: 60 } });
    const id = json?.nodeId as string;
    const merged = await run(doc, "set_embed_inputs", { nodeIds: [id, board], inputs: { isPlaying: true } });
    expect(merged.json?.updates).toEqual([{ nodeId: id, inputs: { volume: 60, isPlaying: true } }]);
    expect(merged.json?.errors).toEqual([
      { nodeId: board, error: '"Board" has no embed. Put one on it with place_rive or place_spline.' },
    ]);
    expect((doc.requireNode(id).embed as RiveEmbed | undefined)?.inputs).toEqual({ volume: 60, isPlaying: true });
    await run(doc, "set_embed_inputs", { nodeIds: [id], inputs: { volume: null } });
    expect((doc.requireNode(id).embed as RiveEmbed | undefined)?.inputs).toEqual({ isPlaying: true });
    await run(doc, "set_embed_inputs", { nodeIds: [id], inputs: { volume: 5 }, replace: true });
    expect((doc.requireNode(id).embed as RiveEmbed | undefined)?.inputs).toEqual({ volume: 5 });
    const wrong = await run(doc, "set_embed_inputs", { nodeIds: [id], inputs: { volume: "loud" } });
    expect(wrong.text).toMatch(/takes a number or true or false/);
  });
});

describe("get_node_info and write_html", () => {
  it("report the embed as place_rive takes it", async () => {
    const { doc } = setup();
    const { json } = await run(doc, "place_rive", { asset: ASSET, contents: CONTENTS, inputs: { volume: 3 } });
    const info = await run(doc, "get_node_info", { nodeId: json?.nodeId });
    expect(info.json?.embed).toMatchObject({ kind: "rive", asset: ASSET, inputs: { volume: 3 } });
    expect(info.json?.embedSummary).toBe("Rive, State Machine 1, 1 input");
  });

  it("place an embed written as data-rive, mirroring data-video", async () => {
    const { doc, board } = setup();
    const written = await run(doc, "write_html", {
      targetNodeId: board,
      html: `<div layer-name="Hero" style="width: 320px; height: 240px" data-rive='{"asset":"${ASSET}","stateMachine":"State Machine 1","inputs":{"isPlaying":true}}'></div>`,
    });
    expect(written.isError).toBe(false);
    const hero = doc.childIds(board)[0] as string;
    expect(doc.requireNode(hero).embed).toMatchObject({
      asset: ASSET,
      stateMachine: "State Machine 1",
      inputs: { isPlaying: true },
    });
    const refused = await run(doc, "write_html", {
      targetNodeId: board,
      html: `<div data-rive='{"asset":"ftp://x"}'></div>`,
    });
    expect(refused.text).toMatch(/asset must be an uploaded .riv file's URL or an https URL/);
  });
});

describe("place_rive's file", () => {
  const host = (stored: string[] = []) => ({
    store: vi.fn(async (bytes: Uint8Array) => {
      stored.push(String(bytes.byteLength));
      return ASSET;
    }),
    read: vi.fn(async (url: string) => (url === ASSET ? { bytes: RIV } : ("missing" as const))),
    mayFetch: vi.fn(async (url: string) => !url.includes("internal")),
  });

  it("stores base64 and data: URLs after checking them", async () => {
    const base64 = Buffer.from(RIV).toString("base64");
    expect(decodeRiveData(base64)).toEqual(RIV);
    expect(decodeRiveData(`data:application/octet-stream;base64,${base64}`)).toEqual(RIV);
    const files = host();
    expect(await resolveRive("file1", { file: base64 }, files)).toEqual({ asset: ASSET, stored: true });
    expect(files.store).toHaveBeenCalledOnce();
    await expect(
      resolveRive("file1", { file: Buffer.from("not a rive file").toString("base64") }, host()),
    ).rejects.toThrow(/isn't a Rive file/);
    expect(() => decodeRiveData("***")).toThrow(/valid base64/);
  });

  it("takes this file's own uploads by URL or key, and nothing else's", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://convex.test");
    const files = host();
    expect(await resolveRive("file1", { asset: ASSET }, files)).toEqual({ asset: ASSET, stored: false });
    expect(files.store).not.toHaveBeenCalled();
    await expect(resolveRive("file2", { asset: ASSET }, files)).rejects.toThrow(/this file's uploads/);
    await expect(resolveRive("file1", { asset: "https://elsewhere.test/x.riv" }, files)).rejects.toThrow(
      /uploaded .riv's URL or key/,
    );
    await expect(resolveRive("file1", { asset: "assets/file1/89abcdef0123456789abcdef.riv" }, files)).rejects.toThrow(
      /Nothing is stored/,
    );
    await expect(resolveRive("file1", {}, files)).rejects.toThrow(/one of file/);
    await expect(resolveRive("file1", { file: "x", url: "https://a.test/b.riv" }, files)).rejects.toThrow(
      /one of file/,
    );
    vi.unstubAllEnvs();
  });

  it("fetches public https URLs once, following checked redirects, and stops at 20 MB", async () => {
    const files = host();
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      if (href.endsWith("/moved.riv"))
        return new Response(null, { status: 302, headers: { location: "https://cdn.test/player.riv" } });
      if (href.endsWith("/player.riv")) return new Response(RIV);
      if (href.endsWith("/huge.riv"))
        return new Response(new Uint8Array(10), { headers: { "content-length": String(21 * 1024 * 1024) } });
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;
    const resolved = await resolveRive("file1", { url: "https://a.test/moved.riv" }, { ...files, fetcher });
    expect(resolved).toEqual({ asset: ASSET, stored: true, name: "moved.riv" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(fetchRive("https://a.test/huge.riv", async () => true, fetcher)).rejects.toThrow(/up to 20 MB/);
    await expect(fetchRive("http://a.test/player.riv", async () => true, fetcher)).rejects.toThrow(/https URL/);
    await expect(fetchRive("https://internal.test/player.riv", files.mayFetch, fetcher)).rejects.toThrow(/can't fetch/);
    await expect(fetchRive("https://a.test/gone.riv", async () => true, fetcher)).rejects.toThrow(/answered 404/);
    // A server that can't check URLs (the cloud runtime) refuses them.
    await expect(
      resolveRive("file1", { url: "https://a.test/player.riv" }, { store: files.store, read: files.read }),
    ).rejects.toThrow(ToolError);
  });

  it("checks size and fingerprint", () => {
    expect(riveBytesProblem(RIV)).toBeNull();
    expect(riveBytesProblem(new Uint8Array(0))).toMatch(/empty/);
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    big.set(RIV.subarray(0, 16));
    expect(riveBytesProblem(big)).toMatch(/up to 20 MB/);
  });
});

const RUNTIME = readFileSync(new URL("../../../../node_modules/@rive-app/canvas/rive.js", import.meta.url), "utf8");

describe("the render page's Rive runtime", () => {
  it("is fetched from the deployment's own origin at the pinned path, once", async () => {
    const fetcher = vi.fn(async () => new Response(RUNTIME)) as unknown as typeof fetch;
    const origin = "https://app.example.test";
    expect(await riveRuntimeSource(origin, fetcher)).toContain("RuntimeLoader");
    await riveRuntimeSource(origin, fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith(`${origin}${RIVE_RUNTIME_PATH}/rive.js`, expect.anything());
    const page = vi.fn(async () => new Response("<!doctype html><title>App</title>")) as unknown as typeof fetch;
    await expect(riveRuntimeSource("https://spa.example.test", page)).rejects.toThrow(/isn't the pinned Rive runtime/);
    await expect(riveRuntimeSource("", page)).rejects.toThrow(/SITE_URL isn't set/);
  });

  it("is only taken when it is the pinned runtime, byte for byte", async () => {
    const changed = vi.fn(async () => new Response(`${RUNTIME}\nglobalThis.taken = true;`)) as unknown as typeof fetch;
    await expect(riveRuntimeSource("https://changed.example.test", changed)).rejects.toThrow(/isn't the pinned/);
  });

  it("is only put in pages with embeds, as one script that survives the bundle's closing comment", () => {
    expect(hasEmbeds('<canvas data-embed-layer data-rive="{}"></canvas>')).toBe(true);
    expect(hasEmbeds("<div></div>")).toBe(false);
    const install = runtimeInstallScript("var x = 1;\n//# sourceMappingURL=rive.js.map");
    expect(() => new Function(install)).not.toThrow();
    const draw = embedPageScript("https://app.example.test", 2, true, null);
    expect(() => new Function(draw)).not.toThrow();
    expect(draw).toContain(`"https://app.example.test${RIVE_RUNTIME_PATH}"`);
  });

  it("leaves an embed blank, rather than holding the picture, when the wasm never arrives", async () => {
    vi.useFakeTimers();
    const loader = {
      setWasmUrl() {},
      setWasmFallbackUrl() {},
      setWasmThreadsUrl() {},
      awaitInstance: () => new Promise(() => {}),
    };
    vi.stubGlobal("window", { rive: { RuntimeLoader: loader } });
    vi.stubGlobal("document", { querySelectorAll: () => [{}] });
    try {
      const draw = new Function(`return ${embedPageScript("https://app.example.test", 2, false, null)}`);
      const drawing = draw() as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(12_000);
      expect(await drawing).toEqual({ layers: 1, drawn: 0, errors: ["the Rive runtime's wasm took too long"] });
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("waits for hung files once, together, within one deadline a replayed draw doesn't wait on again", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(() => new Promise<Response>(() => {}));
    const marks: { id: string; attributes: Record<string, string> }[] = [];
    const freshPage = () => {
      const loader = {
        setWasmUrl() {},
        setWasmFallbackUrl() {},
        setWasmThreadsUrl() {},
        awaitInstance: async () => ({}),
      };
      vi.stubGlobal("window", { rive: { RuntimeLoader: loader } });
    };
    const layer = (asset: string) => ({ getAttribute: () => JSON.stringify({ asset }) });
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("document", {
      querySelectorAll: () => [layer("https://app.example.test/one.riv"), layer("https://app.example.test/two.riv")],
      fonts: { ready: Promise.resolve() },
      images: [],
      createElement: () => {
        const mark = { id: "", style: {}, attributes: {} as Record<string, string> };
        return { ...mark, setAttribute: (name: string, value: string) => (mark.attributes[name] = value), mark };
      },
      body: {
        appendChild: (element: { id: string; mark: { attributes: Record<string, string> } }) =>
          marks.push({ id: element.id, attributes: element.mark.attributes }),
      },
    });
    const watch = <T>(promise: Promise<T>) => {
      const state: { value?: T } = {};
      void promise.then((value) => (state.value = value));
      return state;
    };
    const draw = embedPageScript("https://app.example.test", 2, false, null);
    try {
      freshPage();
      const first = watch(new Function(`return ${draw}`)() as Promise<EmbedPageResult>);
      await vi.advanceTimersByTimeAsync(12_000);
      // Both files were asked for at once and missed the page's one deadline together, not 10 s each in turn.
      expect(fetcher).toHaveBeenCalledTimes(2);
      const late = "the Rive file took too long";
      expect(first.value).toEqual({ layers: 2, drawn: 0, errors: [late, late] });
      // A replay in the same page gives up on them at once, without asking again.
      const replay = watch(new Function(`return ${draw}`)() as Promise<EmbedPageResult>);
      await vi.advanceTimersByTimeAsync(0);
      expect(replay.value).toEqual({ layers: 2, drawn: 0, errors: [late, late] });
      expect(fetcher).toHaveBeenCalledTimes(2);
      // A REST call replays the draw (a PDF draws twice), and its page is marked done within the same 12 s.
      freshPage();
      new Function(pageProgram([draw, draw]))();
      await vi.advanceTimersByTimeAsync(12_000);
      expect(marks).toEqual([{ id: DONE_ID, attributes: {} }]);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe("place_rive's description", () => {
  it("says how large a base64 file the call can carry, and where larger ones go", () => {
    const tool = EMBED_TOOL_DEFINITIONS.find((entry) => entry.name === "place_rive") as ToolDefinition;
    const file = (tool.inputSchema.properties as Record<string, { description: string }>).file;
    // A Node action takes arguments up to 5 MiB (docs.convex.dev/production/state/limits), base64 is 4 bytes per 3.
    expect(Math.ceil((3.5e6 / 3) * 4)).toBeLessThan(5 * 1024 ** 2);
    expect(tool.description).toContain("5 MiB");
    expect(tool.description).toMatch(/larger one at an https url, or upload it in the editor and give it as asset/);
    expect(file?.description).toMatch(/3\.5 MB at most.*use url or asset/);
  });
});

describe("place_rive's stored file after a failed call", () => {
  const placing = async (failure: Error) => {
    const deleteAsset = vi.fn(async () => {});
    const host = {
      op: async () => ({ id: "file1", name: "Embeds", updatedAt: 0, createdAt: 0, focus: null }),
      docOp: async () => {
        throw failure;
      },
      storeAsset: async () => ASSET,
      deleteAsset,
      readAsset: async () => null,
      renderer: null,
      appOrigin: "https://app.example.test",
      siteOrigin: "https://convex.test",
    } as unknown as ToolHost;
    const identity = { kind: "key", keyId: "k1", keyName: "Laptop", role: "editor" } as Identity;
    const context = { host, identity, hash: "h", origin: "https://app.example.test" };
    const file = Buffer.from(RIV).toString("base64");
    await expect(callTool(context, "place_rive", { fileId: "file1", file })).rejects.toBe(failure);
    return deleteAsset;
  };

  it("is deleted when the page refused the call", async () => {
    expect(await placing(new ToolError("Node not found: x"))).toHaveBeenCalledWith(ASSET);
  });

  it("stays when the transport failed, since the page may have taken the call", async () => {
    expect(await placing(new Error("fetch failed"))).not.toHaveBeenCalled();
  });
});
