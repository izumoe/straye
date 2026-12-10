import { Dialog } from "@base-ui/react/dialog";
import {
  auditPageSeo,
  JSON_LD_PRESETS,
  type JsonLdBlock,
  type JsonLdPreset,
  jsonLdPreset,
  type NodeData,
  type PageSeo,
  pagePathOf,
  resolveSeo,
  resolveTokenRefs,
  SEO_LIMITS,
  setPageSeo,
} from "@straye/doc";
import { Button, cn, useToast } from "@straye/ui";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { CloseIcon, MinusIcon } from "../icons";
import { Seg, SelectField } from "../panels/controls";
import { describeError } from "../panels/export-section";
import { type EditorStore, useEditor, useView } from "../store";
import { GooglePreview, PLATFORMS, type Platform, SocialPreview } from "./previews";
import { setFrameAsSocialImage, uploadSocialImage } from "./social-image";
import { type SeoTab, seoState, useSeo } from "./state";

// Page SEO (13 SEO and semantics, "Page SEO dialog"): a page's head, edited beside how it shows in a Google result
// and in shared link cards. Every field saves when it is left, like the inspector's, so the previews, the audit
// and copied code follow at once.

const TABS: { value: SeoTab; label: string }[] = [
  { value: "search", label: "Search" },
  { value: "social", label: "Social" },
  { value: "data", label: "Structured data" },
];

/** Writes page SEO fields as one undo step. */
function save(store: EditorStore, frameId: string, patch: Partial<Record<keyof PageSeo, unknown>>) {
  store.checkpoint();
  store.edit((doc) => setPageSeo(doc, frameId, patch));
  store.checkpoint();
}

export function SeoDialog() {
  const store = useEditor();
  const dialog = useSeo((view) => view.dialog);
  useView((view) => view.docTick);
  const frame = dialog ? store.node(dialog.frameId) : undefined;
  const close = () => seoState(store).set({ dialog: null });
  return (
    <Dialog.Root open={!!dialog && !!frame} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[rgb(14_18_27/0.28)] transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[980px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[24px] bg-tray p-1.5 shadow-dialog outline-none transition-[opacity,scale] duration-200 data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0">
          {frame && dialog && <DialogBody store={store} frame={frame} tab={dialog.tab} onClose={close} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DialogBody({
  store,
  frame,
  tab,
  onClose,
}: {
  store: EditorStore;
  frame: NodeData;
  tab: SeoTab;
  onClose: () => void;
}) {
  const readOnly = useView((view) => view.readOnly);
  const [platform, setPlatform] = useState<Platform>("x");
  const seo = frame.seo ?? {};
  const resolved = resolveSeo(frame);
  const findings = useMemo(() => auditPageSeo(frame), [frame]);
  const set = (patch: Partial<Record<keyof PageSeo, unknown>>) => save(store, frame.id, patch);
  const setTab = (next: SeoTab) => seoState(store).set({ dialog: { frameId: frame.id, tab: next } });
  const width = store.elements.get(frame.id)?.offsetWidth;
  const favicon = seo.favicon ? seo.favicon : undefined;
  const warnings = findings.length;

  return (
    <>
      <div className="flex min-h-0 overflow-hidden rounded-[18px] bg-card shadow-inner max-md:flex-col">
        <div className="flex w-[440px] shrink-0 flex-col gap-4 overflow-y-auto p-5 shadow-[inset_-1px_0_0_var(--color-border)] max-md:w-full">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <Dialog.Title className="text-[15px] leading-5 font-semibold tracking-[-0.02em] text-text">
                Page SEO
              </Dialog.Title>
              <Dialog.Description className="text-[12.5px] leading-[18px] text-text-2">
                {frame.name}
                {width ? `, ${width} wide` : ""}. Goes into the head of copied HTML and React.
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label="Close"
              className="flex size-6 shrink-0 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text"
            >
              <CloseIcon size={14} stroke={1.8} />
            </Dialog.Close>
          </div>
          <div
            role="tablist"
            aria-label="Page SEO"
            className="flex gap-0.5 rounded-[9px] bg-tray p-[3px] shadow-[0_0_0_1px_var(--color-line-soft)] dark:bg-[#151517]"
          >
            {TABS.map((item) => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={tab === item.value}
                onClick={() => setTab(item.value)}
                className={cn(
                  "h-[26px] flex-1 rounded-[7px] text-[12.5px] leading-4 tracking-[-0.01em] transition-colors",
                  tab === item.value ? "bg-plate font-semibold text-text shadow-plate" : "text-text-2 hover:text-text",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          {tab === "search" && <SearchTab store={store} frame={frame} set={set} readOnly={readOnly} />}
          {tab === "social" && <SocialTab store={store} frame={frame} set={set} readOnly={readOnly} />}
          {tab === "data" && <DataTab frame={frame} set={set} readOnly={readOnly} />}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-3.5 overflow-y-auto bg-inset p-5">
          <PreviewLabel>Google</PreviewLabel>
          <GooglePreview seo={resolved} favicon={favicon} />
          <div className="flex items-center justify-between gap-2 pt-1.5">
            <PreviewLabel>Shared link</PreviewLabel>
            <Seg label="Platform" options={PLATFORMS} value={platform} onChange={setPlatform} className="w-[260px]" />
          </div>
          <SocialPreview seo={resolved} platform={platform} />
          <SocialImageRow store={store} frame={frame} readOnly={readOnly} />
        </div>
      </div>
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-3 pr-2 pl-3.5">
        <span className="min-w-0 truncate text-[12.5px] leading-4 text-text-2">
          {warnings === 0
            ? `The head for ${pagePathOf(frame)} is complete.`
            : `${warnings} ${warnings === 1 ? "thing" : "things"} to fix: ${findings.map((finding) => finding.message.toLowerCase()).join(", ")}.`}
        </span>
        <Button variant="primary" onClick={onClose} className="h-[34px] px-3.5 text-[13.5px]">
          Done
        </Button>
      </div>
    </>
  );
}

function PreviewLabel({ children }: { children: ReactNode }) {
  return <span className="text-xs leading-4 font-semibold text-text-2">{children}</span>;
}

type Setter = (patch: Partial<Record<keyof PageSeo, unknown>>) => void;

// ---- Fields ----

const inputClass =
  "w-full min-w-0 rounded-[9px] bg-field px-2.5 text-[13px] leading-[18px] text-text outline-none placeholder:text-text-fade shadow-[inset_0_0_0_1px_transparent] transition-shadow focus:shadow-[0_0_0_1px_var(--color-accent),0_0_0_3px_var(--color-accent-tint)] disabled:opacity-60";

/** A labelled field that saves when left; a counter against the length search results show. */
function SeoField({
  label,
  value,
  onCommit,
  placeholder,
  limit,
  multiline,
  mono,
  disabled,
  prefix,
  rows = 3,
}: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  limit?: { min: number; max: number };
  multiline?: boolean;
  mono?: boolean;
  disabled?: boolean;
  prefix?: string;
  rows?: number;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? value;
  const length = text.trim().length;
  const tone = !limit || !length ? "" : length > limit.max || length < limit.min ? "warn" : "good";
  const commit = () => {
    if (draft !== null && draft !== value) onCommit(draft);
    setDraft(null);
  };
  const shared = {
    "aria-label": label,
    value: text,
    placeholder,
    disabled,
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    onBlur: commit,
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center justify-between">
        <span className="text-xs leading-4 font-semibold text-text">{label}</span>
        {limit && (
          <span
            className={cn(
              "font-mono text-[11px] leading-4",
              tone === "good"
                ? "text-[#2F7D4F] dark:text-[#6FCF97]"
                : tone === "warn"
                  ? "text-warn-text"
                  : "text-text-fade",
            )}
          >
            {length} / {limit.max}
          </span>
        )}
      </span>
      {multiline ? (
        <textarea
          {...shared}
          rows={rows}
          className={cn(
            inputClass,
            "resize-none py-2",
            mono && "font-mono text-xs leading-[18px]",
            tone === "warn" && "shadow-[inset_0_0_0_1px_var(--color-warn-line)]",
          )}
        />
      ) : (
        <span
          className={cn(
            inputClass,
            "flex h-8 items-center gap-0.5 px-0",
            tone === "warn" && "shadow-[inset_0_0_0_1px_var(--color-warn-line)]",
          )}
        >
          {prefix && <span className="pl-2.5 font-mono text-xs text-text-fade">{prefix}</span>}
          <input
            {...shared}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") {
                setDraft(null);
                event.currentTarget.blur();
              }
            }}
            className={cn(
              "h-full w-full min-w-0 bg-transparent outline-none placeholder:text-text-fade",
              prefix ? "pr-2.5" : "px-2.5",
              mono && "font-mono text-xs",
            )}
          />
        </span>
      )}
    </div>
  );
}

function SearchTab({
  store,
  frame,
  set,
  readOnly,
}: {
  store: EditorStore;
  frame: NodeData;
  set: Setter;
  readOnly: boolean;
}) {
  const seo = frame.seo ?? {};
  const theme = seo.themeColor ? resolveTokenRefs(seo.themeColor, store.doc.tokenDeclarations("light")) : "";
  const slugPlaceholder = pagePathOf({ name: frame.name }).slice(1) || "home page";
  return (
    <>
      <SeoField
        label="Title"
        value={seo.title ?? ""}
        placeholder={frame.name}
        limit={SEO_LIMITS.title}
        disabled={readOnly}
        onCommit={(title) => set({ title })}
      />
      <SeoField
        label="Description"
        value={seo.description ?? ""}
        placeholder="What the page offers, in a sentence or two."
        limit={SEO_LIMITS.description}
        multiline
        disabled={readOnly}
        onCommit={(description) => set({ description })}
      />
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <SeoField
            label="URL slug"
            prefix="/"
            mono
            value={seo.slug ?? ""}
            placeholder={slugPlaceholder}
            disabled={readOnly}
            onCommit={(slug) => set({ slug: slug.trim() ? slug : null })}
          />
        </div>
        <div className="w-[104px] shrink-0">
          <SeoField
            label="Language"
            mono
            value={seo.lang ?? ""}
            placeholder="en"
            disabled={readOnly}
            onCommit={(lang) => set({ lang })}
          />
        </div>
      </div>
      <SeoField
        label="Canonical URL"
        mono
        value={seo.canonical ?? ""}
        placeholder="https://example.com/"
        disabled={readOnly}
        onCommit={(canonical) => set({ canonical })}
      />
      <div className="flex items-center gap-2.5">
        <span className="flex-1 text-xs leading-4 font-semibold text-text">Search engines</span>
        <Seg
          label="Search engines"
          className="w-[200px]"
          disabled={readOnly}
          value={seo.robots === "noindex" ? "noindex" : "index"}
          options={[
            { value: "index", label: "Index" },
            { value: "noindex", label: "No index" },
          ]}
          onChange={(robots) => set({ robots })}
        />
      </div>
      <label className="flex items-center gap-2 text-xs leading-4 text-text-2">
        <input
          type="checkbox"
          checked={seo.follow !== false}
          disabled={readOnly}
          onChange={(event) => set({ follow: event.target.checked })}
          className="size-3.5 accent-[var(--color-accent)]"
        />
        Let search engines follow this page's links
      </label>
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <SeoField
            label="Favicon"
            mono
            value={seo.favicon ?? ""}
            placeholder="https://example.com/favicon.png"
            disabled={readOnly}
            onCommit={(favicon) => set({ favicon })}
          />
        </div>
        <div className="flex w-[150px] shrink-0 items-end gap-1.5">
          <div className="min-w-0 flex-1">
            <SeoField
              label="Theme colour"
              mono
              value={seo.themeColor ?? ""}
              placeholder="#296FF0"
              disabled={readOnly}
              onCommit={(themeColor) => set({ themeColor })}
            />
          </div>
          <span
            aria-hidden="true"
            className="mb-2 size-4 shrink-0 rounded-[4px] shadow-[inset_0_0_0_1px_var(--color-line)]"
            style={{ background: theme || "transparent" }}
          />
        </div>
      </div>
      <FaviconUpload store={store} frame={frame} disabled={readOnly} />
    </>
  );
}

function FaviconUpload({ store, frame, disabled }: { store: EditorStore; frame: NodeData; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  if (disabled || !store.upload) return null;
  return (
    <div className="-mt-2 flex">
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="text-xs leading-4 text-accent-text hover:underline"
      >
        Upload a favicon
      </button>
      <input
        ref={input}
        type="file"
        accept="image/png,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,image/webp"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file || !store.upload) return;
          void store
            .upload(file)
            .then((favicon) => save(store, frame.id, { favicon }))
            .catch((error: unknown) => toast(describeError(error), { tone: "error" }));
        }}
      />
    </div>
  );
}

function SocialTab({
  store,
  frame,
  set,
  readOnly,
}: {
  store: EditorStore;
  frame: NodeData;
  set: Setter;
  readOnly: boolean;
}) {
  const seo = frame.seo ?? {};
  const image = seo.socialImage;
  return (
    <>
      <SeoField
        label="Social title"
        value={seo.socialTitle ?? ""}
        placeholder={seo.title ?? frame.name}
        limit={SEO_LIMITS.socialTitle}
        disabled={readOnly}
        onCommit={(socialTitle) => set({ socialTitle })}
      />
      <SeoField
        label="Social description"
        value={seo.socialDescription ?? ""}
        placeholder={seo.description ?? "Uses the description."}
        limit={SEO_LIMITS.socialDescription}
        multiline
        disabled={readOnly}
        onCommit={(socialDescription) => set({ socialDescription })}
      />
      <SocialImagePicker store={store} frame={frame} readOnly={readOnly} />
      {image && (
        <SeoField
          label="Image alt text"
          value={image.alt ?? ""}
          placeholder="What the image shows"
          disabled={readOnly}
          onCommit={(alt) => set({ socialImage: { ...image, alt: alt.trim() || undefined } })}
        />
      )}
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <SeoField
            label="Site name"
            value={seo.siteName ?? ""}
            placeholder="Northwind"
            disabled={readOnly}
            onCommit={(siteName) => set({ siteName })}
          />
        </div>
        <div className="w-[150px] shrink-0">
          <SeoField
            label="X handle"
            mono
            value={seo.twitterSite ?? ""}
            placeholder="@northwind"
            disabled={readOnly}
            onCommit={(twitterSite) => set({ twitterSite })}
          />
        </div>
      </div>
    </>
  );
}

/** The frames the social image can be rendered from: every top-level frame on the canvas page in view. */
function useFrames(store: EditorStore): { value: string; label: string }[] {
  const pageId = useView((view) => view.pageId);
  useView((view) => view.docTick);
  return store
    .childIds(null, pageId)
    .map((id) => store.node(id))
    .filter((node): node is NodeData => node?.type === "frame")
    .map((node) => ({ value: node.id, label: node.name }));
}

function SocialImagePicker({ store, frame, readOnly }: { store: EditorStore; frame: NodeData; readOnly: boolean }) {
  const frames = useFrames(store);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const image = frame.seo?.socialImage;
  const run = (work: () => Promise<void>, done: string) => {
    setBusy(true);
    work()
      .then(() => toast(done))
      .catch((error: unknown) => toast(describeError(error), { tone: "error" }))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs leading-4 font-semibold text-text">Social image</span>
      <div className="flex gap-1.5">
        <SelectField
          label="Render a frame as the social image"
          className="h-8 min-w-0 flex-1"
          value={image?.frameId && frames.some((option) => option.value === image.frameId) ? image.frameId : null}
          placeholder="Render a frame at 1200 by 630"
          options={frames}
          disabled={readOnly || busy}
          onChange={(sourceId) => run(() => setFrameAsSocialImage(store, frame.id, sourceId), "Social image rendered")}
        />
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly || busy || !store.upload}
          onClick={() => input.current?.click()}
          className="h-8"
        >
          Upload
        </Button>
        {image && (
          <Button
            variant="ghost"
            size="sm"
            aria-label="Remove the social image"
            disabled={readOnly || busy}
            onClick={() => save(store, frame.id, { socialImage: null })}
            className="h-8 px-2"
          >
            <MinusIcon size={13} />
          </Button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) run(() => uploadSocialImage(store, frame.id, file), "Social image uploaded");
        }}
      />
      <span className="text-[11.5px] leading-4 text-text-2">
        {busy ? "Rendering..." : "Cropped from the top to 1.91:1. A frame made at 1200 by 630 comes out as designed."}
      </span>
    </div>
  );
}

/** Where the card's image came from, and the way to render it again after the design changed. */
function SocialImageRow({ store, frame, readOnly }: { store: EditorStore; frame: NodeData; readOnly: boolean }) {
  const image = frame.seo?.socialImage;
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!image) return null;
  const source = image.frameId ? store.node(image.frameId) : null;
  const when = image.renderedAt ? ago(image.renderedAt) : null;
  return (
    <div className="flex items-center gap-2 rounded-[10px] bg-card px-2.5 py-2 shadow-[0_0_0_1px_var(--color-line-soft)]">
      <img src={image.url} alt="" className="h-[17px] w-8 shrink-0 rounded-[3px] object-cover" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs leading-4 font-semibold text-text">
          {source ? `From ${source.name}` : image.frameId ? "From a frame no longer here" : "Uploaded image"}
        </span>
        <span className="truncate font-mono text-[11px] leading-[14px] text-text-fade">
          {image.width && image.height ? `${image.width} × ${image.height}` : "Size unknown"}
          {when ? `, rendered ${when}` : ""}
        </span>
      </div>
      {source && !readOnly && (
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          className="h-[26px] rounded-[8px] px-2.5 text-xs"
          onClick={() => {
            setBusy(true);
            setFrameAsSocialImage(store, frame.id, source.id)
              .then(() => toast("Social image rendered"))
              .catch((error: unknown) => toast(describeError(error), { tone: "error" }))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "Rendering..." : "Render again"}
        </Button>
      )}
    </div>
  );
}

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString();
}

// ---- Structured data ----

const PRESET_LABELS: Record<JsonLdPreset, string> = {
  Organization: "Organization",
  WebSite: "Website",
  Product: "Product",
  Article: "Article",
  LocalBusiness: "Local business",
  FAQPage: "FAQ",
};

function DataTab({ frame, set, readOnly }: { frame: NodeData; set: Setter; readOnly: boolean }) {
  const blocks = frame.seo?.jsonLd ?? [];
  const resolved = resolveSeo(frame);
  const write = (next: JsonLdBlock[]) => set({ jsonLd: next.length ? next : null });
  const add = (preset: JsonLdPreset) => {
    const data = jsonLdPreset(preset, {
      name: resolved.title,
      url: resolved.canonical,
      description: resolved.description,
      image: resolved.image?.url ?? "",
      siteName: resolved.siteName,
    });
    write([...blocks, { preset, json: JSON.stringify(data, null, 2) }]);
  };
  return (
    <>
      <span className="text-[12.5px] leading-[18px] text-text-2">
        JSON-LD tells search engines what the page is about: a business, a product, an article, answers to questions.
        Presets start from the page's own title, URL and image.
      </span>
      <SelectField
        label="Add structured data"
        className="h-8"
        value={null}
        placeholder="Add a preset"
        disabled={readOnly}
        options={JSON_LD_PRESETS.map((preset) => ({ value: preset, label: PRESET_LABELS[preset] }))}
        onChange={add}
      />
      {blocks.length === 0 && <span className="text-xs leading-4 text-text-fade">No structured data yet.</span>}
      {blocks.map((block, i) => (
        <JsonBlock
          key={`${i}-${block.preset}`}
          block={block}
          disabled={readOnly}
          onChange={(json) => write(blocks.map((other, j) => (j === i ? { ...other, json } : other)))}
          onRemove={() => write(blocks.filter((_, j) => j !== i))}
        />
      ))}
    </>
  );
}

function JsonBlock({
  block,
  disabled,
  onChange,
  onRemove,
}: {
  block: JsonLdBlock;
  disabled: boolean;
  onChange: (json: string) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? block.json;
  let error: string | null = null;
  try {
    JSON.parse(text);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "Not valid JSON";
  }
  const label = block.preset === "Custom" ? "Custom" : PRESET_LABELS[block.preset];
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs leading-4 font-semibold text-text">{label}</span>
        {!disabled && (
          <button
            type="button"
            aria-label={`Remove ${label}`}
            onClick={onRemove}
            className="flex size-6 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text"
          >
            <MinusIcon size={13} />
          </button>
        )}
      </div>
      <textarea
        aria-label={`${label} JSON-LD`}
        value={text}
        disabled={disabled}
        rows={Math.min(14, text.split("\n").length + 1)}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          // Only valid JSON is saved; the draft stays, marked, until it parses.
          if (draft === null || error) return;
          if (draft !== block.json) onChange(draft);
          setDraft(null);
        }}
        className={cn(
          inputClass,
          "resize-y py-2 font-mono text-[11.5px] leading-[17px]",
          error && "shadow-[inset_0_0_0_1px_var(--color-danger)]",
        )}
      />
      {error && <span className="text-[11.5px] leading-4 text-danger-text">{error}. Not saved yet.</span>}
    </div>
  );
}
