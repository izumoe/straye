import { type NodeData, nodeRuns, pagePathOf, sliceRuns, type TextLink } from "@straye/doc";
import { cn } from "@straye/ui";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useEditor, useView } from "../store";
import { linkUnderlines, sharedLink } from "../text-format";
import { pointAt, writeSelection } from "./text-editor";

// The link field (Ctrl K while typing in a text): a URL, or a page of the file (a top-level frame), for the
// selected words, as an inline link (@straye/doc rich-text.ts). It sits under the selection, keeps the text in edit
// mode while it has focus, and gives focus back to the text when it closes.

type PageOption = { id: string; name: string; path: string };

/** A typed address as a link: "/about" and "#team" stay, "straye.dev" gets https, mail addresses mailto. */
export function hrefOf(input: string): string {
  const value = input.trim();
  if (/^(\/|#|[a-z][\w+.-]*:)/i.test(value)) return value;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`;
  return `https://${value}`;
}

/**
 * The frames a link can go to, page by page. A paged file holds only the open page: the others' frames come from
 * their meta in the shell (packages/doc shell.ts PageMeta.frames), flagged as the canvas would skip them.
 */
function frames(store: ReturnType<typeof useEditor>): PageOption[] {
  const out: PageOption[] = [];
  for (const page of store.pages()) {
    const meta = store.shell && page.id !== store.view.pageId ? store.shell.pageMeta(page.id) : null;
    if (meta) {
      for (const frame of meta.frames)
        if (!frame.flags.some((flag) => flag === "breakpoint" || flag === "component" || flag === "set"))
          out.push({ id: frame.id, name: frame.name, path: frame.path });
      continue;
    }
    for (const id of store.childIds(null, page.id)) {
      const node = store.node(id) as NodeData | undefined;
      if (node?.type === "frame" && !node.breakpoint && !node.component && !node.componentSet)
        out.push({ id, name: node.name, path: pagePathOf(node) });
    }
  }
  return out;
}

export function LinkPopover() {
  const store = useEditor();
  const edit = useView((view) => view.linkEdit);
  const editing = useView((view) => view.editingText);
  useView((view) => view.layoutTick);
  if (!edit || edit.id !== editing) return null;
  return <LinkField key={`${edit.id}:${edit.start}:${edit.end}`} edit={edit} store={store} />;
}

function LinkField({
  edit,
  store,
}: {
  edit: { id: string; start: number; end: number };
  store: ReturnType<typeof useEditor>;
}) {
  const node = store.node(edit.id);
  const current = sharedLink(node, edit.start, edit.end);
  const pages = useMemo(() => frames(store), [store]);
  const currentPage = current?.nodeId ? pages.find((page) => page.id === current.nodeId) : undefined;
  const [query, setQuery] = useState(currentPage?.name ?? current?.href ?? "");
  const [newTab, setNewTab] = useState(current?.target === "_blank");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? pages.filter((page) => page.name.toLowerCase().includes(q) || page.path.includes(q))
      : pages.filter((page) => page.id !== store.path(edit.id)[0]);
    return list.slice(0, 6);
  }, [pages, query, store, edit.id]);

  // Under the selection, in the canvas's screen space.
  useLayoutEffect(() => {
    const element = store.elements.get(edit.id);
    const viewport = store.viewport;
    if (!element || !viewport) return;
    const range = document.createRange();
    const [startNode, startOffset] = pointAt(element, edit.start, true);
    const [endNode, endOffset] = pointAt(element, edit.end);
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const rects = Array.from(range.getClientRects());
    const last = rects[rects.length - 1] ?? element.getBoundingClientRect();
    const first = rects[0] ?? last;
    const origin = viewport.getBoundingClientRect();
    setPlace({
      left: Math.max(8, Math.min(first.left - origin.left, origin.width - 316)),
      top: last.bottom - origin.top + 8,
    });
    input.current?.focus();
    input.current?.select();
  }, [store, edit]);

  const close = () => {
    store.set({ linkEdit: null });
    const element = store.elements.get(edit.id);
    if (element) {
      element.focus();
      writeSelection(element, { start: edit.end, end: edit.end });
    }
  };

  const apply = (link: TextLink | null) => {
    const layer = store.node(edit.id);
    if (!layer) return;
    // A new link is underlined, as a browser draws one, unless its words already carry a line.
    const pieces = sliceRuns(nodeRuns(layer), edit.start, edit.end);
    const lined =
      !!layer.styles.textDecorationLine ||
      pieces.some((piece) => piece.styles?.textDecorationLine && piece.styles.textDecorationLine !== "none");
    store.edit((doc) => {
      doc.formatText(edit.id, edit.start, edit.end, {
        link,
        ...(link && !current && !lined ? { styles: { textDecorationLine: "underline" } } : {}),
      });
      // Removing a link takes off the underline linking gave its words, as word processors do.
      if (!link)
        for (const words of linkUnderlines(layer, edit.start, edit.end))
          doc.formatText(edit.id, words.start, words.end, { styles: { textDecorationLine: null } });
    });
    store.checkpoint();
    close();
  };

  const submit = () => {
    const page = matches[active];
    const target = newTab ? { target: "_blank" as const } : {};
    if (page && query.trim() && (page.name.toLowerCase().includes(query.trim().toLowerCase()) || page.path === query))
      apply({ nodeId: page.id, ...target });
    else if (query.trim()) apply({ href: hrefOf(query), ...target });
    else if (current) apply(null);
    else close();
  };

  return (
    <div
      data-keeps-text-edit
      role="dialog"
      aria-label="Link"
      className="absolute z-30 flex w-[300px] flex-col gap-1.5 rounded-[14px] bg-card p-1.5 shadow-[0_0_0_1px_var(--color-line-soft),0_1px_2px_rgb(14_18_27/0.06),0_12px_32px_-10px_rgb(14_18_27/0.22)] dark:shadow-popup"
      style={{ left: place?.left ?? -9999, top: place?.top ?? -9999 }}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.defaultPrevented) return;
        // Ticking "Open in a new tab" moves focus off the field, and Enter and Escape still mean link and close there.
        if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.type === "checkbox") {
          event.preventDefault();
          submit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
    >
      <label className="flex h-[30px] items-center gap-2 rounded-[8px] bg-field px-2 shadow-[0_0_0_1px_var(--color-accent)]">
        <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden className="shrink-0">
          <path
            d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            className="text-text-fade"
          />
        </svg>
        <input
          ref={input}
          aria-label="Link address or page"
          placeholder="Paste a link or find a page"
          className="min-w-0 flex-1 bg-transparent text-[12.5px] leading-4 text-text outline-none placeholder:text-text-3"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              close();
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((at) => Math.min(at + 1, Math.max(0, matches.length - 1)));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((at) => Math.max(0, at - 1));
            }
          }}
        />
      </label>
      {matches.length > 0 && (
        <div className="flex flex-col">
          <div className="px-2 pt-1.5 pb-1 text-[11px] leading-[14px] text-text-fade">Pages</div>
          {matches.map((page, i) => (
            <button
              key={page.id}
              type="button"
              className={cn(
                "flex h-7 items-center gap-2 rounded-[8px] px-2 text-left",
                i === active ? "bg-field" : "hover:bg-field",
              )}
              onMouseEnter={() => setActive(i)}
              onClick={() => apply({ nodeId: page.id, ...(newTab ? { target: "_blank" as const } : {}) })}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden className="shrink-0 text-text-2">
                <rect x="4" y="4" width="16" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
              </svg>
              <span className="min-w-0 flex-1 truncate text-[12.5px] leading-4 text-text">{page.name}</span>
              <span className="shrink-0 font-mono text-[11px] leading-[14px] text-text-fade">{page.path}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex h-[30px] items-center gap-2 border-t border-border px-2 pt-1.5">
        <label className="flex min-w-0 flex-1 cursor-default items-center gap-2 text-xs leading-4 text-text-2">
          <input
            type="checkbox"
            className="size-3.5 accent-[var(--color-accent)]"
            checked={newTab}
            onChange={(event) => {
              setNewTab(event.target.checked);
              input.current?.focus();
            }}
          />
          Open in a new tab
        </label>
        {current ? (
          <button
            type="button"
            className="text-[11px] leading-[14px] text-danger-text hover:underline"
            onClick={() => apply(null)}
          >
            Remove link
          </button>
        ) : (
          <span className="text-[11px] leading-[14px] text-text-fade">Enter to link</span>
        )}
      </div>
    </div>
  );
}
