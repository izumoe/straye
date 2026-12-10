import type { LibraryCopy } from "@straye/doc";

// A published library version as stored: a file's components and tokens, plain JSON under libraries/<fileId>/
// (libraries.ts publish), written once and never changed.

/** A library is components and tokens, never images: a few MB is far more than any real one needs. */
export const MAX_LIBRARY_BYTES = 8 * 1024 * 1024;

export type StoredLibrary = Pick<LibraryCopy, "nodes" | "tokens">;

export function isStoredLibrary(value: unknown): value is StoredLibrary {
  const copy = value as Partial<StoredLibrary> | null;
  return (
    !!copy &&
    Array.isArray(copy.nodes) &&
    Array.isArray(copy.tokens) &&
    copy.nodes.every((node) => typeof node?.id === "string" && typeof node.type === "string" && !!node.styles)
  );
}

/**
 * Components as people count them, the way Publish and Assets list them: a set of variants is one, as is each main
 * outside a set.
 */
export function countComponents(nodes: StoredLibrary["nodes"]): number {
  const sets = new Set(nodes.filter((node) => node.componentSet).map((node) => node.id));
  return sets.size + nodes.filter((node) => node.component && !(node.parentId && sets.has(node.parentId))).length;
}
