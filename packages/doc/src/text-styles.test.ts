import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CanvasDoc } from "./doc";
import { refreshShell, shellFromSnapshot, splitSnapshot, toShellSnapshot } from "./paged";
import { docFromSnapshot, restoreSnapshot, type Snapshot, snapshotBytes, toSnapshot } from "./snapshot";

describe("reusable text styles", () => {
  it("saves, applies, propagates updates, round-trips toSpec, and detaches on delete", () => {
    const doc = new CanvasDoc();
    const pageId = doc.ensurePage();
    const headingId = doc.createNode(
      {
        type: "text",
        name: "Heading",
        text: "Hello",
        styles: { fontFamily: "Inter", fontSize: 32, fontWeight: "700", lineHeight: "1.2" },
      },
      { parentId: null, pageId },
    );
    const copyId = doc.createNode(
      { type: "text", name: "Sub", text: "World", styles: { fontSize: 14, fontWeight: "400" } },
      { parentId: null, pageId },
    );

    const saved = doc.saveTextStyle("Heading / L", {
      fontFamily: "Inter",
      fontSize: 32,
      fontWeight: "700",
      lineHeight: "1.2",
    });
    expect(saved).toBe("Heading / L");
    expect(doc.textStyles()).toHaveLength(1);

    doc.applyTextStyle([headingId, copyId], "Heading / L");
    expect(doc.node(headingId)?.textStyle).toBe("Heading / L");
    expect(doc.node(copyId)?.textStyle).toBe("Heading / L");
    expect(doc.node(copyId)?.styles.fontSize).toBe("32px");
    expect(doc.node(copyId)?.styles.fontWeight).toBe("700");

    // Updating the style propagates new values and clears removed typography props on all linked nodes.
    doc.saveTextStyle("Heading / L", { fontFamily: "Geist", fontSize: 40, fontWeight: "600" });
    expect(doc.node(headingId)?.styles.fontFamily).toBe("Geist");
    expect(doc.node(copyId)?.styles.fontSize).toBe("40px");
    expect(doc.node(copyId)?.styles.lineHeight).toBeUndefined();

    // Spec round-trip preserves the link.
    const spec = doc.toSpec(headingId);
    expect(spec.textStyle).toBe("Heading / L");
    const [clonedId] = doc.insertSpecs([spec], { parentId: null, pageId });
    expect(clonedId && doc.node(clonedId)?.textStyle).toBe("Heading / L");

    // Deleting removes the link but preserves applied styles on the layers.
    doc.deleteTextStyle("Heading / L");
    expect(doc.textStyles()).toHaveLength(0);
    expect(doc.node(headingId)?.textStyle).toBeUndefined();
    expect(doc.node(copyId)?.textStyle).toBeUndefined();
    expect(doc.node(copyId)?.styles.fontSize).toBe("40px");
  });

  it("round-trips vector, themeMode, textStyle, and textStylesMap across snapshot and paged APIs and follows token renames", () => {
    const doc = new CanvasDoc();
    const pageId = doc.ensurePage();
    doc.createTokens([{ name: "color-ink", type: "color", light: "#111111", dark: "#eeeeee" }]);
    doc.saveTextStyle("Body", { fontSize: 16, fontFamily: "Inter", letterSpacing: "0.02em" });
    doc.textStylesMap.set("Accent", { fontSize: "14px", color: "var(--color-ink)" });

    const frameId = doc.createNode({ type: "frame", name: "Card", themeMode: "dark" }, { parentId: null, pageId });
    const textId = doc.createNode(
      { type: "text", name: "Copy", text: "Hi", textStyle: "Body", styles: { fontSize: 16 } },
      { parentId: frameId, pageId },
    );
    const vecId = doc.createVectorNetwork(
      {
        vertices: [
          { id: "v0", x: 0, y: 0 },
          { id: "v1", x: 40, y: 0 },
          { id: "v2", x: 20, y: 30 },
        ],
        segments: [
          { id: "s0", start: "v0", end: "v1" },
          { id: "s1", start: "v1", end: "v2" },
          { id: "s2", start: "v2", end: "v0" },
        ],
        regions: [{ id: "r0", loops: [["s0", "s1", "s2"]], fill: "#ff0000" }],
      },
      { parentId: frameId, pageId },
    );

    // Token rename rewrites references inside textStylesMap as well.
    doc.setTokens([{ name: "color-ink", rename: "color-fg" }]);
    expect(doc.textStyles().find((s) => s.name === "Accent")?.styles.color).toBe("var(--color-fg)");

    const snap = toSnapshot(doc);
    const bytesSnap = JSON.parse(new TextDecoder().decode(snapshotBytes(doc))) as Snapshot;
    for (const candidate of [snap, bytesSnap]) {
      const rebuilt = new CanvasDoc(docFromSnapshot(candidate));
      expect(rebuilt.textStyles().map((s) => s.name)).toEqual(["Accent", "Body"]);
      expect(rebuilt.node(frameId)?.themeMode).toBe("dark");
      expect(rebuilt.node(textId)?.textStyle).toBe("Body");
      expect(rebuilt.node(vecId)?.vector?.regions).toHaveLength(1);
    }

    const target = new CanvasDoc(new Y.Doc());
    restoreSnapshot(target, snap);
    expect(target.textStyles().map((s) => s.name)).toEqual(["Accent", "Body"]);
    expect(target.node(frameId)?.themeMode).toBe("dark");
    expect(target.node(textId)?.textStyle).toBe("Body");
    expect(target.node(vecId)?.vector?.regions).toHaveLength(1);

    const { shell } = splitSnapshot(snap);
    expect(shell.textStyles?.map((s) => s.name)).toEqual(["Accent", "Body"]);
    const shellDoc = shellFromSnapshot(shell);
    expect(shellDoc.textStyles().map((s) => s.name)).toEqual(["Accent", "Body"]);
    refreshShell(shellDoc, toShellSnapshot(shellDoc));
    expect(shellDoc.textStyles().map((s) => s.name)).toEqual(["Accent", "Body"]);
  });
});
