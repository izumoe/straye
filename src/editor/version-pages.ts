import { docFromNodes, type PageSnapshot, type ShellDoc, shellFromSnapshot, type VersionManifest } from "@straye/doc";
import type * as Y from "yjs";
import type { PageSource } from "./paged-room";

// Previewing a version of a file stored per page (version-manifest.ts): the version's manifest is its shell (pages,
// tokens, libraries and every page's mains), and each page loads from the version only when it is looked at, so a
// preview never holds the whole file. A read-only EditorStore shows it through this, as the live editor shows the
// file's rooms through PagedRoom.

export class VersionPages implements PageSource {
  readonly shell: ShellDoc;
  current: string | null = null;
  private readonly docs = new Map<string, Y.Doc>();
  private readonly loading = new Map<string, Promise<Y.Doc>>();
  private readonly listeners = new Set<() => void>();

  constructor(
    manifest: VersionManifest,
    private readonly fetchPage: (pageId: string) => Promise<PageSnapshot>,
    initialPage: string | null,
    private readonly onError: (error: unknown) => void = () => {},
  ) {
    this.shell = shellFromSnapshot({
      format: 2,
      pages: manifest.pages,
      tokens: manifest.tokens,
      ...(manifest.libraries ? { libraries: manifest.libraries } : {}),
      ...(manifest.keyframes ? { keyframes: manifest.keyframes } : {}),
      ...(manifest.textStyles ? { textStyles: manifest.textStyles } : {}),
      mains: manifest.mains,
    });
    const pages = manifest.pages.map((page) => page.id);
    const first = initialPage && pages.includes(initialPage) ? initialPage : (pages[0] ?? null);
    if (first) this.open(first);
  }

  open(pageId: string): void {
    this.current = pageId;
    this.preload(pageId);
    this.changed();
  }

  preload(pageId: string): void {
    this.load(pageId).catch((error: unknown) => this.onError(error));
  }

  page(pageId: string): Y.Doc | null {
    return this.docs.get(pageId) ?? null;
  }

  load(pageId: string): Promise<Y.Doc> {
    const known = this.docs.get(pageId);
    if (known) return Promise.resolve(known);
    let pending = this.loading.get(pageId);
    if (!pending) {
      pending = this.fetchPage(pageId).then((snapshot) => {
        const ydoc = docFromNodes(snapshot.nodes);
        this.docs.set(pageId, ydoc);
        this.loading.delete(pageId);
        this.changed();
        return ydoc;
      });
      pending.catch(() => this.loading.delete(pageId));
      this.loading.set(pageId, pending);
    }
    return pending;
  }

  pageIds(): string[] {
    return [...this.docs.keys()];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }
}
