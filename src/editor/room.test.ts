// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { Id } from "~/lib/api";
import { type Room, useRoom } from "./room";

vi.mock("@straye/doc", async () => ({ ShellDoc: (await import("../../packages/doc/src/shell")).ShellDoc }));

const mocks = vi.hoisted(() => ({
  pass: null as null | ((pass: { token: string; expiresAt: number; role: "editor" }) => void),
  asked: 0,
  sockets: [] as { doc: string; destroyed: boolean }[],
  stores: [] as string[],
  cleared: [] as string[],
}));

const memberPass = vi.hoisted(() => () => {
  mocks.asked++;
  return new Promise<{ token: string; expiresAt: number; role: "editor" }>((resolve) => {
    mocks.pass = resolve;
  });
});

vi.mock("~/lib/live", () => ({
  useAction: () => memberPass,
}));

vi.mock("y-indexeddb", () => ({
  IndexeddbPersistence: class {
    whenSynced = Promise.resolve();
    constructor(name: string) {
      mocks.stores.push(name);
    }
    async destroy() {}
    async clearData() {}
  },
  clearDocument: async (name: string) => {
    mocks.cleared.push(name);
  },
}));

vi.mock("~/lib/sync/hocuspocus-connect", () => ({
  hocuspocusConnect: () => ({
    socket(doc: Y.Doc, target: { kind: "shell" } | { kind: "page"; pageId: string }) {
      const name = target.kind === "shell" ? "shell" : target.pageId;
      const record = { doc: name, destroyed: false };
      mocks.sockets.push(record);
      const listeners = new Set<() => void>();
      if (name === "shell") {
        queueMicrotask(() => {
          const page = new Y.Map<string>();
          page.set("id", "p1");
          page.set("name", "Page 1");
          page.set("background", "");
          doc.getArray("pages").push([page]);
          for (const listener of listeners) listener();
        });
      }
      return {
        status: "connected" as const,
        synced: true,
        refused: null,
        subscribe(listener: () => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async renew() {},
        destroy() {
          record.destroyed = true;
        },
      };
    },
    local: (name: string) => {
      mocks.stores.push(name);
      return {
        whenSynced: Promise.resolve(),
        destroy: async () => {},
        clearData: async () => {},
      };
    },
    forget: async (name: string) => {
      mocks.cleared.push(name);
    },
  }),
}));

let host: HTMLDivElement;
let root: Root;
let room: Room | null = null;

function Harness() {
  room = useRoom("f1" as Id<"files">);
  return null;
}

async function mount() {
  await act(async () => {
    root.render(createElement(Harness));
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const live = () => mocks.sockets.filter((socket) => !socket.destroyed).map((socket) => socket.doc);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.pass = null;
  mocks.asked = 0;
  mocks.sockets = [];
  mocks.stores = [];
  mocks.cleared = [];
  room = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("useRoom", () => {
  it("opens a file's shell and its first page", async () => {
    await mount();
    expect(mocks.stores).toEqual(["straye-shell-f1", "straye-page-f1-p1"]);
    expect(live()).toEqual(["shell", "p1"]);
    expect(room?.ready).toBe(true);
    expect(room?.synced).toBe(true);
    expect(room?.status).toBe("connected");
    expect(room?.ydoc).toBe(room?.paged?.shell.ydoc);
    expect(room?.awareness?.doc).toBe(room?.paged?.shell.ydoc);
    expect(mocks.cleared).toEqual([]);
  });
});
