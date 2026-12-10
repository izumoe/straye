import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import * as Y from "yjs";
import {
  type Animation,
  copyAnimations,
  isAnimationStyle,
  keyframesCss,
  liftAnimationStyles,
  readAnimations,
  resetAnimationLonghands,
} from "./animation";
import {
  type BooleanOp,
  type BooleanOptions,
  booleanNodes,
  flattenNodes,
  isBooleanOp,
  type PathLayer,
  refreshInstanceBooleans,
  releaseBooleans,
  replaceWithPath,
  replaceWithPaths,
  setBooleanOp,
  syncBooleans,
} from "./boolean";
import { BREAKPOINT_LAYERS, expandBreakpoint, freeFrom, inheritedRootStyles, overridesMap } from "./breakpoints";
import {
  type ComponentSource,
  type Expansion,
  expandInstance,
  FIELD_SEP,
  findMain,
  flattenOverrides,
  isVirtualId,
  libraryScope,
  type OverrideValue,
  overrideFieldKey,
  PATH_SEP,
  presented,
  qualifyRef,
  readOverrides,
  SCENE_FIELD,
  slotContent,
  splitVirtualId,
  styleField,
  TRANSFORM_FIELD,
} from "./components";
import { longhandsOf, mergeStyles, px } from "./css";
import { copyEmbed, type Embed, isEmbedValue } from "./embed";
import { htmlToSpecs } from "./html";
import { copyIconRef, isIconRef } from "./icon";
import {
  type KeyframesEntry,
  keyframesInStylesheet,
  keyframesNameProblem,
  readKeyframesEntry,
  sanitizeKeyframes,
} from "./keyframes";
import { isPageIcon, readPage } from "./page-meta";
import { parsePath, pathBounds, serializePath, translatePaths } from "./path";
import { PROTOTYPE_KEYS } from "./prototype-model";
import { remapInteractionTargets } from "./prototype-remap";
import {
  applyRuns,
  formatRuns,
  isRunProp,
  joinedBlock,
  linesIn,
  mergeRuns,
  nodeRuns,
  patchAttributes,
  type RunPatch,
  retextRuns,
  richRuns,
  runAttributes,
  runsText,
  setLineBlocks,
  spliceRuns,
  splitEnd,
  stripRunProps,
  type TextBlock,
  type TextRun,
  textLines,
  yTextFrom,
  yTextRuns,
} from "./rich-text";
import type { Semantics } from "./semantics";
import type { PageSeo } from "./seo";
import type { ShaderFill, ShaderParamValue } from "./shader";
import type { RenameKind, ShellDoc } from "./shell";
import {
  type PathStyle,
  padBox,
  pathSvg,
  refitSvg,
  setSvgPathD,
  svgPaths,
  svgRootAttrs,
  svgViewBox,
  viewBoxFit,
} from "./svg-markup";
import {
  checkScenePatch,
  checkTransformPatch,
  hasLiftableStyles,
  liftTransformStyles,
  normalizeScene3d,
  normalizeTransform,
  patchScene,
  patchTransform,
  readTransform,
  SCENE_DEFAULTS,
  type Scene3d,
  type ScenePatch,
  TRANSFORM_CSS,
  TRANSFORM_DEFAULTS,
  type Transform,
  type TransformPatch,
} from "./transform";
import {
  type BooleanGroup,
  type ComponentDef,
  type ComponentSetDef,
  type Constraints,
  type ExportSetting,
  type LayoutGuide,
  type LibraryCopy,
  type NodeData,
  type NodeSpec,
  type NodeType,
  type Override,
  type Page,
  type Placement,
  type SlotDef,
  type StyleInput,
  type Styles,
  TEXT_STYLE_PROPS,
  type TextStyleDef,
  type ThemeMode,
  TOKEN_TYPES,
  type Token,
  type TokenType,
} from "./types";
import {
  cloneVectorNetwork,
  compileVectorNetwork,
  translateVectorNetwork,
  type VectorNetwork,
  vectorNetworkBounds,
} from "./vector-network";
import { copyVideoFill, type VideoFill } from "./video";

// The document model: one Yjs doc per file (see PLAN.md).
//   pages:  Y.Array of Y.Map { id, name, background }, in display order
//   nodes:  Y.Map of node id to Y.Map { type, parentId, pageId, index, name, styles: Y.Map, text, svg, locked, hidden }
//   tokens: Y.Map of token name to { type, light, dark, description }
//   libraries: Y.Map of library file id to its LibraryCopy (components.ts)
//   keyframes: Y.Map of keyframes name to { css }, sanitized @keyframes bodies layers' animations play (keyframes.ts)
// Every write goes through CanvasDoc, inside one transaction tagged with `origin`, so an undo manager scoped to that
// origin undoes exactly what this client did. The methods match the MCP server's tools one to one, so it reuses them.
// Components (components.ts): node reads expand instances into their main's layers under virtual ids, and writes to
// those layers become the instance's overrides. Structure inside an instance is the main's, so moves, deletes and
// inserts there are refused.

export type YNode = Y.Map<unknown>;
type TokenValue = Omit<Token, "name">;

export const ARTBOARD_GAP = 80;
const NAME_LIMIT = 50;

/**
 * A name cut to NAME_LIMIT at the last word that fits, so what is left reads whole, and so do the page
 * slug and code names made from it. A name with no space early enough is cut where it reaches the limit.
 */
export function capName(name: string): string {
  if (name.length <= NAME_LIMIT) return name;
  const cut = name.slice(0, NAME_LIMIT + 1).search(/\s\S*$/);
  return (cut >= NAME_LIMIT / 2 ? name.slice(0, cut) : name.slice(0, NAME_LIMIT)).trimEnd();
}

/**
 * A change the doc won't make, with a reason written for the person (or agent) who asked: the MCP tools return it
 * as the tool's error, the editor as a toast.
 */
export class Refusal extends Error {}

/** Why a change inside an instance was refused. */
export const INSTANCE_LAYERS =
  "Layers inside an instance come from its main component. Edit the main component, or detach the instance first.";

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** A short random id. Collisions across a whole file are astronomically unlikely at 12 characters. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let id = "";
  for (const byte of bytes) id += ID_ALPHABET[byte % 36];
  return id;
}

export const byIndex = (a: { index: string; id: string }, b: { index: string; id: string }) =>
  a.index < b.index ? -1 : a.index > b.index ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function keysBetween(lower: string | null, upper: string | null, count: number): string[] {
  try {
    return generateNKeysBetween(lower, upper, count);
  } catch {
    // Two concurrent inserts can leave siblings with equal keys; then there is no room between them, so go after.
    return generateNKeysBetween(lower, null, count);
  }
}

export function isTokenType(value: string): value is TokenType {
  return (TOKEN_TYPES as readonly string[]).includes(value);
}

export class CanvasDoc {
  readonly ydoc: Y.Doc;
  readonly pagesArray: Y.Array<Y.Map<string>>;
  readonly nodesMap: Y.Map<YNode>;
  readonly tokensMap: Y.Map<TokenValue>;
  readonly textStylesMap: Y.Map<Styles>;
  readonly librariesMap: Y.Map<LibraryCopy>;
  /** Shared keyframes by name (keyframes.ts). On the shell with per-page rooms, so every page plays the same ones. */
  readonly keyframesMap: Y.Map<KeyframesEntry>;
  /** Tags every transaction this instance makes. The editor's undo manager tracks this origin. */
  origin: unknown;

  private version = 0;
  private childIndex: { version: number; map: Map<string, string[]> } | null = null;
  private expansions: { version: number; map: Map<string, Expansion> } = { version: -1, map: new Map() };

  /**
   * Per-page rooms (shell.ts): the file's shell, when this doc holds one page's nodes. Pages, tokens and libraries
   * are then the shell's, and mains on other pages come from its index. Null for a whole-file doc.
   */
  readonly shell: ShellDoc | null;
  /** The page this doc holds, with a shell. A main the shell lists on this page but the doc lacks is gone. */
  readonly pageId: string | null;

  /** Where instances read their mains: this file's stored nodes, and the libraries it has. */
  readonly componentSource: ComponentSource = {
    doc: { library: null, node: (id) => this.rawNode(id), children: (id) => this.rawChildIds(id) },
    library: (fileId) => {
      const copy = this.librariesMap.get(fileId);
      return copy ? libraryScope(copy) : null;
    },
    elsewhere: (id) => {
      const found = this.shell?.main(id);
      return found && found.pageId !== this.pageId ? found : null;
    },
  };

  private shellListeners: (() => void) | null = null;
  /** See the constructor's `onTokenRename`. */
  onTokenRename: ((from: string, to: string, kind?: RenameKind) => void) | null;

  constructor(
    ydoc: Y.Doc = new Y.Doc(),
    options: {
      origin?: unknown;
      shell?: ShellDoc;
      pageId?: string;
      /**
       * Called for each token renamed through setTokens, and with kind "keyframes" for each keyframes renamed through
       * setKeyframes, inside its transaction.
       */
      onTokenRename?: (from: string, to: string, kind?: RenameKind) => void;
    } = {},
  ) {
    this.ydoc = ydoc;
    this.shell = options.shell ?? null;
    this.pageId = options.shell ? (options.pageId ?? null) : null;
    const shared = options.shell?.ydoc ?? ydoc;
    this.pagesArray = shared.getArray("pages");
    this.nodesMap = ydoc.getMap("nodes");
    this.tokensMap = shared.getMap("tokens");
    this.textStylesMap = shared.getMap("textStyles");
    this.librariesMap = shared.getMap("libraries");
    this.keyframesMap = shared.getMap("keyframes");
    this.origin = options.origin ?? null;
    this.onTokenRename = options.onTokenRename ?? null;
    const bump = () => {
      this.version++;
    };
    ydoc.on("update", bump);
    // Observers run before "update" fires, and they read the doc (the editor's cache expands instances there), so
    // caches go stale as soon as a transaction ends.
    ydoc.on("beforeObserverCalls", bump);
    // The shell's changes (a main republished from another page, a token) redraw this page's instances too.
    if (options.shell) {
      const shellDoc = options.shell.ydoc;
      shellDoc.on("update", bump);
      shellDoc.on("beforeObserverCalls", bump);
      this.shellListeners = () => {
        shellDoc.off("update", bump);
        shellDoc.off("beforeObserverCalls", bump);
      };
    }
  }

  /** Stops following the shell's changes, for a page doc that is closed while its shell stays open. */
  dispose(): void {
    this.shellListeners?.();
    this.shellListeners = null;
    if (this.booleanIndex) this.nodesMap.unobserveDeep(this.followBooleans);
    this.booleanIndex = null;
  }

  /**
   * The boolean groups stored in this doc, kept up to date from the nodes' changes: working results out at the end of
   * every transaction would otherwise read every node of the file to find them, on every pointermove of a drag.
   */
  private booleanIndex: Set<string> | null = null;

  private followBooleans = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    const index = this.booleanIndex;
    if (!index) return;
    for (const event of events) {
      if (event.target === this.nodesMap) {
        for (const id of event.changes.keys.keys()) this.noteBoolean(index, id);
      } else if (event.path.length === 1 && event.changes.keys.has("boolean")) {
        this.noteBoolean(index, event.path[0] as string);
      }
    }
  };

  private noteBoolean(index: Set<string>, id: string) {
    if (this.nodesMap.get(id)?.get("boolean")) index.add(id);
    else index.delete(id);
  }

  /** Ids of the live boolean groups, including ones made or changed in the transaction that is running. */
  booleanGroupIds(): string[] {
    if (!this.booleanIndex) {
      const index = new Set<string>();
      for (const [id, map] of this.nodesMap.entries()) if (map.get("boolean")) index.add(id);
      this.booleanIndex = index;
      this.nodesMap.observeDeep(this.followBooleans);
    }
    const ids = new Set(this.booleanIndex);
    // Writes in the running transaction reach the index only once it ends.
    const transaction = this.ydoc._transaction;
    if (transaction) {
      for (const [type, keys] of transaction.changed) {
        if ((type as unknown) === this.nodesMap) {
          for (const key of keys) if (key) ids.add(key);
        } else if (keys.has("boolean")) {
          const item = type._item;
          if (item && item.parent === (this.nodesMap as unknown) && item.parentSub) ids.add(item.parentSub);
        }
      }
    }
    return Array.from(ids).filter((id) => this.nodesMap.get(id)?.get("boolean"));
  }

  private depth = 0;
  private syncing = false;

  /**
   * Runs `fn` as one transaction. The outermost one ends by bringing boolean results up to date with what changed
   * (boolean.ts), inside the same transaction, so an edit and the results it changes undo and sync as one.
   */
  transact<T>(fn: () => T): T {
    let result: T | undefined;
    const run = () =>
      this.ydoc.transact(() => {
        this.depth++;
        try {
          result = fn();
        } finally {
          this.depth--;
        }
        if (this.depth === 0) this.syncBooleans();
      }, this.origin);
    // With a shell, its writes (pages, tokens) join one shell transaction in the same origin, so an undo manager on
    // the shell tracks them and they sync as one change.
    if (this.shell) this.shell.ydoc.transact(run, this.origin);
    else run();
    return result as T;
  }

  /** Works out every boolean result whose children changed. Runs on its own at the end of each transaction. */
  syncBooleans(): void {
    if (this.syncing) return;
    this.syncing = true;
    try {
      syncBooleans(this);
    } finally {
      this.syncing = false;
    }
  }

  /**
   * Keeps boolean results right after changes that didn't come through this CanvasDoc: two people editing one
   * group at once (each worked out a result without the other's change), or an undo that met someone else's edit.
   * Repairs are made in `origin`, which an undo manager should not track, so they never clear its redo stack.
   */
  watchBooleans(origin: unknown): () => void {
    let queued = false;
    const repair = () => {
      queued = false;
      this.ydoc.transact(() => this.syncBooleans(), origin);
    };
    const handler = (transaction: Y.Transaction) => {
      if (transaction.origin === this.origin || transaction.origin === origin || queued) return;
      const nodes = this.nodesMap as unknown as Parameters<typeof transaction.changed.has>[0];
      if (!transaction.changedParentTypes.has(nodes) && !transaction.changed.has(nodes)) return;
      queued = true;
      queueMicrotask(repair);
    };
    this.ydoc.on("afterTransaction", handler);
    return () => this.ydoc.off("afterTransaction", handler);
  }

  private touch() {
    this.version++;
  }

  // ---- Pages ----

  pages(): Page[] {
    return this.pagesArray.toArray().map(readPage);
  }

  page(id: string): Page | null {
    return this.pages().find((page) => page.id === id) ?? null;
  }

  private pageIndex(id: string): number {
    return this.pagesArray.toArray().findIndex((page) => page.get("id") === id);
  }

  /** A new file has one page. Call once the doc has synced, so two clients never both add it. */
  ensurePage(): string {
    const first = this.pages()[0];
    return first ? first.id : this.createPage("Page 1");
  }

  createPage(name?: string, options: { id?: string; background?: string; index?: number } = {}): string {
    const id = options.id ?? newId();
    this.transact(() => {
      const page = new Y.Map<string>();
      page.set("id", id);
      page.set("name", (name?.trim() || this.nextPageName()).slice(0, 60));
      page.set("background", options.background ?? "");
      const at = Math.min(Math.max(options.index ?? this.pagesArray.length, 0), this.pagesArray.length);
      this.pagesArray.insert(at, [page]);
    });
    return id;
  }

  private nextPageName(): string {
    const taken = new Set(this.pages().map((page) => page.name));
    let n = this.pagesArray.length + 1;
    while (taken.has(`Page ${n}`)) n++;
    return `Page ${n}`;
  }

  renamePage(id: string, name: string): void {
    const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!clean) return;
    this.transact(() => this.pagesArray.get(this.requirePage(id)).set("name", clean));
  }

  setPageBackground(id: string, background: string): void {
    this.transact(() => this.pagesArray.get(this.requirePage(id)).set("background", background));
  }

  /** The page's glyph in the pages list; "page" (or an unknown name) is the plain one. */
  setPageIcon(id: string, icon: string): void {
    this.transact(() => {
      const page = this.pagesArray.get(this.requirePage(id));
      if (isPageIcon(icon) && icon !== "page") page.set("icon", icon);
      else page.delete("icon");
    });
  }

  /** A divider under the page in the pages list. */
  setPageDivider(id: string, divider: boolean): void {
    this.transact(() => {
      const page = this.pagesArray.get(this.requirePage(id));
      if (divider) page.set("divider", "1");
      else page.delete("divider");
    });
  }

  /**
   * The file's cover: this layer on this page draws the dashboard card instead of the first page (null goes back to
   * the first page). One cover per file, so any other page's is cleared.
   */
  setCover(pageId: string, nodeId: string | null): void {
    this.requirePage(pageId);
    this.transact(() => {
      for (const page of this.pagesArray.toArray()) {
        if (nodeId && page.get("id") === pageId) page.set("cover", nodeId);
        else if (page.has("cover")) page.delete("cover");
      }
    });
  }

  /** Deletes the page and everything on it. The last page can't go: a file always has one. */
  deletePage(id: string): void {
    const at = this.requirePage(id);
    if (this.pagesArray.length <= 1) throw new Error("A file needs at least one page.");
    this.transact(() => {
      const tops = this.childIds(null, id);
      this.detachDependents(tops);
      for (const nodeId of tops) this.deleteSubtree(nodeId);
      this.pagesArray.delete(at, 1);
    });
  }

  /** Moves a page so it ends up at `toIndex` in the list. */
  movePage(id: string, toIndex: number): void {
    const from = this.requirePage(id);
    const target = Math.min(Math.max(toIndex, 0), this.pagesArray.length - 1);
    if (from === target) return;
    this.transact(() => {
      const old = this.pagesArray.get(from);
      const copy = new Y.Map<string>();
      for (const [key, value] of old.entries()) copy.set(key, value);
      this.pagesArray.delete(from, 1);
      this.pagesArray.insert(target, [copy]);
    });
  }

  private requirePage(id: string): number {
    const at = this.pageIndex(id);
    if (at === -1) throw new Error(`No page ${id}.`);
    return at;
  }

  // ---- Reading nodes ----

  has(id: string): boolean {
    return isVirtualId(id) ? this.node(id) !== null : this.nodesMap.has(id);
  }

  /**
   * A node as it draws: instances carry their main's styles under their own, and layers inside an instance (virtual
   * ids, see components.ts) come back with their overrides applied.
   */
  node(id: string): NodeData | null {
    if (isVirtualId(id)) {
      const node = this.expansion(splitVirtualId(id).instanceId)?.nodes.get(id);
      return node ? { ...node, styles: { ...node.styles } } : null;
    }
    const map = this.nodesMap.get(id);
    if (!map) return null;
    if (!isLinkedMap(map)) return presented(readNode(id, map));
    const root = this.expansion(id)?.root;
    return presented(root ? { ...root, styles: { ...root.styles } } : readNode(id, map));
  }

  /** A node as stored: an instance's styles are only its overrides, and virtual ids have none. */
  rawNode(id: string): NodeData | null {
    const map = this.nodesMap.get(id);
    return map ? readNode(id, map) : null;
  }

  isInstance(id: string): boolean {
    if (isVirtualId(id)) return !!this.node(id)?.instance;
    return typeof this.nodesMap.get(id)?.get("componentId") === "string";
  }

  /** A breakpoint frame (breakpoints.ts), as stored. */
  isBreakpoint(id: string): boolean {
    return typeof this.nodesMap.get(id)?.get("breakpointOf") === "string";
  }

  /** An instance or a breakpoint stored in this file: a node whose layers are drawn from another node. */
  isLinked(id: string): boolean {
    const map = this.nodesMap.get(id);
    return !!map && isLinkedMap(map);
  }

  /**
   * The breakpoints of a base design, as stored, in no particular order. Indexed once per doc version, like the
   * children lists.
   */
  breakpointIds(baseId: string): string[] {
    if (this.breakpointIndex?.version !== this.version || this.ydoc._transaction !== null) {
      const map = new Map<string, string[]>();
      for (const [id, node] of this.nodesMap.entries()) {
        const base = node.get("breakpointOf");
        if (typeof base === "string") map.set(base, [...(map.get(base) ?? []), id]);
      }
      this.breakpointIndex = { version: this.version, map };
    }
    return this.breakpointIndex.map.get(baseId) ?? [];
  }

  private breakpointIndex: { version: number; map: Map<string, string[]> } | null = null;

  /**
   * An instance's layers, read from its main (or a breakpoint's, read from its base). Cached until the doc changes;
   * inside a transaction it is read fresh, since writes there don't bump the version yet.
   */
  expansion(instanceId: string): Expansion | null {
    const map = this.nodesMap.get(instanceId);
    if (!map || !isLinkedMap(map)) return null;
    const inTransaction = this.ydoc._transaction !== null;
    if (!inTransaction) {
      if (this.expansions.version !== this.version) this.expansions = { version: this.version, map: new Map() };
      const cached = this.expansions.map.get(instanceId);
      if (cached) return cached;
    }
    const raw = readNode(instanceId, map);
    const expansion = raw.breakpoint ? expandBreakpoint(this, raw) : expandInstance(this.componentSource, raw);
    refreshInstanceBooleans(this, expansion);
    if (!inTransaction) this.expansions.map.set(instanceId, expansion);
    return expansion;
  }

  requireNode(id: string): NodeData {
    const node = this.node(id);
    if (!node) throw new Error(`No node ${id}.`);
    return node;
  }

  allNodes(): NodeData[] {
    return Array.from(this.nodesMap.entries(), ([id, map]) => readNode(id, map));
  }

  private childMap(): Map<string, string[]> {
    if (this.childIndex?.version === this.version) return this.childIndex.map;
    const groups = new Map<string, { id: string; index: string }[]>();
    for (const [id, map] of this.nodesMap.entries()) {
      const key = parentKey(map.get("parentId") as string | null, map.get("pageId") as string);
      const list = groups.get(key) ?? [];
      list.push({ id, index: (map.get("index") as string) ?? "" });
      groups.set(key, list);
    }
    const out = new Map<string, string[]>();
    for (const [key, list] of groups)
      out.set(
        key,
        list.sort(byIndex).map((entry) => entry.id),
      );
    this.childIndex = { version: this.version, map: out };
    return out;
  }

  /**
   * Children in paint order (first is at the back). Top-level nodes of a page when `parentId` is null. An instance's
   * children are its main's layers, under virtual ids.
   */
  childIds(parentId: string | null, pageId?: string): string[] {
    if (parentId === null && !pageId) throw new Error("Top-level lookups need a page.");
    if (parentId !== null) {
      if (isVirtualId(parentId))
        return this.expansion(splitVirtualId(parentId).instanceId)?.children.get(parentId) ?? [];
      if (this.isLinked(parentId)) return this.expansion(parentId)?.children.get(parentId) ?? [];
    }
    return this.rawChildIds(parentId, pageId);
  }

  /** Children as stored: none for an instance. */
  rawChildIds(parentId: string | null, pageId?: string): string[] {
    return this.childMap().get(parentKey(parentId, pageId ?? "")) ?? [];
  }

  siblingIds(id: string): string[] {
    const node = this.requireNode(id);
    return this.childIds(node.parentId, node.pageId);
  }

  /** Every node under `id`, parents before children, `id` itself first. Instances include their layers. */
  subtreeIds(id: string): string[] {
    if (!this.has(id)) return [];
    const out = [id];
    for (const child of this.childIds(id)) out.push(...this.subtreeIds(child));
    return out;
  }

  /** Every stored node under `id`, `id` itself first. */
  rawSubtreeIds(id: string): string[] {
    if (!this.nodesMap.has(id)) return [];
    const out = [id];
    for (const child of this.rawChildIds(id)) out.push(...this.rawSubtreeIds(child));
    return out;
  }

  private parentOf(id: string): string | null | undefined {
    if (isVirtualId(id)) return this.node(id)?.parentId;
    const map = this.nodesMap.get(id);
    const parentId = map?.get("parentId") as string | null | undefined;
    const slotOf = map?.get("slotOf");
    return parentId && typeof slotOf === "string" ? `${parentId}${PATH_SEP}${slotOf}` : parentId;
  }

  /** Ancestors from the parent up to the top-level node. */
  ancestorIds(id: string): string[] {
    const out: string[] = [];
    let current = this.parentOf(id);
    const seen = new Set<string>();
    while (current && !seen.has(current)) {
      seen.add(current);
      out.push(current);
      current = this.parentOf(current);
    }
    return out;
  }

  isAncestor(ancestorId: string, id: string): boolean {
    return this.ancestorIds(id).includes(ancestorId);
  }

  /** The top-level node holding `id` (itself when it is top level). */
  topLevelOf(id: string): string {
    const ancestors = this.ancestorIds(id);
    return ancestors[ancestors.length - 1] ?? id;
  }

  isArtboard(id: string): boolean {
    const node = this.nodesMap.get(id);
    return !!node && node.get("type") === "frame" && node.get("parentId") === null;
  }

  /** Drops ids whose ancestor is also in the list, so a subtree is handled once. */
  roots(ids: string[]): string[] {
    const set = new Set(ids);
    return ids.filter((id) => this.has(id) && !this.ancestorIds(id).some((ancestor) => set.has(ancestor)));
  }

  // ---- Creating ----

  /** Creates nodes from specs at `placement`, in order. Returns the ids of the top nodes. */
  insertSpecs(specs: NodeSpec[], placement: Placement): string[] {
    if (specs.length === 0) return [];
    const target = this.resolvePlacement(placement);
    const { parentId, pageId } = target;
    return this.transact(() => {
      const keys = this.keysAt(target, placement.index, specs.length, new Set());
      const created = new Map<string, string>();
      const batch: Batch = { mains: reserveMains(specs), taken: new Set(), pending: [] };
      const ids = specs.map((spec, i) =>
        this.createFromSpec(spec, parentId, pageId, keys[i] as string, created, target.slotOf, batch),
      );
      this.remapComponentTargets(created);
      remapInteractionTargets(this, created);
      this.remapTextLinks(created);
      // Instances made before the main they draw: now it exists, check they may live where they landed.
      for (const { id, ref } of batch.pending) {
        const parent = this.rawNode(id)?.parentId ?? null;
        if (!this.canPlaceInstance(ref, parent)) this.detach(id);
      }
      return ids;
    });
  }

  createNode(spec: NodeSpec, placement: Placement): string {
    return this.insertSpecs([spec], placement)[0] as string;
  }

  /** `created` collects copied ids (spec.sourceId) to new ones, so copied mains' properties follow their layers. */
  private createFromSpec(
    spec: NodeSpec,
    parentId: string | null,
    pageId: string,
    index: string,
    created: Map<string, string>,
    slotOf?: string,
    batch?: Batch,
  ): string {
    if (spec.moveId && this.nodesMap.has(spec.moveId)) {
      const moved = this.nodeY(spec.moveId);
      moved.set("parentId", parentId);
      moved.set("index", index);
      if (slotOf !== undefined) moved.set("slotOf", slotOf);
      else moved.delete("slotOf");
      if (moved.get("pageId") !== pageId)
        for (const nodeId of this.rawSubtreeIds(spec.moveId)) this.nodeY(nodeId).set("pageId", pageId);
      this.touch();
      return spec.moveId;
    }
    const reserved = spec.sourceId && !batch?.taken.has(spec.sourceId) ? batch?.mains.get(spec.sourceId) : undefined;
    if (reserved && spec.sourceId) batch?.taken.add(spec.sourceId);
    const id = reserved ?? newId();
    if (spec.sourceId) created.set(spec.sourceId, id);
    // An instance whose main isn't here (another file, or it would contain itself) lands as the layers it showed,
    // unless its main came along in the same paste: then it draws that copy.
    const copied = spec.instance && batch ? this.toCopiedMain(spec.instance, batch) : null;
    const instance =
      copied ?? (spec.instance && this.canPlaceInstance(spec.instance.componentId, parentId) ? spec.instance : null);
    if (copied && !this.nodesMap.has(copied.componentId)) batch?.pending.push({ id, ref: copied.componentId });
    // A breakpoint draws its base when the base is here (copied along in the same insert, or still in this file);
    // anywhere else it lands as the frame it showed.
    const baseId = spec.breakpoint ? (created.get(spec.breakpoint.baseId) ?? spec.breakpoint.baseId) : null;
    const base = baseId ? this.rawNode(baseId) : null;
    const breakpoint =
      spec.breakpoint &&
      parentId === null &&
      base?.type === "frame" &&
      !base.parentId &&
      !base.breakpoint &&
      !base.instance
        ? { baseId: base.id, overrides: spec.breakpoint.overrides }
        : null;
    const map = new Y.Map<unknown>();
    const styles = new Y.Map<string>();
    const ownStyles =
      spec.instance && !instance
        ? (spec.instance.resolvedStyles ?? spec.styles)
        : spec.breakpoint && !breakpoint
          ? (spec.breakpoint.resolvedStyles ?? spec.styles)
          : spec.styles;
    // Animation CSS in the styles becomes the animation field (animation.ts), the field the spec names winning.
    const liftedAnimation = liftAnimationStyles(mergeStyles({}, ownStyles ?? {}));
    const plainStyles = liftedAnimation.styles;
    for (const [prop, value] of Object.entries(plainStyles)) styles.set(prop, value);
    // A style an instance removes from its main is stored as "", which mergeStyles drops.
    if (instance || breakpoint)
      for (const [prop, value] of Object.entries(spec.styles ?? {})) if (value === "") styles.set(prop, "");
    map.set("type", spec.type);
    map.set("parentId", parentId);
    map.set("pageId", pageId);
    map.set("index", index);
    map.set("name", capName(spec.name ?? defaultName(spec)));
    map.set("styles", styles);
    // Text is a Y.Text, so people typing in the same paragraph merge (rich-text.ts).
    if (spec.type === "text") {
      map.set("text", yTextFrom(specRuns(spec)));
      // The last paragraph's list format, which no "\n" holds (rich-text.ts).
      const last = splitEnd(specRuns(spec)).end;
      if (last) map.set("lastBlock", { ...last });
    }
    if (spec.svg !== undefined) map.set("svg", spec.svg);
    if (spec.vector !== undefined) map.set("vector", cloneVectorNetwork(spec.vector));
    if (spec.textStyle?.trim()) map.set("textStyle", spec.textStyle.trim());
    map.set("locked", !!spec.locked);
    map.set("hidden", !!spec.hidden);
    if (slotOf !== undefined) map.set("slotOf", slotOf);
    if (spec.slot) map.set("slot", { ...spec.slot });
    // A breakpoint joining a design that already has frames (a duplicate, say) gets a range of its own.
    const from = breakpoint
      ? freeFrom(this, breakpoint.baseId, spec.breakpointFrom, px(plainStyles.width) ?? px(base?.styles.width) ?? 1440)
      : spec.breakpointFrom;
    if (typeof from === "number") map.set("breakpointFrom", from);
    if (spec.constraints) map.set("constraints", { ...spec.constraints });
    if (spec.guides?.length)
      map.set(
        "guides",
        spec.guides.map((guide) => ({ ...guide })),
      );
    if (spec.themeMode === "light" || spec.themeMode === "dark") map.set("themeMode", spec.themeMode);
    if (spec.exports?.length)
      map.set(
        "exports",
        spec.exports.map((setting) => ({ ...setting })),
      );
    if (spec.component) map.set("component", structuredClone(spec.component));
    if (spec.componentSet) map.set("componentSet", structuredClone(spec.componentSet));
    if (instance) {
      map.set("componentId", instance.componentId);
      const overrides = new Y.Map<unknown>();
      for (const [key, value] of Object.entries(flattenOverrides(instance.overrides ?? {}))) overrides.set(key, value);
      map.set("overrides", overrides);
    }
    if (spec.boolean && spec.type === "svg") map.set("boolean", { ...spec.boolean });
    const shader = spec.instance && !instance ? (spec.instance.resolvedShader ?? spec.shader) : spec.shader;
    if (shader && spec.type !== "text") map.set("shader", copyShader(shader));
    else if (instance && spec.instance?.noShader) map.set("shader", false);
    const video = spec.instance && !instance ? (spec.instance.resolvedVideo ?? spec.video) : spec.video;
    if (video && spec.type !== "text") map.set("video", copyVideoFill(video));
    else if (instance && spec.instance?.noVideo) map.set("video", false);
    const embed = spec.instance && !instance ? (spec.instance.resolvedEmbed ?? spec.embed) : spec.embed;
    if (embed && spec.type !== "text") map.set("embed", copyEmbed(embed));
    else if (instance && spec.instance?.noEmbed) map.set("embed", false);
    if (spec.icon && spec.type === "svg") map.set("icon", copyIconRef(spec.icon));
    const prototype: NodeSpec = { type: spec.type };
    copyPrototypeFields(prototype, (key) => spec[key]);
    for (const key of PROTOTYPE_KEYS) if (prototype[key] !== undefined) map.set(key, prototype[key]);
    if (breakpoint) {
      map.set("breakpointOf", breakpoint.baseId);
      map.set("overrides", overridesMap(breakpoint.overrides));
    }
    if (spec.semantics && Object.keys(spec.semantics).length) map.set("semantics", { ...spec.semantics });
    if (spec.seo && Object.keys(spec.seo).length && parentId === null) map.set("seo", structuredClone(spec.seo));
    // Transform CSS in the styles moves into the fields (transform.ts), the fields the spec names winning. An
    // instance's or a breakpoint's moves once it is stored, so it can be read against what its main draws.
    const linked = !!(instance || breakpoint);
    const ownTransform =
      spec.instance && !instance ? (spec.instance.resolvedTransform ?? spec.transform) : spec.transform;
    const ownScene =
      spec.type === "frame"
        ? spec.instance && !instance
          ? (spec.instance.resolvedScene3d ?? spec.scene3d)
          : spec.scene3d
        : undefined;
    const lifted = linked ? null : liftTransformStyles(plainStyles, spec.type === "frame");
    if (lifted)
      for (const key of TRANSFORM_CSS) {
        if (!(key in plainStyles)) continue;
        const value = lifted.styles[key];
        if (typeof value === "string" && value) styles.set(key, value);
        else styles.delete(key);
      }
    const transform = normalizeTransform(
      { ...patchTransform(undefined, lifted?.transform ?? {}), ...ownTransform },
      linked,
    );
    if (transform) map.set("transform", transform);
    const scene3d =
      spec.type === "frame"
        ? normalizeScene3d({ ...patchScene(undefined, lifted?.scene ?? {}), ...ownScene }, linked)
        : undefined;
    if (scene3d) map.set("scene3d", scene3d);
    const animation =
      (spec.instance && !instance ? (spec.instance.resolvedAnimation ?? spec.animation) : spec.animation) ??
      (liftedAnimation.animations.length ? liftedAnimation.animations : undefined);
    // An instance's empty list is kept: it takes its main's animations off.
    if (animation && (animation.length || instance || breakpoint)) map.set("animation", copyAnimations(animation));
    this.nodesMap.set(id, map);
    if (linked) {
      this.liftLegacy(id);
      if (ownTransform) this.patchFields(id, "transform", ownTransform, null);
      if (ownScene) this.patchFields(id, "scene3d", ownScene, null);
    }
    this.touch();
    if (breakpoint) return id;
    if (instance) {
      // What the copied instance put in its slots comes along, still its own.
      for (const [key, content] of Object.entries(instance.slots ?? {})) {
        const keys = keysBetween(null, null, content.length);
        content.forEach((child, i) => {
          this.createFromSpec(child, id, pageId, keys[i] as string, created, key, batch);
        });
      }
      return id;
    }
    const children = spec.children ?? [];
    const keys = keysBetween(null, null, children.length);
    children.forEach((child, i) => {
      this.createFromSpec(child, id, pageId, keys[i] as string, created, undefined, batch);
    });
    return id;
  }

  /**
   * An instance whose main isn't in this file but came in the same paste (from another Straye file, or from Figma),
   * pointed at that copy: its ref, override keys, swaps and slot keys renamed to the copy's new ids.
   */
  private toCopiedMain(instance: NonNullable<NodeSpec["instance"]>, batch: Batch) {
    if (findMain(this.componentSource, instance.componentId)) return null;
    const componentId = batch.mains.get(instance.componentId);
    if (!componentId) return null;
    const rename = (key: string) =>
      key
        .split(";")
        .map((part) => batch.mains.get(part) ?? part)
        .join(";");
    const overrides: Record<string, Override> = {};
    for (const [key, override] of Object.entries(instance.overrides ?? {})) {
      const swapped =
        override.swap && !findMain(this.componentSource, override.swap) ? batch.mains.get(override.swap) : undefined;
      overrides[rename(key)] = swapped ? { ...override, swap: swapped } : override;
    }
    const slots = instance.slots
      ? Object.fromEntries(Object.entries(instance.slots).map(([key, content]) => [rename(key), content]))
      : undefined;
    return { ...instance, componentId, overrides, slots };
  }

  /**
   * Inline links to layers copied in the same insert (rich-text.ts) point at the copies, like prototype links: two
   * pages pasted together keep linking to each other, and a Figma link to a pasted frame finds it.
   */
  private remapTextLinks(created: Map<string, string>) {
    if (!created.size) return;
    for (const id of created.values()) {
      const text = this.nodesMap.get(id)?.get("text");
      if (!(text instanceof Y.Text)) continue;
      let at = 0;
      for (const op of text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        const length = typeof op.insert === "string" ? op.insert.length : 1;
        const link = op.attributes?.link as { nodeId?: string } | undefined;
        const renamed = link?.nodeId ? created.get(link.nodeId) : undefined;
        if (renamed && renamed !== link?.nodeId) text.format(at, length, { link: { ...link, nodeId: renamed } });
        at += length;
      }
    }
  }

  /** Copied mains' component properties name layers by their old ids; point them at the copies. */
  private remapComponentTargets(created: Map<string, string>) {
    for (const id of created.values()) {
      const map = this.nodesMap.get(id);
      const def = map?.get("component") as ComponentDef | undefined;
      if (!map || !def?.properties?.length) continue;
      const properties = def.properties.map((prop) => ({
        ...prop,
        targets: prop.targets.map((target) => created.get(target) ?? target),
      }));
      map.set("component", { ...def, properties });
    }
  }

  /**
   * Whether an instance of `ref` can live under `parentId`: its main is here, and it doesn't end up drawing itself
   * (an instance inside its own main, directly or through other components).
   */
  canPlaceInstance(ref: string, parentId: string | null): boolean {
    if (!findMain(this.componentSource, ref)) return false;
    if (parentId === null) return true;
    const mains = new Set<string>();
    for (const id of [parentId, ...this.ancestorIds(parentId)]) if (this.rawNode(id)?.component) mains.add(id);
    return mains.size === 0 || !this.refUses(ref, mains, new Set());
  }

  /** Whether drawing `ref` draws any of `mains` (this file's main ids), through nested instances and swaps. */
  private refUses(ref: string, mains: Set<string>, seen: Set<string>): boolean {
    if (mains.has(ref)) return true;
    if (seen.has(ref)) return false;
    seen.add(ref);
    const main = findMain(this.componentSource, ref);
    if (!main) return false;
    const stack = [main.node.id];
    while (stack.length) {
      const id = stack.pop() as string;
      for (const child of main.scope.children(id)) {
        const node = main.scope.node(child);
        if (!node) continue;
        if (node.instance) {
          if (this.refUses(qualifyRef(node.instance.componentId, main.scope.library), mains, seen)) return true;
          for (const override of Object.values(node.instance.overrides))
            if (override.swap && this.refUses(qualifyRef(override.swap, main.scope.library), mains, seen)) return true;
        } else stack.push(child);
      }
    }
    return false;
  }

  /**
   * Where a placement puts nodes as stored. A slot inside an instance (a virtual id) stores them on the outermost
   * instance, marked with the slot's key; anywhere else inside an instance is refused.
   */
  private resolvePlacement(placement: Placement): Target {
    if (placement.parentId) {
      const parent = this.requireNode(placement.parentId);
      if (parent.breakpoint || parent.source?.breakpoint) throw new Refusal(BREAKPOINT_LAYERS);
      if (parent.source && parent.slot && !parent.instance) {
        const { instanceId, key } = splitVirtualId(parent.id);
        return { parentId: instanceId, pageId: parent.pageId, slotOf: key };
      }
      if (parent.source || parent.instance) throw new Refusal(INSTANCE_LAYERS);
      return { parentId: parent.id, pageId: parent.pageId };
    }
    const pageId = placement.pageId ?? this.pageId ?? this.pages()[0]?.id;
    if (!pageId || this.pageIndex(pageId) === -1) throw new Error("Place top-level nodes on an existing page.");
    // A page doc holds one page: another page's layers live in that page's own doc (paged.ts moveToPage).
    if (this.shell && this.pageId && pageId !== this.pageId)
      throw new Refusal("That page's layers live in its own room. Move them there with Move to page.");
    return { parentId: null, pageId };
  }

  /** `count` fresh keys before the sibling at `index` (the end when absent), skipping nodes being moved. */
  private keysAt(target: Target, index: number | undefined, count: number, moving: Set<string>): string[] {
    const { parentId, pageId, slotOf } = target;
    const all =
      slotOf !== undefined && parentId
        ? slotContent(this.componentSource.doc, parentId, slotOf)
        : this.rawChildIds(parentId, pageId).filter((id) => this.nodesMap.get(id)?.get("slotOf") === undefined);
    const siblings = all.filter((id) => !moving.has(id));
    const at = Math.min(Math.max(index ?? siblings.length, 0), siblings.length);
    const before = siblings[at - 1];
    const after = siblings[at];
    const lower = before ? (this.nodesMap.get(before)?.get("index") as string) : null;
    const upper = after ? (this.nodesMap.get(after)?.get("index") as string) : null;
    return keysBetween(lower, upper, count);
  }

  /** Where a new top-level node fits: right of everything on the page, top-aligned with the highest one. */
  findEmptySpot(pageId: string): { left: number; top: number } {
    const tops = this.childIds(null, pageId).map((id) => this.requireNode(id));
    if (tops.length === 0) return { left: 0, top: 0 };
    let right = Number.NEGATIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    for (const node of tops) {
      const left = px(node.styles.left) ?? 0;
      right = Math.max(right, left + (px(node.styles.width) ?? 0));
      top = Math.min(top, px(node.styles.top) ?? 0);
    }
    return { left: Math.round(right + ARTBOARD_GAP), top: Math.round(top) };
  }

  /** The MCP's `create_artboard`: a top-level frame, flex column by default, placed in empty space. */
  createArtboard(pageId: string, options: { name?: string; styles?: StyleInput } = {}): string {
    const styles = options.styles ?? {};
    const spot = this.findEmptySpot(pageId);
    const merged: StyleInput = {
      display: "flex",
      flexDirection: "column",
      backgroundColor: "#FFFFFF",
      width: 1440,
      height: 900,
      ...styles,
    };
    if (styles.left === undefined) merged.left = spot.left;
    if (styles.top === undefined) merged.top = spot.top;
    return this.createNode(
      { type: "frame", name: options.name ?? "Artboard", styles: merged },
      { parentId: null, pageId },
    );
  }

  /**
   * The MCP's `write_html`: parses inline-styled HTML into nodes. `insert-children` adds them inside the target (or at
   * the top of the page); `replace` swaps the target node for them, in its place.
   */
  writeHtml(
    html: string | NodeSpec[],
    target: { parentId: string } | { pageId: string },
    mode: "insert-children" | "replace" = "insert-children",
    index?: number,
  ): string[] {
    // Already-parsed specs are accepted too, so the MCP server can resolve clones and uploads before writing.
    const specs = typeof html === "string" ? htmlToSpecs(html) : html;
    return this.transact(() => {
      if (mode === "replace") {
        if (!("parentId" in target)) throw new Error("Replace needs a node to replace.");
        const old = this.requireNode(target.parentId);
        const at = this.siblingIds(old.id).indexOf(old.id);
        if (old.parentId === null) {
          // A replaced artboard keeps its spot on the canvas.
          for (const spec of specs) {
            spec.styles = { left: old.styles.left, top: old.styles.top, ...spec.styles };
          }
        }
        const ids = this.insertSpecs(specs, { parentId: old.parentId, pageId: old.pageId, index: at });
        this.deleteNodes([old.id]);
        return ids;
      }
      if ("pageId" in target) {
        const ids: string[] = [];
        for (const spec of specs) {
          const styles = { ...spec.styles };
          if (styles.left === undefined || styles.top === undefined) {
            const spot = this.findEmptySpot(target.pageId);
            styles.left ??= spot.left;
            styles.top ??= spot.top;
          }
          delete styles.position;
          ids.push(...this.insertSpecs([{ ...spec, styles }], { parentId: null, pageId: target.pageId }));
        }
        return ids;
      }
      return this.insertSpecs(specs, { parentId: target.parentId, index });
    });
  }

  // ---- Changing nodes ----

  private nodeY(id: string): YNode {
    if (isVirtualId(id)) throw this.linkedRefusal(id);
    const map = this.nodesMap.get(id);
    if (!map) throw new Error(`No node ${id}.`);
    return map;
  }

  /** Why the structure of a layer drawn from elsewhere can't change: it is an instance's, or a breakpoint's. */
  linkedRefusal(id: string): Refusal {
    return new Refusal(this.isBreakpoint(splitVirtualId(id).instanceId) ? BREAKPOINT_LAYERS : INSTANCE_LAYERS);
  }

  /** Refuses when any of `ids` is a layer inside an instance or a breakpoint. */
  private refuseVirtual(ids: string[]) {
    const virtual = ids.find(isVirtualId);
    if (virtual) throw this.linkedRefusal(virtual);
  }

  /** A stored node's Yjs map, for the component operations (component-ops.ts). */
  ynode(id: string): YNode {
    return this.nodeY(id);
  }

  /** The flat override map of an instance stored in this file (components.ts), made on first use. */
  overridesY(instanceId: string): Y.Map<unknown> {
    const map = this.nodeY(instanceId);
    if (!isLinkedMap(map)) throw new Error(`${instanceId} is not an instance or a breakpoint.`);
    let overrides = map.get("overrides") as Y.Map<unknown> | undefined;
    if (!(overrides instanceof Y.Map)) {
      overrides = new Y.Map<unknown>();
      map.set("overrides", overrides);
    }
    return overrides;
  }

  /** Writes one override of a layer inside an instance; null removes it. */
  private setOverride(id: string, field: string, value: OverrideValue | null) {
    const { instanceId, key } = splitVirtualId(id);
    if (!this.node(id)) throw new Error(`No node ${id}.`);
    const overrides = this.overridesY(instanceId);
    const flat = overrideFieldKey(key, field);
    if (value === null) overrides.delete(flat);
    else if (overrides.get(flat) !== value) overrides.set(flat, value);
  }

  /**
   * The MCP's `update_styles`: sets each property, removing it when the value is null or "". Inside an instance it
   * overrides the main's value; removing one the main sets stores "" so it stays removed. Returns the properties it
   * left alone: animation longhands without a name, on a layer that plays no animation.
   */
  updateStyles(ids: string | string[], input: StyleInput): string[] {
    const list = Array.isArray(ids) ? ids : [ids];
    // Animation CSS goes into the animation field (animation.ts): with a shorthand or names, the list it reads
    // replaces the layers', and `animation: none` (or null) takes them off. Longhands alone (animationDuration) tune
    // each entry a layer already plays; on a layer that plays none they mean nothing, and are reported back.
    const animationKeys = Object.keys(input).filter(isAnimationStyle);
    if (animationKeys.length) {
      const rest: StyleInput = {};
      const css: Record<string, string> = {};
      for (const [prop, value] of Object.entries(input)) {
        if (!isAnimationStyle(prop)) rest[prop] = value;
        else if (value !== null && value !== undefined && value !== "") css[prop] = String(value);
      }
      const named = "animation" in input || "animationName" in input;
      const ignored = new Set<string>();
      this.transact(() => {
        if (Object.keys(rest).length) this.updateStyles(list, rest);
        if (named) {
          this.setAnimation(list, liftAnimationStyles(css).animations);
          return;
        }
        // A longhand set to null or "" goes back to its default on each entry; it never takes the animations off.
        const cleared = animationKeys.filter((key) => !(key in css));
        const tuned = Object.keys(css).length > 0;
        for (const id of list) {
          const playing = this.node(id)?.animation;
          if (!playing?.length) {
            for (const key of animationKeys) ignored.add(key);
            continue;
          }
          const reset = resetAnimationLonghands(playing, cleared);
          const next = tuned ? liftAnimationStyles(css, reset).animations : reset;
          if (next.length) this.setAnimation([id], next);
        }
      });
      return [...ignored];
    }
    // Transform CSS goes into the fields (transform.ts): a rotate() written as a string sets the turn and keeps a
    // flip, rather than replacing everything the layer's transform says.
    if (TRANSFORM_CSS.some((key) => key in input)) {
      this.transact(() => {
        for (const id of list) {
          const node = this.requireNode(id);
          const lifted = liftTransformStyles(input, node.type === "frame");
          this.writeStyles([id], lifted.styles as StyleInput);
          if (lifted.transform) this.writeTransform(id, lifted.transform);
          if (lifted.scene) this.writeScene(id, lifted.scene);
        }
      });
      return [];
    }
    this.writeStyles(list, input);
    return [];
  }

  /**
   * The MCP's `set_transform_3d` and the inspector's transform fields: sets each field named, null resetting it.
   * `relative` adds the numbers to what each layer has (a nudge), rather than setting them.
   */
  setTransform(ids: string[], input: TransformPatch, options: { relative?: boolean } = {}): void {
    const patch = checkTransformPatch(input);
    this.transact(() => {
      for (const id of ids) {
        const node = this.requireNode(id);
        if (!options.relative) {
          this.writeTransform(id, patch);
          continue;
        }
        const now: Transform = { ...TRANSFORM_DEFAULTS, ...node.transform };
        const next: TransformPatch = { ...patch };
        for (const key of ["rotate", "rotateX", "rotateY", "depth"] as const) {
          const by = patch[key];
          if (typeof by === "number") next[key] = (now[key] ?? 0) + by;
        }
        this.writeTransform(id, next);
      }
    });
  }

  /** A frame's camera: perspective, its origin, and whether nested layers stay 3D (null resets a field). */
  setScene3d(ids: string[], input: ScenePatch): void {
    const patch = checkScenePatch(input);
    this.transact(() => {
      for (const id of ids) {
        const node = this.requireNode(id);
        if (node.type !== "frame") throw new Refusal(`${node.name} is not a frame: only frames have a 3D scene.`);
        this.writeScene(id, patch);
      }
    });
  }

  /**
   * Writes transform fields. A stored layer merges the patch into its own; inside an instance each field is an
   * override of its own, and a reset stores the default so the main's value stays undone. A legacy transform string
   * the fields can say moves into them on the way.
   */
  private writeTransform(id: string, patch: TransformPatch) {
    this.writeFields(id, "transform", TRANSFORM_FIELD, patch as Record<string, unknown>, TRANSFORM_DEFAULTS);
  }

  private writeScene(id: string, patch: ScenePatch) {
    this.writeFields(id, "scene3d", SCENE_FIELD, patch as Record<string, unknown>, SCENE_DEFAULTS);
  }

  private writeFields(
    id: string,
    key: "transform" | "scene3d",
    prefix: string,
    patch: Record<string, unknown>,
    defaults: Record<string, unknown>,
  ) {
    if (isVirtualId(id)) {
      this.liftLegacyOverride(id);
      for (const [field, value] of Object.entries(patch))
        this.setOverride(id, `${prefix}${field}`, (value ?? defaults[field]) as OverrideValue);
      return;
    }
    this.liftLegacy(id);
    this.patchFields(id, key, patch, this.isLinked(id) ? this.linkedUnder(id) : null);
  }

  /**
   * Patches a stored layer's fields: a field set wins over the one stored, and a reset drops it. On an instance or a
   * breakpoint, `under` is what its main (or base) draws, and a reset of a field it sets stores the default instead,
   * so the main's value stays undone.
   */
  private patchFields(
    id: string,
    key: "transform" | "scene3d",
    patch: Record<string, unknown>,
    under: LinkedUnder | null,
  ) {
    const map = this.nodeY(id);
    const linked = isLinkedMap(map);
    const normalize = (value: unknown, keep: boolean) =>
      key === "transform" ? normalizeTransform(value, keep) : normalizeScene3d(value, keep);
    const defaults: Record<string, unknown> = key === "transform" ? TRANSFORM_DEFAULTS : SCENE_DEFAULTS;
    const next: Record<string, unknown> = { ...(normalize(map.get(key), linked) as Record<string, unknown>) };
    const below = under?.[key] as Record<string, unknown> | undefined;
    for (const [field, value] of Object.entries(patch)) {
      if (value !== null && value !== undefined) next[field] = value;
      else if (setsField(below, field, defaults)) next[field] = defaults[field];
      else delete next[field];
    }
    const stored = normalize(next, linked);
    if (!stored) {
      if (map.has(key)) map.delete(key);
    } else if (JSON.stringify(stored) !== JSON.stringify(map.get(key))) map.set(key, stored);
  }

  /** What a stored instance or breakpoint draws under its own styles and fields: its main's root, or its base's. */
  private linkedUnder(id: string): LinkedUnder | null {
    const raw = this.rawNode(id);
    const node = raw?.instance ? this.instanceMain(id) : raw?.breakpoint ? this.rawNode(raw.breakpoint.baseId) : null;
    if (!raw || !node) return null;
    return {
      styles: raw.breakpoint ? inheritedRootStyles(this, raw) : node.styles,
      transform: readTransform(node),
      scene3d: node.scene3d,
    };
  }

  /**
   * Moves a stored layer's transform CSS into the fields when the fields can say it (one written before they did, or
   * by a client that predates them: the string is the newer, so it wins). On an instance or a breakpoint the string
   * stood for the whole transform over its main's: what it doesn't say is undone where the main sets it, and a main's
   * CSS the fields can't say stays hidden. Returns whether anything moved.
   */
  private liftLegacy(id: string): boolean {
    const map = this.nodeY(id);
    const styles = map.get("styles") as Y.Map<string> | undefined;
    if (!styles) return false;
    const frame = map.get("type") === "frame";
    const linked = isLinkedMap(map);
    const own: Styles = {};
    for (const key of TRANSFORM_CSS) {
      const value = styles.get(key);
      if (typeof value === "string") own[key] = value;
    }
    const legacy = legacyTransformCss(own, frame, linked && !map.has("transform") && !map.has("scene3d"));
    if (!legacy) return false;
    const lifted = liftTransformStyles(legacy, frame);
    const under = linked ? this.linkedUnder(id) : null;
    for (const key of Object.keys(legacy)) {
      const value = lifted.styles[key];
      const next = typeof value === "string" && value ? value : under && key in under.styles ? "" : null;
      if (next === null) styles.delete(key);
      else if (styles.get(key) !== next) styles.set(key, next);
    }
    if (lifted.transform) this.patchFields(id, "transform", lifted.transform, under);
    if (lifted.scene) this.patchFields(id, "scene3d", lifted.scene, under);
    return true;
  }

  /**
   * The same for a layer inside an instance or a breakpoint: its legacy overrides ("<key>|s.transform") become field
   * overrides ("<key>|t.rotate"). The string replaced the main's whole transform, so a field it doesn't say (or a
   * removal, "" or "none") is stored as the default wherever the main sets that field, and the style override goes,
   * or stays "" to keep hiding main CSS the fields can't say. Runs inside a transaction, where the layer is read fresh
   * without them. Returns whether anything moved.
   */
  private liftLegacyOverride(id: string): boolean {
    const { instanceId, key } = splitVirtualId(id);
    const overrides = this.nodesMap.get(instanceId)?.get("overrides");
    const node = this.node(id);
    if (!(overrides instanceof Y.Map) || !node) return false;
    const frame = node.type === "frame";
    const flat = (field: string) => overrideFieldKey(key, field);
    const own: Styles = {};
    for (const prop of TRANSFORM_CSS) {
      const value = overrides.get(flat(styleField(prop)));
      if (typeof value === "string") own[prop] = value;
    }
    if (!Object.keys(own).length) return false;
    const hasFields = Array.from(overrides.keys()).some(
      (name) => name.startsWith(flat(TRANSFORM_FIELD)) || name.startsWith(flat(SCENE_FIELD)),
    );
    const legacy = legacyTransformCss(own, frame, !hasFields);
    if (!legacy) return false;
    const lifted = liftTransformStyles(legacy, frame);
    const parts = [
      [TRANSFORM_FIELD, lifted.transform, TRANSFORM_DEFAULTS],
      [SCENE_FIELD, lifted.scene, SCENE_DEFAULTS],
    ] as const;
    // Read what the layer draws without the overrides this replaces.
    for (const prop of Object.keys(legacy)) overrides.delete(flat(styleField(prop)));
    for (const [prefix, patch] of parts)
      for (const [field, value] of Object.entries(patch ?? {}))
        if (value === null || value === undefined) overrides.delete(flat(`${prefix}${field}`));
    const under = this.node(id) ?? node;
    for (const prop of Object.keys(legacy)) {
      const value = lifted.styles[prop];
      if (typeof value === "string" && value) overrides.set(flat(styleField(prop)), value);
      else if (prop in under.styles) overrides.set(flat(styleField(prop)), "");
    }
    const below: Record<string, Record<string, unknown> | undefined> = {
      [TRANSFORM_FIELD]: readTransform(under),
      [SCENE_FIELD]: under.scene3d,
    };
    for (const [prefix, patch, defaults] of parts)
      for (const [field, value] of Object.entries(patch ?? {})) {
        const set = value ?? (setsField(below[prefix], field, defaults) ? defaults[field as never] : undefined);
        if (set !== undefined) overrides.set(flat(`${prefix}${field}`), set as OverrideValue);
      }
    return true;
  }

  /**
   * Moves every stored layer's transform CSS the fields can say into them, and the overrides of layers inside
   * instances and breakpoints: files written before the fields existed. Runs through the doc like any edit, so it
   * syncs as one change. Returns how many layers moved.
   */
  migrateTransforms(): number {
    const ids: string[] = [];
    const layers: string[] = [];
    for (const [id, map] of this.nodesMap.entries()) {
      const styles = map.get("styles") as Y.Map<string> | undefined;
      if (styles) {
        const own: Styles = {};
        for (const key of TRANSFORM_CSS) {
          const value = styles.get(key);
          if (typeof value === "string") own[key] = value;
        }
        const removals = isLinkedMap(map) && !map.has("transform") && !map.has("scene3d");
        if (legacyTransformCss(own, map.get("type") === "frame", removals)) ids.push(id);
      }
      const overrides = map.get("overrides");
      if (!(overrides instanceof Y.Map)) continue;
      const keys = new Set<string>();
      for (const name of overrides.keys()) {
        const at = name.lastIndexOf(FIELD_SEP);
        const field = name.slice(at + 1);
        if ((TRANSFORM_CSS as readonly string[]).some((prop) => field === styleField(prop)))
          keys.add(name.slice(0, at));
      }
      for (const key of keys) layers.push(`${id}${PATH_SEP}${key}`);
    }
    if (!ids.length && !layers.length) return 0;
    let moved = 0;
    this.transact(() => {
      for (const id of ids) if (this.liftLegacy(id)) moved++;
      // After the stored layers, so each override is read against its main's fields.
      for (const id of layers) if (this.liftLegacyOverride(id)) moved++;
    });
    return moved;
  }

  private writeStyles(list: string[], input: StyleInput): void {
    // Type set on a whole text layer is what all of it shows: runs that set the same prop let go of it.
    const runProps = Object.keys(input).filter(isRunProp);
    this.transact(() => {
      for (const id of list) {
        const next = mergeStyles({}, input);
        // A shorthand resets its longhands, as in CSS: the ones this write doesn't set itself are removed.
        const reset = Object.keys(next).flatMap((prop) => longhandsOf(prop).filter((long) => !(long in input)));
        if (runProps.length) this.releaseRunProps(id, runProps);
        if (isVirtualId(id)) {
          const drawn = this.node(id)?.styles ?? {};
          for (const long of reset) if (long in drawn) this.setOverride(id, styleField(long), "");
          for (const [prop, value] of Object.entries(input)) {
            const normalized = next[prop];
            if (normalized !== undefined) this.setOverride(id, styleField(prop), normalized);
            else if (value === null || value === "") this.setOverride(id, styleField(prop), "");
          }
          continue;
        }
        const styles = this.nodeY(id).get("styles") as Y.Map<string>;
        const main = this.isInstance(id)
          ? this.instanceMainStyles(id)
          : this.isBreakpoint(id)
            ? inheritedRootStyles(this, this.rawNode(id) as NodeData)
            : null;
        for (const long of reset) {
          if (main && long in main) styles.set(long, "");
          else if (styles.has(long)) styles.delete(long);
        }
        for (const [prop, value] of Object.entries(input)) {
          const normalized = next[prop];
          if (normalized === undefined) {
            if (value === null || value === undefined || value === "") {
              if (main && prop in main) styles.set(prop, "");
              else styles.delete(prop);
            }
          } else if (styles.get(prop) !== normalized) styles.set(prop, normalized);
        }
      }
    });
  }

  /** Takes run props off a text layer's runs (updateStyles), when any run sets them. */
  private releaseRunProps(id: string, props: string[]) {
    const node = this.node(id);
    if (node?.type !== "text" || !node.runs?.some((item) => props.some((prop) => prop in (item.styles ?? {})))) return;
    if (isVirtualId(id)) {
      this.writeRuns(id, stripRunProps(node.runs, props));
      return;
    }
    const text = this.textY(id);
    const cleared: Record<string, null> = {};
    for (const prop of props) cleared[prop] = null;
    text.format(0, text.length, cleared);
  }

  /** What an instance's main gives its root, before the instance's own styles. */
  private instanceMainStyles(id: string): Styles {
    return this.instanceMain(id)?.styles ?? {};
  }

  /** The main component an instance stored in this file draws. */
  private instanceMain(id: string): NodeData | undefined {
    const ref = this.nodesMap.get(id)?.get("componentId") as string;
    return findMain(this.componentSource, ref)?.node;
  }

  /** Replaces a node's whole style map. */
  setStyles(id: string, styles: Styles): void {
    this.transact(() => {
      if (isVirtualId(id) || this.isLinked(id)) {
        const current = this.requireNode(id).styles;
        const patch: StyleInput = {};
        for (const prop of Object.keys(current)) if (!(prop in styles)) patch[prop] = null;
        for (const [prop, value] of Object.entries(styles)) if (current[prop] !== value) patch[prop] = value;
        this.updateStyles(id, patch);
        return;
      }
      const map = this.nodeY(id).get("styles") as Y.Map<string>;
      for (const prop of Array.from(map.keys())) if (!(prop in styles)) map.delete(prop);
      for (const [prop, value] of Object.entries(styles)) if (map.get(prop) !== value) map.set(prop, value);
    });
  }

  /**
   * The MCP's `set_text_content` with plain text: words that didn't change keep their formatting, new words take the
   * first run's (rich-text.ts retextRuns).
   */
  setText(id: string, text: string): void {
    this.transact(() => {
      const node = this.requireText(id);
      if (text === node.text && !isVirtualId(id)) return;
      this.writeRuns(id, retextRuns(nodeRuns(node), text));
    });
  }

  /** Formatted text: the layer's words as runs (rich-text.ts). Plain text is one run with no styles. */
  setRichText(id: string, runs: TextRun[]): void {
    this.transact(() => {
      this.requireText(id);
      this.writeRuns(id, runs);
    });
  }

  /**
   * Replaces the text between two offsets (UTF-16, as string indices) with runs: typing, deleting and pasting in
   * the text editor. On a stored layer only that range changes, so someone typing elsewhere keeps their words.
   */
  editText(id: string, start: number, end: number, insert: TextRun[]): void {
    this.transact(() => {
      const node = this.requireText(id);
      const length = (node.text ?? "").length;
      const from = Math.max(0, Math.min(start, length));
      const to = Math.max(from, Math.min(end, length));
      // Taking out a paragraph break joins two paragraphs, which keep the first one's list format.
      const joined = (node.text ?? "").slice(from, to).includes("\n")
        ? joinedBlock(nodeRuns(node), from, to)
        : undefined;
      const { body, end: last } = splitEnd(mergeRuns(insert));
      const after = from + runsText(body).length;
      if (isVirtualId(id)) {
        this.writeRuns(id, spliceRuns(nodeRuns(node), from, to, insert));
      } else {
        const text = this.textY(id);
        if (to > from) text.delete(from, to - from);
        let at = from;
        for (const piece of body) {
          text.insert(at, piece.text, runAttributes(piece));
          at += piece.text.length;
        }
      }
      if (joined && !(last && to >= length)) this.setTextBlocks(id, after, after, () => joined.block);
      // Runs ending the text bring the last paragraph's list format with them.
      if (last && to >= length && !isVirtualId(id)) this.nodeY(id).set("lastBlock", { ...last });
    });
  }

  /**
   * Sets the list format of every paragraph a range touches (rich-text.ts): `next` gets each one's block and
   * returns its new one, null for a plain paragraph. Only the "\n"s ending them change, so typing merges.
   */
  setTextBlocks(id: string, start: number, end: number, next: (current: TextBlock | null) => TextBlock | null): void {
    this.transact(() => {
      const node = this.requireText(id);
      const runs = nodeRuns(node);
      if (isVirtualId(id)) {
        this.writeRuns(id, setLineBlocks(runs, start, end, next));
        return;
      }
      const lines = textLines(runs);
      const text = this.textY(id);
      const map = this.nodeY(id);
      const touched = new Set(linesIn(lines, start, end));
      lines.forEach((line, i) => {
        if (!touched.has(i)) return;
        const block = next(line.block);
        if (i === lines.length - 1) {
          if (block) map.set("lastBlock", { ...block });
          else map.delete("lastBlock");
        } else text.format(line.end, 1, { block: block ? { ...block } : null });
      });
    });
  }

  /** Formats the text between two offsets: styles over the layer's (null removes one) and the link. */
  formatText(id: string, start: number, end: number, patch: RunPatch): void {
    if (end <= start) return;
    this.transact(() => {
      const node = this.requireText(id);
      if (isVirtualId(id)) {
        this.writeRuns(id, formatRuns(nodeRuns(node), start, end, patch));
        return;
      }
      const attributes = patchAttributes(patch);
      if (Object.keys(attributes).length) this.textY(id).format(start, end - start, attributes);
    });
  }

  private requireText(id: string): NodeData {
    const node = this.node(id);
    if (!node) throw new Error(`No node ${id}.`);
    if (node.type !== "text") throw new Error("Only text nodes have text.");
    return node;
  }

  /**
   * A stored text layer's Y.Text. Files from before rich text hold a plain string, which becomes a Y.Text holding
   * the same words the first time anything writes to it.
   */
  private textY(id: string): Y.Text {
    const map = this.nodeY(id);
    if (map.get("type") !== "text") throw new Error("Only text nodes have text.");
    const current = map.get("text");
    if (current instanceof Y.Text) return current;
    const text = yTextFrom(typeof current === "string" && current ? [{ text: current }] : []);
    map.set("text", text);
    return text;
  }

  /**
   * Writes a layer's whole text as runs: on a stored layer as the smallest change to its Y.Text, inside an instance
   * or a breakpoint as overrides (the plain words in "text", the formatting in "runs" when there is any).
   */
  private writeRuns(id: string, runs: TextRun[]) {
    if (isVirtualId(id)) {
      const rich = richRuns(runs);
      // Plain words alone keep the formatting of the words they replace (components.ts applyOverride), so taking
      // the last bold word, link or list off a layer that shows some stores its plain runs, or it comes back.
      const { instanceId, key } = splitVirtualId(id);
      const plain = !rich && (!!this.node(id)?.runs || this.overridesY(instanceId).has(overrideFieldKey(key, "runs")));
      this.setOverride(id, "text", runsText(runs));
      this.setOverride(id, "runs", rich ? structuredClone(rich) : plain ? [{ text: runsText(runs) }] : null);
      return;
    }
    applyRuns(this.textY(id), runs);
    const last = splitEnd(mergeRuns(runs)).end;
    const map = this.nodeY(id);
    if (last) map.set("lastBlock", { ...last });
    else if (map.has("lastBlock")) map.delete("lastBlock");
  }

  /** The MCP's `rename_nodes`: names are capped at 50 characters; an empty name is ignored. */
  rename(id: string, name: string): void {
    const clean = capName(name.replace(/\s+/g, " ").trim());
    if (!clean) return;
    this.transact(() => {
      if (isVirtualId(id)) this.setOverride(id, "name", clean);
      else this.nodeY(id).set("name", clean);
    });
  }

  setLocked(ids: string[], locked: boolean): void {
    this.transact(() => {
      for (const id of ids) this.nodeY(id).set("locked", locked);
    });
  }

  setHidden(ids: string[], hidden: boolean): void {
    this.transact(() => {
      for (const id of ids) {
        if (isVirtualId(id)) this.setOverride(id, "hidden", hidden);
        else this.nodeY(id).set("hidden", hidden);
      }
    });
  }

  setSvg(id: string, svg: string): void {
    this.transact(() => {
      if (isVirtualId(id)) this.setOverride(id, "svg", svg);
      else this.nodeY(id).set("svg", svg);
    });
  }

  /** Constraints for placed children (null clears them back to the default, left and top). */
  setConstraints(ids: string[], constraints: Partial<Constraints> | null): void {
    this.transact(() => {
      for (const id of ids) {
        const map = this.nodeY(id);
        if (!constraints) {
          map.delete("constraints");
          continue;
        }
        const current = (map.get("constraints") as Constraints | undefined) ?? {
          horizontal: "start",
          vertical: "start",
        };
        const next = { ...current, ...constraints };
        if (next.horizontal === "start" && next.vertical === "start") map.delete("constraints");
        else map.set("constraints", next);
      }
    });
  }

  /** A frame's layout guides, replaced as a list (an empty list removes them). */
  setGuides(id: string, guides: LayoutGuide[]): void {
    this.transact(() => {
      const map = this.nodeY(id);
      if (map.get("type") !== "frame") throw new Error("Only frames have layout guides.");
      if (guides.length)
        map.set(
          "guides",
          guides.map((guide) => ({ ...guide })),
        );
      else map.delete("guides");
    });
  }

  /** Overrides token resolution mode for one or more frames (`null` inherits the page mode). */
  setThemeMode(ids: string | string[], mode: ThemeMode | null): void {
    const list = Array.isArray(ids) ? ids : [ids];
    this.transact(() => {
      for (const id of list) {
        if (isVirtualId(id)) continue;
        const map = this.nodeY(id);
        if (map.get("type") !== "frame") continue;
        if (mode === "light" || mode === "dark") map.set("themeMode", mode);
        else map.delete("themeMode");
      }
    });
  }

  /** A layer's export settings, replaced as a list (an empty list removes them). */
  setExports(ids: string[], settings: ExportSetting[]): void {
    this.transact(() => {
      for (const id of ids) {
        const map = this.nodeY(id);
        if (settings.length)
          map.set(
            "exports",
            settings.map((setting) => ({ ...setting })),
          );
        else map.delete("exports");
      }
    });
  }

  /**
   * A video fill drawn behind the nodes' content (null removes it). Text nodes take none. Like setShader: inside an
   * instance it overrides the main's (another clip, poster, start or speed); removing one the main draws stores false
   * so it stays removed, on the instance's root as on its layers.
   */
  setVideo(ids: string[], video: VideoFill | null): void {
    this.transact(() => {
      for (const id of ids) {
        if (isVirtualId(id)) {
          const node = this.node(id);
          if (!node || node.type === "text") continue;
          if (video) this.setOverride(id, "video", copyVideoFill(video));
          else if (node.video) this.setOverride(id, "video", false);
          continue;
        }
        const map = this.nodeY(id);
        if (video) {
          if (map.get("type") !== "text") map.set("video", copyVideoFill(video));
        } else if (this.isInstance(id) && this.instanceMain(id)?.video) map.set("video", false);
        else map.delete("video");
      }
    });
  }

  /**
   * An embed (a Rive file) drawn behind the nodes' content (null removes it). Text nodes take none. Like setVideo:
   * inside an instance it overrides the main's; removing one the main draws stores false so it stays removed.
   */
  setEmbed(ids: string[], embed: Embed | null): void {
    this.transact(() => {
      for (const id of ids) {
        if (isVirtualId(id)) {
          const node = this.node(id);
          if (!node || node.type === "text") continue;
          if (embed) this.setOverride(id, "embed", copyEmbed(embed));
          else if (node.embed) this.setOverride(id, "embed", false);
          continue;
        }
        const map = this.nodeY(id);
        if (embed) {
          if (map.get("type") !== "text") map.set("embed", copyEmbed(embed));
        } else if (this.isInstance(id) && this.instanceMain(id)?.embed) map.set("embed", false);
        else map.delete("embed");
      }
    });
  }

  /**
   * The layers' animations, replaced as a list (null or an empty list removes them). Inside an instance the list
   * overrides the main's; removing animations the main plays stores an empty list, so they stay off, on the
   * instance's root as on its layers (components.ts).
   */
  setAnimation(ids: string[], animations: Animation[] | null): void {
    const list = animations?.length ? copyAnimations(animations) : null;
    this.transact(() => {
      for (const id of ids) {
        if (isVirtualId(id)) {
          const node = this.node(id);
          if (!node) continue;
          // Removing what it plays (its main's or its own) stores an empty list, which plays none either way.
          this.setOverride(id, "animation", list ?? (node.animation?.length ? [] : null));
          continue;
        }
        const map = this.nodeY(id);
        const raw = this.rawNode(id);
        const linked = raw?.instance
          ? this.instanceMain(id)
          : raw?.breakpoint
            ? this.rawNode(raw.breakpoint.baseId)
            : null;
        if (list) map.set("animation", list);
        else if (linked?.animation?.length) map.set("animation", []);
        else map.delete("animation");
      }
    });
  }

  // ---- Keyframes (keyframes.ts) ----

  /** The shared keyframes, by name, sanitized as they are read. */
  keyframes(): { name: string; css: string }[] {
    const out: { name: string; css: string }[] = [];
    for (const [name, value] of this.keyframesMap.entries()) {
      const entry = readKeyframesEntry(value);
      if (entry && !keyframesNameProblem(name)) out.push({ name, css: entry.css });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The @keyframes rules for the canvas and the render page: every shared keyframes, then the presets. */
  keyframesCss(names?: Iterable<string>): string {
    return keyframesCss(
      this.keyframes().map(({ name, css }) => [name, { css }] as [string, KeyframesEntry]),
      names,
    );
  }

  /**
   * The MCP's `set_keyframes`: creates or replaces shared keyframes (css), renames them (rename, moving every
   * animation that plays them along) or deletes them (css null). Keyframes the sanitizer would cut anything from are
   * refused, with every reason, so nothing is ever stored other than as written.
   */
  setKeyframes(
    name: string,
    css: string | null,
    options: { rename?: string } = {},
  ): { name: string; css: string | null } {
    const problem = keyframesNameProblem(name);
    if (problem) throw new Refusal(problem);
    const to = options.rename?.trim();
    if (to !== undefined) {
      const toProblem = keyframesNameProblem(to);
      if (toProblem) throw new Refusal(toProblem);
      if (to !== name && this.keyframesMap.has(to)) throw new Refusal(`There are already keyframes named "${to}".`);
    }
    let clean: string | null = null;
    if (css !== null) {
      const sanitized = sanitizeKeyframes(css);
      if (sanitized.errors.length) throw new Refusal(`Those keyframes can't be used: ${sanitized.errors.join(" ")}`);
      if (!sanitized.steps.length) throw new Refusal("Keyframes need at least one step, like from { opacity: 0 }.");
      clean = sanitized.css;
    }
    this.transact(() => {
      const target = to ?? name;
      if (to !== undefined && to !== name) {
        const existing = this.keyframesMap.get(name);
        if (!existing && clean === null) throw new Refusal(`There are no keyframes named "${name}".`);
        this.keyframesMap.delete(name);
        this.renameAnimations({ [name]: to });
        // Other pages play them too: with a shell, the rename goes on its log (paged.ts), as a token rename does.
        this.onTokenRename?.(name, to, "keyframes");
        if (clean === null && existing) this.keyframesMap.set(to, { css: existing.css });
      }
      if (clean !== null) this.keyframesMap.set(target, { css: clean });
      else if (to === undefined) this.keyframesMap.delete(name);
    });
    return { name: to ?? name, css: clean ?? (to !== undefined ? (this.keyframesMap.get(to)?.css ?? null) : null) };
  }

  /**
   * The @keyframes rules in a stylesheet (a pasted <style>, write_html's) as shared keyframes. A rule whose name the
   * file already uses for other keyframes comes in under the first free name (rise-2), listed in `renamed`, so the
   * file's own keep playing; pass the layers the paste made to renameImportedAnimations. The same rule imported again
   * lands on the same name. Rules the sanitizer would cut anything from are left out, with why.
   */
  importKeyframes(css: string): {
    imported: string[];
    renamed: Record<string, string>;
    skipped: { name: string; errors: string[] }[];
  } {
    const imported: string[] = [];
    const renamed: Record<string, string> = {};
    const skipped: { name: string; errors: string[] }[] = [];
    const found = keyframesInStylesheet(css);
    if (!found.length) return { imported, renamed, skipped };
    this.transact(() => {
      for (const entry of found) {
        if (entry.errors.length || !entry.css) {
          skipped.push({ name: entry.name, errors: entry.errors.length ? entry.errors : ["It has no steps."] });
          continue;
        }
        const name = this.keyframesNameFor(entry.name, entry.css);
        if (!name) {
          skipped.push({ name: entry.name, errors: ["The file has too many keyframes of that name."] });
          continue;
        }
        if (!this.keyframesMap.has(name)) this.keyframesMap.set(name, { css: entry.css });
        imported.push(name);
        if (name !== entry.name) renamed[entry.name] = name;
      }
    });
    return { imported, renamed, skipped };
  }

  /** Where keyframes named `name` with body `css` go: that name, or name-2, name-3, the first free or same. */
  private keyframesNameFor(name: string, css: string): string | null {
    for (let n = 1; n <= 100; n++) {
      const suffix = n === 1 ? "" : `-${n}`;
      const candidate = `${name.slice(0, 64 - suffix.length)}${suffix}`;
      const existing = readKeyframesEntry(this.keyframesMap.get(candidate));
      if (!existing || existing.css === css) return candidate;
    }
    return null;
  }

  /** Points the animations of the layers under `roots` at the names importKeyframes gave their keyframes. */
  renameImportedAnimations(roots: string[], renamed: Record<string, string>): void {
    if (!Object.keys(renamed).length) return;
    const maps = roots
      .filter((id) => !isVirtualId(id))
      .flatMap((id) => this.rawSubtreeIds(id))
      .map((id) => this.nodesMap.get(id))
      .filter((map): map is YNode => !!map);
    this.transact(() => this.renameAnimations(renamed, maps));
  }

  /** Points every animation stored in this doc (or in `maps`) that plays a key of `renamed` at its value instead. */
  private renameAnimations(renamed: Record<string, string>, maps: Iterable<YNode> = this.nodesMap.values()) {
    const target = (name: string) => (Object.hasOwn(renamed, name) ? renamed[name] : undefined);
    const rename = (list: Animation[]) =>
      list.some((entry) => target(entry.name))
        ? list.map((entry) => {
            const to = target(entry.name);
            return to ? { ...entry, name: to } : entry;
          })
        : null;
    for (const map of maps) {
      const own = readAnimations(map.get("animation"));
      const renamed = own && rename(own);
      if (renamed) map.set("animation", renamed);
      const overrides = map.get("overrides");
      if (!(overrides instanceof Y.Map)) continue;
      for (const [key, value] of Array.from(overrides.entries())) {
        if (!key.endsWith("|animation") || !Array.isArray(value)) continue;
        const next = rename(readAnimations(value) ?? []);
        if (next) overrides.set(key, next);
      }
    }
  }

  /**
   * A shader fill drawn behind the nodes' content (null removes it). Text nodes take none. Inside an instance it
   * overrides the main's; removing one the main draws stores false so it stays removed, on the instance's root as on
   * its layers.
   */
  setShader(ids: string[], shader: ShaderFill | null): void {
    this.transact(() => {
      for (const id of ids) {
        if (isVirtualId(id)) {
          const node = this.node(id);
          if (!node || node.type === "text") continue;
          if (shader) this.setOverride(id, "shader", copyShader(shader));
          else if (node.shader) this.setOverride(id, "shader", false);
          continue;
        }
        const map = this.nodeY(id);
        if (shader) {
          if (map.get("type") !== "text") map.set("shader", copyShader(shader));
        } else if (this.isInstance(id) && this.instanceMain(id)?.shader) map.set("shader", false);
        else map.delete("shader");
      }
    });
  }

  /**
   * The pen tool's output: an SVG node holding one path. `d` is in the parent's coordinates (the page's for a
   * top-level node); the node is placed at the path's bounds and the path moved to start at 0,0 inside it.
   * `placed` false leaves out left and top, for a flex parent that lays the node out itself.
   */
  createPath(
    d: string,
    placement: Placement,
    options: { style?: PathStyle; name?: string; placed?: boolean } = {},
  ): string {
    const paths = parsePath(d);
    const bounds = pathBounds(paths);
    if (!bounds) throw new Error("A path needs at least one point.");
    const box = padBox(bounds);
    const local = serializePath(translatePaths(paths, -box.x, -box.y));
    const styles: StyleInput = { width: box.width, height: box.height };
    if (options.placed !== false) {
      styles.left = box.x;
      styles.top = box.y;
      if (placement.parentId) styles.position = "absolute";
    }
    return this.createNode(
      {
        type: "svg",
        name: options.name ?? "Path",
        svg: pathSvg(local, { x: 0, y: 0, width: box.width, height: box.height }, options.style),
        styles,
      },
      placement,
    );
  }

  /** Creates a VectorNetwork SVG node placed at its compiled bounds with coordinates localized to (0, 0). */
  createVectorNetwork(
    network: VectorNetwork,
    placement: Placement,
    options: { name?: string; placed?: boolean } = {},
  ): string {
    const { svg, box } = compileVectorNetwork(network);
    const local = translateVectorNetwork(network, -box.x, -box.y);
    const styles: StyleInput = { width: box.width, height: box.height };
    if (options.placed !== false) {
      styles.left = box.x;
      styles.top = box.y;
      if (placement.parentId) styles.position = "absolute";
    }
    return this.createNode({ type: "svg", name: options.name ?? "Vector", svg, vector: local, styles }, placement);
  }

  /**
   * Updates a VectorNetwork node and recompiles its SVG markup. When `refit` is false (mid-drag), preserves the
   * current viewBox and node frame; otherwise refits the box without shifting world coordinates.
   */
  setVectorNetwork(id: string, network: VectorNetwork, options: { refit?: boolean } = {}): void {
    this.transact(() => {
      const node = this.requireNode(id);
      if (node.type !== "svg") throw new Error("Only SVG nodes have vector networks.");
      const previous = (node.svg ? svgViewBox(node.svg) : null) ?? {
        x: 0,
        y: 0,
        width: px(node.styles.width) ?? 100,
        height: px(node.styles.height) ?? 100,
      };
      const bounds = options.refit === false || !network.vertices.length ? null : vectorNetworkBounds(network);
      if (!bounds) {
        const { svg } = compileVectorNetwork(network, { viewBox: previous });
        this.setSvg(id, svg);
        if (!isVirtualId(id)) this.nodeY(id).set("vector", cloneVectorNetwork(network));
        return;
      }
      const fittedBox = padBox(bounds);
      const local = translateVectorNetwork(network, -fittedBox.x, -fittedBox.y);
      const { svg } = compileVectorNetwork(local, {
        box: { x: 0, y: 0, width: fittedBox.width, height: fittedBox.height },
      });
      const width = px(node.styles.width) ?? previous.width;
      const height = px(node.styles.height) ?? previous.height;
      const { sx, sy, tx, ty } = viewBoxFit(
        previous,
        width,
        height,
        node.svg ? svgRootAttrs(node.svg).preserveAspectRatio : undefined,
      );
      this.setSvg(id, svg);
      if (!isVirtualId(id)) this.nodeY(id).set("vector", local);
      const styles: StyleInput = { width: fittedBox.width * sx, height: fittedBox.height * sy };
      const placed = node.parentId === null || node.styles.position === "absolute";
      if (placed) {
        styles.left = (px(node.styles.left) ?? 0) + tx + (fittedBox.x - previous.x) * sx;
        styles.top = (px(node.styles.top) ?? 0) + ty + (fittedBox.y - previous.y) * sy;
      }
      this.updateStyles(id, styles);
    });
  }

  /** Refits a simple SVG's box to its paths (see setPathData), after edits made with `refit: false`. */
  refitPaths(id: string): void {
    const node = this.requireNode(id);
    const first = node.svg ? svgPaths(node.svg)[0] : undefined;
    if (first) this.setPathData(id, 0, first.d);
  }

  /**
   * Path editing: replaces one path's data. When the SVG is a simple one (paths straight under the root), its box
   * is refitted to the paths, and the node moves and resizes so nothing shifts on the canvas.
   */
  setPathData(id: string, index: number, d: string, options: { refit?: boolean } = {}): void {
    this.transact(() => {
      const node = this.requireNode(id);
      if (node.type !== "svg" || node.svg === undefined) throw new Error("Only SVG nodes have paths.");
      const markup = setSvgPathD(node.svg, index, d);
      if (!isVirtualId(id)) this.nodeY(id).delete("vector");
      // Mid-drag the box stays put (the path may poke out); the drop refits once.
      const fitted = options.refit === false ? null : refitSvg(markup);
      if (!fitted?.previous) {
        this.setSvg(id, markup);
        return;
      }
      const { bounds, previous } = fitted;
      const width = px(node.styles.width) ?? previous.width;
      const height = px(node.styles.height) ?? previous.height;
      // How the old viewBox was drawn in the node's box: its scale, and its offset when the aspect didn't match
      // and it sat letterboxed (preserveAspectRatio). The refitted box is drawn edge to edge at the same scale.
      const { sx, sy, tx, ty } = viewBoxFit(previous, width, height, svgRootAttrs(node.svg).preserveAspectRatio);
      this.setSvg(id, fitted.markup);
      const styles: StyleInput = { width: bounds.width * sx, height: bounds.height * sy };
      const placed = node.parentId === null || node.styles.position === "absolute";
      if (placed) {
        styles.left = (px(node.styles.left) ?? 0) + tx + (bounds.x - previous.x) * sx;
        styles.top = (px(node.styles.top) ?? 0) + ty + (bounds.y - previous.y) * sy;
      }
      this.updateStyles(id, styles);
    });
  }

  /**
   * The MCP's `move_nodes`: reorders or reparents, keeping ids. The nodes land together, in the order given, before
   * the sibling at `index` (counted without the moving nodes). Moving onto another page moves whole subtrees.
   */
  moveNodes(ids: string[], placement: Placement): void {
    const roots = this.roots(ids);
    if (roots.length === 0) return;
    this.refuseVirtual(roots);
    const target = this.resolvePlacement(placement);
    const { parentId, pageId } = target;
    // Into a slot, the parent as drawn is the slot (a virtual id) inside the instance.
    const drawnParent = target.slotOf !== undefined ? (placement.parentId ?? null) : parentId;
    for (const id of roots) {
      if (id === parentId || (drawnParent && this.isAncestor(id, drawnParent))) {
        throw new Error("A node can't move inside itself.");
      }
      for (const nodeId of this.rawSubtreeIds(id)) {
        const ref = this.nodesMap.get(nodeId)?.get("componentId");
        if (typeof ref === "string" && !this.canPlaceInstance(ref, parentId) && findMain(this.componentSource, ref))
          throw new Refusal("An instance can't go inside its own main component.");
      }
    }
    this.transact(() => {
      const keys = this.keysAt(target, placement.index, roots.length, new Set(roots));
      roots.forEach((id, i) => {
        const map = this.nodeY(id);
        map.set("parentId", parentId);
        map.set("index", keys[i] as string);
        if (target.slotOf !== undefined) map.set("slotOf", target.slotOf);
        else if (map.has("slotOf")) map.delete("slotOf");
        if (map.get("pageId") !== pageId) {
          for (const nodeId of this.rawSubtreeIds(id)) this.nodeY(nodeId).set("pageId", pageId);
        }
        this.touch();
      });
    });
  }

  /**
   * The MCP's `duplicate_nodes`: deep clones, each right after its original (or at the end of `parentId`).
   * Duplicated artboards move to empty space on the canvas.
   */
  duplicateNodes(ids: string[], options: { parentId?: string } = {}): { ids: string[]; idMap: Record<string, string> } {
    const roots = this.roots(ids);
    this.refuseVirtual(roots);
    const idMap: Record<string, string> = {};
    const out: string[] = [];
    this.transact(() => {
      for (const id of roots) {
        const node = this.requireNode(id);
        const spec = this.toSpec(id);
        let placement: Placement;
        if (options.parentId) placement = { parentId: options.parentId };
        else {
          const siblings = this.siblingIds(id);
          placement = { parentId: node.parentId, pageId: node.pageId, index: siblings.indexOf(id) + 1 };
        }
        if (!options.parentId && node.parentId === null) {
          const spot = this.findEmptySpot(node.pageId);
          spec.styles = { ...spec.styles, left: spot.left, top: node.styles.top ?? spot.top };
        }
        const [copy] = this.insertSpecs([spec], placement);
        if (!copy) continue;
        out.push(copy);
        const from = this.subtreeIds(id);
        const to = this.subtreeIds(copy);
        from.forEach((original, i) => {
          const clone = to[i];
          if (clone) idMap[original] = clone;
        });
      }
    });
    return { ids: out, idMap };
  }

  /**
   * A node and its subtree as a spec, for duplicating and copying. Instances stay instances (their children are
   * only a fallback for where the main is missing); layers inside an instance copy out as plain layers.
   */
  toSpec(id: string, options: { moveSlotContent?: boolean } = {}): NodeSpec {
    const node = this.requireNode(id);
    // Detaching keeps what an instance put in its slots as the same nodes, moved, rather than copies.
    if (options.moveSlotContent && node.slotOf !== undefined && !isVirtualId(id))
      return { type: node.type, moveId: id };
    const spec: NodeSpec = { type: node.type, name: node.name, styles: { ...node.styles } };
    if (!node.source) spec.sourceId = id;
    if (node.text !== undefined) spec.text = node.text;
    if (node.runs) spec.runs = structuredClone(node.runs);
    if (node.svg !== undefined) spec.svg = node.svg;
    if (node.vector !== undefined) spec.vector = cloneVectorNetwork(node.vector);
    if (node.textStyle !== undefined) spec.textStyle = node.textStyle;
    if (node.locked) spec.locked = true;
    if (node.hidden) spec.hidden = true;
    if (node.constraints) spec.constraints = { ...node.constraints };
    if (node.breakpointFrom !== undefined && !node.source) spec.breakpointFrom = node.breakpointFrom;
    if (node.guides?.length) spec.guides = node.guides.map((guide) => ({ ...guide }));
    if (node.themeMode) spec.themeMode = node.themeMode;
    if (node.exports?.length) spec.exports = node.exports.map((setting) => ({ ...setting }));
    if (node.component) spec.component = structuredClone(node.component);
    if (node.slot && !node.source) spec.slot = { ...node.slot };
    if (node.componentSet) spec.componentSet = structuredClone(node.componentSet);
    if (node.instance && !node.instance.missing) {
      const raw = node.source ? null : this.rawNode(id);
      const diff = raw ? raw.styles : this.expansion(splitVirtualId(id).instanceId)?.diffs.get(id);
      spec.instance = {
        componentId: node.instance.componentId,
        overrides: structuredClone(raw?.instance?.overrides ?? node.instance.overrides),
        resolvedStyles: { ...node.styles },
      };
      if (raw) {
        const slots: Record<string, NodeSpec[]> = {};
        for (const child of this.rawChildIds(id)) {
          const slotOf = this.nodesMap.get(child)?.get("slotOf");
          if (typeof slotOf !== "string") continue;
          slots[slotOf] = [...(slots[slotOf] ?? []), this.toSpec(child)];
        }
        if (Object.keys(slots).length) spec.instance.slots = slots;
      }
      spec.styles = { ...(diff ?? {}) };
      // Like its styles, the instance keeps only the shader it set itself, so its main's stays live in the copy.
      const own = this.ownShader(node, raw);
      if (node.shader) spec.instance.resolvedShader = copyShader(node.shader);
      if (own === false) spec.instance.noShader = true;
      else if (own) spec.shader = copyShader(own);
      // And the video it set itself, the main's drawing live otherwise.
      const ownVideo = this.ownVideo(node, raw);
      if (node.video) spec.instance.resolvedVideo = copyVideoFill(node.video);
      if (ownVideo === false) spec.instance.noVideo = true;
      else if (ownVideo) spec.video = copyVideoFill(ownVideo);
      // And its embed.
      const ownEmbed = this.ownEmbed(node, raw);
      if (node.embed) spec.instance.resolvedEmbed = copyEmbed(node.embed);
      if (ownEmbed === false) spec.instance.noEmbed = true;
      else if (ownEmbed) spec.embed = copyEmbed(ownEmbed);
    } else {
      if (node.breakpoint && !node.breakpoint.missing) {
        // A breakpoint copies as its link and overrides; its layers come along only for where the base is missing.
        const raw = this.rawNode(id) as NodeData;
        spec.breakpoint = {
          baseId: node.breakpoint.baseId,
          overrides: structuredClone(raw.breakpoint?.overrides ?? {}),
          resolvedStyles: { ...node.styles },
        };
        spec.styles = { ...raw.styles };
      }
      if (node.shader) spec.shader = copyShader(node.shader);
      if (node.video) spec.video = copyVideoFill(node.video);
      if (node.embed) spec.embed = copyEmbed(node.embed);
    }
    // A stored instance copies only the interactions it has itself; those of its main stay inherited.
    const prototype = node.instance && !node.source ? (this.rawNode(id) ?? node) : node;
    copyPrototypeFields(spec, (key) => prototype[key]);
    if (node.boolean) spec.boolean = { ...node.boolean };
    if (node.icon) spec.icon = copyIconRef(node.icon);
    // An instance keeps only the semantics it set itself, so its main's stay live in the copy.
    const semantics = node.instance && !node.source ? this.rawNode(id)?.semantics : node.semantics;
    if (semantics) spec.semantics = { ...semantics };
    // The same for its transform and camera: what the instance set itself, and what it drew for a plain frame.
    const own = node.instance && !node.source ? this.rawNode(id) : node;
    if (own?.transform) spec.transform = { ...own.transform };
    if (own?.scene3d) spec.scene3d = { ...own.scene3d };
    if (spec.instance && node.transform) spec.instance.resolvedTransform = { ...node.transform };
    if (spec.instance && node.scene3d) spec.instance.resolvedScene3d = { ...node.scene3d };
    // And its animations: the list it set itself (an empty one keeps its main's off), and what it played.
    if (own?.animation) spec.animation = copyAnimations(own.animation);
    if (spec.instance && node.animation) spec.instance.resolvedAnimation = copyAnimations(node.animation);
    if (node.seo) spec.seo = structuredClone(node.seo);
    const children = this.childIds(id);
    if (children.length) spec.children = children.map((child) => this.toSpec(child, options));
    return spec;
  }

  /**
   * The MCP's `delete_nodes`: nodes and everything under them. Instances of a deleted main elsewhere are detached
   * first, so they keep what they showed.
   */
  deleteNodes(ids: string[]): void {
    const roots = this.roots(ids);
    this.refuseVirtual(roots);
    this.transact(() => {
      this.detachDependents(roots);
      for (const id of roots) this.deleteSubtree(id);
    });
  }

  private deleteSubtree(id: string) {
    for (const nodeId of this.rawSubtreeIds(id).reverse()) this.nodesMap.delete(nodeId);
    this.touch();
  }

  /**
   * Detaches every instance outside `roots` whose main is inside them, and every breakpoint whose base design is
   * one of them: each keeps what it showed, as plain layers.
   */
  private detachDependents(roots: string[]) {
    const going = new Set(roots.flatMap((id) => this.rawSubtreeIds(id)));
    for (const id of roots)
      for (const breakpoint of this.breakpointIds(id)) if (!going.has(breakpoint)) this.detach(breakpoint);
    const mains = new Set([...going].filter((id) => this.nodesMap.get(id)?.has("component")));
    if (!mains.size) return;
    // An instance inside another main detaches in place, and that main's own instances simply draw the result.
    for (const [id, map] of Array.from(this.nodesMap.entries())) {
      const ref = map.get("componentId");
      if (typeof ref === "string" && mains.has(ref) && !going.has(id) && this.nodesMap.has(id)) this.detach(id);
    }
  }

  /**
   * The shader an instance sets on its root over its main's: a fill, false when it took the main's off, undefined
   * when it shows the main's. `raw` is the stored instance (null for one nested in another instance's layers).
   */
  /** The video an instance sets on its root over its main's, as ownShader reads its shader. */
  private ownVideo(node: NodeData, raw: NodeData | null): VideoFill | false | undefined {
    if (raw) return raw.video ?? (raw.instance?.noVideo ? false : undefined);
    const main = findMain(this.componentSource, node.instance?.componentId ?? "")?.node.video;
    if (!node.video) return main ? false : undefined;
    return main && JSON.stringify(main) === JSON.stringify(node.video) ? undefined : node.video;
  }

  /** The embed an instance sets on its root over its main's, as ownShader reads its shader. */
  private ownEmbed(node: NodeData, raw: NodeData | null): Embed | false | undefined {
    if (raw) return raw.embed ?? (raw.instance?.noEmbed ? false : undefined);
    const main = findMain(this.componentSource, node.instance?.componentId ?? "")?.node.embed;
    if (!node.embed) return main ? false : undefined;
    return main && JSON.stringify(main) === JSON.stringify(node.embed) ? undefined : node.embed;
  }

  private ownShader(node: NodeData, raw: NodeData | null): ShaderFill | false | undefined {
    if (raw) return raw.shader ?? (raw.instance?.noShader ? false : undefined);
    const main = findMain(this.componentSource, node.instance?.componentId ?? "")?.node.shader;
    if (!node.shader) return main ? false : undefined;
    return main && JSON.stringify(main) === JSON.stringify(node.shader) ? undefined : node.shader;
  }

  /**
   * Detaches an instance: it becomes a plain frame holding copies of the layers it showed, overrides applied, and
   * keeps its id. Nested instances stay instances, carrying the overrides made on them.
   */
  detach(id: string): void {
    if (isVirtualId(id)) throw new Refusal("Detach the outer instance first: this one is part of another instance.");
    const node = this.requireNode(id);
    if (!node.instance && !node.breakpoint) throw new Refusal(`${node.name} is not an instance.`);
    const children = this.childIds(id).map((child) => this.toSpec(child, { moveSlotContent: true }));
    this.transact(() => {
      const map = this.nodeY(id);
      map.delete("componentId");
      map.delete("breakpointOf");
      map.delete("overrides");
      if (node.shader) map.set("shader", copyShader(node.shader));
      else map.delete("shader");
      // Slot content the main no longer has a slot for goes with the instance it belonged to.
      const moving = new Set(collectMoves(children));
      for (const child of this.rawChildIds(id)) if (!moving.has(child)) this.deleteSubtree(child);
      this.setStyles(id, node.styles);
      if (children.length) this.insertSpecs(children, { parentId: id });
    });
  }

  /** Wraps nodes (siblings) in a new frame at the first one's place. Returns the frame's id. */
  wrapInFrame(ids: string[], spec: Omit<NodeSpec, "type" | "children"> = {}): string {
    const roots = this.roots(ids);
    const first = roots[0];
    if (!first) throw new Error("Nothing to wrap.");
    this.refuseVirtual(roots);
    const node = this.requireNode(first);
    const siblings = this.siblingIds(first);
    const ordered = [...roots].sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b));
    return this.transact(() => {
      const frameId = this.createNode(
        { type: "frame", name: spec.name ?? "Frame", styles: spec.styles ?? {} },
        { parentId: node.parentId, pageId: node.pageId, index: siblings.indexOf(ordered[0] as string) },
      );
      this.moveNodes(ordered, { parentId: frameId });
      return frameId;
    });
  }

  // ---- Boolean groups (boolean.ts) ----

  /** A live boolean group of sibling layers, at the top one's place. Returns the group's id. */
  booleanNodes(ids: string[], op: BooleanOp, options?: BooleanOptions): string {
    return booleanNodes(this, ids, op, options);
  }

  setBooleanOp(ids: string[], op: BooleanOp): void {
    setBooleanOp(this, ids, op);
  }

  /** Bakes groups into plain paths, and turns other layers into one path. Returns the paths' ids. */
  flattenNodes(ids: string[], options?: BooleanOptions): string[] {
    return flattenNodes(this, ids, options);
  }

  /** Ungroups boolean groups: their children come out where they are drawn. Returns the children. */
  releaseBooleans(ids: string[], options?: BooleanOptions): string[] {
    return releaseBooleans(this, ids, options);
  }

  /** Replaces a layer with one path, `d` in the layer's own box (outlined text, outlined strokes). */
  replaceWithPath(
    id: string,
    d: string,
    options?: {
      fill?: string;
      fillRule?: "nonzero" | "evenodd";
      place?: { x: number; y: number; width: number; height: number };
    },
  ): string {
    return replaceWithPath(this, id, d, options);
  }

  /** Replaces a layer with several filled paths in one SVG, painted in order (a border with a colour per side). */
  replaceWithPaths(
    id: string,
    layers: PathLayer[],
    options?: { place?: { x: number; y: number; width: number; height: number } },
  ): string {
    return replaceWithPaths(this, id, layers, options);
  }

  // ---- Tokens ----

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

  /** Saves or updates a named text style and propagates changes to linked text nodes. */
  saveTextStyle(name: string, input: StyleInput): string {
    const clean = name.trim();
    if (!clean) throw new Error("Text style name is required.");
    const filtered: StyleInput = {};
    for (const prop of TEXT_STYLE_PROPS) {
      if (prop in input) filtered[prop] = input[prop];
    }
    const picked = mergeStyles({}, filtered);
    this.transact(() => {
      this.textStylesMap.set(clean, picked);
      const patch = textStylePatch(picked);
      const linked: string[] = [];
      for (const [id, map] of this.nodesMap.entries()) {
        if (map.get("type") === "text" && map.get("textStyle") === clean) linked.push(id);
      }
      if (linked.length) this.updateStyles(linked, patch);
    });
    return clean;
  }

  /** Links text nodes to a saved style (applying its typography) or passes `null` to detach. */
  applyTextStyle(ids: string | string[], name: string | null): void {
    const list = Array.isArray(ids) ? ids : [ids];
    this.transact(() => {
      if (name === null) {
        for (const id of list) {
          if (isVirtualId(id)) continue;
          this.nodeY(id).delete("textStyle");
        }
        return;
      }
      const saved = this.textStylesMap.get(name);
      if (!saved) return;
      const patch = textStylePatch(saved);
      const targets: string[] = [];
      for (const id of list) {
        if (isVirtualId(id)) continue;
        const map = this.nodeY(id);
        if (map.get("type") !== "text") continue;
        map.set("textStyle", name);
        targets.push(id);
      }
      if (targets.length) this.updateStyles(targets, patch);
    });
  }

  /** Deletes a saved text style and detaches any text nodes referencing it, preserving their styles. */
  deleteTextStyle(name: string): void {
    this.transact(() => {
      this.textStylesMap.delete(name);
      for (const [, map] of this.nodesMap.entries()) {
        if (map.get("textStyle") === name) map.delete("textStyle");
      }
    });
  }

  token(name: string): Token | null {
    const value = this.tokensMap.get(cleanTokenName(name));
    return value ? { name: cleanTokenName(name), ...value } : null;
  }

  /** The MCP's `create_tokens`. Names that already exist are skipped and reported. */
  createTokens(tokens: { name: string; type: TokenType; light: string; dark?: string; description?: string }[]): {
    created: string[];
    skipped: string[];
  } {
    const created: string[] = [];
    const skipped: string[] = [];
    this.transact(() => {
      for (const token of tokens) {
        const name = cleanTokenName(token.name);
        if (!name || !isTokenType(token.type) || this.tokensMap.has(name)) {
          skipped.push(token.name);
          continue;
        }
        this.tokensMap.set(name, {
          type: token.type,
          light: token.light.trim(),
          dark: (token.dark ?? token.light).trim(),
          description: (token.description ?? "").slice(0, 1024),
        });
        created.push(name);
      }
    });
    return { created, skipped };
  }

  /**
   * The MCP's `set_tokens`: revalue (both themes with `value`, or one with `light` and `dark`), describe, rename
   * (styles that use the token follow the new name) or delete.
   */
  setTokens(
    updates: {
      name: string;
      rename?: string;
      value?: string;
      light?: string;
      dark?: string;
      description?: string;
      delete?: boolean;
    }[],
  ): void {
    this.transact(() => {
      for (const update of updates) {
        const name = cleanTokenName(update.name);
        const current = this.tokensMap.get(name);
        if (!current) throw new Error(`No token ${update.name}.`);
        if (update.delete) {
          this.tokensMap.delete(name);
          continue;
        }
        const next: TokenValue = { ...current };
        if (update.value !== undefined) {
          next.light = update.value.trim();
          next.dark = update.value.trim();
        }
        if (update.light !== undefined) next.light = update.light.trim();
        if (update.dark !== undefined) next.dark = update.dark.trim();
        if (update.description !== undefined) next.description = update.description.slice(0, 1024);
        const renamed = update.rename ? cleanTokenName(update.rename) : name;
        if (renamed !== name) {
          if (this.tokensMap.has(renamed)) throw new Error(`A token named ${renamed} already exists.`);
          this.tokensMap.delete(name);
          this.replaceTokenRefs(name, renamed);
          // Other pages hold styles using it too: with a shell, the rename goes on its log (paged.ts).
          this.onTokenRename?.(name, renamed);
        }
        this.tokensMap.set(renamed, next);
      }
    });
  }

  /**
   * Makes this doc's styles, shaders, formatted text, overrides and token values that use token `from` use `to`:
   * a rename made elsewhere (another page, through the shell's log) reaching this page's nodes. The token itself
   * isn't touched. With kind "keyframes", the animations that play keyframes `from` play `to` instead.
   */
  applyTokenRename(from: string, to: string, kind?: RenameKind): void {
    if (kind === "keyframes") this.transact(() => this.renameAnimations({ [from]: to }));
    else this.transact(() => this.replaceTokenRefs(cleanTokenName(from), cleanTokenName(to)));
  }

  private replaceTokenRefs(from: string, to: string) {
    const pattern = new RegExp(`var\\(\\s*--${from.replace(/[-]/g, "\\-")}(?=[\\s,)])`, "g");
    for (const map of this.nodesMap.values()) {
      const styles = map.get("styles") as Y.Map<string>;
      for (const [prop, value] of styles.entries()) {
        if (value.includes(`--${from}`)) styles.set(prop, value.replace(pattern, `var(--${to}`));
      }
      // Shader colours bind to tokens too.
      const swap = (value: ShaderParamValue): ShaderParamValue =>
        typeof value === "string"
          ? value.replace(pattern, `var(--${to}`)
          : Array.isArray(value)
            ? value.map((item) => item.replace(pattern, `var(--${to}`))
            : value;
      const renamed = (shader: ShaderFill): ShaderFill => ({
        ...copyShader(shader),
        params: Object.fromEntries(Object.entries(shader.params).map(([key, value]) => [key, swap(value)])),
      });
      const shader = map.get("shader") as ShaderFill | false | undefined;
      if (shader && JSON.stringify(shader.params).includes(`--${from}`)) map.set("shader", renamed(shader));
      // A word in a token colour (rich-text.ts): the run's attribute follows the rename.
      const text = map.get("text");
      if (text instanceof Y.Text) {
        let at = 0;
        for (const op of text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
          const length = typeof op.insert === "string" ? op.insert.length : 1;
          const patch: Record<string, string> = {};
          for (const [attr, value] of Object.entries(op.attributes ?? {}))
            if (typeof value === "string" && value.includes(`--${from}`))
              patch[attr] = value.replace(pattern, `var(--${to}`);
          if (Object.keys(patch).length) text.format(at, length, patch);
          at += length;
        }
      }
      // So do an instance's overrides: its style values, the shaders it set and its formatted text.
      const overrides = map.get("overrides");
      if (!(overrides instanceof Y.Map)) continue;
      for (const [key, value] of Array.from(overrides.entries() as Iterable<[string, unknown]>)) {
        if (typeof value === "string" && value.includes(`--${from}`))
          overrides.set(key, value.replace(pattern, `var(--${to}`));
        else if (Array.isArray(value) && JSON.stringify(value).includes(`--${from}`))
          overrides.set(
            key,
            (value as TextRun[]).map((item) =>
              item.styles
                ? {
                    ...item,
                    styles: Object.fromEntries(
                      Object.entries(item.styles).map(([prop, css]) => [prop, css.replace(pattern, `var(--${to}`)]),
                    ),
                  }
                : item,
            ),
          );
        else if (value && typeof value === "object" && JSON.stringify(value).includes(`--${from}`))
          overrides.set(key, renamed(value as ShaderFill));
      }
    }
    for (const [name, token] of this.tokensMap.entries()) {
      const light = token.light.replace(pattern, `var(--${to}`);
      const dark = token.dark.replace(pattern, `var(--${to}`);
      if (light !== token.light || dark !== token.dark) this.tokensMap.set(name, { ...token, light, dark });
    }
    for (const [name, styles] of Array.from(this.textStylesMap.entries())) {
      let changed = false;
      const next: Styles = { ...styles };
      for (const [prop, css] of Object.entries(styles)) {
        if (typeof css === "string" && css.includes(`--${from}`)) {
          next[prop] = css.replace(pattern, `var(--${to}`);
          changed = true;
        }
      }
      if (changed) this.textStylesMap.set(name, next);
    }
  }

  /** The tokens as CSS custom property declarations for one theme, ready for a style attribute or a rule. */
  tokenDeclarations(mode: ThemeMode): Record<string, string> {
    const out: Record<string, string> = {};
    for (const token of this.tokens()) out[`--${token.name}`] = mode === "dark" ? token.dark : token.light;
    return out;
  }

  /** The MCP's `get_tokens` in css format: a `:root` block, plus the dark values under `[data-theme="dark"]`. */
  tokensCss(): string {
    const tokens = this.tokens();
    const light = tokens.map((token) => `  --${token.name}: ${token.light};`).join("\n");
    const darks = tokens.filter((token) => token.dark !== token.light);
    const dark = darks.map((token) => `  --${token.name}: ${token.dark};`).join("\n");
    return darks.length ? `:root {\n${light}\n}\n\n[data-theme="dark"] {\n${dark}\n}\n` : `:root {\n${light}\n}\n`;
  }
}

/** Where nodes go, as stored: their parent, page, and the slot key when they fill an instance's slot. */
type Target = { parentId: string | null; pageId: string; slotOf?: string };

function textStylePatch(styles: Styles): StyleInput {
  const patch: StyleInput = {};
  for (const prop of TEXT_STYLE_PROPS) patch[prop] = styles[prop] ?? null;
  return patch;
}

/** The ids a detach's specs move rather than copy. */
function collectMoves(specs: NodeSpec[]): string[] {
  return specs.flatMap((spec) => [...(spec.moveId ? [spec.moveId] : []), ...collectMoves(spec.children ?? [])]);
}

/**
 * One insert's bookkeeping for instances whose main comes in the same insert: `mains` holds a new id, chosen up
 * front, for every node of every copied main (by its spec's sourceId), so instances made before their main can
 * point at it; `taken` the sourceIds already given out; `pending` the instances to check once all exist.
 */
type Batch = { mains: Map<string, string>; taken: Set<string>; pending: { id: string; ref: string }[] };

function reserveMains(specs: NodeSpec[]): Map<string, string> {
  const ids = new Map<string, string>();
  const reserve = (spec: NodeSpec) => {
    if (spec.sourceId && !ids.has(spec.sourceId)) ids.set(spec.sourceId, newId());
    for (const child of spec.children ?? []) reserve(child);
  };
  const visit = (spec: NodeSpec) => {
    if (spec.component && spec.sourceId) reserve(spec);
    for (const child of spec.children ?? []) visit(child);
    for (const content of Object.values(spec.instance?.slots ?? {})) for (const child of content) visit(child);
  };
  for (const spec of specs) visit(spec);
  return ids;
}

export function parentKey(parentId: string | null, pageId: string): string {
  return parentId ?? `page:${pageId}`;
}

export function cleanTokenName(name: string): string {
  return name
    .trim()
    .replace(/^-+/, "")
    .replace(/[^\w-]+/g, "-")
    .toLowerCase();
}

/** A text spec's words as runs: its formatted runs when it has them, else its plain text. */
function specRuns(spec: NodeSpec): TextRun[] {
  if (spec.runs) return mergeRuns(spec.runs);
  return spec.text ? [{ text: spec.text }] : [];
}

function defaultName(spec: NodeSpec): string {
  if (spec.type === "text") {
    const text = (spec.runs ? runsText(spec.runs) : (spec.text ?? "")).replace(/\s+/g, " ").trim();
    return text || "Text";
  }
  const names: Record<NodeType, string> = {
    frame: "Frame",
    rectangle: "Rectangle",
    text: "Text",
    svg: "SVG",
    shape: "Shape",
  };
  return names[spec.type];
}

/** What an instance's or a breakpoint's root draws under its own styles and fields. */
type LinkedUnder = { styles: Styles; transform?: Transform; scene3d?: Scene3d };

/** Whether a main's fields set one to something other than its default. */
function setsField(fields: Record<string, unknown> | undefined, field: string, defaults: Record<string, unknown>) {
  const value = fields?.[field];
  return value !== undefined && JSON.stringify(value) !== JSON.stringify(defaults[field]);
}

/**
 * The transform CSS in a style map (or a layer's style overrides) the fields take: values they can say, and with
 * `removals`, "" too (on an instance with no fields yet, a removal written before they existed, which took the
 * main's whole transform off). Null when there is none.
 */
function legacyTransformCss(own: Styles, frame: boolean, removals: boolean): Styles | null {
  const out: Styles = {};
  for (const [key, value] of Object.entries(own)) {
    if (
      value === ""
        ? removals && liftTransformStyles({ [key]: "" }, frame).styles[key] === null
        : hasLiftableStyles({ [key]: value }, frame)
    )
      out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/** Whether a stored node draws its layers from another: an instance (from its main) or a breakpoint (its base). */
function isLinkedMap(map: YNode): boolean {
  return typeof map.get("componentId") === "string" || typeof map.get("breakpointOf") === "string";
}

export function readNode(id: string, map: YNode): NodeData {
  const styles = map.get("styles") as Y.Map<string> | undefined;
  const node: NodeData = {
    id,
    type: map.get("type") as NodeType,
    parentId: (map.get("parentId") as string | null) ?? null,
    pageId: map.get("pageId") as string,
    index: (map.get("index") as string) ?? "",
    name: (map.get("name") as string) ?? "",
    styles: styles ? (styles.toJSON() as Styles) : {},
    locked: !!map.get("locked"),
    hidden: !!map.get("hidden"),
  };
  const text = map.get("text");
  if (typeof text === "string") node.text = text;
  else if (text instanceof Y.Text) {
    const runs = yTextRuns(text, map.get("lastBlock"));
    node.text = runsText(runs);
    const rich = richRuns(runs);
    if (rich) node.runs = rich;
  }
  const svg = map.get("svg");
  if (typeof svg === "string") node.svg = svg;
  const vector = map.get("vector") as VectorNetwork | undefined;
  if (vector && typeof vector === "object" && Array.isArray(vector.vertices) && Array.isArray(vector.segments)) {
    node.vector = cloneVectorNetwork(vector);
  }
  const textStyle = map.get("textStyle");
  if (typeof textStyle === "string" && textStyle) node.textStyle = textStyle;
  const constraints = map.get("constraints") as Constraints | undefined;
  if (constraints && typeof constraints === "object") node.constraints = { ...constraints };
  const guides = map.get("guides") as LayoutGuide[] | undefined;
  if (Array.isArray(guides) && guides.length) node.guides = guides.map((guide) => ({ ...guide }));
  const themeMode = map.get("themeMode");
  if (themeMode === "light" || themeMode === "dark") node.themeMode = themeMode;
  const exports = map.get("exports") as ExportSetting[] | undefined;
  if (Array.isArray(exports) && exports.length) node.exports = exports.map((setting) => ({ ...setting }));
  const component = map.get("component") as ComponentDef | undefined;
  if (component && typeof component === "object") node.component = structuredClone(component);
  const componentSet = map.get("componentSet") as ComponentSetDef | undefined;
  if (componentSet && typeof componentSet === "object") node.componentSet = { ...componentSet };
  const slot = map.get("slot") as SlotDef | undefined;
  if (slot && typeof slot === "object") node.slot = { ...slot };
  const slotOf = map.get("slotOf");
  if (typeof slotOf === "string") node.slotOf = slotOf;
  const breakpointFrom = map.get("breakpointFrom");
  if (typeof breakpointFrom === "number") node.breakpointFrom = breakpointFrom;
  const componentId = map.get("componentId");
  const breakpointOf = map.get("breakpointOf");
  if (typeof componentId === "string" || typeof breakpointOf === "string") {
    const overrides = map.get("overrides");
    const entries =
      overrides instanceof Y.Map
        ? (overrides.entries() as Iterable<[string, unknown]>)
        : Object.entries((overrides as Record<string, unknown> | undefined) ?? {});
    if (typeof componentId === "string") node.instance = { componentId, overrides: readOverrides(entries) };
    else node.breakpoint = { baseId: breakpointOf as string, overrides: readOverrides(entries) };
  }
  const group = map.get("boolean") as BooleanGroup | undefined;
  if (group && typeof group === "object" && isBooleanOp(group.op)) node.boolean = { ...group };
  const shader = map.get("shader") as ShaderFill | false | undefined;
  if (shader && typeof shader === "object" && typeof shader.shader === "string") node.shader = copyShader(shader);
  else if (shader === false && node.instance) node.instance.noShader = true;
  copyPrototypeFields(node, (key) => map.get(key));
  const video = map.get("video") as VideoFill | false | undefined;
  if (video && typeof video === "object" && typeof video.src === "string") node.video = copyVideoFill(video);
  else if (video === false && node.instance) node.instance.noVideo = true;
  const embed = map.get("embed");
  if (isEmbedValue(embed)) node.embed = copyEmbed(embed);
  else if (embed === false && node.instance) node.instance.noEmbed = true;
  const icon = map.get("icon");
  if (isIconRef(icon)) node.icon = copyIconRef(icon);
  const semantics = map.get("semantics") as Semantics | undefined;
  if (semantics && typeof semantics === "object") node.semantics = { ...semantics };
  const seo = map.get("seo") as PageSeo | undefined;
  if (seo && typeof seo === "object") node.seo = structuredClone(seo);
  // Kept with defaults: on an instance, a field at its default undoes the main's (components.ts).
  const transform = normalizeTransform(map.get("transform"), true);
  if (transform) node.transform = transform;
  const scene3d = normalizeScene3d(map.get("scene3d"), true);
  if (scene3d) node.scene3d = scene3d;
  // An instance keeps an empty list (it takes its main's animations off); anything else drops it.
  const animation = readAnimations(map.get("animation"));
  if (animation && (animation.length || node.instance || node.breakpoint)) node.animation = animation;
  return node;
}

/** Copies a node's prototype fields (prototype-model.ts) from wherever `read` finds them, as fresh values. */
function copyPrototypeFields(into: NodeData | NodeSpec, read: (key: (typeof PROTOTYPE_KEYS)[number]) => unknown) {
  for (const key of PROTOTYPE_KEYS) {
    const value = read(key);
    if (value && typeof value === "object" && (!Array.isArray(value) || value.length))
      (into as Record<string, unknown>)[key] = structuredClone(value);
  }
}

/** A deep copy, so a fill read from (or written to) the doc never shares arrays with the caller. */
function copyShader(shader: ShaderFill): ShaderFill {
  const params: ShaderFill["params"] = {};
  for (const [key, value] of Object.entries(shader.params ?? {}))
    params[key] = Array.isArray(value) ? [...value] : value;
  const copy: ShaderFill = { shader: shader.shader, params };
  if (shader.points?.length) copy.points = shader.points.map(([x, y]) => [x, y]);
  if (shader.processed) copy.processed = shader.processed;
  if (shader.position) copy.position = shader.position;
  if (shader.overVideo) copy.overVideo = true;
  return copy;
}

/** The first key for a new child list; exported for callers that build nodes by hand. */
export const firstIndex = () => generateKeyBetween(null, null);
