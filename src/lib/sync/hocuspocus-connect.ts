import { HocuspocusProvider, HocuspocusProviderWebsocket, WebSocketStatus } from "@hocuspocus/provider";
import { clearDocument, IndexeddbPersistence } from "y-indexeddb";
import type { Connection, PagedConnect } from "~/editor/paged-room";

export type SyncStatus = "connecting" | "connected" | "offline";

export interface HocuspocusConnectOptions {
  fileId: string;
  url?: string;
  token?: string | (() => string) | (() => Promise<string>) | null;
  WebSocketPolyfill?: unknown;
}

function defaultWsUrl(): string {
  if (typeof window === "undefined") return "ws://127.0.0.1:3001/ws";
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

function mapStatus(status: WebSocketStatus): SyncStatus {
  if (status === WebSocketStatus.Connected) return "connected";
  if (status === WebSocketStatus.Connecting) return "connecting";
  return "offline";
}

export function hocuspocusConnect(options: HocuspocusConnectOptions): PagedConnect {
  let sharedSocket: HocuspocusProviderWebsocket | null = null;
  let activeConnections = 0;

  function acquireSocket(): HocuspocusProviderWebsocket {
    if (!sharedSocket) {
      sharedSocket = new HocuspocusProviderWebsocket({
        url: options.url ?? defaultWsUrl(),
        ...(options.WebSocketPolyfill ? { WebSocketPolyfill: options.WebSocketPolyfill } : {}),
      });
    }
    activeConnections += 1;
    return sharedSocket;
  }

  function releaseSocket(): void {
    activeConnections = Math.max(0, activeConnections - 1);
    if (activeConnections === 0 && sharedSocket) {
      sharedSocket.destroy();
      sharedSocket = null;
    }
  }

  return {
    socket(ydoc, target, { awareness, refused }) {
      const documentName =
        target.kind === "shell" ? `file:${options.fileId}:shell` : `file:${options.fileId}:page:${target.pageId}`;
      const socket = acquireSocket();
      const listeners = new Set<() => void>();
      let status: SyncStatus = "connecting";
      let synced = false;
      let refusedReason: string | null = null;
      let destroyed = false;

      const notify = () => {
        for (const listener of listeners) listener();
      };

      const provider = new HocuspocusProvider({
        name: documentName,
        document: ydoc,
        websocketProvider: socket,
        awareness: awareness ?? null,
        token: options.token ?? "",
        onStatus: ({ status: next }) => {
          const mapped = refusedReason ? "offline" : mapStatus(next);
          if (status !== mapped) {
            status = mapped;
            notify();
          }
        },
        onSynced: ({ state }) => {
          if (state && !synced) {
            synced = true;
            status = "connected";
            notify();
          }
        },
        onAuthenticationFailed: ({ reason }) => {
          refusedReason = reason || "Access refused.";
          status = "offline";
          notify();
          refused(refusedReason);
        },
      });

      provider.attach();

      const connection: Connection = {
        get status() {
          return status;
        },
        get synced() {
          return synced;
        },
        get refused() {
          return refusedReason;
        },
        unsent: false,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        async renew() {
          if (destroyed) return;
          refusedReason = null;
          provider.detach();
          provider.attach();
        },
        destroy() {
          if (destroyed) return;
          destroyed = true;
          listeners.clear();
          provider.destroy();
          releaseSocket();
        },
      };

      return connection;
    },

    local: (name, ydoc) => new IndexeddbPersistence(name, ydoc),
    forget: (name) => clearDocument(name),
  };
}
