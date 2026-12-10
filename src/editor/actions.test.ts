import { px } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { unwrapFrame, wrapInFrame } from "./actions";
import { EditorStore, type Rect } from "./store";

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

function setupRotatedBoard() {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  const [boardId] = store.doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Board",
        styles: { left: "100px", top: "100px", width: "600px", height: "500px" },
        children: [
          {
            type: "rectangle",
            name: "Deck",
            styles: { position: "absolute", left: "40px", top: "80px", width: "240px", height: "60px" },
          },
          {
            type: "rectangle",
            name: "Wheel",
            styles: {
              position: "absolute",
              left: "200px",
              top: "200px",
              width: "40px",
              height: "40px",
              borderRadius: "999px",
            },
          },
        ],
      },
    ],
    { parentId: null, pageId },
  );
  if (!boardId) throw new Error("Missing board");
  const [deckId, wheelId] = store.childIds(boardId);
  if (!deckId || !wheelId) throw new Error("Missing children");
  store.doc.setTransform([deckId], { rotate: -30 });

  // Deck center in world coords: (100 + 40 + 120, 100 + 80 + 30) = (260, 210)
  const deckAabb = aabbOf(260, 210, 240, 60, -30);
  const wheelBox = { x: 300, y: 300, width: 40, height: 40 };

  store.viewport = fakeElement({ x: 0, y: 0, width: 1200, height: 800 }, 1200, 800);
  store.elements.set(boardId, fakeElement({ x: 100, y: 100, width: 600, height: 500 }, 600, 500));
  store.elements.set(deckId, fakeElement(deckAabb, 240, 60));
  store.elements.set(wheelId, fakeElement(wheelBox, 40, 40));

  return { store, boardId, deckId, wheelId, deckAabb, wheelBox };
}

describe("wrapInFrame and unwrapFrame", () => {
  it("keeps rotated children at the exact same world center when framed", () => {
    const { store, deckId, wheelId } = setupRotatedBoard();
    store.select([deckId, wheelId]);

    const frameId = wrapInFrame(store);
    expect(frameId).toBeTruthy();

    const frame = store.node(frameId as string);
    const deck = store.node(deckId);
    const wheel = store.node(wheelId);
    expect(frame).toBeTruthy();
    expect(deck).toBeTruthy();
    expect(wheel).toBeTruthy();

    const frameWorldX = 100 + (px(frame?.styles.left) ?? 0);
    const frameWorldY = 100 + (px(frame?.styles.top) ?? 0);

    const deckCenterX = frameWorldX + (px(deck?.styles.left) ?? 0) + 240 / 2;
    const deckCenterY = frameWorldY + (px(deck?.styles.top) ?? 0) + 60 / 2;
    expect(deckCenterX).toBeCloseTo(260, 1);
    expect(deckCenterY).toBeCloseTo(210, 1);

    const wheelX = frameWorldX + (px(wheel?.styles.left) ?? 0);
    const wheelY = frameWorldY + (px(wheel?.styles.top) ?? 0);
    expect(wheelX).toBeCloseTo(300, 1);
    expect(wheelY).toBeCloseTo(300, 1);
  });

  it("keeps rotated children at the exact same world center when unwrapped back into a parent frame", () => {
    const { store, boardId, deckId, wheelId } = setupRotatedBoard();
    store.select([deckId, wheelId]);
    const frameId = wrapInFrame(store);
    expect(frameId).toBeTruthy();

    // Update fake elements for the newly created wrapper frame before unwrapping.
    const frame = store.node(frameId as string);
    const frameLeft = px(frame?.styles.left) ?? 0;
    const frameTop = px(frame?.styles.top) ?? 0;
    const frameBox = {
      x: 100 + frameLeft,
      y: 100 + frameTop,
      width: px(frame?.styles.width) ?? 0,
      height: px(frame?.styles.height) ?? 0,
    };
    store.elements.set(frameId as string, fakeElement(frameBox, frameBox.width, frameBox.height));
    store.layout.domStale();

    store.select([frameId as string]);
    unwrapFrame(store);

    expect(store.node(deckId)?.parentId).toBe(boardId);
    expect(store.node(wheelId)?.parentId).toBe(boardId);

    const deck = store.node(deckId);
    const wheel = store.node(wheelId);
    expect(100 + (px(deck?.styles.left) ?? 0) + 240 / 2).toBeCloseTo(260, 1);
    expect(100 + (px(deck?.styles.top) ?? 0) + 60 / 2).toBeCloseTo(210, 1);
    expect(100 + (px(wheel?.styles.left) ?? 0)).toBeCloseTo(300, 1);
    expect(100 + (px(wheel?.styles.top) ?? 0)).toBeCloseTo(300, 1);
  });
});
