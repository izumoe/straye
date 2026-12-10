// @vitest-environment happy-dom
import { px } from "@straye/doc";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { EditorStore } from "../store";
import { Interactions } from "./interactions";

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

function setupStore() {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  store.viewport = {
    isConnected: true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
    setAttribute() {},
    removeAttribute() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture: () => false,
  } as unknown as HTMLElement;
  return { store, pageId };
}

describe("Interactions live drawing", () => {
  it("streams rectangle creation and resize live to synced peers and undoes in one step", () => {
    const { store } = setupStore();
    const peerDoc = new Y.Doc();
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(store.ydoc));
    store.ydoc.on("update", (update) => Y.applyUpdate(peerDoc, update));
    const peerStore = new EditorStore(peerDoc, { readOnly: true });

    const interactions = new Interactions(store);
    store.set({ tool: "rectangle" });

    interactions.down(pointer(10, 20));
    expect([...peerStore.allNodes()].filter((n) => n.type === "rectangle")).toHaveLength(0);

    interactions.move(pointer(60, 90));
    const mid = [...peerStore.allNodes()].filter((n) => n.type === "rectangle");
    expect(mid).toHaveLength(1);
    expect(px(mid[0]?.styles.width)).toBe(50);
    expect(px(mid[0]?.styles.height)).toBe(70);

    interactions.move(pointer(110, 140));
    const resized = peerStore.node(mid[0]?.id as string);
    expect(px(resized?.styles.width)).toBe(100);
    expect(px(resized?.styles.height)).toBe(120);

    interactions.up(pointer(110, 140));
    expect(store.view.tool).toBe("move");
    expect(store.view.selection).toEqual([mid[0]?.id]);

    // A single undo removes the entire drawn rectangle.
    expect(store.undo.undo()).toBeTruthy();
    expect([...store.allNodes()].filter((n) => n.type === "rectangle")).toHaveLength(0);
  });

  it("cleans up a live drawn frame when cancelled", () => {
    const { store } = setupStore();
    const interactions = new Interactions(store);
    store.set({ tool: "frame" });

    interactions.down(pointer(20, 20));
    interactions.move(pointer(120, 100));
    expect([...store.allNodes()].filter((n) => n.type === "frame")).toHaveLength(1);

    interactions.cancel();
    expect([...store.allNodes()].filter((n) => n.type === "frame")).toHaveLength(0);
    expect(store.view.draft).toBeNull();
  });

  it("creates a default 100x100 rectangle when clicked without dragging", () => {
    const { store } = setupStore();
    const interactions = new Interactions(store);
    store.set({ tool: "rectangle" });

    interactions.down(pointer(100, 100));
    interactions.up(pointer(100, 100));

    const rects = [...store.allNodes()].filter((n) => n.type === "rectangle");
    expect(rects).toHaveLength(1);
    expect(px(rects[0]?.styles.width)).toBe(100);
    expect(px(rects[0]?.styles.height)).toBe(100);
  });
});
