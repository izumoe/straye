import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { rulerStep } from "../canvas/rulers";
import { replaceTextMatches } from "../search";
import { EditorStore } from "../store";
import { flipSelection } from "./commands";
import { scaleCssLength, scaleNodeTree } from "./scale";

function setupStore() {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  return { store, pageId };
}

describe("Flip Horizontal / Vertical", () => {
  it("toggles flipX and flipY on selected layers and supports undo", () => {
    const { store, pageId } = setupStore();
    const rectId = store.doc.createNode(
      {
        type: "rectangle",
        name: "Card",
        styles: { position: "absolute", left: "10px", top: "20px", width: "100px", height: "60px" },
      },
      { parentId: null, pageId },
    );
    store.select([rectId]);

    flipSelection(store, "x");
    expect(store.node(rectId)?.transform?.flipX).toBe(true);
    expect(store.node(rectId)?.transform?.flipY).toBeFalsy();

    flipSelection(store, "y");
    expect(store.node(rectId)?.transform?.flipX).toBe(true);
    expect(store.node(rectId)?.transform?.flipY).toBe(true);

    flipSelection(store, "x");
    expect(store.node(rectId)?.transform?.flipX).toBeFalsy();
    expect(store.node(rectId)?.transform?.flipY).toBe(true);

    store.undo.undo();
    expect(store.node(rectId)?.transform?.flipX).toBe(true);
    expect(store.node(rectId)?.transform?.flipY).toBe(true);
  });
});

describe("Proportional Scale", () => {
  it("scales px lengths while preserving relative units, keywords, and colors", () => {
    expect(scaleCssLength("16px", 1.5)).toBe("24px");
    expect(scaleCssLength("8px 12px 16px 4px", 2)).toBe("16px 24px 32px 8px");
    expect(scaleCssLength("0px 4px 12px rgba(0, 0, 0, 0.25)", 1.5)).toBe("0px 6px 18px rgba(0, 0, 0, 0.25)");
    expect(scaleCssLength("-0px", 2)).toBe("0px");
    expect(scaleCssLength("1.5rem", 2)).toBe("1.5rem");
    expect(scaleCssLength("50%", 2)).toBe("50%");
    expect(scaleCssLength("auto", 2)).toBe("auto");
    expect(scaleCssLength("var(--spacing-4)", 2)).toBe("var(--spacing-4)");
  });

  it("scales nested frames, text, child offsets, and vector networks without double-scaling", () => {
    const { store, pageId } = setupStore();
    const frameId = store.doc.createNode(
      {
        type: "frame",
        name: "Card",
        styles: {
          position: "absolute",
          left: "20px",
          top: "40px",
          width: "200px",
          height: "120px",
          padding: "10px 20px",
          gap: "8px",
          borderRadius: "12px",
        },
      },
      { parentId: null, pageId },
    );
    const textId = store.doc.createNode(
      {
        type: "text",
        name: "Label",
        text: "Hello",
        styles: {
          position: "absolute",
          left: "12px",
          top: "14px",
          fontSize: "16px",
          lineHeight: "24px",
        },
      },
      { parentId: frameId },
    );
    const svgId = store.doc.createNode(
      {
        type: "svg",
        name: "Path",
        svg: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"></svg>',
        styles: {
          position: "absolute",
          left: "50px",
          top: "30px",
          width: "40px",
          height: "40px",
        },
      },
      { parentId: frameId },
    );
    store.doc.setVectorNetwork(svgId, {
      vertices: [
        { id: "v1", x: 0, y: 0 },
        { id: "v2", x: 40, y: 40 },
      ],
      segments: [
        {
          id: "s1",
          start: "v1",
          end: "v2",
          tangentStart: { x: 10, y: 0 },
          tangentEnd: { x: -10, y: 0 },
        },
      ],
      regions: [],
      stroke: "#000000",
      strokeWidth: 2,
    });
    store.doc.updateStyles(svgId, {
      left: "50px",
      top: "30px",
      width: "40px",
      height: "40px",
    });

    // Pass both parent and child: ancestor dedup ensures no double-scaling.
    expect(scaleNodeTree(store, [frameId, textId, svgId], 2)).toBe(true);

    const frame = store.node(frameId);
    expect(frame?.styles.left).toBe("20px");
    expect(frame?.styles.top).toBe("40px");
    expect(frame?.styles.width).toBe("400px");
    expect(frame?.styles.height).toBe("240px");
    expect(frame?.styles.padding).toBe("20px 40px");
    expect(frame?.styles.gap).toBe("16px");
    expect(frame?.styles.borderRadius).toBe("24px");

    const text = store.node(textId);
    expect(text?.styles.left).toBe("24px");
    expect(text?.styles.top).toBe("28px");
    expect(text?.styles.fontSize).toBe("32px");
    expect(text?.styles.lineHeight).toBe("48px");

    const svg = store.node(svgId);
    expect(svg?.styles.left).toBe("100px");
    expect(svg?.styles.top).toBe("60px");
    expect(svg?.styles.width).toBe("80px");
    expect(svg?.styles.height).toBe("80px");
    expect(svg?.vector?.vertices).toEqual([
      { id: "v1", x: 0, y: 0 },
      { id: "v2", x: 80, y: 80 },
    ]);
    expect(svg?.vector?.segments[0]?.tangentStart).toEqual({ x: 20, y: 0 });
    expect(svg?.vector?.segments[0]?.tangentEnd).toEqual({ x: -20, y: 0 });
    expect(svg?.vector?.strokeWidth).toBe(4);
  });
});

describe("Find & Replace", () => {
  it("handles case sensitivity, counts matches, and treats replacement literally", () => {
    expect(replaceTextMatches("Hello world, hello", "hello", "Hi")).toEqual({
      next: "Hi world, Hi",
      count: 2,
    });
    expect(replaceTextMatches("Hello world, hello", "hello", "Hi", true)).toEqual({
      next: "Hello world, Hi",
      count: 1,
    });
    expect(replaceTextMatches("Price is $10", "$10", "$& + $1")).toEqual({
      next: "Price is $& + $1",
      count: 1,
    });
    expect(replaceTextMatches("Hello", "", "X")).toEqual({
      next: "Hello",
      count: 0,
    });
  });
});

describe("Ruler intervals", () => {
  it("chooses readable tick steps across zoom levels", () => {
    expect(rulerStep(0.1)).toBe(1000);
    expect(rulerStep(0.5)).toBe(250);
    expect(rulerStep(1)).toBe(100);
    expect(rulerStep(2)).toBe(50);
    expect(rulerStep(8)).toBe(10);
    expect(rulerStep(16)).toBe(5);
  });
});
