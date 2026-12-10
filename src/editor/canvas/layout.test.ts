import { px } from "@straye/doc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { EditorStore, type Rect } from "../store";
import { placeNodes } from "./layout";

function aabbOf(cx: number, cy: number, width: number, height: number, angleDeg: number): Rect {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const w = width * c + height * s;
  const h = width * s + height * c;
  return { x: cx - w / 2, y: cy - h / 2, width: w, height: h };
}

function fakeElement(box: Rect, offsetWidth: number, offsetHeight: number): HTMLElement {
  return {
    isConnected: true,
    offsetParent: {},
    offsetWidth,
    offsetHeight,
    getBoundingClientRect: () => ({ left: box.x, top: box.y, width: box.width, height: box.height }),
  } as unknown as HTMLElement;
}

describe("placeNodes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupScene() {
    vi.stubGlobal("getComputedStyle", () => ({ borderLeftWidth: "0px", borderTopWidth: "0px" }));
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    const [outerId] = store.doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Outer",
          styles: { left: "100px", top: "100px", width: "700px", height: "500px" },
          children: [
            {
              type: "frame",
              name: "Inner",
              styles: { position: "absolute", left: "30px", top: "40px", width: "400px", height: "350px" },
            },
            {
              type: "rectangle",
              name: "Deck",
              styles: { position: "absolute", left: "40px", top: "80px", width: "240px", height: "60px" },
            },
            {
              type: "rectangle",
              name: "Wheel",
              styles: { position: "absolute", left: "200px", top: "200px", width: "40px", height: "40px" },
            },
          ],
        },
      ],
      { parentId: null, pageId },
    );
    if (!outerId) throw new Error("Missing outer frame");
    const [innerId, deckId, wheelId] = store.childIds(outerId);
    if (!innerId || !deckId || !wheelId) throw new Error("Missing children");
    store.doc.setTransform([deckId], { rotate: -30 });

    const deckAabb = aabbOf(260, 210, 240, 60, -30);
    const wheelBox = { x: 300, y: 300, width: 40, height: 40 };

    store.viewport = fakeElement({ x: 0, y: 0, width: 1200, height: 800 }, 1200, 800);
    store.elements.set(outerId, fakeElement({ x: 100, y: 100, width: 700, height: 500 }, 700, 500));
    store.elements.set(innerId, fakeElement({ x: 130, y: 140, width: 400, height: 350 }, 400, 350));
    store.elements.set(deckId, fakeElement(deckAabb, 240, 60));
    store.elements.set(wheelId, fakeElement(wheelBox, 40, 40));

    return { store, outerId, innerId, deckId, wheelId, deckAabb, wheelBox };
  }

  it("keeps rotated layers at their world center when moved into a child frame", () => {
    const { store, innerId, deckId, wheelId, deckAabb, wheelBox } = setupScene();
    const rects = new Map<string, Rect>([
      [deckId, deckAabb],
      [wheelId, wheelBox],
    ]);

    placeNodes(store, [deckId, wheelId], innerId, { rects });

    const deck = store.node(deckId);
    const wheel = store.node(wheelId);
    expect(deck?.parentId).toBe(innerId);
    // Inner frame sits at world (130, 140)
    expect(130 + (px(deck?.styles.left) ?? 0) + 240 / 2).toBeCloseTo(260, 1);
    expect(140 + (px(deck?.styles.top) ?? 0) + 60 / 2).toBeCloseTo(210, 1);
    expect(130 + (px(wheel?.styles.left) ?? 0)).toBeCloseTo(300, 1);
    expect(140 + (px(wheel?.styles.top) ?? 0)).toBeCloseTo(300, 1);
  });

  it("keeps rotated layers at their world center when moved out to an ancestor frame or onto the page root", () => {
    const { store, outerId, innerId, deckId, deckAabb } = setupScene();
    placeNodes(store, [deckId], innerId, { rects: new Map([[deckId, deckAabb]]) });
    store.elements.set(deckId, fakeElement(deckAabb, 240, 60));
    store.layout.domStale();

    // Move back into Outer (100, 100)
    placeNodes(store, [deckId], outerId, { rects: new Map([[deckId, deckAabb]]) });
    let deck = store.node(deckId);
    expect(deck?.parentId).toBe(outerId);
    expect(100 + (px(deck?.styles.left) ?? 0) + 240 / 2).toBeCloseTo(260, 1);
    expect(100 + (px(deck?.styles.top) ?? 0) + 60 / 2).toBeCloseTo(210, 1);

    // Move onto page root (0, 0)
    store.elements.set(deckId, fakeElement(deckAabb, 240, 60));
    store.layout.domStale();
    placeNodes(store, [deckId], null, { rects: new Map([[deckId, deckAabb]]) });
    deck = store.node(deckId);
    expect(deck?.parentId).toBeNull();
    expect((px(deck?.styles.left) ?? 0) + 240 / 2).toBeCloseTo(260, 1);
    expect((px(deck?.styles.top) ?? 0) + 60 / 2).toBeCloseTo(210, 1);
  });
});
