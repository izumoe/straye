import { ShellDoc } from "@straye/doc";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import type { SyncStatus } from "~/lib/sync/hocuspocus-connect";

// A file stored per page (packages/doc shell.ts), in the browser: the shell's doc over its own socket (pages,
// tokens, libraries, the index of mains, each page's meta, and everyone's presence), and one doc per open page over
// that page's socket. Each doc is kept in IndexedDB as a whole-file doc is (room.ts), so a reload paints at once and
// offline edits survive. Up to PAGE_CONNECTIONS pages stay connected, least recently used going first, so switching
// back to a page is instant.
//
// A page never opened in this browser loads over HTTP first (`state`), not its socket: each socket needs a fresh
// connection, browsers open those one at a time per host, and that made every switch wait a second or more. Once the
// file is ready the pages next to the open one (WARM_NEIGHBOURS either side) are fetched in the background, again
// whenever another page opens, and a hovered page is fetched ahead of the click, so opening a page usually applies
// state already here. Its socket then catches up on anything newer. Fetching every page of a big file at once cost
// each of their rooms a load for pages nobody may open.
//
// A page with edits its room may not have yet (made offline, or while its socket was reconnecting) is never one of
// the pages let go: its socket is what sends them, and a page let go sends nothing until it is opened again.
//
// Framework free: room.ts makes the sockets and the IndexedDB stores (RoomProvider, y-indexeddb), tests make fakes.

/** Pages kept connected, the open one included. */
export const PAGE_CONNECTIONS = 3;
/** Hovered pages whose docs are built ahead of the click, newest kept. */
export const HYDRATED_PAGES = 2;
/** Page states fetched at once while warming the file. */
export const WARM_CONCURRENCY = 4;
/** How long after the file is ready warming starts, leaving the open page's own loading alone. */
export const WARM_DELAY_MS = 300;
/** Pages fetched ahead on each side of the open one. */
export const WARM_NEIGHBOURS = 2;
/** The origin of a page state applied from HTTP (`state`), not from IndexedDB or the page's socket. */
export const SEED_ORIGIN = Symbol("page-seed");

/** A file's shell state and some of its pages' states, each as one update (warm-file.ts). */
export type WarmState = { shell: Uint8Array; pages: Map<string, Uint8Array> };

/** A socket to one room: RoomProvider's surface. */
export type Connection = {
  status: SyncStatus;
  synced: boolean;
  refused: string | null;
  /** Edits made here may not have reached the room yet (convex-connect.ts). */
  unsent?: boolean;
  subscribe(listener: () => void): () => void;
  renew(): Promise<void>;
  destroy(): void;
};

/** A doc's copy in IndexedDB: y-indexeddb's surface. */
export type Local = { whenSynced: Promise<unknown>; destroy(): Promise<void>; clearData(): Promise<void> };

export type Target = { kind: "shell" } | { kind: "page"; pageId: string };

export type PagedConnect = {
  /** The shell's socket (with presence) or a page's. `refused` says the room dropped a change this browser made. */
  socket(
    ydoc: Y.Doc,
    target: Target,
    options: {
      awareness?: Awareness;
      refused: (reason: string) => void;
      /** The doc's IndexedDB copy loading, which the socket waits for (briefly) before it connects. */
      local?: Promise<unknown>;
    },
  ): Connection;
  local(name: string, ydoc: Y.Doc): Local;
  /**
   * A page's whole state as one update, over HTTP; null when it can't be had. Without it pages load by socket.
   * `signal` aborts it when the file closes.
   */
  state?(pageId: string, signal?: AbortSignal): Promise<Uint8Array | null>;
  /** Deletes an IndexedDB database. */
  forget(name: string): Promise<void>;
};

/** IndexedDB names: the shell's and a page's. */
export const shellStore = (fileId: string) => `straye-shell-${fileId}`;
export const pageStore = (fileId: string, pageId: string) => `straye-page-${fileId}-${pageId}`;

type PageEntry = {
  pageId: string;
  ydoc: Y.Doc;
  connection: Connection;
  local: Local;
  localLoaded: boolean;
  /** Its state arrived over HTTP (`state`), ahead of the socket. */
  seeded: boolean;
  /** Bumped on each use, for the LRU. */
  used: number;
  off: () => void;
};

/** What the editor's store reads to show and swap pages (store.ts). */
export interface PageSource {
  readonly shell: ShellDoc;
  /** The page whose doc the editor shows. */
  readonly current: string | null;
  /** Makes `pageId` the open page, connecting it if it isn't. */
  open(pageId: string): void;
  /** Connects a page ahead of opening it. */
  preload(pageId: string): void;
  /** A page's doc once it has loaded (from IndexedDB or its room), else null. */
  page(pageId: string): Y.Doc | null;
  /** Resolves with a page's doc once it has loaded, connecting it if needed (moving layers to it, duplicating it). */
  load(pageId: string): Promise<Y.Doc>;
  /** The pages connected now. */
  pageIds(): string[];
  subscribe(listener: () => void): () => void;
}

export class PagedRoom implements PageSource {
  readonly shell: ShellDoc;
  current: string | null = null;

  private readonly shellConnection: Connection;
  private readonly shellLocal: Local;
  private shellLocalLoaded = false;
  /** The shell's state came from a warmed copy (options.warm), with pages in it. */
  private shellSeeded = false;
  private readonly pages = new Map<string, PageEntry>();
  private readonly listeners = new Set<() => void>();
  private clock = 0;
  private everReady = false;
  /** States fetched for pages not connected yet, applied when they open. */
  private readonly seeds = new Map<string, Uint8Array>();
  /** Docs already built from a seed for hovered pages, so the click only swaps them in. */
  private readonly hydrated = new Map<string, Y.Doc>();
  private readonly fetching = new Map<string, Promise<void>>();
  private warmTimer: ReturnType<typeof setTimeout> | null = null;
  /** The open page the last warming was around; warming runs again when another page opens. */
  private warmedFor: string | null = null;
  /** Aborts page state requests still running when the file closes. */
  private readonly aborts = new AbortController();
  private destroyed = false;
  private readonly offShell: () => void;

  constructor(
    readonly fileId: string,
    private readonly connect: PagedConnect,
    private readonly options: {
      /** The shell's doc, when the caller made it (to hang presence on it first). */
      ydoc?: Y.Doc;
      awareness?: Awareness;
      /** The page to open first, when the shell has it. */
      initialPage?: string;
      /** The shell's room dropped a change: the owner starts over from the room's copy (room.ts). */
      onShellRefused?: (reason: string) => void;
      /** A page's room dropped a change: that page was rolled back to the room's copy. */
      onPageRolledBack?: (reason: string) => void;
      /**
       * The shell's and some pages' states, fetched ahead of opening (hovering the file, warm-file.ts): the file
       * shows from them at once, while IndexedDB and the sockets bring anything newer.
       */
      warm?: WarmState | null;
    } = {},
  ) {
    const ydoc = options.ydoc ?? new Y.Doc();
    this.shell = new ShellDoc(ydoc);
    if (options.warm) {
      try {
        Y.applyUpdate(ydoc, options.warm.shell, SEED_ORIGIN);
        this.shellSeeded = this.shell.pagesArray.length > 0;
        for (const [pageId, state] of options.warm.pages) this.seeds.set(pageId, state);
      } catch {
        // A bad copy: IndexedDB and the shell's socket bring the file anyway.
      }
    }
    this.shellLocal = connect.local(shellStore(fileId), ydoc);
    void this.shellLocal.whenSynced.then(() => {
      if (this.destroyed) return;
      this.shellLocalLoaded = true;
      this.changed();
    });
    this.shellConnection = connect.socket(
      ydoc,
      { kind: "shell" },
      {
        ...(options.awareness ? { awareness: options.awareness } : {}),
        refused: (reason) => options.onShellRefused?.(reason),
        local: this.shellLocal.whenSynced,
      },
    );
    const unsubscribe = this.shellConnection.subscribe(() => this.changed());
    // Until a page is open, the first one to arrive opens.
    const onShell = () => {
      if (!this.current) this.changed();
    };
    ydoc.on("update", onShell);
    this.offShell = () => {
      unsubscribe();
      ydoc.off("update", onShell);
    };
    // A warmed shell opens its first page now, from its warmed state when it has one.
    if (this.shellSeeded) this.changed();
  }

  // ---- State, combined over the shell's socket and the open page's ----

  private get openEntry(): PageEntry | null {
    return this.current ? (this.pages.get(this.current) ?? null) : null;
  }

  get status(): SyncStatus {
    const states = [this.shellConnection.status, this.openEntry?.connection.status ?? "connecting"];
    if (states.includes("offline")) return "offline";
    if (states.includes("connecting")) return "connecting";
    return "connected";
  }

  /** The shell's state and the open page's have both arrived from their rooms. */
  get synced(): boolean {
    return this.shellConnection.synced && !!this.openEntry?.connection.synced;
  }

  get refused(): string | null {
    return this.shellConnection.refused ?? this.openEntry?.connection.refused ?? null;
  }

  /** The shell and the open page have loaded, from IndexedDB or their rooms. Stays true once it is. */
  get ready(): boolean {
    if (this.everReady) return true;
    const shellReady =
      this.shellConnection.synced || this.shellSeeded || (this.shellLocalLoaded && this.shell.pagesArray.length > 0);
    this.everReady = shellReady && !!this.current && this.page(this.current) !== null;
    return this.everReady;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    if (this.destroyed) return;
    if (!this.current) {
      const pages = this.shell.pages();
      const first = pages.find((page) => page.id === this.options.initialPage) ?? pages[0];
      const shellReady = this.shellConnection.synced || this.shellLocalLoaded || this.shellSeeded;
      if (first && shellReady) {
        this.open(first.id);
        return;
      }
    }
    if (this.warmTimer === null && this.ready && this.current !== this.warmedFor) {
      this.warmTimer = setTimeout(() => {
        this.warmTimer = null;
        void this.warm();
      }, WARM_DELAY_MS);
    }
    // A page kept past PAGE_CONNECTIONS for its unsent edits goes once they are up.
    if (this.pages.size > PAGE_CONNECTIONS) this.evict();
    for (const listener of this.listeners) listener();
  }

  // ---- Pages ----

  open(pageId: string): void {
    if (this.destroyed) return;
    this.current = pageId;
    this.connectPage(pageId);
    this.changed();
  }

  preload(pageId: string): void {
    if (this.destroyed || this.pages.has(pageId)) return;
    if (!this.shell.pages().some((page) => page.id === pageId)) return;
    // Over HTTP when it can: a socket opened on hover would hold up the socket of the page actually clicked, and
    // make its room load the page for a pointer only passing over it.
    if (this.connect.state) {
      const seed = this.seeds.get(pageId);
      if (seed) this.hydrate(pageId, seed);
      else void this.fetchState(pageId);
      return;
    }
    this.connectPage(pageId);
    this.changed();
  }

  page(pageId: string): Y.Doc | null {
    const entry = this.pages.get(pageId);
    return entry && this.loaded(entry) ? entry.ydoc : null;
  }

  load(pageId: string): Promise<Y.Doc> {
    const ready = this.page(pageId);
    if (ready) {
      this.touch(pageId);
      return Promise.resolve(ready);
    }
    this.connectPage(pageId);
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.destroyed) {
          off();
          reject(new Error("The file closed."));
          return;
        }
        const doc = this.page(pageId);
        if (!doc) return;
        off();
        resolve(doc);
      };
      const off = this.subscribe(check);
      check();
    });
  }

  pageIds(): string[] {
    return [...this.pages.keys()];
  }

  /**
   * A page has loaded once its room's state arrived, or IndexedDB held it: nodes, or nothing for a page the shell
   * says is empty. An empty copy of a page that isn't empty is a page never opened in this browser.
   */
  private loaded(entry: PageEntry): boolean {
    if (entry.connection.synced || entry.seeded) return true;
    if (!entry.localLoaded) return false;
    if (entry.ydoc.getMap("nodes").size > 0) return true;
    return (this.shell.pageMeta(entry.pageId)?.nodeCount ?? 0) === 0;
  }

  private touch(pageId: string) {
    const entry = this.pages.get(pageId);
    if (entry) entry.used = ++this.clock;
  }

  /** Builds a hovered page's doc from its seed now, the slow part of opening it. The seed stays until it opens. */
  private hydrate(pageId: string, seed: Uint8Array) {
    if (this.hydrated.has(pageId)) return;
    const ydoc = new Y.Doc();
    try {
      Y.applyUpdate(ydoc, seed, SEED_ORIGIN);
    } catch {
      ydoc.destroy();
      return;
    }
    this.hydrated.set(pageId, ydoc);
    for (const [id, doc] of this.hydrated) {
      if (this.hydrated.size <= HYDRATED_PAGES) break;
      doc.destroy();
      this.hydrated.delete(id);
    }
  }

  private connectPage(pageId: string) {
    if (this.pages.has(pageId)) {
      this.touch(pageId);
      return;
    }
    const built = this.hydrated.get(pageId);
    this.hydrated.delete(pageId);
    const ydoc = built ?? new Y.Doc();
    const local = this.connect.local(pageStore(this.fileId, pageId), ydoc);
    const connection = this.connect.socket(
      ydoc,
      { kind: "page", pageId },
      { refused: (reason) => this.rollBack(pageId, reason), local: local.whenSynced },
    );
    const entry: PageEntry = {
      pageId,
      ydoc,
      connection,
      local,
      localLoaded: false,
      seeded: !!built,
      used: ++this.clock,
      off: () => {},
    };
    const unsubscribe = connection.subscribe(() => this.changed());
    // A page loading from IndexedDB with nothing stored yet counts once its first nodes arrive.
    const onUpdate = () => {
      if (entry.localLoaded && !connection.synced) this.changed();
    };
    ydoc.on("update", onUpdate);
    entry.off = () => {
      unsubscribe();
      ydoc.off("update", onUpdate);
    };
    void local.whenSynced.then(() => {
      if (this.pages.get(pageId) !== entry) return;
      entry.localLoaded = true;
      this.changed();
    });
    this.pages.set(pageId, entry);
    const seed = this.seeds.get(pageId);
    this.seeds.delete(pageId);
    if (seed) this.seed(entry, seed);
    else if (!built) {
      // Only a page IndexedDB doesn't hold: one it does shows from there, and its socket brings what's newer.
      void local.whenSynced.then(() => {
        if (this.pages.get(pageId) === entry && !this.loaded(entry)) void this.fetchState(pageId);
      });
    }
    this.evict();
  }

  /** Applies a page's state fetched over HTTP to its doc, which shows it now. IndexedDB keeps it from here. */
  private seed(entry: PageEntry, update: Uint8Array) {
    if (entry.seeded || entry.connection.synced) return;
    try {
      Y.applyUpdate(entry.ydoc, update, SEED_ORIGIN);
      entry.seeded = true;
    } catch {
      // A bad body: the socket brings the page anyway.
    }
  }

  /** Fetches a page's state over HTTP, for its doc if it is connected, else for when it opens. Never rejects. */
  private fetchState(pageId: string): Promise<void> {
    const state = this.connect.state;
    if (!state || this.destroyed) return Promise.resolve();
    const known = this.fetching.get(pageId);
    if (known) return known;
    const run = state(pageId, this.aborts.signal)
      .then((update) => {
        if (this.destroyed || !update) return;
        const entry = this.pages.get(pageId);
        if (!entry) {
          this.seeds.set(pageId, update);
          return;
        }
        if (entry.seeded || entry.connection.synced) return;
        this.seed(entry, update);
        this.changed();
      })
      .catch(() => {})
      .finally(() => this.fetching.delete(pageId));
    this.fetching.set(pageId, run);
    return run;
  }

  /**
   * Fetches the pages next to the open one that aren't here yet, nearest first, a few at a time, so the pages either
   * side open from memory. Pages the shell says are empty too: its count can lag the page, and an empty page's state
   * is a few bytes.
   */
  private async warm() {
    if (this.destroyed || !this.connect.state) return;
    this.warmedFor = this.current;
    const ids = this.shell.pages().map((page) => page.id);
    const at = Math.max(0, ids.indexOf(this.current ?? ""));
    const queue = ids
      .map((id, index) => ({ id, distance: Math.abs(index - at) }))
      .filter(({ id, distance }) => distance <= WARM_NEIGHBOURS && !this.pages.has(id))
      .sort((a, b) => a.distance - b.distance)
      .map(({ id }) => id);
    const next = async (): Promise<void> => {
      for (let id = queue.shift(); id !== undefined && !this.destroyed; id = queue.shift())
        if (!this.pages.has(id) && !this.seeds.has(id)) await this.fetchState(id);
    };
    await Promise.all(Array.from({ length: WARM_CONCURRENCY }, next));
  }

  /**
   * Keeps PAGE_CONNECTIONS pages connected: the least recently used go, never the open one, and never one holding
   * edits its room may not have (it stays until its socket has sent them, and goes on the change after).
   */
  private evict() {
    while (this.pages.size > PAGE_CONNECTIONS) {
      // A page refused for good can never send what it holds, and past a few kept back for their edits the oldest
      // goes anyway (its edits wait in IndexedDB for the next time it opens), so a long outage can't pin every page.
      const keptBack = Array.from(this.pages.values()).filter((entry) => entry.connection.unsent).length;
      const holds = (entry: PageEntry) =>
        entry.connection.unsent && !entry.connection.refused && keptBack <= PAGE_CONNECTIONS * 2;
      let oldest: PageEntry | null = null;
      for (const entry of this.pages.values())
        if (entry.pageId !== this.current && !holds(entry) && (!oldest || entry.used < oldest.used)) oldest = entry;
      if (!oldest) return;
      // Its state stays here, so opening it again shows it at once rather than after IndexedDB reads it back.
      if (this.loaded(oldest)) this.seeds.set(oldest.pageId, Y.encodeStateAsUpdate(oldest.ydoc));
      void this.close(oldest);
    }
  }

  /** Disconnects a page. Its IndexedDB copy is closed, or with `clear`, deleted. */
  private close(entry: PageEntry, clear = false): Promise<void> {
    this.pages.delete(entry.pageId);
    entry.off();
    entry.connection.destroy();
    entry.ydoc.destroy();
    return (clear ? entry.local.clearData() : entry.local.destroy()).catch(() => {});
  }

  /** A page's room refused a change: forget this copy of the page, here and in IndexedDB, and load the room's. */
  private rollBack(pageId: string, reason: string) {
    const entry = this.pages.get(pageId);
    if (!entry || this.destroyed) return;
    this.options.onPageRolledBack?.(reason);
    void this.close(entry, true).finally(() => {
      if (this.destroyed || this.pages.has(pageId)) return;
      if (this.current === pageId) this.connectPage(pageId);
      this.changed();
    });
    this.changed();
  }

  /** Sends every socket a fresh pass now (the person's role changed). */
  async renew(): Promise<void> {
    await Promise.all([this.shellConnection.renew(), ...[...this.pages.values()].map((p) => p.connection.renew())]);
  }

  /** Forgets the shell's IndexedDB copy, for starting over from the room's after a refused change. */
  clearShell(): Promise<void> {
    return this.shellLocal.clearData();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.warmTimer !== null) clearTimeout(this.warmTimer);
    this.aborts.abort();
    this.seeds.clear();
    for (const doc of this.hydrated.values()) doc.destroy();
    this.hydrated.clear();
    this.offShell();
    for (const entry of [...this.pages.values()]) void this.close(entry);
    this.shellConnection.destroy();
    void this.shellLocal.destroy().catch(() => {});
    this.listeners.clear();
  }
}
