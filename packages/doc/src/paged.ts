import { generateNKeysBetween } from "fractional-indexing";
import * as Y from "yjs";
import { ARTBOARD_GAP, CanvasDoc, newId } from "./doc";
import { pageMap } from "./page-meta";
import { fontFamilies } from "./render";
import { pagePathOf } from "./seo";
import { type MainEntry, type PageFrame, type PageMeta, type RenameKind, ShellDoc, type TokenRename } from "./shell";
import { docFromNodes, nodeMap, type Snapshot } from "./snapshot";
import type { LibraryCopy, NodeData, Page, TextStyleDef, Token } from "./types";

// Per-page rooms, as pure operations (shell.ts has the model): what a page's room publishes to the shell, splitting
// a whole-file snapshot into a shell and its pages and joining them back, the token rename log, and deleting a main
// whose instances sit on other pages. No rooms here: the rooms call these.

// ---- What a page publishes to the shell ----

/**
 * The page's top mains: every main and component set with no main or set above it, as a library is built
 * (component-ops.ts buildLibrary). A variant goes with its set. Mains can sit inside frames, so these are not only
 * the page's top-level nodes.
 */
export function topMains(doc: CanvasDoc, pageId: string): string[] {
  const out: string[] = [];
  const walk = (parentId: string | null) => {
    for (const id of doc.rawChildIds(parentId, pageId)) {
      const node = doc.rawNode(id);
      if (!node) continue;
      if (node.component || node.componentSet) out.push(id);
      else walk(id);
    }
  };
  walk(null);
  return out;
}

/** The shell's entries for a page's mains, by the top's id: each top and its stored subtree. */
export function mainsOf(doc: CanvasDoc, pageId: string): Record<string, MainEntry> {
  const out: Record<string, MainEntry> = {};
  for (const id of topMains(doc, pageId))
    out[id] = { pageId, nodes: doc.rawSubtreeIds(id).map((nodeId) => doc.rawNode(nodeId) as NodeData) };
  return out;
}

function frameFlags(node: NodeData): string[] {
  const flags: string[] = [];
  if (node.component) flags.push("component");
  if (node.componentSet) flags.push("set");
  if (node.instance) flags.push("instance");
  if (node.breakpoint) flags.push("breakpoint");
  if (node.flowStart) flags.push("flow");
  if (node.seo) flags.push("seo");
  if (node.hidden) flags.push("hidden");
  return flags;
}

/** What the shell keeps about a page (PageMeta), read from its doc. `rev` is the caller's. */
export function pageMetaOf(doc: CanvasDoc, pageId: string, rev = 0): PageMeta {
  const tops = doc.rawChildIds(null, pageId);
  const frames: PageFrame[] = [];
  for (const id of tops) {
    const node = doc.rawNode(id);
    if (node?.type === "frame") frames.push({ id, name: node.name, path: pagePathOf(node), flags: frameFlags(node) });
  }
  const usage: Record<string, number> = {};
  let nodeCount = 0;
  for (const map of doc.nodesMap.values()) {
    if (map.get("pageId") !== pageId) continue;
    nodeCount++;
    const ref = map.get("componentId");
    if (typeof ref === "string") usage[ref] = (usage[ref] ?? 0) + 1;
  }
  return { frames, fonts: fontFamilies(doc, tops).sort(), usage, nodeCount, rev };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What publishing a page writes into its shell (convex/docWork.ts publish): the page's meta, the keys of every main
 * it holds now, and only the entries that differ from what `known` (the shell as read, maybe a little stale) has. The
 * shell compares again before writing, so a stale copy only costs a few entries sent twice.
 */
export type PagePublication = {
  meta: Omit<PageMeta, "rev">;
  keys: string[];
  set: Record<string, MainEntry>;
};

export function pagePublication(known: ShellDoc, doc: CanvasDoc, pageId: string): PagePublication {
  const next = mainsOf(doc, pageId);
  const set: Record<string, MainEntry> = {};
  for (const [key, entry] of Object.entries(next)) if (!sameJson(known.mainsMap.get(key), entry)) set[key] = entry;
  const { rev: _rev, ...meta } = pageMetaOf(doc, pageId);
  return { meta, keys: Object.keys(next), set };
}

/**
 * Writes a page's publication into the shell, as one transaction in `origin`: the entries that changed, the removal
 * of entries the page no longer has, and its meta, whose rev goes up when anything in it changed. Says what it wrote.
 */
export function applyPublication(
  shell: ShellDoc,
  pageId: string,
  publication: PagePublication,
  origin: unknown = null,
): { set: string[]; deleted: string[]; meta: boolean } {
  const keep = new Set(publication.keys);
  const set: string[] = [];
  const deleted: string[] = [];
  const old = shell.pageMeta(pageId);
  const metaChanged = !old || !sameJson({ ...old, rev: 0 }, { ...publication.meta, rev: 0 });
  shell.ydoc.transact(() => {
    for (const key of shell.mainsOn(pageId).keys()) {
      if (keep.has(key)) continue;
      shell.mainsMap.delete(key);
      deleted.push(key);
    }
    for (const [key, entry] of Object.entries(publication.set)) {
      // A main moved here from another page becomes this page's: that page's next publish no longer lists it.
      if (!keep.has(key) || sameJson(shell.mainsMap.get(key), entry)) continue;
      shell.mainsMap.set(key, entry);
      set.push(key);
    }
    if (metaChanged) shell.pageMetaMap.set(pageId, { ...publication.meta, rev: old ? old.rev + 1 : 0 });
  }, origin);
  return { set, deleted, meta: metaChanged };
}

/**
 * Brings the shell up to date with one page: its mains' entries (only those that changed are written, and those
 * the page no longer has are removed) and its meta, whose rev goes up when anything in it changed. One shell
 * transaction in `origin`. Says what it wrote.
 */
export function publishPage(
  shell: ShellDoc,
  doc: CanvasDoc,
  pageId: string,
  origin: unknown = null,
): { set: string[]; deleted: string[]; meta: boolean } {
  return applyPublication(shell, pageId, pagePublication(shell, doc, pageId), origin);
}

// ---- Snapshots in two parts (versions of a paged file) ----

/** One page's nodes, as stored in its room. */
export type PageSnapshot = { format: 2; pageId: string; nodes: NodeData[] };

/** The shell as plain data. */
export type ShellSnapshot = {
  format: 2;
  pages: Page[];
  tokens: Token[];
  libraries?: LibraryCopy[];
  /** Shared keyframes (keyframes.ts). Absent when the file has none. */
  keyframes?: { name: string; css: string }[];
  textStyles?: TextStyleDef[];
  mains: Record<string, MainEntry>;
  pageMeta: Record<string, PageMeta>;
  /** The token rename log (shell.ts renamesArray). Absent when nothing was ever renamed. */
  renames?: TokenRename[];
};

/**
 * A version of a paged file, as stored at snapshots/<fileId>/<ts>.json: the shell's synced parts, and each page's
 * snapshot by its key (pageSnapshotKey), so a page that didn't change between versions is stored once.
 */
export type VersionManifest = {
  format: 2;
  pages: Page[];
  tokens: Token[];
  libraries?: LibraryCopy[];
  keyframes?: { name: string; css: string }[];
  textStyles?: TextStyleDef[];
  mains: Record<string, MainEntry>;
  pageKeys: Record<string, string>;
};

export function isManifest(value: unknown): value is VersionManifest {
  const manifest = value as Partial<VersionManifest> | null;
  return (
    !!manifest &&
    manifest.format === 2 &&
    Array.isArray(manifest.pages) &&
    Array.isArray(manifest.tokens) &&
    !!manifest.mains &&
    typeof manifest.mains === "object" &&
    !!manifest.pageKeys &&
    typeof manifest.pageKeys === "object"
  );
}

export function toManifest(shell: ShellSnapshot, pageKeys: Record<string, string>): VersionManifest {
  const manifest: VersionManifest = {
    format: 2,
    pages: shell.pages,
    tokens: shell.tokens,
    mains: shell.mains,
    pageKeys,
  };
  if (shell.libraries?.length) manifest.libraries = shell.libraries;
  if (shell.keyframes?.length) manifest.keyframes = shell.keyframes;
  if (shell.textStyles?.length) manifest.textStyles = shell.textStyles;
  return manifest;
}

/** A page snapshot's content hash (SHA-256, hex): the same nodes always give the same key. */
export async function pageSnapshotHash(page: PageSnapshot): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(page)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Where a page snapshot is stored: by page and content hash, so versions share unchanged pages. */
export async function pageSnapshotKey(fileId: string, page: PageSnapshot): Promise<string> {
  return `snapshots/${fileId}/pages/${page.pageId}/${await pageSnapshotHash(page)}.json`;
}

/** A shell doc holding a shell snapshot. */
export function shellFromSnapshot(
  snapshot: Omit<ShellSnapshot, "pageMeta"> & { pageMeta?: ShellSnapshot["pageMeta"] },
) {
  const shell = new ShellDoc(new Y.Doc());
  shell.ydoc.transact(() => {
    shell.pagesArray.push(snapshot.pages.map(pageMap));
    for (const token of snapshot.tokens)
      shell.tokensMap.set(token.name, {
        type: token.type,
        light: token.light,
        dark: token.dark,
        description: token.description,
      });
    for (const copy of snapshot.libraries ?? []) shell.librariesMap.set(copy.fileId, structuredClone(copy));
    for (const entry of snapshot.keyframes ?? []) shell.keyframesMap.set(entry.name, { css: entry.css });
    for (const entry of snapshot.textStyles ?? []) shell.textStylesMap.set(entry.name, { ...entry.styles });
    for (const [key, entry] of Object.entries(snapshot.mains)) shell.mainsMap.set(key, structuredClone(entry));
    for (const [pageId, meta] of Object.entries(snapshot.pageMeta ?? {}))
      shell.pageMetaMap.set(pageId, structuredClone(meta));
    if (snapshot.renames?.length) shell.renamesArray.push(structuredClone(snapshot.renames));
  });
  return shell;
}

export function toShellSnapshot(shell: ShellDoc): ShellSnapshot {
  const snapshot: ShellSnapshot = {
    format: 2,
    pages: shell.pages(),
    tokens: shell.tokens(),
    mains: Object.fromEntries(structuredClone(Array.from(shell.mainsMap.entries()))),
    pageMeta: Object.fromEntries(structuredClone(Array.from(shell.pageMetaMap.entries()))),
  };
  const libraries = Array.from(shell.librariesMap.values());
  if (libraries.length) snapshot.libraries = structuredClone(libraries);
  const keyframes = shell.keyframes();
  if (keyframes.length) snapshot.keyframes = keyframes;
  const textStyles = shell.textStyles();
  if (textStyles.length) snapshot.textStyles = textStyles;
  if (shell.renamesArray.length) snapshot.renames = structuredClone(shell.renames());
  return snapshot;
}

/**
 * Makes a shell doc match a shell snapshot in place, writing only what differs, as one transaction in `origin`: how a
 * copy of the shell is kept current without building a new ShellDoc, and a new CanvasDoc on it, each time the shell
 * changes. Page meta is left alone when the snapshot carries none.
 */
export function refreshShell(
  shell: ShellDoc,
  snapshot: Omit<ShellSnapshot, "pageMeta"> & { pageMeta?: ShellSnapshot["pageMeta"] },
  origin: unknown = "refresh",
): void {
  const syncMap = <T>(map: Y.Map<T>, next: Record<string, T>) => {
    for (const key of Array.from(map.keys())) if (!(key in next)) map.delete(key);
    for (const [key, value] of Object.entries(next))
      if (!sameJson(map.get(key), value)) map.set(key, structuredClone(value));
  };
  shell.ydoc.transact(() => {
    if (!sameJson(shell.pages(), snapshot.pages)) {
      shell.pagesArray.delete(0, shell.pagesArray.length);
      shell.pagesArray.push(snapshot.pages.map(pageMap));
    }
    syncMap(
      shell.tokensMap,
      Object.fromEntries(
        snapshot.tokens.map((token) => [
          token.name,
          { type: token.type, light: token.light, dark: token.dark, description: token.description },
        ]),
      ),
    );
    syncMap(shell.librariesMap, Object.fromEntries((snapshot.libraries ?? []).map((copy) => [copy.fileId, copy])));
    syncMap(
      shell.keyframesMap,
      Object.fromEntries((snapshot.keyframes ?? []).map((entry) => [entry.name, { css: entry.css }])),
    );
    syncMap(
      shell.textStylesMap,
      Object.fromEntries((snapshot.textStyles ?? []).map((entry) => [entry.name, entry.styles])),
    );
    syncMap(shell.mainsMap, snapshot.mains);
    if (snapshot.pageMeta) syncMap(shell.pageMetaMap, snapshot.pageMeta);
    const renames = snapshot.renames ?? [];
    if (!sameJson(shell.renames(), renames)) {
      shell.renamesArray.delete(0, shell.renamesArray.length);
      if (renames.length) shell.renamesArray.push(structuredClone(renames));
    }
  }, origin);
}
/** A page's doc from its snapshot, reading pages, tokens and other pages' mains from `shell`. */
export function pageDocFromSnapshot(page: PageSnapshot, shell: ShellDoc, options: { origin?: unknown } = {}) {
  return new CanvasDoc(docFromNodes(page.nodes), { ...options, shell, pageId: page.pageId });
}

export function toPageSnapshot(doc: CanvasDoc, pageId: string): PageSnapshot {
  return { format: 2, pageId, nodes: doc.allNodes().filter((node) => node.pageId === pageId) };
}

/**
 * A whole-file snapshot as a shell and one snapshot per page: what moving a file to per-page rooms, and versioning
 * one, stores. The shell's mains and page meta are worked out page by page (one page doc at a time), mains first,
 * since a page's fonts can come from mains on other pages. Nodes on a page the file doesn't list are kept, under
 * their own page id, so nothing is lost; joinSnapshot puts them back.
 */
export function splitSnapshot(snapshot: Snapshot): { shell: ShellSnapshot; pages: Map<string, PageSnapshot> } {
  const pages = new Map<string, PageSnapshot>();
  for (const page of snapshot.pages) pages.set(page.id, { format: 2, pageId: page.id, nodes: [] });
  for (const node of snapshot.nodes) {
    let page = pages.get(node.pageId);
    if (!page) {
      page = { format: 2, pageId: node.pageId, nodes: [] };
      pages.set(node.pageId, page);
    }
    page.nodes.push(node);
  }
  const shell = shellFromSnapshot({
    format: 2,
    pages: snapshot.pages,
    tokens: snapshot.tokens,
    ...(snapshot.libraries ? { libraries: snapshot.libraries } : {}),
    ...(snapshot.keyframes ? { keyframes: snapshot.keyframes } : {}),
    ...(snapshot.textStyles ? { textStyles: snapshot.textStyles } : {}),
    mains: {},
  });
  for (const page of pages.values()) {
    const doc = new CanvasDoc(docFromNodes(page.nodes));
    shell.ydoc.transact(() => {
      for (const [key, entry] of Object.entries(mainsOf(doc, page.pageId))) shell.mainsMap.set(key, entry);
    });
  }
  for (const page of pages.values()) {
    const doc = pageDocFromSnapshot(page, shell);
    shell.pageMetaMap.set(page.pageId, pageMetaOf(doc, page.pageId));
    doc.dispose();
  }
  return { shell: toShellSnapshot(shell), pages };
}

/**
 * The whole-file snapshot a shell (or a version's manifest) and its pages make: the format every existing reader
 * (previews, restore, docFromSnapshot) takes. Nodes come page by page in the shell's page order, then pages it
 * doesn't list.
 */
export function joinSnapshot(
  shell: Pick<ShellSnapshot, "pages" | "tokens" | "libraries" | "keyframes" | "textStyles">,
  pages: Map<string, PageSnapshot> | Iterable<PageSnapshot>,
): Snapshot {
  const byId = pages instanceof Map ? pages : new Map(Array.from(pages, (page) => [page.pageId, page]));
  const order = [
    ...shell.pages.map((page) => page.id),
    ...[...byId.keys()].filter((id) => !shell.pages.some((page) => page.id === id)),
  ];
  const nodes = order.flatMap((id) => byId.get(id)?.nodes ?? []);
  const snapshot: Snapshot = { format: 1, pages: shell.pages, nodes, tokens: shell.tokens };
  if (shell.libraries?.length) snapshot.libraries = shell.libraries;
  if (shell.keyframes?.length) snapshot.keyframes = shell.keyframes;
  if (shell.textStyles?.length) snapshot.textStyles = shell.textStyles;
  return snapshot;
}

// ---- Token renames across pages ----

export type { TokenRename } from "./shell";

/** The next entry for the log, after everything on it. */
export function logRename(log: readonly TokenRename[], from: string, to: string, kind?: RenameKind): TokenRename {
  return { seq: log.reduce((max, entry) => Math.max(max, entry.seq), 0) + 1, from, to, ...(kind ? { kind } : {}) };
}

/** The renames a page that applied up to `applied` hasn't, in order. */
export function pendingRenames(log: readonly TokenRename[], applied: number): TokenRename[] {
  return log.filter((entry) => entry.seq > applied).sort((a, b) => a.seq - b.seq);
}

/**
 * Applies to a page's doc the renames it hasn't, as one transaction, and returns the seq it has now applied up to:
 * the page's room stores that, so each rename reaches each page once.
 */
export function applyRenames(doc: CanvasDoc, log: readonly TokenRename[], applied: number): number {
  const pending = pendingRenames(log, applied);
  if (!pending.length) return applied;
  doc.transact(() => {
    for (const rename of pending) doc.applyTokenRename(rename.from, rename.to, rename.kind);
  });
  return pending[pending.length - 1]?.seq ?? applied;
}

// The synced log (ShellDoc.renamesArray). Each page doc keeps, in its own `meta` map, a mark of what it has applied:
// the highest seq, and the ids applied at that seq, since two people renaming at the same moment both write the next
// seq. Whoever has a page open (its room, a browser) catches it up before renaming anything on it.

/** What a page has applied of the log: everything up to `seq`, and at `seq` itself the entries with these ids. */
export type RenameMark = { seq: number; ids: string[] };

const RENAME_MARK = "renames";

export function renameMarkOf(doc: CanvasDoc): RenameMark | null {
  const mark = doc.ydoc.getMap<RenameMark>("meta").get(RENAME_MARK);
  return mark && typeof mark.seq === "number" && Array.isArray(mark.ids) ? mark : null;
}

const byOrder = (a: TokenRename, b: TokenRename) =>
  a.seq - b.seq || ((a.id ?? "") < (b.id ?? "") ? -1 : (a.id ?? "") > (b.id ?? "") ? 1 : 0);

/** The renames a page at `mark` still owes, in the order they apply. */
export function owedRenames(log: readonly TokenRename[], mark: RenameMark | null): TokenRename[] {
  const at = mark ?? { seq: 0, ids: [] };
  return log
    .filter((entry) => entry.seq > at.seq || (entry.seq === at.seq && !at.ids.includes(entry.id ?? "")))
    .sort(byOrder);
}

/** The mark after applying `entries` (in order) on top of `mark`. */
export function advanceMark(mark: RenameMark | null, entries: readonly TokenRename[]): RenameMark {
  let next: RenameMark = mark ? { seq: mark.seq, ids: [...mark.ids] } : { seq: 0, ids: [] };
  for (const entry of entries) {
    if (entry.seq > next.seq) next = { seq: entry.seq, ids: [entry.id ?? ""] };
    else if (entry.seq === next.seq && !next.ids.includes(entry.id ?? "")) next.ids.push(entry.id ?? "");
  }
  return next;
}

/** The mark of a page that owes nothing: one made now, whose nodes already use today's names. */
export function headMark(log: readonly TokenRename[]): RenameMark {
  return advanceMark(null, [...log].sort(byOrder));
}

function writeMark(doc: CanvasDoc, mark: RenameMark) {
  doc.ydoc.getMap<RenameMark>("meta").set(RENAME_MARK, mark);
}

/**
 * Applies to a page doc (one opened on a shell) every rename on the shell's log it hasn't, and moves its mark past
 * them, as one transaction in the doc's origin. A page with no mark and no nodes is new: it owes nothing and just
 * takes the head mark. Returns how many renames it applied.
 */
export function catchUpRenames(doc: CanvasDoc): number {
  const shell = doc.shell;
  if (!shell) throw new Error("catchUpRenames needs a page doc opened on a shell.");
  const log = shell.renames();
  const mark = renameMarkOf(doc);
  if (!mark && doc.nodesMap.size === 0) {
    if (log.length) doc.transact(() => writeMark(doc, headMark(log)));
    return 0;
  }
  const owed = owedRenames(log, mark);
  if (!owed.length) return 0;
  doc.transact(() => {
    for (const rename of owed) doc.applyTokenRename(rename.from, rename.to, rename.kind);
    writeMark(doc, advanceMark(mark, owed));
  });
  return owed.length;
}

/** Marks a page doc as owing nothing on its shell's log: for a page whose nodes already use today's token names. */
export function markRenamesCaughtUp(doc: CanvasDoc): void {
  const shell = doc.shell;
  if (!shell) throw new Error("markRenamesCaughtUp needs a page doc opened on a shell.");
  doc.transact(() => writeMark(doc, headMark(shell.renames())));
}
/** Appends a rename to the shell's log, after everything on it. */
export function recordRename(
  shell: ShellDoc,
  from: string,
  to: string,
  id: string = newId(),
  kind?: RenameKind,
): TokenRename {
  const entry = { ...logRename(shell.renames(), from, to, kind), id };
  shell.renamesArray.push([entry]);
  return entry;
}

/**
 * Makes renames made on this page doc go on the shell's log, and counts them as applied here (setTokens already
 * rewrote this page's styles). Call catchUpRenames before renaming, so the page owes nothing older.
 */
export function followRenames(doc: CanvasDoc): void {
  const shell = doc.shell;
  if (!shell) throw new Error("followRenames needs a page doc opened on a shell.");
  doc.onTokenRename = (from, to, kind) => {
    logAppliedRename(doc, from, to, kind);
  };
}
// ---- Deleting mains other pages use ----

/** The mains (variants included) in `ids`' stored subtrees. */
export function mainIdsUnder(doc: CanvasDoc, ids: string[]): string[] {
  return ids.flatMap((id) => doc.rawSubtreeIds(id)).filter((id) => !!doc.rawNode(id)?.component);
}

/**
 * Detaches every instance stored in `doc` of one of `mainIds` (plain refs: mains of this file), so each keeps what
 * it showed, as deleting a main does on its own page. Returns the detached instances.
 */
export function detachInstancesOf(doc: CanvasDoc, mainIds: Iterable<string>): string[] {
  const mains = new Set(mainIds);
  const detached: string[] = [];
  doc.transact(() => {
    for (const [id, map] of Array.from(doc.nodesMap.entries())) {
      const ref = map.get("componentId");
      if (typeof ref !== "string" || !mains.has(ref) || !doc.nodesMap.has(id)) continue;
      doc.detach(id);
      detached.push(id);
    }
  });
  return detached;
}

/**
 * Deletes nodes on `page` when some of them are mains that instances on other pages use: the shell says which pages
 * (their meta's usage), each of those detaches its instances while the shell still has the main to draw them from,
 * and only then does the owning page delete, and republish, so the entry goes. `open` gives a page's doc (null when
 * it can't), and nothing changes unless every page using a main opens. Returns how many instances each page
 * detached.
 */
export function deleteAcrossPages(
  shell: ShellDoc,
  page: CanvasDoc,
  ids: string[],
  open: (pageId: string) => CanvasDoc | null,
): { detached: Record<string, number> } {
  const pageId = page.pageId;
  if (!pageId || page.shell !== shell) throw new Error("deleteAcrossPages needs a page doc opened on this shell.");
  const mains = mainIdsUnder(page, page.roots(ids));
  const others = mains.length ? shell.pagesUsing(mains).filter((id) => id !== pageId) : [];
  const docs = others.map((id) => {
    const doc = open(id);
    if (!doc) throw new Error(`Page ${id} uses a component being deleted, and couldn't be opened.`);
    return { id, doc };
  });
  const detached: Record<string, number> = {};
  for (const { id, doc } of docs) {
    detached[id] = detachInstancesOf(doc, mains).length;
    publishPage(shell, doc, id, doc.origin);
  }
  page.deleteNodes(ids);
  publishPage(shell, page, pageId, page.origin);
  return { detached };
}

// ---- Moving layers to another page ----

/**
 * Moves stored nodes (`ids`, with everything under them) from one page's doc to another's, keeping their ids: the
 * target page is written first and the source lets go after, so a move cut short between the two leaves a copy and
 * never nothing, and running it again finishes it. A node already on the target keeps its place there. Each root
 * lands top-level after what the target page has; one that sat inside a frame takes an empty spot. Instances
 * elsewhere of a main that moves keep drawing it, from the shell once the target page publishes it. Returns the
 * roots moved.
 */
export function moveToPage(source: CanvasDoc, target: CanvasDoc, ids: string[]): string[] {
  const from = source.pageId;
  const to = target.pageId;
  if (!from || !to || !source.shell || source.shell !== target.shell)
    throw new Error("moveToPage needs two page docs opened on one shell.");
  if (from === to) return [];
  const roots = source.roots(ids.filter((id) => source.nodesMap.has(id)));
  if (!roots.length) return [];
  const fresh = roots.filter((id) => !target.nodesMap.has(id));
  const tops = target.rawChildIds(null, to);
  const last = tops.length ? (target.nodesMap.get(tops[tops.length - 1] as string)?.get("index") as string) : null;
  const keys = generateNKeysBetween(last, null, fresh.length);
  const placed = new Map(fresh.map((id, i) => [id, keys[i] as string]));
  let spot = target.findEmptySpot(to);
  target.transact(() => {
    for (const root of roots)
      for (const id of source.rawSubtreeIds(root)) {
        if (target.nodesMap.has(id)) continue;
        const node = source.rawNode(id);
        if (!node) continue;
        const copy: NodeData = { ...node, pageId: to };
        const key = placed.get(id);
        if (key !== undefined) {
          if (node.parentId !== null) {
            copy.styles = { ...node.styles, left: `${spot.left}px`, top: `${spot.top}px` };
            delete copy.styles.position;
            spot = { left: spot.left + ARTBOARD_GAP, top: spot.top };
          }
          copy.parentId = null;
          copy.index = key;
          delete copy.slotOf;
        }
        target.nodesMap.set(id, nodeMap(copy));
      }
  });
  source.transact(() => {
    for (const root of roots) for (const id of source.rawSubtreeIds(root).reverse()) source.nodesMap.delete(id);
  });
  return roots;
}

// ---- Moving layers between pages held by different rooms ----
// moveToPage needs both docs in one place, as the browser has them. A server moving layers between two page rooms
// (an agent's move_nodes) does it in three steps instead: the source hands over its stored subtrees (takeSubtrees),
// the target writes them with their ids (receiveNodes), and only then the source lets them go (releaseNodes). Each
// step can run again: a node already on the target is left alone, one already gone from the source isn't missed.

/** The stored subtrees of `ids`' roots, each root first, as they are on the page: what receiveNodes takes. */
export function takeSubtrees(doc: CanvasDoc, ids: string[]): NodeData[] {
  const roots = doc.roots(ids.filter((id) => doc.nodesMap.has(id)));
  return roots.flatMap((root) => doc.rawSubtreeIds(root).map((id) => doc.rawNode(id) as NodeData));
}

/** Where received layers go: top-level on the target page, or into a frame there at an index (the end by default). */
export type ReceivePlacement = { parentId: string | null; index?: number };

/**
 * Writes another page's stored subtrees (takeSubtrees) into a page doc with their ids, as one transaction. A node the
 * page already has is left as it is, so receiving the same nodes twice adds nothing. Roots go top-level after the
 * page's last (one that sat inside a frame takes an empty spot), or into `placement.parentId` at `index`. Returns the
 * roots, in order.
 */
export function receiveNodes(
  target: CanvasDoc,
  nodes: NodeData[],
  placement: ReceivePlacement = { parentId: null },
): string[] {
  const to = target.pageId;
  if (!to || !target.shell) throw new Error("receiveNodes needs a page doc opened on a shell.");
  const ids = new Set(nodes.map((node) => node.id));
  const roots = nodes.filter((node) => !node.parentId || !ids.has(node.parentId)).map((node) => node.id);
  const fresh = roots.filter((id) => !target.nodesMap.has(id));
  const parentId = placement.parentId;
  if (parentId && !target.nodesMap.has(parentId)) throw new Error(`Target parent not found: ${parentId}`);
  const siblings = target.rawChildIds(parentId, to).filter((id) => !ids.has(id));
  const at = Math.min(Math.max(0, placement.index ?? siblings.length), siblings.length);
  const keyOf = (id: string | undefined) => (id ? ((target.nodesMap.get(id)?.get("index") as string) ?? null) : null);
  const keys = generateNKeysBetween(keyOf(siblings[at - 1]), keyOf(siblings[at]), fresh.length);
  const placed = new Map(fresh.map((id, i) => [id, keys[i] as string]));
  let spot = parentId ? null : target.findEmptySpot(to);
  target.transact(() => {
    for (const node of nodes) {
      if (target.nodesMap.has(node.id)) continue;
      const copy: NodeData = { ...node, pageId: to };
      const key = placed.get(node.id);
      if (key !== undefined) {
        if (spot && node.parentId !== null) {
          copy.styles = { ...node.styles, left: `${spot.left}px`, top: `${spot.top}px` };
          delete copy.styles.position;
          spot = { left: spot.left + ARTBOARD_GAP, top: spot.top };
        }
        copy.parentId = parentId;
        copy.index = key;
        delete copy.slotOf;
      }
      target.nodesMap.set(node.id, nodeMap(copy));
    }
  });
  return roots;
}

/** Deletes stored subtrees that went to another page (after receiveNodes there). Returns the roots it deleted. */
export function releaseNodes(source: CanvasDoc, ids: string[]): string[] {
  const roots = source.roots(ids.filter((id) => source.nodesMap.has(id)));
  if (!roots.length) return [];
  source.transact(() => {
    for (const root of roots) for (const id of source.rawSubtreeIds(root).reverse()) source.nodesMap.delete(id);
  });
  return roots;
}

/**
 * Appends a rename to the shell's log and counts it as applied on this page, whose styles already use `to`: what
 * followRenames does for setTokens, and what undoing or redoing a rename does with the inverse (or the rename again),
 * so the other pages follow the undo too.
 */
export function logAppliedRename(doc: CanvasDoc, from: string, to: string, kind?: RenameKind): TokenRename {
  const shell = doc.shell;
  if (!shell) throw new Error("logAppliedRename needs a page doc opened on a shell.");
  const entry = recordRename(shell, from, to, undefined, kind);
  writeMark(doc, advanceMark(renameMarkOf(doc), [entry]));
  return entry;
}
