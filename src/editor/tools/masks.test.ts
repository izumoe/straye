import { px, renderStyle } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { EditorStore, type Rect } from "../store";
import {
  applyAlphaMask,
  applyClipPreset,
  CLIP_PRESETS,
  clearMask,
  MASK_STYLE_KEYS,
  maskSelection,
  svgToMaskDataUrl,
} from "./masks";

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

function setupStore() {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  store.viewport = fakeElement({ x: 0, y: 0, width: 1200, height: 800 }, 1200, 800);
  return { store, pageId };
}

describe("svgToMaskDataUrl", () => {
  it("fills closed fill='none' pen paths with #000 and sets preserveAspectRatio='none'", () => {
    const closed =
      '<svg width="100" height="80" viewBox="0 0 100 80"><path d="M0 0 L100 0 L50 80 Z" fill="none" stroke="#000000" stroke-width="1.5"/></svg>';
    const closedUrl = svgToMaskDataUrl(closed);
    const decodedClosed = decodeURIComponent(closedUrl);
    expect(closedUrl.startsWith('url("data:image/svg+xml,')).toBe(true);
    expect(decodedClosed).toContain('preserveAspectRatio="none"');
    expect(decodedClosed).toContain('fill="#000"');

    const open =
      '<svg viewBox="0 0 100 100"><path d="M0 0 L100 100" fill="none" stroke="#000000" stroke-width="4"/></svg>';
    const decodedOpen = decodeURIComponent(svgToMaskDataUrl(open));
    expect(decodedOpen).toContain('fill="none"');
  });
});

describe("maskSelection", () => {
  it("masks a rotated layer using an SVG bottom layer, preserves world center, and deletes the mask shape", () => {
    const { store, pageId } = setupStore();
    const maskSvg =
      '<svg width="200" height="160" viewBox="0 0 200 160"><path d="M0 0 L200 0 L100 160 Z" fill="none" stroke="#000"/></svg>';
    const [maskId, targetId] = store.doc.insertSpecs(
      [
        {
          type: "svg",
          name: "Shape Mask",
          svg: maskSvg,
          styles: { position: "absolute", left: "100px", top: "120px", width: "200px", height: "160px" },
        },
        {
          type: "rectangle",
          name: "Photo",
          styles: { position: "absolute", left: "140px", top: "150px", width: "180px", height: "90px" },
        },
      ],
      { parentId: null, pageId },
    );
    if (!maskId || !targetId) throw new Error("Missing nodes");
    store.doc.setTransform([targetId], { rotate: -30 });

    // Target unrotated box: left 140, top 150, width 180, height 90 -> center (230, 195)
    store.elements.set(maskId, fakeElement({ x: 100, y: 120, width: 200, height: 160 }, 200, 160));
    store.elements.set(targetId, fakeElement(aabbOf(230, 195, 180, 90, -30), 180, 90));
    store.select([targetId, maskId]);

    const frameId = maskSelection(store);
    expect(frameId).toBeDefined();
    if (!frameId) return;

    expect(store.node(maskId)).toBeUndefined();
    const frame = store.node(frameId);
    expect(frame?.name).toBe("Mask");
    expect(frame?.styles.overflow).toBe("hidden");
    expect(frame?.styles.maskImage).toMatch(/^url\("data:image\/svg\+xml,/);
    expect(frame?.styles.WebkitMaskImage).toBe(frame?.styles.maskImage);
    expect(px(frame?.styles.left)).toBe(100);
    expect(px(frame?.styles.top)).toBe(120);
    expect(px(frame?.styles.width)).toBe(200);
    expect(px(frame?.styles.height)).toBe(160);

    const moved = store.node(targetId);
    expect(moved?.parentId).toBe(frameId);
    expect(px(moved?.styles.left)).toBe(40);
    expect(px(moved?.styles.top)).toBe(30);
    expect(store.view.selection).toEqual([frameId]);
  });

  it("carries border-radius from a rounded rectangle mask and gradient from a gradient mask", () => {
    const { store, pageId } = setupStore();
    const [rectMaskId, boxId, gradMaskId, box2Id] = store.doc.insertSpecs(
      [
        {
          type: "rectangle",
          name: "Pill Mask",
          styles: {
            position: "absolute",
            left: "10px",
            top: "20px",
            width: "120px",
            height: "80px",
            borderRadius: "24px",
          },
        },
        {
          type: "rectangle",
          name: "Content A",
          styles: { position: "absolute", left: "0px", top: "0px", width: "200px", height: "200px" },
        },
        {
          type: "rectangle",
          name: "Grad Mask",
          styles: {
            position: "absolute",
            left: "300px",
            top: "20px",
            width: "120px",
            height: "80px",
            backgroundImage: "linear-gradient(to bottom, #000000, transparent)",
          },
        },
        {
          type: "rectangle",
          name: "Content B",
          styles: { position: "absolute", left: "290px", top: "10px", width: "200px", height: "200px" },
        },
      ],
      { parentId: null, pageId },
    );
    if (!rectMaskId || !boxId || !gradMaskId || !box2Id) throw new Error("Missing nodes");

    store.elements.set(rectMaskId, fakeElement({ x: 10, y: 20, width: 120, height: 80 }, 120, 80));
    store.elements.set(boxId, fakeElement({ x: 0, y: 0, width: 200, height: 200 }, 200, 200));
    store.select([rectMaskId, boxId]);
    const rectFrameId = maskSelection(store);
    const rectFrame = rectFrameId ? store.node(rectFrameId) : undefined;
    expect(rectFrame?.styles.overflow).toBe("hidden");
    expect(rectFrame?.styles.borderRadius).toBe("24px");

    store.elements.set(gradMaskId, fakeElement({ x: 300, y: 20, width: 120, height: 80 }, 120, 80));
    store.elements.set(box2Id, fakeElement({ x: 290, y: 10, width: 200, height: 200 }, 200, 200));
    store.select([gradMaskId, box2Id]);
    const gradFrameId = maskSelection(store);
    const gradFrame = gradFrameId ? store.node(gradFrameId) : undefined;
    expect(gradFrame?.styles.maskImage).toBe("linear-gradient(to bottom, #000000, transparent)");
    expect(gradFrame?.styles.WebkitMaskImage).toBe("linear-gradient(to bottom, #000000, transparent)");
  });

  it("clears all mask and clip properties and strips masks under preserve-3d", () => {
    const { store, pageId } = setupStore();
    const [id] = store.doc.insertSpecs(
      [{ type: "frame", name: "Card", styles: { left: "0px", top: "0px", width: "100px", height: "100px" } }],
      { parentId: null, pageId },
    );
    if (!id) throw new Error("Missing frame");
    store.select([id]);

    applyClipPreset(store, CLIP_PRESETS[0].value);
    expect(store.node(id)?.styles.clipPath).toBe(CLIP_PRESETS[0].value);

    applyAlphaMask(store, "linear-gradient(black, transparent)");
    expect(store.node(id)?.styles.clipPath).toBeUndefined();
    expect(store.node(id)?.styles.maskImage).toBe("linear-gradient(black, transparent)");
    expect(store.node(id)?.styles.WebkitMaskImage).toBe("linear-gradient(black, transparent)");

    // preserve-3d must strip clipPath, maskImage, and WebkitMaskImage during rendering
    store.doc.setScene3d([id], { mode: "preserve" });
    const node = store.node(id);
    expect(node).toBeDefined();
    if (!node) return;
    const rendered = renderStyle(node);
    expect(rendered.clipPath).toBeUndefined();
    expect(rendered.maskImage).toBeUndefined();
    expect(rendered.WebkitMaskImage).toBeUndefined();

    clearMask(store);
    const stylesAfter = store.node(id)?.styles ?? {};
    for (const key of MASK_STYLE_KEYS) {
      expect(stylesAfter[key]).toBeUndefined();
    }
  });
});
