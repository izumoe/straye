import * as Y from "yjs";
import { nodesScope, type Scope } from "./components";
import { type KeyframesEntry, keyframesNameProblem, readKeyframesEntry } from "./keyframes";
import { readPage } from "./page-meta";
import {
  type LibraryCopy,
  type NodeData,
  type Page,
  type Styles,
  type TextStyleDef,
  TOKEN_TYPES,
  type Token,
} from "./types";

// Per-page rooms: a big file is one shell doc plus one doc per page, each in its own room, so no room ever holds the
// whole file. The shell holds what every page needs:
//   pages, tokens, libraries: exactly as a whole-file doc holds them (doc.ts), so CanvasDoc reads and writes them
//     the same way through its `shell` option.
//   mains:    Y.Map of a top main's id (or a component set's) to a MainEntry: that main's page and its stored
//             subtree, the same shape as a library copy's nodes. Instances on other pages draw from it.
//   pageMeta: Y.Map of page id to PageMeta: what the file needs to know about a page without opening its room.
//   renames:  Y.Array of TokenRename, the token rename log every page catches up on (paged.ts catchUpRenames).
// A page doc holds only `nodes`, that page's. Each page's room publishes its mains and meta here (paged.ts).

/** A main component or component set as the shell indexes it, for instances on other pages. */
export type MainEntry = {
  /** The page whose room owns the main. */
  pageId: string;
  /** The main (or set) and everything under it, as stored on its page. The first is the top. */
  nodes: NodeData[];
};

/** A top-level frame of a page as the shell lists it. */
export type PageFrame = {
  id: string;
  name: string;
  /** Its site path from its SEO slug or name (seo.ts pagePathOf). */
  path: string;
  /** What the frame is: "component", "set", "instance", "breakpoint", "flow" (a flow starts there), "seo", "hidden". */
  flags: string[];
};

/** What the shell knows about a page without opening its room. */
export type PageMeta = {
  frames: PageFrame[];
  /** Font families the page draws with, first names only (render.ts fontFamilies). */
  fonts: string[];
  /** Instances stored on the page, by their component ref (library refs included). */
  usage: Record<string, number>;
  /** Stored nodes on the page. */
  nodeCount: number;
  /** Goes up by one each time the meta changes. */
  rev: number;
};

/**
 * One token rename on the shell's log (`renames`, a synced Y.Array). A page's styles follow renames made on other
 * pages by applying the log past the mark it stored (paged.ts catchUpRenames), in order, so a rename of a rename
 * lands where it should. `id` tells apart two renames given the same seq by people renaming at the same moment.
 * `kind` "keyframes" marks a rename of shared keyframes, which the animations on every page follow the same way.
 */
export type TokenRename = { seq: number; from: string; to: string; id?: string; kind?: RenameKind };

/** What a rename on the log renames: a token (absent) or shared keyframes. */
export type RenameKind = "keyframes";

type TokenValue = Omit<Token, "name">;

export class ShellDoc {
  readonly ydoc: Y.Doc;
  readonly pagesArray: Y.Array<Y.Map<string>>;
  readonly tokensMap: Y.Map<TokenValue>;
  readonly textStylesMap: Y.Map<Styles>;
  readonly librariesMap: Y.Map<LibraryCopy>;
  /** Shared keyframes by name (keyframes.ts), which every page's animations play. */
  readonly keyframesMap: Y.Map<KeyframesEntry>;
  readonly mainsMap: Y.Map<MainEntry>;
  readonly pageMetaMap: Y.Map<PageMeta>;
  /**
   * The token rename log. Synced with the rest of the shell, so whoever renames (a browser, an agent) appends to it in
   * the same transaction as the rename itself, and the shell never has to tell a rename from a delete plus a create.
   */
  readonly renamesArray: Y.Array<TokenRename>;

  private version = 0;
  /** Every main inside every entry (variants too), by id, to the entry's key. Rebuilt when the mains change. */
  private mainIndex: { version: number; map: Map<string, string> } | null = null;

  constructor(ydoc: Y.Doc = new Y.Doc()) {
    this.ydoc = ydoc;
    this.pagesArray = ydoc.getArray("pages");
    this.tokensMap = ydoc.getMap("tokens");
    this.textStylesMap = ydoc.getMap("textStyles");
    this.librariesMap = ydoc.getMap("libraries");
    this.keyframesMap = ydoc.getMap("keyframes");
    this.mainsMap = ydoc.getMap("mains");
    this.pageMetaMap = ydoc.getMap("pageMeta");
    this.renamesArray = ydoc.getArray("renames");
    ydoc.on("update", () => {
      this.version++;
    });
    ydoc.on("beforeObserverCalls", () => {
      this.version++;
    });
  }

  pages(): Page[] {
    return this.pagesArray.toArray().map(readPage);
  }

  /** The shared keyframes, sanitized, in the order CanvasDoc.keyframes() gives them. */
  keyframes(): { name: string; css: string }[] {
    const out: { name: string; css: string }[] = [];
    for (const [name, value] of this.keyframesMap.entries()) {
      const entry = readKeyframesEntry(value);
      if (entry && !keyframesNameProblem(name)) out.push({ name, css: entry.css });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The tokens, in the order CanvasDoc.tokens() gives them. */
  tokens(): Token[] {
    return Array.from(this.tokensMap.entries(), ([name, value]) => ({ name, ...value })).sort(
      (a, b) => TOKEN_TYPES.indexOf(a.type) - TOKEN_TYPES.indexOf(b.type) || a.name.localeCompare(b.name),
    );
  }

  /** Saved reusable text styles, sorted by name. */
  textStyles(): TextStyleDef[] {
    return Array.from(this.textStylesMap.entries(), ([name, styles]) => ({ name, styles: { ...styles } })).sort(
      (a, b) => a.name.localeCompare(b.name),
    );
  }

  /**
   * The main `id` (a top main, a variant in a set) from the index, with the page that owns it. Its scope is
   * indexed once per entry and reads like this file's own nodes (library null).
   */
  main(id: string): { scope: Scope; pageId: string; key: string } | null {
    const key = this.index().get(id);
    const entry = key ? this.mainsMap.get(key) : undefined;
    if (!key || !entry) return null;
    return { scope: nodesScope(entry, null), pageId: entry.pageId, key };
  }

  /** The entries a page published, by key. */
  mainsOn(pageId: string): Map<string, MainEntry> {
    const out = new Map<string, MainEntry>();
    for (const [key, entry] of this.mainsMap.entries()) if (entry.pageId === pageId) out.set(key, entry);
    return out;
  }

  /** The token rename log, in the order it was written. */
  renames(): TokenRename[] {
    return this.renamesArray.toArray();
  }

  pageMeta(pageId: string): PageMeta | null {
    return this.pageMetaMap.get(pageId) ?? null;
  }

  /** The pages with instances of any of `refs`, from each page's usage. */
  pagesUsing(refs: Iterable<string>): string[] {
    const wanted = new Set(refs);
    const out: string[] = [];
    for (const [pageId, meta] of this.pageMetaMap.entries())
      if (Object.keys(meta.usage).some((ref) => wanted.has(ref) && (meta.usage[ref] ?? 0) > 0)) out.push(pageId);
    return out;
  }

  private index(): Map<string, string> {
    if (this.mainIndex?.version === this.version && this.ydoc._transaction === null) return this.mainIndex.map;
    const map = new Map<string, string>();
    for (const [key, entry] of this.mainsMap.entries())
      for (const node of entry.nodes) if (node.component || node.componentSet) map.set(node.id, key);
    this.mainIndex = { version: this.version, map };
    return map;
  }
}
