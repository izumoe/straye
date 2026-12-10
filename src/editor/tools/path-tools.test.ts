// @vitest-environment happy-dom
import { paths as P, px, svgPaths, svgViewBox, type VectorNetwork } from "@straye/doc";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { Interactions } from "../canvas/interactions";
import { EditorStore } from "../store";
import { PathTools } from "./path-tools";

beforeEach(() => {
  if (!document.elementsFromPoint) document.elementsFromPoint = () => [];
});

function pointer(clientX: number, clientY: number, extra: Partial<PointerEvent> = {}) {
  return {
    clientX,
    clientY,
    button: 0,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault() {},
    stopPropagation() {},
    target: null,
    ...extra,
  } as unknown as React.PointerEvent<HTMLElement>;
}

function fakeSvgElement(store: EditorStore, id: string): HTMLElement {
  const pathProxy = {
    getScreenCTM() {
      const node = store.node(id);
      if (!node?.svg) return null;
      const vb = svgViewBox(node.svg) ?? {
        x: 0,
        y: 0,
        width: px(node.styles.width) ?? 100,
        height: px(node.styles.height) ?? 100,
      };
      const left = px(node.styles.left) ?? 0;
      const top = px(node.styles.top) ?? 0;
      const w = px(node.styles.width) ?? vb.width;
      const h = px(node.styles.height) ?? vb.height;
      const sx = w / vb.width;
      const sy = h / vb.height;
      return { a: sx, b: 0, c: 0, d: sy, e: left - vb.x * sx, f: top - vb.y * sy };
    },
  };
  return {
    isConnected: true,
    offsetParent: {},
    offsetWidth: 100,
    offsetHeight: 100,
    getBoundingClientRect: () => {
      const node = store.node(id);
      return {
        left: px(node?.styles.left) ?? 0,
        top: px(node?.styles.top) ?? 0,
        width: px(node?.styles.width) ?? 100,
        height: px(node?.styles.height) ?? 100,
      };
    },
    querySelectorAll: (selector: string) => (selector === "path" ? [pathProxy] : []),
  } as unknown as HTMLElement;
}

function setupStore() {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  store.viewport = {
    isConnected: true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
  } as unknown as HTMLElement;
  return { store, pageId };
}

function insertSvg(store: EditorStore, pageId: string, d: string, box = { left: 0, top: 0, width: 100, height: 100 }) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${box.width}" height="${box.height}" viewBox="0 0 ${box.width} ${box.height}"><path d="${d}" fill="none" stroke="#000000" stroke-width="2"/></svg>`;
  const [id] = store.doc.insertSpecs(
    [
      {
        type: "svg",
        name: "Vector",
        svg,
        styles: { position: "absolute", left: box.left, top: box.top, width: box.width, height: box.height },
      },
    ],
    { parentId: null, pageId },
  );
  if (!id) throw new Error("Failed to insert SVG");
  store.elements.set(id, fakeSvgElement(store, id));
  return id;
}

describe("PathTools", () => {
  it("pulls out forward along tangent when closing a pen path by dragging", () => {
    const { store } = setupStore();
    const tools = new PathTools(store);
    store.set({ tool: "pen" });

    tools.down(pointer(10, 10));
    tools.up(pointer(10, 10));
    tools.down(pointer(100, 10));
    tools.up(pointer(100, 10));
    tools.down(pointer(50, 80));
    tools.up(pointer(50, 80));

    // Click & drag on first anchor (10, 10) forward toward (30, 10) before releasing.
    tools.down(pointer(10, 10));
    tools.move(pointer(30, 10));

    const first = store.view.pen?.anchors[0];
    expect(first?.out).toEqual({ x: 30, y: 10 });
    expect(first?.in).toEqual({ x: -10, y: 10 });

    tools.up(pointer(30, 10));
  });

  it("shapes only the incoming handle toward the snap dot when attaching onto another anchor", () => {
    const { store, pageId } = setupStore();
    const targetId = insertSvg(store, pageId, "M 100 50 L 160 50");
    const tools = new PathTools(store);
    store.set({ tool: "pen" });

    tools.down(pointer(10, 10));
    tools.up(pointer(10, 10));
    tools.down(pointer(100, 50));
    tools.move(pointer(120, 70));

    const attached = store.view.pen?.anchors[1];
    expect(attached?.in).toEqual({ x: 120, y: 70 });
    expect(attached?.out).toBeUndefined();
    expect(store.view.pen?.attachTo?.id).toBe(targetId);

    tools.up(pointer(120, 70));
  });

  it("preserves the newly selected tool when switching off Pen mid-draft", () => {
    const { store } = setupStore();
    const interactions = new Interactions(store);
    store.set({ tool: "pen" });

    interactions.paths.down(pointer(10, 10));
    interactions.paths.up(pointer(10, 10));
    interactions.paths.down(pointer(60, 60));
    interactions.paths.up(pointer(60, 60));
    expect(store.view.pen?.anchors).toHaveLength(2);

    store.set({ tool: "frame" });

    expect(store.view.pen).toBeNull();
    expect(store.view.tool).toBe("frame");
    expect(store.view.pathEdit).toBeNull();
    expect([...store.allNodes()].some((n) => n.type === "svg")).toBe(true);
  });

  it("keeps coordinates aligned when inserting an anchor on a segment and dragging immediately", () => {
    const { store, pageId } = setupStore();
    // Diagonal path inside a padded 0..100 viewBox: refitSvg shifts viewBox/left by (+20, +20).
    const id = insertSvg(store, pageId, "M 20 20 L 80 80", { left: 0, top: 0, width: 100, height: 100 });
    const tools = new PathTools(store);
    tools.enterEdit(id);

    // Midpoint on screen is (50, 50). Drag it +10px in X to (60, 50).
    tools.down(pointer(50, 50));
    tools.move(pointer(60, 50));

    const midMoveEntry = svgPaths(store.node(id)?.svg ?? "")[0];
    const midAnchors = P.parsePath(midMoveEntry?.d ?? "")[0]?.anchors ?? [];
    expect(midAnchors).toHaveLength(3);
    // Still unrefitted during drag, so anchor[1] matches exact world/canvas position (60, 50).
    expect(midAnchors[1]?.x).toBeCloseTo(60, 3);
    expect(midAnchors[1]?.y).toBeCloseTo(50, 3);
    expect(px(store.node(id)?.styles.left)).toBe(0);

    // Releasing refits the SVG without shifting the middle point in canvas space.
    tools.up(pointer(60, 50));
    const afterLeft = px(store.node(id)?.styles.left) ?? 0;
    const afterEntry = svgPaths(store.node(id)?.svg ?? "")[0];
    const afterVb = svgViewBox(store.node(id)?.svg ?? "") ?? { x: 0, y: 0, width: 100, height: 100 };
    const afterAnchors = P.parsePath(afterEntry?.d ?? "")[0]?.anchors ?? [];
    expect(afterLeft + (afterAnchors[1]?.x ?? 0) - afterVb.x).toBeCloseTo(60, 3);
  });

  it("ignores drop-join on a 2-point open subpath and closes on 3+ point subpaths", () => {
    const { store, pageId } = setupStore();
    const twoPtId = insertSvg(store, pageId, "M 10 10 L 50 10");
    const tools = new PathTools(store);
    tools.enterEdit(twoPtId);

    // Drag endpoint (50, 10) onto start point (10, 10): must not show drop-join snap or collapse to closed.
    tools.down(pointer(50, 10));
    tools.move(pointer(10, 10));
    tools.up(pointer(10, 10));
    const twoSub = P.parsePath(svgPaths(store.node(twoPtId)?.svg ?? "")[0]?.d ?? "")[0];
    expect(twoSub?.closed).toBe(false);
    expect(twoSub?.anchors).toHaveLength(2);

    // 3-point open subpath joins & closes when one end is dropped on the other.
    const threePtId = insertSvg(store, pageId, "M 10 10 L 50 10 L 30 50");
    tools.enterEdit(threePtId);
    tools.down(pointer(30, 50));
    tools.move(pointer(10, 10));
    tools.up(pointer(10, 10));
    const threeSub = P.parsePath(svgPaths(store.node(threePtId)?.svg ?? "")[0]?.d ?? "")[0];
    expect(threeSub?.closed).toBe(true);
    expect(threeSub?.anchors).toHaveLength(2);
  });

  it("ignores keyboard shortcuts in PathTools when commandPalette is open", () => {
    const { store, pageId } = setupStore();
    const id = insertSvg(store, pageId, "M 10 10 L 50 10 L 30 50");
    const tools = new PathTools(store);
    tools.enterEdit(id);
    store.set({ commandPalette: true });

    const handled = tools.key(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(handled).toBe(false);
    expect(store.view.pathEdit?.id).toBe(id);
  });

  it("previews and toggles enclosed VectorNetwork region fills in Paint Bucket mode", () => {
    const { store, pageId } = setupStore();
    const id = insertSvg(store, pageId, "M 10 10 L 90 10 L 50 90 Z", { left: 0, top: 0, width: 100, height: 100 });
    const tools = new PathTools(store);
    tools.enterEdit(id);

    tools.key(new KeyboardEvent("keydown", { key: "g" }));
    expect(store.view.pathEdit?.mode).toBe("paint");

    // Hovering inside the triangle populates hoverFace preview.
    tools.move(pointer(50, 35));
    expect(store.view.pathEdit?.hoverFace?.filled).toBe(false);
    expect(store.view.pathEdit?.hoverFace?.polygon.length).toBeGreaterThanOrEqual(3);

    // Clicking fills the enclosed face and upgrades the node to VectorNetwork.
    tools.down(pointer(50, 35));
    tools.up(pointer(50, 35));
    expect(store.node(id)?.vector?.regions).toHaveLength(1);
    expect(store.view.pathEdit?.hoverFace?.filled).toBe(true);

    // Clicking again unfills the face.
    tools.down(pointer(50, 35));
    tools.up(pointer(50, 35));
    expect(store.node(id)?.vector?.regions).toHaveLength(0);
    expect(store.view.pathEdit?.hoverFace?.filled).toBe(false);
  });

  it("drags a 3-way junction vertex and merges vertices on drop in VectorNetwork mode", () => {
    const { store, pageId } = setupStore();
    const net: VectorNetwork = {
      vertices: [
        { id: "v0", x: 50, y: 50 },
        { id: "v1", x: 10, y: 10 },
        { id: "v2", x: 90, y: 10 },
        { id: "v3", x: 50, y: 90 },
      ],
      segments: [
        { id: "s1", start: "v0", end: "v1" },
        { id: "s2", start: "v0", end: "v2" },
        { id: "s3", start: "v0", end: "v3" },
      ],
      regions: [],
    };
    const id = store.doc.createVectorNetwork(net, { parentId: null, pageId });
    store.elements.set(id, fakeSvgElement(store, id));

    const tools = new PathTools(store);
    tools.enterEdit(id);

    // Drag shared junction center v0 at world (50, 50) (local 40, 40 with box.left=10, box.top=10) to (60, 45).
    tools.down(pointer(50, 50));
    tools.move(pointer(60, 45));
    expect(store.node(id)?.vector?.vertices.find((v) => v.id === "v0")).toMatchObject({ x: 50, y: 35 });
    tools.up(pointer(60, 45));

    const movedNode = store.node(id);
    const movedNet = movedNode?.vector;
    const movedV0 = movedNet?.vertices.find((v) => v.id === "v0");
    expect((px(movedNode?.styles.left) ?? 0) + (movedV0?.x ?? 0)).toBeCloseTo(60, 3);
    expect((px(movedNode?.styles.top) ?? 0) + (movedV0?.y ?? 0)).toBeCloseTo(45, 3);
    expect(movedNet?.segments).toHaveLength(3);
    expect(movedNet?.segments.every((s) => s.start === "v0")).toBe(true);

    // Drag endpoint v3 onto v2 to merge them on release.
    const v3 = movedNet?.vertices.find((v) => v.id === "v3");
    const v2 = movedNet?.vertices.find((v) => v.id === "v2");
    if (!v3 || !v2) throw new Error("Expected vertices v2 and v3");
    const m = fakeSvgElement(store, id).querySelectorAll("path")[0]?.getScreenCTM?.();
    if (!m) throw new Error("Expected matrix");
    const p3 = { x: m.a * v3.x + m.e, y: m.d * v3.y + m.f };
    const p2 = { x: m.a * v2.x + m.e, y: m.d * v2.y + m.f };

    tools.down(pointer(p3.x, p3.y));
    tools.move(pointer(p2.x, p2.y));
    tools.up(pointer(p2.x, p2.y));

    const merged = store.node(id)?.vector;
    expect(merged?.vertices.some((v) => v.id === "v3")).toBe(false);
    expect(merged?.vertices).toHaveLength(3);
    expect(merged?.segments.find((s) => s.id === "s3")?.end).toBe("v2");
  });
});
