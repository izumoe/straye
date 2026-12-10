import { describe, expect, it } from "vitest";
import { CanvasDoc } from "./doc";
import { renderDocumentHtml } from "./render";

describe("frame themeMode", () => {
  it("persists themeMode, preserves it across toSpec/insertSpecs, and emits scoped CSS tokens", () => {
    const doc = new CanvasDoc();
    const pageId = doc.ensurePage();
    doc.createTokens([{ name: "color-surface", type: "color", light: "#ffffff", dark: "#111111" }]);

    const frameId = doc.createNode(
      { type: "frame", name: "Card", styles: { width: 200, height: 120, backgroundColor: "var(--color-surface)" } },
      { parentId: null, pageId },
    );

    expect(doc.node(frameId)?.themeMode).toBeUndefined();
    doc.setThemeMode(frameId, "dark");
    expect(doc.node(frameId)?.themeMode).toBe("dark");

    const spec = doc.toSpec(frameId);
    expect(spec.themeMode).toBe("dark");
    const [cloneId] = doc.insertSpecs([spec], { parentId: null, pageId });
    expect(cloneId && doc.node(cloneId)?.themeMode).toBe("dark");

    const html = renderDocumentHtml(doc, [frameId], { mode: "light" });
    expect(html).toContain("--color-surface: #ffffff");
    expect(html).toContain(`data-node-id="${frameId}" style="`);
    expect(html).toMatch(new RegExp(`data-node-id="${frameId}"[^>]*--color-surface:\\s*#111111`));

    doc.setThemeMode(frameId, null);
    expect(doc.node(frameId)?.themeMode).toBeUndefined();
  });
});
