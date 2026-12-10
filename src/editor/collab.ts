import { isManifest, isSnapshot, type PageSnapshot, type Snapshot, type VersionManifest } from "@straye/doc";
import { createContext, useContext, useSyncExternalStore } from "react";
import { api } from "~/lib/api";
import { callRpc, RpcError } from "~/lib/rpc";

export type SidePanel = "inspector" | "comments" | "history";

export type VersionPreview = {
  versionId: string;
  key: string;
  title: string;
  when: string;
  snapshot: Snapshot | VersionManifest;
};

export type CommentDraft = {
  pageId: string;
  nodeId: string | null;
  offset: { x: number; y: number };
  x: number;
  y: number;
};

export type CollabView = {
  panel: SidePanel;
  preview: VersionPreview | null;
  thread: string | null;
  draft: CommentDraft | null;
  showResolved: boolean;
  sharing: boolean;
  naming: boolean;
};

type Listener = () => void;

export class Collab {
  view: CollabView = {
    panel: "inspector",
    preview: null,
    thread: null,
    draft: null,
    showResolved: false,
    sharing: false,
    naming: false,
  };
  private listeners = new Set<Listener>();

  constructor(
    readonly fileId: string,
    /** A current room pass for this file (used when reading versions via public share link). */
    readonly pass: () => Promise<{ token: string; role: "admin" | "editor" | "viewer" }>,
    /** Signed-in members get comments, sharing and version history; anonymous link visitors don't. */
    readonly member: boolean = true,
    /** A guest: comments and history, but no sharing, libraries or agents. */
    readonly guest: boolean = false,
  ) {}

  get teamMember(): boolean {
    return this.member && !this.guest;
  }

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<CollabView>) {
    this.view = { ...this.view, ...patch };
    for (const listener of this.listeners) listener();
  }

  togglePanel(panel: SidePanel) {
    this.set({ panel: this.view.panel === panel ? "inspector" : panel });
  }

  private async readVersion(key: string, pageId?: string): Promise<{ ok: boolean; body: unknown }> {
    const { token } = await this.pass().catch(() => ({ token: "" }));
    const query = new URLSearchParams({ key, ...(pageId ? { page: pageId } : {}) });
    const response = await fetch(`/docs/version?${query}`, {
      credentials: "include",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return { ok: response.ok, body: (await response.json().catch(() => null)) as unknown };
  }

  async loadVersion(key: string): Promise<Snapshot | VersionManifest> {
    const { ok, body } = await this.readVersion(key);
    if (!ok || !(isSnapshot(body) || isManifest(body))) {
      throw new Error((body as { error?: string } | null)?.error ?? "That version couldn't be opened.");
    }
    return body;
  }

  async loadVersionPage(key: string, pageId: string): Promise<PageSnapshot> {
    const { ok, body } = await this.readVersion(key, pageId);
    const page = body as PageSnapshot | { error?: string } | null;
    if (!ok || !page || !("nodes" in page) || !Array.isArray(page.nodes)) {
      throw new Error((page as { error?: string } | null)?.error ?? "That page of the version couldn't be opened.");
    }
    return page;
  }

  async restoreOnServer(key: string): Promise<{ pages: string[]; missing: string[] }> {
    if (!this.member) throw new Error("Versions can't be changed from here.");
    try {
      return await callRpc(api.docOps.restore, { fileId: this.fileId, key });
    } catch (error) {
      throw new Error(saidBy(error) ?? "Restoring didn't go through.");
    }
  }

  async nameVersion(name: string): Promise<void> {
    if (!this.member) throw new Error("Versions can't be changed from here.");
    try {
      await callRpc(api.docOps.nameVersion, { fileId: this.fileId, name });
    } catch (error) {
      throw new Error(saidBy(error) ?? "Saving the version didn't go through.");
    }
  }
}

function saidBy(error: unknown): string | null {
  if (error instanceof RpcError) return error.message || null;
  return null;
}

export const CollabContext = createContext<Collab | null>(null);

export function useCollab(): Collab {
  const collab = useContext(CollabContext);
  if (!collab) throw new Error("useCollab() needs a <CollabContext> above it.");
  return collab;
}

export function useCollabView<T>(pick: (view: CollabView) => T): T {
  const collab = useCollab();
  return useSyncExternalStore(
    collab.subscribe,
    () => pick(collab.view),
    () => pick(collab.view),
  );
}
