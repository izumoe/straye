import type { NodeData, Page } from "@straye/doc";

// Search in file (Ctrl F): layer names and text content across every page. Pure, so tests
// cover the matching; the left panel lists the results and jumps to them. A file stored per page (packages/doc
// shell.ts) holds only some pages in the browser: those are searched live, the rest through the shell's index
// (searchPaged).

export type SearchHit = {
  id: string;
  pageId: string;
  name: string;
  /** Null for a hit from a paged file's index, which doesn't say. */
  type: NodeData["type"] | null;
  /** Where the query was found: the layer's name, or (for text layers) what it says. */
  field: "name" | "text";
  /** The words around the hit, split so the hit can be marked. */
  snippet: { before: string; hit: string; after: string };
  /** The top-level frame holding the layer, for context. */
  artboard: string | null;
};

export type SearchGroup = { page: Page; hits: SearchHit[] };

export const SEARCH_LIMIT = 200;

const CONTEXT = 24;

/** The text around the first place `needle` appears (case-insensitive), on one line. */
export function snippetOf(haystack: string, needle: string): SearchHit["snippet"] | null {
  const flat = haystack.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return null;
  const start = Math.max(0, at - CONTEXT);
  const end = Math.min(flat.length, at + needle.length + CONTEXT * 2);
  return {
    before: (start > 0 ? "…" : "") + flat.slice(start, at),
    hit: flat.slice(at, at + needle.length),
    after: flat.slice(at + needle.length, end) + (end < flat.length ? "…" : ""),
  };
}

/**
 * Every layer whose name or text holds the query, grouped by page in page order, each page's hits in the order
 * the layers panel lists them (parents before children). A text layer matching by both its name and its text is
 * reported once, as a text hit.
 */
export function searchFile(
  pages: Page[],
  nodes: Iterable<NodeData>,
  childIds: (parentId: string | null, pageId: string) => string[],
  query: string,
): { groups: SearchGroup[]; total: number } {
  const needle = query.replace(/\s+/g, " ").trim();
  if (!needle) return { groups: [], total: 0 };
  const byId = new Map<string, NodeData>();
  for (const node of nodes) byId.set(node.id, node);
  let total = 0;
  const groups: SearchGroup[] = [];
  for (const page of pages) {
    const hits: SearchHit[] = [];
    const visit = (id: string, artboard: string | null) => {
      const node = byId.get(id);
      if (!node) return;
      const top = artboard ?? (node.type === "frame" ? node.name : null);
      const text = node.type === "text" ? snippetOf(node.text ?? "", needle) : null;
      const name = snippetOf(node.name, needle);
      const hit = text ?? name;
      if (hit) {
        total++;
        if (total <= SEARCH_LIMIT)
          hits.push({
            id,
            pageId: page.id,
            name: node.name,
            type: node.type,
            field: text ? "text" : "name",
            snippet: hit,
            artboard: artboard,
          });
      }
      for (const child of childIds(id, page.id)) visit(child, top);
    };
    for (const id of childIds(null, page.id)) visit(id, null);
    if (hits.length) groups.push({ page, hits });
  }
  return { groups, total };
}

/** A hit from a paged file's index (the Worker's search route): a layer's name and text, on a page. */
export type IndexHit = { nodeId: string; pageId: string; name: string; text: string };

/** A page this browser holds, searched live: its nodes and how they nest. */
export type LoadedPage = {
  pageId: string;
  nodes: Iterable<NodeData>;
  childIds: (parentId: string | null, pageId: string) => string[];
};

/**
 * Counts and replaces matches of `query` in `text`. Replacement is literal (`$&` is not interpreted as a backreference).
 */
export function replaceTextMatches(
  text: string,
  query: string,
  replacement: string,
  matchCase = false,
): { next: string; count: number } {
  if (!query) return { next: text, count: 0 };
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(escaped, matchCase ? "g" : "gi");
  let count = 0;
  const next = text.replace(regex, () => {
    count++;
    return replacement;
  });
  return { next, count };
}

/**
 * Search across a paged file: each loaded page live (current to the keystroke), every other page from the index.
 * A loaded page answers from its doc alone, so its index rows, which run a second or so behind, never add stale or
 * double hits. Groups follow the page order, and the limit counts across both.
 */
export function searchPaged(
  pages: Page[],
  loaded: LoadedPage[],
  index: readonly IndexHit[],
  query: string,
): { groups: SearchGroup[]; total: number } {
  const needle = query.replace(/\s+/g, " ").trim();
  if (!needle) return { groups: [], total: 0 };
  const live = new Map<string, SearchHit[]>();
  let total = 0;
  for (const page of loaded) {
    const own = pages.filter((candidate) => candidate.id === page.pageId);
    const result = searchFile(own, page.nodes, page.childIds, needle);
    total += result.total;
    live.set(page.pageId, result.groups[0]?.hits ?? []);
  }
  const indexed = new Map<string, SearchHit[]>();
  const seen = new Set<string>();
  for (const hit of index) {
    if (live.has(hit.pageId) || seen.has(hit.nodeId)) continue;
    const text = hit.text ? snippetOf(hit.text, needle) : null;
    const snippet = text ?? snippetOf(hit.name, needle);
    if (!snippet) continue;
    seen.add(hit.nodeId);
    total++;
    const list = indexed.get(hit.pageId) ?? [];
    list.push({
      id: hit.nodeId,
      pageId: hit.pageId,
      name: hit.name,
      type: text ? "text" : null,
      field: text ? "text" : "name",
      snippet,
      artboard: null,
    });
    indexed.set(hit.pageId, list);
  }
  const groups: SearchGroup[] = [];
  let shown = 0;
  for (const page of pages) {
    const hits = (live.get(page.id) ?? indexed.get(page.id) ?? []).slice(0, Math.max(0, SEARCH_LIMIT - shown));
    shown += hits.length;
    if (hits.length) groups.push({ page, hits });
  }
  return { groups, total };
}
