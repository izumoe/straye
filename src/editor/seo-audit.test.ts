import { auditPage, auditPageSeo, setPageSeo } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { EditorStore } from "./store";

describe("SEO dialog parity", () => {
  it("runs identical metadata rules without traversing the page in the SEO dialog", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    const [frameId] = store.doc.insertSpecs([{ type: "frame", name: "Page" }], { parentId: null, pageId });
    await Promise.resolve();
    if (!frameId) throw new Error("Missing fixture frame");

    for (const seo of [{}, { title: "Short", description: "Brief", lang: "en" }]) {
      setPageSeo(store.doc, frameId, seo);
      const frame = store.doc.node(frameId);
      if (!frame) throw new Error("Missing fixture frame");
      const head = auditPageSeo(frame);
      const metadataRules = new Set(head.map((finding) => finding.rule));
      expect(auditPage(store.doc, frameId).findings.filter((finding) => metadataRules.has(finding.rule))).toEqual(head);
      expect(head.every((finding) => finding.nodeId === frameId)).toBe(true);
    }
  });
});
