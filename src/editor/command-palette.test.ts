import type { NodeData } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { buildCommands, filterCommands, scoreMatch } from "./panels/command-palette";
import { formatVariations, isValidAxisTag, readVariations } from "./panels/extra-sections";
import { parseOpacityPercent } from "./panels/layout-sections";
import { getEffectsState } from "./panels/paint-sections";
import { EditorStore } from "./store";

describe("command palette matching", () => {
  it("ranks prefix matches ahead of substring matches and fuzzy subsequences", () => {
    const prefix = scoreMatch("zoom", "Zoom to fit");
    const wordStart = scoreMatch("fit", "Zoom to fit");
    const substring = scoreMatch("frame", "Unwrap frame");
    const fuzzy = scoreMatch("wif", "Wrap in frame");
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(0);
    expect(substring).toBeGreaterThan(0);
    expect(fuzzy).toBeGreaterThan(0);
    expect(scoreMatch("zzz", "Wrap in frame")).toBe(0);
  });

  it("matches against keywords and preserves order when the query is empty", () => {
    const items = [
      { id: "a", label: "Add Flex layout", group: "Layout", keywords: "flexbox stack" },
      { id: "b", label: "Wrap in frame", group: "Edit" },
      { id: "c", label: "Zoom to fit", group: "View" },
    ];
    expect(filterCommands(items, "").map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(filterCommands(items, "flexbox").map((item) => item.id)).toEqual(["a"]);
    expect(filterCommands(items, "nothing")).toEqual([]);
  });
});

describe("buildCommands filtering", () => {
  it("filters write and insert commands in readOnly mode and hides ToolRail triggers when hideUi is active", () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    const [rectId] = store.doc.insertSpecs(
      [{ type: "rectangle", name: "Box", styles: { left: 0, top: 0, width: 40, height: 40 } }],
      { parentId: null, pageId },
    );
    const selection = rectId ? [rectId] : [];
    const baseSettings = store.view.settings;

    const fullIds = buildCommands({
      store,
      readOnly: false,
      hideUi: false,
      selection,
      settings: baseSettings,
      pages: [],
    }).map((c) => c.id);
    expect(fullIds).toContain("duplicate");
    expect(fullIds).toContain("tool-pen");
    expect(fullIds).toContain("insert-image");
    expect(fullIds).toContain("insert-shaders");
    expect(fullIds).toContain("insert-icons");

    const hiddenUiIds = buildCommands({
      store,
      readOnly: false,
      hideUi: true,
      selection,
      settings: baseSettings,
      pages: [],
    }).map((c) => c.id);
    expect(hiddenUiIds).not.toContain("insert-image");
    expect(hiddenUiIds).not.toContain("insert-shaders");
    expect(hiddenUiIds).not.toContain("insert-icons");
    expect(hiddenUiIds).toContain("toggle-ui");

    const readOnlyIds = buildCommands({
      store,
      readOnly: true,
      hideUi: false,
      selection,
      settings: baseSettings,
      pages: [],
    }).map((c) => c.id);
    expect(readOnlyIds).not.toContain("duplicate");
    expect(readOnlyIds).not.toContain("tool-pen");
    expect(readOnlyIds).not.toContain("insert-image");
    expect(readOnlyIds).toContain("tool-move");
    expect(readOnlyIds).toContain("copy-tailwind");
  });
});

describe("inspector helpers", () => {
  it("disables drop/inner shadows and empty effects when preserve-3d is active", () => {
    const frame = {
      id: "f1",
      type: "frame",
      name: "Frame",
      parentId: null,
      pageId: "p1",
      index: "a0",
      styles: { boxShadow: "0px 4px 12px 0px rgb(0 0 0 / 0.15)" },
    } as unknown as NodeData;

    const normal = getEffectsState([frame], false);
    expect(normal.hasDrop).toBe(true);
    expect(normal.hasAnyEffect).toBe(true);

    const preserved = getEffectsState([frame], true);
    expect(preserved.hasDrop).toBe(false);
    expect(preserved.hasInner).toBe(false);
    expect(preserved.hasAnyEffect).toBe(false);
  });

  it("parses opacity strings without producing NaN", () => {
    expect(parseOpacityPercent("0.5")).toBe(50);
    expect(parseOpacityPercent("75%")).toBe(75);
    expect(parseOpacityPercent("var(--opacity)")).toBeNull();
    expect(parseOpacityPercent("auto")).toBeNull();
    expect(parseOpacityPercent("")).toBeNull();
    expect(parseOpacityPercent(null)).toBeNull();
  });

  it("parses and formats variable font variation axes", () => {
    const parsed = readVariations(`"wght" 550, 'slnt' -8.5, "GRAD" 40, "CHRP" 100, "opsz" auto`);
    expect(parsed.get("wght")).toBe(550);
    expect(parsed.get("slnt")).toBe(-8.5);
    expect(parsed.get("GRAD")).toBe(40);
    expect(parsed.get("CHRP")).toBe(100);
    expect(parsed.has("opsz")).toBe(false);
    expect(formatVariations(parsed)).toBe(`"wght" 550, "slnt" -8.5, "GRAD" 40, "CHRP" 100`);
    expect(formatVariations(new Map())).toBeNull();
    expect(isValidAxisTag("CHRP")).toBe(true);
    expect(isValidAxisTag("ABC")).toBe(false);
    expect(isValidAxisTag('A"CD')).toBe(false);
  });
});
