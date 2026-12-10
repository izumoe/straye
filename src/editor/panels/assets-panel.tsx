import {
  CanvasDoc,
  type ComponentInfo,
  docFromNodes,
  type LibraryCopy,
  libraries as libraryCopies,
  libraryDoc,
  listComponents,
  renderNodeMarkup,
  type ShaderDraw,
  type Token,
} from "@straye/doc";
import { cn } from "@straye/ui";
import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { placeComponentInView } from "../component-actions";
import { ChevronDown, ChevronRight, SearchIcon } from "../icons";
import { drawShaderFrame } from "../shaders/scheduler";
import { type EditorStore, useEditor, usePages, useTokens, useView } from "../store";
import { ComponentGlyph } from "./component-icons";
import { LibrariesButton } from "./libraries";

// The Assets tab (08 Components, "Assets tab, instance selected"): this file's components and those of the
// libraries it has, searchable. Drag one onto the canvas for an instance (Alt for plain layers), or click to drop one
// in the middle of the view.

/** The drag payload a component carries to the canvas (the canvas drop handler reads it). */
export const COMPONENT_DRAG = "application/x-straye-component";

type Entry = {
  key: string;
  /** What a drag or click inserts: the component, or a set's first variant. */
  ref: string;
  name: string;
  subtitle: string;
  info: ComponentInfo;
};

/** Variants fold into one row per set, like Figma's assets. */
function entriesOf(infos: ComponentInfo[], pageName: (id: string) => string, fallback: string): Entry[] {
  const out: Entry[] = [];
  const sets = new Map<string, Entry & { count: number }>();
  for (const info of infos) {
    if (info.setId) {
      const set = sets.get(info.setId);
      if (set) {
        set.count++;
        set.subtitle = `${set.count} variants`;
        continue;
      }
      const entry = {
        key: info.setId,
        ref: info.ref,
        name: info.setName ?? info.name,
        subtitle: "1 variant",
        info,
        count: 1,
      };
      sets.set(info.setId, entry);
      out.push(entry);
      continue;
    }
    out.push({ key: info.ref, ref: info.ref, name: info.name, subtitle: pageName(info.pageId) || fallback, info });
  }
  return out;
}

export function AssetsPanel() {
  const store = useEditor();
  // Components change with the doc: re-read whenever it does (docTick follows every doc change).
  const tick = useView((view) => view.docTick);
  const pages = usePages();
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim().toLowerCase());
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is the doc's change signal.
  const { local, libraries } = useMemo(() => {
    const pageName = (id: string) => pages.find((page) => page.id === id)?.name ?? "";
    const all = listComponents(store.doc);
    const match = (info: ComponentInfo) =>
      !deferred || info.name.toLowerCase().includes(deferred) || info.description.toLowerCase().includes(deferred);
    return {
      local: entriesOf(
        all.filter((info) => !info.library && match(info)),
        pageName,
        "",
      ),
      libraries: libraryCopies(store.doc).map((copy) => ({
        copy,
        entries: entriesOf(
          all.filter((info) => info.library === copy.fileId && match(info)),
          () => "",
          copy.name,
        ),
      })),
    };
  }, [store, tick, pages, deferred]);

  const toggle = (key: string) =>
    setClosed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const empty = !local.length && libraries.every((lib) => !lib.entries.length);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pt-3 pb-1">
        <label className="flex h-7 items-center gap-[7px] rounded-[8px] bg-field px-[9px] text-text-fade">
          <SearchIcon size={13} />
          <input
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") setQuery("");
            }}
            placeholder="Search components"
            aria-label="Search components"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] leading-4 text-text outline-none placeholder:text-text-3"
          />
        </label>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {empty && (
          <p className="px-4 py-3 text-xs leading-4 text-text-fade">
            {deferred
              ? "No components match."
              : "No components yet. Select a frame and press Ctrl Alt K to make one, or add a library."}
          </p>
        )}
        {local.length > 0 && (
          <Section title="This file" count={local.length}>
            {local.map((entry) => (
              <AssetRow key={entry.key} entry={entry} />
            ))}
          </Section>
        )}
        {libraries.map(({ copy, entries }) =>
          entries.length ? (
            <Section
              key={copy.fileId}
              title={copy.name}
              count={`v${copy.version}`}
              open={!closed.has(copy.fileId)}
              onToggle={() => toggle(copy.fileId)}
              divided
            >
              {entries.map((entry) => (
                <AssetRow key={entry.key} entry={entry} library={copy} />
              ))}
            </Section>
          ) : null,
        )}
      </div>
      <div className="shrink-0 px-3 py-2.5 shadow-[inset_0_1px_0_var(--color-border)]">
        <LibrariesButton />
      </div>
    </div>
  );
}

function Section({
  title,
  count,
  open = true,
  onToggle,
  divided,
  children,
}: {
  title: string;
  count: number | string;
  open?: boolean;
  onToggle?: () => void;
  divided?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex flex-col gap-px px-2 py-1.5", divided && "shadow-[inset_0_1px_0_var(--color-border)]")}>
      <button
        type="button"
        disabled={!onToggle}
        onClick={onToggle}
        className="flex h-7 items-center gap-1.5 pr-1.5 pl-2 text-left"
      >
        {onToggle && <span className="text-text-3">{open ? <ChevronDown /> : <ChevronRight />}</span>}
        <span className="min-w-0 flex-1 truncate text-[12.5px] leading-4 font-semibold text-text">{title}</span>
        <span className="font-mono text-[11px] leading-[14px] text-text-3">{count}</span>
      </button>
      {open && children}
    </div>
  );
}

const AssetRow = memo(function AssetRow({ entry, library }: { entry: Entry; library?: LibraryCopy }) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  return (
    <div
      role="button"
      tabIndex={0}
      draggable={!readOnly}
      title={readOnly ? entry.name : `${entry.name}: drag onto the canvas, Alt to insert detached`}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData(COMPONENT_DRAG, entry.ref);
      }}
      onClick={(event) => !readOnly && placeComponentInView(store, entry.ref, event.altKey)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !readOnly) placeComponentInView(store, entry.ref, event.altKey);
      }}
      className="group flex h-10 shrink-0 cursor-default items-center gap-2.5 rounded-[8px] px-2 outline-none hover:bg-hover focus-visible:bg-hover"
    >
      <Thumbnail store={store} info={entry.info} library={library} />
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate text-[12.5px] leading-4 font-medium text-text">{entry.name}</span>
        {entry.subtitle && <span className="truncate text-[11px] leading-[14px] text-text-fade">{entry.subtitle}</span>}
      </span>
      <span className="invisible text-violet group-hover:visible">
        <ComponentGlyph />
      </span>
    </div>
  );
});

/** Token values by CSS name ("--color-brand") for the theme the canvas previews. */
function tokenValues(tokens: Token[], preview: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const token of tokens) out[`--${token.name}`] = preview === "dark" ? token.dark : token.light;
  return out;
}

/** A shader drawing with its token colours (var(--name)) replaced by their values, which WebGL needs. */
function resolveTokens(draw: ShaderDraw, values: Record<string, string>): ShaderDraw {
  const resolve = (css: string) =>
    css.replace(
      /var\(\s*(--[\w-]+)\s*(?:,([^)]*))?\)/g,
      (_, name: string, fallback?: string) => values[name] ?? fallback?.trim() ?? "",
    );
  const uniforms: ShaderDraw["uniforms"] = {};
  for (const [name, spec] of Object.entries(draw.uniforms)) {
    const css = (spec as { css?: string | string[] }).css;
    uniforms[name] =
      typeof css === "string"
        ? ({ ...spec, css: resolve(css) } as typeof spec)
        : Array.isArray(css)
          ? ({ ...spec, css: css.map(resolve) } as typeof spec)
          : spec;
  }
  return { ...draw, uniforms };
}

/**
 * A main's markup. A paged file's main on another page is drawn from the shell's copy of it (its entry in the
 * index of mains), so the open page never needs that page's doc.
 */
function renderMain(store: EditorStore, id: string): string {
  const shell = store.shell;
  if (!shell || store.doc.rawNode(id)) return renderNodeMarkup(store.doc, id);
  const found = shell.main(id);
  const entry = found ? shell.mainsMap.get(found.key) : undefined;
  if (!found || !entry) return "";
  const doc = new CanvasDoc(docFromNodes(entry.nodes), { shell, pageId: found.pageId });
  try {
    return renderNodeMarkup(doc, id);
  } finally {
    doc.dispose();
  }
}

/** The component drawn small: its real markup, scaled to fit the tile once measured. */
function Thumbnail({ store, info, library }: { store: EditorStore; info: ComponentInfo; library?: LibraryCopy }) {
  const tokens = useTokens();
  const preview = useView((view) => view.preview);
  const tick = useView((view) => view.docTick);
  const inner = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick redraws the thumbnail when the main changes.
  const markup = useMemo(() => {
    try {
      if (library) return renderNodeMarkup(libraryDoc(library), info.id);
      return renderMain(store, info.id);
    } catch {
      return "";
    }
  }, [store, info.id, library, tick]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures again whenever the markup changes.
  useLayoutEffect(() => {
    const element = inner.current;
    if (!element) return;
    const width = element.scrollWidth || 1;
    const height = element.scrollHeight || 1;
    setScale(Math.min(32 / width, 20 / height, 1));
  }, [markup]);
  // The markup's shader layers are bare canvases: draw each fill's first frame on it once, as exports do.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the canvases are new whenever the markup is.
  useEffect(() => {
    const element = inner.current;
    if (!element) return;
    let live = true;
    for (const canvas of Array.from(element.querySelectorAll<HTMLCanvasElement>("canvas[data-shader-layer]"))) {
      const draw = (() => {
        try {
          return JSON.parse(canvas.dataset.shader ?? "null") as ShaderDraw | null;
        } catch {
          return null;
        }
      })();
      const width = canvas.offsetWidth;
      const height = canvas.offsetHeight;
      if (!draw || !width || !height) continue;
      void drawShaderFrame(
        resolveTokens(draw, tokenValues(library?.tokens ?? tokens, preview)),
        width,
        height,
        0.5,
        draw.frame / 1000,
      ).then((frame) => {
        if (!live || !frame) return;
        canvas.width = frame.width;
        canvas.height = frame.height;
        canvas.getContext("2d")?.drawImage(frame, 0, 0);
      });
    }
    return () => {
      live = false;
    };
  }, [markup, preview, tokens, library]);
  const style: Record<string, string> = {};
  for (const token of library?.tokens ?? tokens)
    style[`--${token.name}`] = preview === "dark" ? token.dark : token.light;
  return (
    <span className="relative flex h-7 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[6px] bg-field shadow-[inset_0_0_0_1px_var(--color-line-soft)]">
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-1/2 origin-center"
        style={{ ...style, transform: `translate(-50%, -50%) scale(${scale})`, fontFamily: "Inter, sans-serif" }}
      >
        <span
          ref={inner}
          className="block w-max"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: the doc's own render markup, sanitised like the canvas.
          dangerouslySetInnerHTML={{ __html: markup }}
        />
      </span>
    </span>
  );
}
