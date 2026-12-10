import type { NodeData } from "@straye/doc";
import { cn } from "@straye/ui";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { api } from "~/lib/api";
import { useConvex } from "~/lib/live";
import { FOCUS_SEARCH, revealNode } from "../actions";
import { CloseIcon, FrameIcon, RectangleIcon, SearchIcon, SvgIcon } from "../icons";
import { type IndexHit, type LoadedPage, replaceTextMatches, type SearchHit, searchFile, searchPaged } from "../search";
import { type EditorStore, useEditor, usePages, useView } from "../store";
import { fieldClass } from "./controls";

// Search in file (Ctrl F), in the left panel where the pages and layers were: layer names and text across every
// page, grouped by page. Arrow keys move through the results, Enter (or a click) jumps to one, on its page. A file
// stored per page asks the file's node index in Convex for the pages this browser hasn't loaded (search.ts
// searchPaged, convex/docOpsData.ts search).

/** How long typing settles before a paged file's index is asked. */
const INDEX_WAIT_MS = 250;

/** The node index's hits for a query, for a paged file; empty for a whole-file doc, which searches itself. */
function useIndexHits(store: EditorStore, query: string): IndexHit[] {
  const [found, setFound] = useState<{ query: string; hits: IndexHit[] }>({ query: "", hits: [] });
  const paged = !!store.shell;
  const convex = useConvex();
  useEffect(() => {
    const room = store.room;
    const q = query.trim();
    if (!paged || !room || !q) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const hits = await convex.query(api.docOpsData.search, { fileId: room.fileId, q });
        if (live) setFound({ query: q, hits });
      } catch {
        // Offline: the loaded pages still answer.
      }
    }, INDEX_WAIT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [store, paged, query, convex]);
  return paged && found.query === query.trim() ? found.hits : NO_HITS;
}

const NO_HITS: IndexHit[] = [];

export function SearchPanel() {
  const store = useEditor();
  const pages = usePages();
  const tick = useView((view) => view.docTick);
  const selection = useView((view) => view.selection);
  const readOnly = useView((view) => view.readOnly);
  const query = useView((view) => view.search ?? "");
  const setQuery = (search: string) => store.set({ search });
  const input = useRef<HTMLInputElement | null>(null);
  const deferred = useDeferredValue(query);
  const [active, setActive] = useState(0);
  const [showReplace, setShowReplace] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const list = useRef<HTMLDivElement | null>(null);

  const indexHits = useIndexHits(store, deferred);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-runs whenever the doc changes (docTick).
  const result = useMemo(() => {
    const childIds = (parent: string | null, page: string) => store.childIds(parent, page);
    if (!store.shell) return searchFile(pages, store.allNodes(), childIds, deferred);
    const loaded: LoadedPage[] = [
      { pageId: store.view.pageId, nodes: store.allNodes(), childIds },
      ...store.otherLoadedPages().map(({ pageId, doc }) => ({
        pageId,
        nodes: doc.allNodes(),
        childIds: (parent: string | null, page: string) => doc.rawChildIds(parent, page),
      })),
    ];
    return searchPaged(pages, loaded, indexHits, deferred);
  }, [pages, store, deferred, tick, indexHits]);
  const flat = useMemo(() => result.groups.flatMap((group) => group.hits), [result]);

  // A new query starts from the first result.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the query is the trigger, not an input.
  useEffect(() => setActive(0), [deferred]);
  useEffect(() => {
    list.current?.querySelector(`[data-hit="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // Ctrl F puts the cursor in the field (and selects what was typed), even when search was already open.
  useEffect(() => {
    const focus = () => {
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener(FOCUS_SEARCH, focus);
    return () => window.removeEventListener(FOCUS_SEARCH, focus);
  }, []);

  const close = () => store.set({ search: null });
  const jump = (hit: SearchHit | undefined) => {
    if (hit) revealNode(store, hit.id, hit.pageId);
  };

  const replaceNeedle = query.trim();
  const findTextDoc = (pageId: string) => {
    if (!store.shell || pageId === store.view.pageId) return store.doc;
    return store.otherLoadedPages().find((entry) => entry.pageId === pageId)?.doc ?? null;
  };
  const activeHit = flat[active];
  const canReplaceOne =
    !readOnly && !!replaceNeedle && activeHit?.field === "text" && findTextDoc(activeHit.pageId) !== null;
  const loadedTextHits = flat.filter((hit) => hit.field === "text" && findTextDoc(hit.pageId) !== null);

  const replaceActive = () => {
    if (!canReplaceOne || !activeHit) return;
    const doc = findTextDoc(activeHit.pageId);
    const node = doc?.node(activeHit.id);
    if (!doc || node?.type !== "text" || node.text === undefined) return;
    const { next, count } = replaceTextMatches(node.text, replaceNeedle, replacement, matchCase);
    if (!count) return;
    store.editAcross(() => {
      doc.setText(activeHit.id, next);
    });
    store.checkpoint();
    store.notify?.(`Replaced ${count} ${count === 1 ? "match" : "matches"}`);
    if (flat.length > 1) setActive((at) => Math.min(flat.length - 1, at + 1));
  };

  const replaceAll = () => {
    if (readOnly || !replaceNeedle || !loadedTextHits.length) return;
    let totalCount = 0;
    let nodeCount = 0;
    store.editAcross(() => {
      for (const hit of loadedTextHits) {
        const doc = findTextDoc(hit.pageId);
        const node = doc?.node(hit.id);
        if (!doc || node?.type !== "text" || node.text === undefined) continue;
        const { next, count } = replaceTextMatches(node.text, replaceNeedle, replacement, matchCase);
        if (!count) continue;
        doc.setText(hit.id, next);
        totalCount += count;
        nodeCount++;
      }
    });
    if (totalCount > 0) {
      store.checkpoint();
      store.notify?.(
        `Replaced ${totalCount} ${totalCount === 1 ? "match" : "matches"} in ${nodeCount} ${nodeCount === 1 ? "layer" : "layers"}`,
      );
    } else {
      store.notify?.("No text matches found");
    }
  };

  let index = -1;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 px-2 pt-3 pb-2">
        <div className="flex items-center gap-1">
          <label className={cn(fieldClass, "min-w-0 flex-1")}>
            <span className="text-text-2">
              <SearchIcon size={13} />
            </span>
            <input
              ref={input}
              aria-label="Search in file"
              placeholder="Search layers and text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") {
                  event.preventDefault();
                  if (query) setQuery("");
                  else close();
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActive((at) => Math.min(flat.length - 1, at + 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActive((at) => Math.max(0, at - 1));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  jump(flat[active]);
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-[12.5px] leading-4 text-text outline-none placeholder:text-text-fade"
            />
          </label>
          {!readOnly && (
            <button
              type="button"
              aria-label="Toggle find and replace"
              aria-pressed={showReplace}
              title="Find and replace"
              onClick={() => setShowReplace((on) => !on)}
              className={cn(
                "flex h-7 shrink-0 items-center justify-center rounded-[8px] px-1.5 text-[11.5px] font-medium",
                showReplace ? "bg-accent-tint text-accent-text" : "text-text-2 hover:bg-hover hover:text-text",
              )}
            >
              ⇄
            </button>
          )}
          <button
            type="button"
            aria-label="Close search"
            title="Close search (Esc)"
            onClick={close}
            className="flex size-7 shrink-0 items-center justify-center rounded-[8px] text-text-2 hover:bg-hover hover:text-text"
          >
            <CloseIcon size={12} />
          </button>
        </div>
        {showReplace && !readOnly && (
          <div className="flex items-center gap-1">
            <input
              aria-label="Replace with"
              placeholder="Replace with"
              value={replacement}
              onChange={(event) => setReplacement(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  event.preventDefault();
                  replaceActive();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setShowReplace(false);
                }
              }}
              className={cn(fieldClass, "min-w-0 flex-1 text-[12.5px] leading-4 text-text placeholder:text-text-fade")}
            />
            <button
              type="button"
              aria-label="Match case"
              aria-pressed={matchCase}
              title="Match case"
              onClick={() => setMatchCase((on) => !on)}
              className={cn(
                "h-7 shrink-0 rounded-[8px] px-1.5 text-[11px] font-semibold",
                matchCase ? "bg-accent-tint text-accent-text" : "text-text-2 hover:bg-hover hover:text-text",
              )}
            >
              Aa
            </button>
            <button
              type="button"
              disabled={!canReplaceOne}
              onClick={replaceActive}
              title="Replace in selected match"
              className="h-7 shrink-0 rounded-[8px] bg-inset px-2 text-[11.5px] font-medium text-text hover:bg-hover disabled:pointer-events-none disabled:opacity-40"
            >
              Replace
            </button>
            <button
              type="button"
              disabled={!replaceNeedle || !loadedTextHits.length}
              onClick={replaceAll}
              title="Replace in all loaded text layers"
              className="h-7 shrink-0 rounded-[8px] bg-inset px-2 text-[11.5px] font-medium text-text hover:bg-hover disabled:pointer-events-none disabled:opacity-40"
            >
              All
            </button>
          </div>
        )}
      </div>
      <div
        ref={list}
        className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-2 shadow-[inset_0_1px_0_var(--color-border)]"
      >
        {!deferred.trim() ? (
          <p className="px-2 pt-3 text-xs leading-4 text-text-fade">
            Find layers by name, and text by what it says, on every page.
          </p>
        ) : !flat.length ? (
          <p className="px-2 pt-3 text-xs leading-4 text-text-fade">Nothing in this file matches.</p>
        ) : (
          <>
            <p className="px-2 pt-3 pb-1 text-xs leading-4 text-text-fade">
              {result.total === 1 ? "1 result" : `${result.total} results`}
              {result.total > flat.length ? `, showing the first ${flat.length}` : ""}
            </p>
            {result.groups.map((group) => (
              <div key={group.page.id} className="flex flex-col gap-px">
                <div className="flex h-7 shrink-0 items-center px-2 pt-1 text-xs leading-4 font-semibold text-text-2">
                  <span className="min-w-0 truncate">{group.page.name}</span>
                </div>
                {group.hits.map((hit) => {
                  index++;
                  const at = index;
                  const selected = selection.includes(hit.id);
                  return (
                    <button
                      key={hit.id}
                      type="button"
                      data-hit={at}
                      onClick={() => {
                        setActive(at);
                        jump(hit);
                      }}
                      onPointerEnter={() => setActive(at)}
                      className={cn(
                        "flex shrink-0 items-start gap-1.5 rounded-[8px] px-2 py-1.5 text-left",
                        selected ? "bg-accent-tint" : at === active ? "bg-hover" : "hover:bg-hover",
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-4 w-[18px] shrink-0 items-center justify-center",
                          selected ? "text-accent-text" : "text-text-2",
                        )}
                      >
                        {hitIcon(hit.type)}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span
                          className={cn(
                            "truncate text-[12.5px] leading-4",
                            selected ? "font-semibold text-accent-text" : "text-text",
                          )}
                        >
                          {hit.field === "name" ? <Marked snippet={hit.snippet} /> : hit.name}
                        </span>
                        {hit.field === "text" && (
                          <span className="line-clamp-2 text-xs leading-4 text-text-2">
                            <Marked snippet={hit.snippet} />
                          </span>
                        )}
                        {hit.artboard && (
                          <span className="truncate text-xs leading-4 text-text-fade">{hit.artboard}</span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function Marked({ snippet }: { snippet: SearchHit["snippet"] }) {
  return (
    <>
      {snippet.before}
      <mark className="rounded-[3px] bg-accent-tint font-semibold text-accent-text">{snippet.hit}</mark>
      {snippet.after}
    </>
  );
}

function hitIcon(type: NodeData["type"] | null) {
  if (type === "text") return <span className="text-[11px] leading-none font-semibold tracking-normal">Aa</span>;
  if (type === "rectangle") return <RectangleIcon size={13} stroke={1.8} />;
  if (type === "svg" || type === "shape") return <SvgIcon />;
  return <FrameIcon size={13} stroke={1.8} />;
}
