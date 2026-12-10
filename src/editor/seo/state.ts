import { baseOf } from "@straye/doc";
import { useSyncExternalStore } from "react";
import { type EditorStore, useEditor } from "../store";

// The SEO dialog's own state, kept beside the editor's (one per EditorStore).

export type SeoTab = "search" | "social" | "data";

export type SeoView = {
  /** The page SEO dialog: the top-level frame it edits, and its tab. */
  dialog: { frameId: string; tab: SeoTab } | null;
};

const INITIAL: SeoView = { dialog: null };

export class SeoState {
  view: SeoView = INITIAL;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<SeoView>) {
    const next = { ...this.view, ...patch };
    if ((Object.keys(patch) as (keyof SeoView)[]).every((key) => this.view[key] === next[key])) return;
    this.view = next;
    for (const listener of this.listeners) listener();
  }
}

const states = new WeakMap<EditorStore, SeoState>();

export function seoState(store: EditorStore): SeoState {
  let state = states.get(store);
  if (!state) {
    state = new SeoState();
    states.set(store, state);
  }
  return state;
}

export function useSeo<T>(pick: (view: SeoView) => T): T {
  const state = seoState(useEditor());
  return useSyncExternalStore(
    state.subscribe,
    () => pick(state.view),
    () => pick(state.view),
  );
}

/** Opens the page SEO dialog for the page (top-level frame) holding `id`. */
export function openPageSeo(store: EditorStore, id: string, tab: SeoTab = "search") {
  // A breakpoint's page is its base design's (one page at every width).
  const frameId = baseOf(store.doc, store.path(id)[0] ?? id);
  seoState(store).set({ dialog: { frameId, tab } });
}
