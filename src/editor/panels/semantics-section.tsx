import {
  baseOf,
  HTML_TAGS,
  type HtmlTag,
  imageFill,
  type NodeData,
  pagePathOf,
  resolveSeo,
  SemanticCode,
  type SemanticSource,
  type SemanticsPatch,
  setSemantics,
  TAG_LABELS,
  TEXT_TAGS,
} from "@straye/doc";
import { cn, useToast } from "@straye/ui";
import { useState } from "react";
import { openPageSeo } from "../seo/state";
import type { EditorStore } from "../store";
import { NumberField, Row, Section, Seg, SelectField, TextField, Toggle } from "./controls";
import { describeError } from "./export-section";
import { useSelection } from "./use-selection";

// The inspector's HTML section (13 SEO and semantics, "HTML section, link and image"): what the selected layers are
// in code. The tag is stored or, left on Auto, suggested from the layer's name and content; links take an href and
// where it opens, images their alt text, loading and size, and anything an accessible name. The canvas keeps
// drawing boxes: this only changes copied code and get_jsx.

const AUTO = "auto";
type TagValue = HtmlTag | typeof AUTO;

const tagLabel = (tag: string) => `${TAG_LABELS[tag as HtmlTag] ?? tag} (${tag})`;

function write(store: EditorStore, ids: string[], patch: SemanticsPatch) {
  store.checkpoint();
  store.edit((doc) => setSemantics(doc, ids, patch));
  store.checkpoint();
}

export function SemanticsSection() {
  const { store, ids, nodes, readOnly } = useSelection();
  const first = nodes[0];
  if (!first) return null;
  // Read through the editor's cache: the inspector renders on every edit to the selection (each frame of a drag),
  // and the doc's own reads rebuild its child index after every change.
  const code = new SemanticCode(cachedSource(store), "html");
  const element = code.element(first.id);
  const sem = first.semantics ?? {};
  const svg = nodes.every((node) => node.type === "svg");
  const anyText = nodes.some((node) => node.type === "text");
  const set = (patch: SemanticsPatch) => write(store, ids, patch);

  if (svg)
    return (
      <Section title="HTML" action={<span className="text-xs leading-4 text-text-2">SVG</span>}>
        <Toggle
          label="Decorative (hidden from screen readers)"
          checked={!!sem.decorative}
          disabled={readOnly}
          onChange={(decorative) => set({ decorative: decorative || null })}
        />
        {!sem.decorative && (
          <TextField
            label="Label"
            mono={false}
            value={sem.ariaLabel ?? ""}
            placeholder="What it shows, for an icon on its own"
            disabled={readOnly}
            onCommit={(ariaLabel) => set({ ariaLabel })}
          />
        )}
        <CodeLine element={element} />
      </Section>
    );

  // Auto shows what the layer would be without a stored tag.
  const inferred = sem.tag ? null : element.tag;
  const allowed = (anyText ? TEXT_TAGS : HTML_TAGS) as readonly HtmlTag[];
  const options: { value: TagValue; label: string }[] = [
    { value: AUTO, label: `Auto, ${tagLabel(inferred ?? autoTagOf(store, first))}` },
    ...allowed.map((tag) => ({ value: tag as TagValue, label: tagLabel(tag) })),
  ];
  const value: TagValue | null = nodes.every((node) => (node.semantics?.tag ?? AUTO) === (sem.tag ?? AUTO))
    ? (sem.tag ?? AUTO)
    : null;
  const tag = element.tag;
  const note = element.image ? "Image fill" : !sem.tag && element.tag !== "div" ? "Suggested from name" : null;

  return (
    <Section title="HTML" action={note && <span className="text-xs leading-4 text-text-2">{note}</span>}>
      <SelectField
        label="HTML tag"
        mono={false}
        value={value}
        options={options}
        disabled={readOnly}
        onChange={(next) => set({ tag: next === AUTO ? null : next })}
      />
      {tag === "a" && <LinkFields store={store} node={first} set={set} readOnly={readOnly} />}
      {(tag === "img" || element.attrs.some(([name, v]) => name === "role" && v === "img")) && (
        <ImageFields node={first} set={set} readOnly={readOnly} />
      )}
      {tag === "time" && (
        <TextField
          label="Date"
          value={sem.dateTime ?? ""}
          placeholder="2026-10-01"
          disabled={readOnly}
          onCommit={(dateTime) => set({ dateTime })}
        />
      )}
      {tag !== "img" && (
        <TextField
          label="Label"
          mono={false}
          value={sem.ariaLabel ?? ""}
          placeholder="aria-label, when the text doesn't say it"
          disabled={readOnly}
          onCommit={(ariaLabel) => set({ ariaLabel })}
        />
      )}
      <Row>
        <TextField
          className="min-w-0 flex-1"
          label="Role"
          value={sem.role ?? ""}
          placeholder="none"
          disabled={readOnly}
          onCommit={(role) => set({ role })}
        />
        <TextField
          className="w-[96px] shrink-0"
          label="Lang"
          value={sem.lang ?? ""}
          placeholder="page"
          disabled={readOnly}
          onCommit={(lang) => set({ lang })}
        />
      </Row>
      <CodeLine element={element} />
    </Section>
  );
}

/** The tag a layer gets on Auto: what the code writes with its stored tag left out. */
function autoTagOf(store: EditorStore, node: NodeData): string {
  return new SemanticCode(cachedSource(store), "html", node.id).element(node.id).tag;
}

function cachedSource(store: EditorStore): SemanticSource {
  return { node: (id) => store.node(id) ?? null, childIds: (parentId, pageId) => store.childIds(parentId, pageId) };
}

/** What the code writes for the layer's opening tag. */
function CodeLine({ element }: { element: { tag: string; attrs: [string, string][] } }) {
  const attrs = element.attrs
    .filter(([name]) => name !== "src")
    .map(([name, value]) => ` ${name}="${value.length > 28 ? `${value.slice(0, 28)}...` : value}"`)
    .join("");
  return (
    <p className="text-[11.5px] leading-4 text-text-2">
      Code writes{" "}
      <code className="font-mono text-[11px] text-text">
        &lt;{element.tag}
        {attrs}&gt;
      </code>
      . The canvas keeps drawing a box.
    </p>
  );
}

function LinkFields({
  store,
  node,
  set,
  readOnly,
}: {
  store: EditorStore;
  node: NodeData;
  set: (patch: SemanticsPatch) => void;
  readOnly: boolean;
}) {
  const sem = node.semantics ?? {};
  // Pages (top-level frames) on this canvas page, to link to by their path.
  const pages = store
    .childIds(null, node.pageId)
    .map((id) => store.node(id))
    .filter((frame): frame is NodeData => frame?.type === "frame");
  const internal = pages.find((frame) => pagePathOf(frame) === sem.href);
  return (
    <>
      <TextField
        label="Href"
        value={sem.href ?? ""}
        placeholder="/pricing or https://"
        disabled={readOnly}
        onCommit={(href) => set({ href })}
        className={cn(!sem.href && "shadow-[inset_0_0_0_1px_var(--color-warn-line)]")}
      />
      {pages.length > 1 && (
        <SelectField
          label="Link to a page"
          mono={false}
          value={internal?.id ?? null}
          placeholder="Link to a page in this file"
          options={pages.map((frame) => ({ value: frame.id, label: `${frame.name} (${pagePathOf(frame)})` }))}
          disabled={readOnly}
          onChange={(id) => {
            const frame = store.node(id);
            if (frame) set({ href: pagePathOf(frame), target: null });
          }}
        />
      )}
      <Seg
        label="Opens in"
        value={sem.target === "_blank" ? "_blank" : "_self"}
        options={[
          { value: "_self", label: "Same tab" },
          { value: "_blank", label: "New tab" },
        ]}
        disabled={readOnly}
        onChange={(target) => set({ target: target === "_blank" ? "_blank" : null })}
      />
      <TextField
        label="Rel"
        value={sem.rel ?? ""}
        placeholder={sem.target === "_blank" ? "noopener noreferrer" : "nofollow, sponsored"}
        disabled={readOnly}
        onCommit={(rel) => set({ rel })}
      />
    </>
  );
}

function ImageFields({
  node,
  set,
  readOnly,
}: {
  node: NodeData;
  set: (patch: SemanticsPatch) => void;
  readOnly: boolean;
}) {
  const sem = node.semantics ?? {};
  const toast = useToast();
  const [draft, setDraft] = useState<string | null>(null);
  const alt = draft ?? sem.alt ?? "";
  const fill = imageFill(node);
  return (
    <>
      {!sem.decorative && (
        <label
          className={cn(
            "flex flex-col gap-1 rounded-[8px] bg-field px-2 pt-[7px] pb-2",
            !alt.trim() && "shadow-[inset_0_0_0_1px_var(--color-warn-line)]",
          )}
        >
          <span className="flex justify-between text-xs leading-4 text-text-fade">
            Alt text
            <span className={cn("font-mono text-[11px]", alt.length > 125 && "text-warn-text")}>
              {alt.length} / 125
            </span>
          </span>
          <textarea
            aria-label="Alt text"
            rows={2}
            value={alt}
            disabled={readOnly}
            placeholder="What the image shows, for people who can't see it"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (draft !== null && draft !== (sem.alt ?? "")) set({ alt: draft.trim() || null });
              setDraft(null);
            }}
            className="resize-none bg-transparent text-xs leading-[17px] text-text outline-none placeholder:text-text-fade"
          />
        </label>
      )}
      <Row className="justify-between">
        <Toggle
          label="Decorative"
          checked={!!sem.decorative}
          disabled={readOnly}
          onChange={(decorative) => set({ decorative: decorative || null })}
        />
        <span className="text-[11px] leading-[14px] text-text-fade">alt=""</span>
      </Row>
      <Row>
        <span className="w-[52px] shrink-0 text-xs leading-4 text-text-fade">Loading</span>
        <Seg
          label="Loading"
          className="min-w-0 flex-1"
          value={sem.loading ?? null}
          options={[
            { value: "lazy", label: "Lazy" },
            { value: "eager", label: "Eager" },
          ]}
          disabled={readOnly}
          onChange={(loading) => set({ loading: sem.loading === loading ? null : loading })}
        />
      </Row>
      <Row>
        <NumberField
          className="min-w-0 flex-1"
          label="W"
          value={sem.width ?? null}
          placeholder="Width"
          min={1}
          disabled={readOnly}
          onChange={(width) => set({ width: width > 0 ? width : null })}
        />
        <NumberField
          className="min-w-0 flex-1"
          label="H"
          value={sem.height ?? null}
          placeholder="Height"
          min={1}
          disabled={readOnly}
          onChange={(height) => set({ height: height > 0 ? height : null })}
        />
      </Row>
      {fill && !readOnly && (
        <button
          type="button"
          className="self-start text-xs leading-4 text-accent-text hover:underline"
          onClick={() => {
            const image = new Image();
            image.onload = () => set({ width: image.naturalWidth, height: image.naturalHeight });
            image.onerror = () => toast(describeError(new Error("That image couldn't be read.")), { tone: "error" });
            image.src = fill.src;
          }}
        >
          Read the size from the image
        </button>
      )}
    </>
  );
}

/** The inspector's Page SEO section for a selected page (a top-level frame): its head at a glance. */
export function PageSeoSection() {
  const { store, nodes } = useSelection();
  const selected = nodes.length === 1 && nodes[0]?.parentId === null && nodes[0].type === "frame" ? nodes[0] : null;
  // A breakpoint shows its base design's page SEO, which it shares.
  const frame = selected ? (store.node(baseOf(store.doc, selected.id)) ?? selected) : null;
  if (!frame) return null;
  const seo = resolveSeo(frame);
  const stored = frame.seo ?? {};
  return (
    <Section
      title="Page SEO"
      action={<span className="font-mono text-[11px] leading-[14px] text-text-fade">{pagePathOf(frame)}</span>}
    >
      <div className="flex flex-col gap-0.5">
        <span className={cn("truncate text-xs leading-4", stored.title ? "text-text" : "text-text-fade")}>
          {stored.title ? seo.title : "No title yet"}
        </span>
        <span className="line-clamp-2 text-[11.5px] leading-4 text-text-2">
          {stored.description ?? "No description"}
        </span>
      </div>
      <Row>
        <button
          type="button"
          onClick={() => openPageSeo(store, frame.id)}
          className="flex h-7 flex-1 items-center justify-center rounded-[8px] bg-field text-xs leading-4 text-text hover:bg-hover"
        >
          Edit page SEO
        </button>
      </Row>
    </Section>
  );
}
