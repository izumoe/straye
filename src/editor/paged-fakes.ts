import { CanvasDoc, ShellDoc } from "@straye/doc";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { Awareness } from "y-protocols/awareness";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";
import type { SyncStatus } from "~/lib/sync/hocuspocus-connect";
import type { Connection, Local, PagedConnect, Target } from "./paged-room";

// Rooms for tests of a paged file in the browser (paged-room.test.ts, store-paged.test.ts): a fake server holding
// each room's doc, sockets that sync a browser's doc with it through y-protocols in memory, and IndexedDB copies kept
// as docs of their own. Nothing here runs in the app.

const roomName = (target: Target) => (target.kind === "shell" ? "shell" : `page:${target.pageId}`);

/** Exchanges one y-protocols sync message from `from` into `to`, and returns the reply (empty when none). */
function deliver(message: Uint8Array, to: Y.Doc, origin: unknown): { reply: Uint8Array | null; step2: boolean } {
  const decoder = decoding.createDecoder(message);
  const encoder = encoding.createEncoder();
  const type = sync.readSyncMessage(decoder, encoder, to, origin);
  return {
    reply: encoding.length(encoder) > 0 ? encoding.toUint8Array(encoder) : null,
    step2: type === sync.messageYjsSyncStep2,
  };
}

function stepOne(doc: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  sync.writeSyncStep1(encoder, doc);
  return encoding.toUint8Array(encoder);
}

function update(change: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  sync.writeUpdate(encoder, change);
  return encoding.toUint8Array(encoder);
}

export class FakeConnection implements Connection {
  status: SyncStatus = "connecting";
  synced = false;
  refused: string | null = null;
  /** Set by a test to say this page holds edits its room hasn't had yet (convex-connect.ts unsent). */
  unsent = false;
  destroyed = false;
  private listeners = new Set<() => void>();
  private unlink: (() => void) | null = null;

  constructor(
    readonly server: FakeServer,
    readonly ydoc: Y.Doc,
    readonly target: Target,
    readonly options: { awareness?: Awareness; refused: (reason: string) => void },
  ) {
    if (server.online) queueMicrotask(() => this.open());
  }

  get room(): Y.Doc {
    return this.server.room(roomName(this.target));
  }

  /** The socket opens: the two sync steps both ways, then every update either side makes. */
  open() {
    if (this.destroyed || this.unlink) return;
    const room = this.room;
    this.status = "connected";
    const fromServer = deliver(stepOne(this.ydoc), room, this);
    if (fromServer.reply) deliver(fromServer.reply, this.ydoc, this);
    const fromClient = deliver(stepOne(room), this.ydoc, this);
    if (fromClient.reply) deliver(fromClient.reply, room, this);
    this.synced = true;
    const up = (change: Uint8Array, origin: unknown) => {
      if (origin !== this) deliver(update(change), room, this);
    };
    const down = (change: Uint8Array, origin: unknown) => {
      if (origin !== this) deliver(update(change), this.ydoc, this);
    };
    this.ydoc.on("update", up);
    room.on("update", down);
    this.unlink = () => {
      this.ydoc.off("update", up);
      room.off("update", down);
    };
    this.emit();
  }

  close() {
    this.unlink?.();
    this.unlink = null;
    this.status = "offline";
    this.emit();
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  async renew() {}

  /** The page's unsent edits went up (or more were made): tells the paged room, as a connection would. */
  setUnsent(unsent: boolean) {
    this.unsent = unsent;
    this.emit();
  }

  destroy() {
    this.destroyed = true;
    this.unlink?.();
    this.unlink = null;
    this.listeners.clear();
  }
}

/** A doc's IndexedDB copy: loads what was stored, then stores every update. */
export class FakeLocal implements Local {
  readonly whenSynced: Promise<unknown>;
  private stop: () => void = () => {};

  constructor(
    readonly server: FakeServer,
    readonly name: string,
    readonly ydoc: Y.Doc,
  ) {
    this.whenSynced = Promise.resolve().then(() => {
      const stored = server.stores.get(name);
      if (stored) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(stored), this);
      const keep = (change: Uint8Array) => {
        let copy = server.stores.get(name);
        if (!copy) {
          copy = new Y.Doc();
          server.stores.set(name, copy);
        }
        Y.applyUpdate(copy, change);
      };
      ydoc.on("update", keep);
      this.stop = () => ydoc.off("update", keep);
    });
  }

  async destroy() {
    this.stop();
  }

  async clearData() {
    this.stop();
    this.server.stores.delete(this.name);
  }
}

export class FakeServer {
  readonly rooms = new Map<string, Y.Doc>();
  readonly sockets: FakeConnection[] = [];
  /** IndexedDB databases, by name. */
  readonly stores = new Map<string, Y.Doc>();
  readonly forgotten: string[] = [];
  /** Sockets open as soon as they are made. Off, they wait for open(). */
  online = true;
  /** Whether page states load over HTTP; follows `online` unless set. */
  httpOnline: boolean | null = null;
  /** Pages whose state was asked for over HTTP, in order. */
  readonly stateRequests: string[] = [];

  room(name: string): Y.Doc {
    let doc = this.rooms.get(name);
    if (!doc) {
      doc = new Y.Doc();
      this.rooms.set(name, doc);
    }
    return doc;
  }

  /** The server's shell. */
  shell(): ShellDoc {
    return new ShellDoc(this.room("shell"));
  }

  /** A page doc on the server, written as a page's room would. */
  page(pageId: string): CanvasDoc {
    return new CanvasDoc(this.room(`page:${pageId}`), { shell: this.shell(), pageId, origin: "server" });
  }

  /** Sockets still connected (or connecting) to a room. */
  live(target: Target): FakeConnection[] {
    return this.sockets.filter((socket) => !socket.destroyed && roomName(socket.target) === roomName(target));
  }

  connect(): PagedConnect {
    return {
      socket: (ydoc, target, options) => {
        const socket = new FakeConnection(this, ydoc, target, options);
        this.sockets.push(socket);
        return socket;
      },
      local: (name, ydoc) => new FakeLocal(this, name, ydoc),
      forget: async (name) => {
        this.forgotten.push(name);
        this.stores.delete(name);
      },
      state: async (pageId) => {
        this.stateRequests.push(pageId);
        if (!(this.httpOnline ?? this.online)) throw new Error("offline");
        return Y.encodeStateAsUpdate(this.room(`page:${pageId}`));
      },
    };
  }
}

/** A server holding a file of `pages` pages (ids p1, p2, ...), each with one frame named after it. */
export function fileOnServer(pages = 3): FakeServer {
  const server = new FakeServer();
  const shell = server.shell();
  const writer = new CanvasDoc(new Y.Doc(), { shell, origin: "server" });
  for (let i = 1; i <= pages; i++) writer.createPage(`Page ${i}`, { id: `p${i}` });
  for (let i = 1; i <= pages; i++) {
    const page = server.page(`p${i}`);
    page.insertSpecs([{ type: "frame", name: `Frame ${i}`, styles: { width: 100, height: 100 } }], {
      parentId: null,
      pageId: `p${i}`,
    });
    shell.pageMetaMap.set(`p${i}`, { frames: [], fonts: [], usage: {}, nodeCount: 1, rev: 0 });
  }
  return server;
}

/** Lets queued microtasks and promise callbacks run. */
export const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
