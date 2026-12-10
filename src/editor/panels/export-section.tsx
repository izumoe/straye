import { componentCode, type ExportSetting, responsiveCode, toJsx, toTailwindJsx } from "@straye/doc";
import { cn, useToast } from "@straye/ui";
import { useState } from "react";
import { AnimationOutputRow, animationOutput } from "../animation-output";
import { download, type ExportFormat, renderNode } from "../export";
import { autoSuffix, cleanSize, DEFAULT_EXPORT, exportFileName, exportScale, SIZE_PRESETS } from "../export-sizes";
import { MinusIcon, PlusIcon } from "../icons";
import { type CopyMetadata, pageOrLayersHtml, withPageHead } from "../seo/copy";
import { CopyHeadRow } from "../seo/copy-head";
import type { EditorStore } from "../store";
import { fieldClass, IconAction, Row, Section, SelectField, TextField } from "./controls";
import { useSelection } from "./use-selection";

// Export (03 Editor, "Section / Export (open)"): scale and format, the export button, and the copy-as-code buttons.
// PNG, JPG and WebP are pictures of the canvas; SVG and PDF are vectors measured from it (exporters/), loaded only
// when used.

export type AnyFormat = ExportFormat | "svg" | "pdf";

const FORMATS: { value: AnyFormat; label: string }[] = [
  { value: "png", label: "PNG" },
  { value: "jpg", label: "JPG" },
  { value: "webp", label: "WebP" },
  { value: "svg", label: "SVG" },
  { value: "pdf", label: "PDF" },
];

function baseName(name: string) {
  return name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Export";
}

/** Exports one layer with one export setting: its size read against the layer's box, its file name and suffix. */
export async function exportSetting(store: EditorStore, id: string, setting: ExportSetting) {
  const name = exportFileName(store.node(id)?.name ?? "Export", setting);
  if (setting.format === "svg") {
    const { exportSvg } = await import("../exporters");
    const svg = await exportSvg(store, id);
    download(new Blob([svg], { type: "image/svg+xml" }), name);
    return;
  }
  if (setting.format === "pdf") {
    const { exportPdf } = await import("../exporters");
    const bytes = await exportPdf(store, [id], store.node(id)?.name);
    download(new Blob([bytes as BlobPart], { type: "application/pdf" }), name);
    return;
  }
  const element = store.elements.get(id);
  const scale = exportScale(setting.scale, element?.offsetWidth ?? 0, element?.offsetHeight ?? 0);
  const blob = await renderNode(store, id, { format: setting.format, scale });
  download(blob, name);
}

/** Export: every export setting the layer has (2x PNG when it has none), one file each. */
export async function exportLayer(store: EditorStore, id: string): Promise<number> {
  const settings = store.node(id)?.exports ?? [DEFAULT_EXPORT];
  for (const setting of settings) await exportSetting(store, id, setting);
  return settings.length;
}

/** Exports one node to a file in the given format at a multiplier. */
export async function exportNode(store: EditorStore, id: string, format: AnyFormat, scale: number) {
  await exportSetting(store, id, { scale: `${scale}x`, format });
}
/** "Export combined PDF": one page per frame, top to bottom then left to right. */
export async function exportCombinedPdf(store: EditorStore, ids: string[], title: string) {
  const { exportPdf, readingOrder } = await import("../exporters");
  const bytes = await exportPdf(store, readingOrder(store, ids), title);
  download(new Blob([bytes as BlobPart], { type: "application/pdf" }), `${baseName(title)}.pdf`);
}

/** What went wrong, in words for the person: the clipboard refusing is the common case. */
export function describeError(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError")
    return "The browser blocked the clipboard. Click in the editor and try again.";
  return error instanceof Error ? error.message : "That didn't work.";
}

export async function copyAsSvg(store: EditorStore, id: string) {
  const { exportSvg } = await import("../exporters");
  await navigator.clipboard.writeText(await exportSvg(store, id));
}

export async function copyAsPng(store: EditorStore, id: string, scale = 2) {
  const blob = await renderNode(store, id, { format: "png", scale });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

/** Code for someone's project. Uploaded images have absolute URLs (convex/lib/assets.ts), so they load there too. */
const copyCode = (code: string) => navigator.clipboard.writeText(code);

// A frame with breakpoints copies as one component with media queries; designs with components copy as React
// function components, one per main, used by their instances. A page (one top-level frame) can carry its head
// (seo/copy.ts), once even for a responsive design: React as a framework's page module, HTML as a whole document.
export const copyAsTailwind = (store: EditorStore, head?: CopyMetadata) =>
  copyCode(
    withPageHead(
      store,
      store.view.selection,
      responsiveCode(store.doc, store.view.selection, "tailwind", { animation: animationOutput() }) ??
        componentCode(store.doc, store.view.selection, "tailwind", { animation: animationOutput() }) ??
        toTailwindJsx(store.doc, store.view.selection, { animation: animationOutput() }),
      head,
    ),
  );
export const copyAsReact = (store: EditorStore, head?: CopyMetadata) =>
  copyCode(
    withPageHead(
      store,
      store.view.selection,
      responsiveCode(store.doc, store.view.selection, "react", { animation: animationOutput() }) ??
        componentCode(store.doc, store.view.selection, "inline", { animation: animationOutput() }) ??
        toJsx(store.doc, store.view.selection, { animation: animationOutput() }),
      head,
    ),
  );
export const copyAsHtml = (store: EditorStore, ids: string[]) => copyCode(pageOrLayersHtml(store, ids));

export function ExportSection() {
  const { store, nodes, ids, readOnly } = useSelection();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!nodes.length) return null;
  const first = nodes[0];
  const label = nodes.length === 1 ? (first?.name ?? "") : `${nodes.length} layers`;
  const frames = nodes.filter((node) => node.type === "frame");
  // The settings shown are the first layer's (or the 2x PNG every layer exports with until it has its own); a
  // change writes them to every selected layer, so a mixed selection ends up the same.
  const settings = first?.exports ?? [DEFAULT_EXPORT];
  const write = (next: ExportSetting[]) => store.edit((doc) => doc.setExports(ids, next));
  const change = (i: number, patch: Partial<ExportSetting>) =>
    write(settings.map((setting, j) => (j === i ? { ...setting, ...patch } : setting)));
  const pdf = settings.some((setting) => setting.format === "pdf");

  const run = async (work: () => Promise<void>, done: string | (() => string)) => {
    setBusy(true);
    try {
      await work();
      toast(typeof done === "string" ? done : done());
    } catch (error) {
      toast(describeError(error), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const exportAll = () => {
    let files = 0;
    return run(async () => {
      for (const node of nodes) files += await exportLayer(store, node.id);
    }, "").then(() => toast(files === 1 ? "Exported 1 file to Downloads" : `Exported ${files} files to Downloads`));
  };

  const button =
    "flex h-[30px] min-w-0 items-center justify-center rounded-[9px] bg-control px-3 text-[12.5px] leading-4 font-semibold text-text shadow-secondary hover:shadow-secondary-hover disabled:opacity-60";

  return (
    <Section
      title="Export"
      action={
        <IconAction
          label="Add export setting"
          disabled={readOnly}
          onClick={() => {
            const last = settings[settings.length - 1] ?? DEFAULT_EXPORT;
            const next = SIZE_PRESETS.find(
              (size) => !settings.some((s) => s.scale === size && s.format === last.format),
            );
            write([...settings, { scale: next ?? "1x", format: last.format }]);
          }}
        >
          <PlusIcon size={13} />
        </IconAction>
      }
    >
      {settings.map((setting, i) => {
        const vector = setting.format === "svg" || setting.format === "pdf";
        const auto = autoSuffix(setting);
        return (
          <Row key={i}>
            <SizeField
              value={vector ? "1x" : setting.scale}
              disabled={readOnly || vector}
              onChange={(size) => change(i, { scale: size })}
            />
            <SelectField
              label="Format"
              className="min-w-0 flex-1"
              value={setting.format}
              options={FORMATS}
              disabled={readOnly}
              onChange={(format) => change(i, { format })}
            />
            <TextField
              className="w-[64px] shrink-0"
              value={setting.suffix ?? ""}
              placeholder={auto || "Suffix"}
              disabled={readOnly}
              onCommit={(suffix) => {
                // Clearing the field goes back to the suffix made from the size.
                const { suffix: _, ...rest } = setting;
                write(
                  settings.map((s, j) => (j === i ? (suffix.trim() ? { ...rest, suffix: suffix.trim() } : rest) : s)),
                );
              }}
            />
            {settings.length > 1 && (
              <IconAction
                label="Remove export setting"
                disabled={readOnly}
                onClick={() => write(settings.filter((_, j) => j !== i))}
              >
                <MinusIcon size={13} />
              </IconAction>
            )}
          </Row>
        );
      })}
      <button type="button" disabled={busy} onClick={() => void exportAll()} className={button}>
        <span className="truncate">Export {label}</span>
      </button>
      {pdf && frames.length > 1 && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(
              () =>
                exportCombinedPdf(
                  store,
                  frames.map((node) => node.id),
                  store.pages().find((p) => p.id === store.view.pageId)?.name ?? "Export",
                ),
              "Exported 1 file to Downloads",
            )
          }
          className={button}
        >
          <span className="truncate">Export combined PDF</span>
        </button>
      )}
      <CopyHeadRow ids={ids} />
      <AnimationOutputRow store={store} ids={ids} />
      <Row>
        <CopyButton
          disabled={busy}
          title="Alt T"
          onClick={() => void run(() => copyAsTailwind(store), "Copied as Tailwind")}
        >
          Copy as Tailwind
        </CopyButton>
        <CopyButton
          disabled={busy || nodes.length !== 1}
          title="Ctrl Shift C"
          onClick={() => {
            const element = store.elements.get(ids[0] as string);
            const png = settings.find((setting) => setting.format === "png") ?? DEFAULT_EXPORT;
            const scale = exportScale(png.scale, element?.offsetWidth ?? 0, element?.offsetHeight ?? 0);
            void run(() => copyAsPng(store, ids[0] as string, scale), "Copied as PNG");
          }}
        >
          Copy as PNG
        </CopyButton>
      </Row>
      <Row>
        <CopyButton
          disabled={busy}
          title="Alt R"
          onClick={() => void run(() => copyAsReact(store), "Copied as React CSS")}
        >
          Copy as React CSS
        </CopyButton>
        <CopyButton
          disabled={busy || nodes.length !== 1}
          onClick={() => void run(() => copyAsSvg(store, ids[0] as string), "Copied as SVG")}
        >
          Copy as SVG
        </CopyButton>
      </Row>
      <Row>
        <CopyButton disabled={busy} onClick={() => void run(() => copyAsHtml(store, ids), "Copied as HTML")}>
          Copy as HTML
        </CopyButton>
      </Row>
    </Section>
  );
}

/** A size: pick a preset or type one (2, 1.5x, 512w, 400h, 1080p). */
function SizeField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (size: string) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const listId = "straye-export-sizes";
  return (
    <label className={cn(fieldClass, "w-[68px] shrink-0 pr-1", disabled && "opacity-60")}>
      <input
        aria-label="Size"
        list={listId}
        disabled={disabled}
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => {
          setDraft(null);
          const size = cleanSize(event.currentTarget.value);
          if (size && size !== value) onChange(size);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            setDraft(null);
            event.currentTarget.blur();
          }
        }}
        className="w-full min-w-0 bg-transparent font-mono text-xs leading-4 text-text outline-none"
      />
      <datalist id={listId}>
        {SIZE_PRESETS.map((size) => (
          <option key={size} value={size} />
        ))}
      </datalist>
    </label>
  );
}
function CopyButton({
  children,
  onClick,
  disabled,
  title,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      onClick={onClick}
      className="flex h-7 min-w-0 flex-1 items-center justify-center rounded-[8px] bg-field px-2 text-xs leading-4 text-text hover:bg-hover disabled:opacity-50"
    >
      <span className="truncate">{children}</span>
    </button>
  );
}
