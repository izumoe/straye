import { px } from "@straye/doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { copySelection, pasteContent, placeImage } from "./clipboard";
import { EditorStore } from "./store";

function copyFromStore(store: EditorStore) {
  const map = new Map<string, string>();
  const dt = { setData: (type: string, value: string) => map.set(type, value) } as unknown as DataTransfer;
  const ok = copySelection(store, dt);
  expect(ok).toBe(true);
  return { html: map.get("text/html") ?? "", text: map.get("text/plain") ?? "", files: [] as File[] };
}

describe("pasting inside frames and components", () => {
  it("preserves copied (left, top) when pasting back into the same component/frame", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    store.set({ pageId });

    const [frameId] = store.doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Component",
          styles: { left: "100px", top: "100px", width: "600px", height: "500px" },
          children: [
            {
              type: "rectangle",
              name: "Badge",
              styles: { position: "absolute", left: "40px", top: "80px", width: "100px", height: "50px" },
            },
          ],
        },
      ],
      { parentId: null, pageId },
    );
    if (!frameId) throw new Error("Missing frame");
    const [badgeId] = store.childIds(frameId);
    if (!badgeId) throw new Error("Missing child");

    store.select([badgeId]);
    const content = copyFromStore(store);

    // Pasting while the component/frame is selected puts the copy inside the component at (40, 80).
    store.select([frameId]);
    await pasteContent(store, content);

    const children = store.childIds(frameId);
    expect(children).toHaveLength(2);
    const pasted = store.node(children[1] as string);
    expect(px(pasted?.styles.left)).toBe(40);
    expect(px(pasted?.styles.top)).toBe(80);
  });

  it("preserves copied (left, top) when pasting a layer from Frame A into Frame B", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    store.set({ pageId });

    const [frameA, frameB] = store.doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Frame A",
          styles: { left: "0px", top: "0px", width: "400px", height: "300px" },
          children: [
            {
              type: "rectangle",
              name: "Layer",
              styles: { position: "absolute", left: "40px", top: "80px", width: "100px", height: "50px" },
            },
          ],
        },
        {
          type: "frame",
          name: "Frame B",
          styles: { left: "500px", top: "0px", width: "400px", height: "300px" },
        },
      ],
      { parentId: null, pageId },
    );
    if (!frameA || !frameB) throw new Error("Missing frames");
    const [layerId] = store.childIds(frameA);
    if (!layerId) throw new Error("Missing child");

    store.select([layerId]);
    const content = copyFromStore(store);

    store.select([frameB]);
    await pasteContent(store, content);

    const [pastedId] = store.childIds(frameB);
    expect(pastedId).toBeTruthy();
    const pasted = store.node(pastedId as string);
    expect(px(pasted?.styles.left)).toBe(40);
    expect(px(pasted?.styles.top)).toBe(80);
  });

  it("falls back to centering when a copied top-level layer sits outside the target frame bounds", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    store.set({ pageId });

    const [farLayer, targetFrame] = store.doc.insertSpecs(
      [
        {
          type: "rectangle",
          name: "Far",
          styles: { left: "2000px", top: "1500px", width: "80px", height: "40px" },
        },
        {
          type: "frame",
          name: "Small Frame",
          styles: { left: "0px", top: "0px", width: "200px", height: "200px" },
        },
      ],
      { parentId: null, pageId },
    );
    if (!farLayer || !targetFrame) throw new Error("Missing nodes");

    store.select([farLayer]);
    const content = copyFromStore(store);

    store.select([targetFrame]);
    await pasteContent(store, content);

    const [pastedId] = store.childIds(targetFrame);
    expect(pastedId).toBeTruthy();
    const pasted = store.node(pastedId as string);
    expect(px(pasted?.styles.left)).toBe(60);
    expect(px(pasted?.styles.top)).toBe(80);
  });

  it("still centers plain pasted text inside a selected frame", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    store.set({ pageId });

    const [targetFrame] = store.doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Frame",
          styles: { left: "0px", top: "0px", width: "400px", height: "300px" },
        },
      ],
      { parentId: null, pageId },
    );
    if (!targetFrame) throw new Error("Missing frame");

    store.select([targetFrame]);
    await pasteContent(store, { html: "", text: "Hello", files: [] });

    const [pastedId] = store.childIds(targetFrame);
    expect(pastedId).toBeTruthy();
    const pasted = store.node(pastedId as string);
    expect(px(pasted?.styles.left)).toBe(150);
    expect(px(pasted?.styles.top)).toBe(130);
  });
});

describe("importing SVG files", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const svgMarkup =
    '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><rect width="40" height="40"/><circle cx="80" cy="40" r="20"/></svg>';

  it("places an .svg file as an editable svg node instead of an image-filled frame", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    store.set({ pageId });

    const file = new File([svgMarkup], "Skateboard Logo.svg", { type: "image/svg+xml" });
    await placeImage(store, file);

    const [id] = store.childIds(null, pageId);
    expect(id).toBeTruthy();
    const node = store.node(id as string);
    expect(node?.type).toBe("svg");
    expect(node?.name).toBe("Skateboard Logo");
    expect(px(node?.styles.width)).toBe(120);
    expect(px(node?.styles.height)).toBe(80);
    expect(node?.svg).toContain("<rect");
    expect(node?.svg).toContain("<circle");
  });

  it("pastes an .svg file as an editable svg node", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    store.set({ pageId });

    const file = new File([svgMarkup], "Badge.svg", { type: "image/svg+xml" });
    await pasteContent(store, { html: "", text: "", files: [file] });

    const [id] = store.childIds(null, pageId);
    expect(id).toBeTruthy();
    const node = store.node(id as string);
    expect(node?.type).toBe("svg");
    expect(node?.name).toBe("Badge");
    expect(px(node?.styles.width)).toBe(120);
    expect(px(node?.styles.height)).toBe(80);
  });
});
