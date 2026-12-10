import {
  ACTION_LABELS,
  type Action,
  type AnimationOutput,
  breakpointFrames,
  breakpointKey,
  camelToKebab,
  componentCode,
  effectiveStyles,
  formatVideoTime,
  ICON_SETS,
  type NodeData,
  nodeRuns,
  PrototypeCode,
  pagePathOf,
  RUN_PROPS,
  rangeFormats,
  rangeLabel,
  resolveSeo,
  responsiveCode,
  SemanticCode,
  sanitizeSvg,
  seoPage,
  TRANSITION_LABELS,
  toJsx,
  toTailwindJsx,
  triggerLabel,
} from "@straye/doc";
import { cn, useToast } from "@straye/ui";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { AnimationOutputRow, useAnimationOutput } from "../animation-output";
import { download, renderNode } from "../export";
import { describeError } from "../panels/export-section";
import { variantName } from "../prototype/panel";
import { type EditorStore, useEditor, useTokens, useView } from "../store";
import { drawFitted, loadImage } from "../video-fill/media";
import {
  type AssetFormat,
  assetFileName,
  assetFormats,
  collectAssets,
  formatLabel,
  type InspectAsset,
  scaled,
} from "./assets";
import { type ColourEntry, cssRule, groupStyles, listedRuns, type StyleEntry, usedTokenCss } from "./styles";

// Developer inspect (12 Inspect and media): the right panel's Inspect tab. Read only, for anyone who can open the
// file, signed out on a share link included: a layer's CSS grouped as dev mode groups it, its colours with their
// tokens, its code as CSS, Tailwind or React, and its pictures, SVGs and videos to download at 1x, 2x or 3x. The
// spacing lines on the canvas come with it (overlay.tsx).

type CodeTab = "css" | "tailwind" | "react";

/** The tokens as CSS custom properties in the theme the canvas previews. */
function useTokenValues(): Record<string, string> {
  const tokens = useTokens();
  const preview = useView((view) => view.preview);
  return useMemo(() => {
    const out: Record<string, string> = {};
    for (const token of tokens) out[`--${token.name}`] = preview === "dark" ? token.dark : token.light;
    return out;
  }, [tokens, preview]);
}

export function InspectPanel() {
  const store = useEditor();
  const selection = useView((view) => view.selection);
  useView((view) => view.layoutTick);
  const nodes = selection.map((id) => store.node(id)).filter((node): node is NodeData => !!node);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6" data-inspect-panel="">
      {nodes.length === 0 ? (
        <p className="px-3.5 py-4 text-xs leading-[18px] text-text-fade">
          Select a layer to see its CSS, its spacing and its assets. Hover another layer to measure to it.
        </p>
      ) : (
        <>
          {nodes.length === 1 ? (
            <NodeStyles store={store} node={nodes[0] as NodeData} />
          ) : (
            <p className="px-3.5 pt-3 text-xs leading-4 text-text-fade">
              {nodes.length} layers. Select one to see its CSS.
            </p>
          )}
          <CodeSection store={store} ids={selection} name={nodes[0]?.name ?? "layer"} />
          <AssetsSection store={store} ids={selection} />
        </>
      )}
    </div>
  );
}

const TYPE_LABEL: Record<NodeData["type"], string> = {
  frame: "Frame",
  rectangle: "Rectangle",
  text: "Text",
  svg: "SVG",
  shape: "Shape",
};

function NodeStyles({ store, node }: { store: EditorStore; node: NodeData }) {
  const tokens = useTokenValues();
  const rect = store.rect(node.id);
  const parentRect = node.parentId ? store.rect(node.parentId) : null;
  const box = rect
    ? {
        width: rect.width,
        height: rect.height,
        x: parentRect ? rect.x - parentRect.x : rect.x,
        y: parentRect ? rect.y - parentRect.y : rect.y,
      }
    : undefined;
  const styles = effectiveStyles(store.doc, node, { topLevel: "export", code: true });
  const groups = groupStyles(styles, tokens, box, node.runs);
  const kind = node.icon ? "Icon" : node.instance ? "Instance" : node.component ? "Component" : TYPE_LABEL[node.type];
  const range = breakpointOf(store, node.id);
  return (
    <>
      <div className="flex flex-col gap-1 px-3.5 pt-3 pb-3 shadow-[inset_0_-1px_0_var(--color-border)]">
        <div className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-[12.5px] leading-4 font-semibold tracking-[-0.01em] text-text">
            {node.name}
          </span>
          <span className="shrink-0 text-xs leading-4 text-text-fade">{kind}</span>
        </div>
        {box && (
          <span className="font-mono text-[11px] leading-[14px] text-text-fade">
            {round(box.width)} × {round(box.height)} at {round(box.x)}, {round(box.y)}
          </span>
        )}
        {range && (
          <span className="truncate text-xs leading-4 text-text-2" data-inspect-breakpoint="">
            {range.name}, {rangeLabel(range).toLowerCase()}
            {range.media && <span className="font-mono text-[11px] text-text-fade"> {range.media}</span>}
          </span>
        )}
      </div>
      <StyleGroup title="Layout" entries={groups.layout} />
      {groups.typography.length > 0 && <StyleGroup title="Typography" entries={groups.typography} />}
      {node.type === "text" && <RunFacts store={store} node={node} tokens={tokens} />}
      {node.type === "text" && node.text && <TextContent text={node.text} />}
      {groups.colours.length > 0 && <ColourGroup colours={groups.colours} />}
      {groups.effects.length > 0 && <StyleGroup title="Effects" entries={groups.effects} />}
      <HtmlFacts store={store} node={node} />
      {node.parentId === null && node.type === "frame" && <PageSeoFacts store={store} node={node} />}
      {node.video && <VideoFacts node={node} />}
      {!!node.interactions?.length && <InteractionFacts store={store} node={node} />}
    </>
  );
}

const round = (value: number) => Math.round(value * 100) / 100;

/** The frame of a responsive design a layer is shown in, with its range, or null outside one. */
function breakpointOf(store: EditorStore, id: string) {
  const { frameId } = breakpointKey(store.doc, id);
  const frames = breakpointFrames(store.doc, frameId);
  return frames.length > 1 ? (frames.find((frame) => frame.id === frameId) ?? null) : null;
}

/** Rows of a label and a monospaced value, for the facts sections. */
function FactRows({ facts }: { facts: [string, string][] }) {
  return (
    <>
      {facts.map(([label, value]) => (
        <div key={label} className="flex min-h-6 items-center justify-between gap-3 px-1.5">
          <span className="shrink-0 text-xs leading-4 text-text-2">{label}</span>
          <span className="min-w-0 truncate text-right font-mono text-xs leading-4 text-text" title={value}>
            {value}
          </span>
        </div>
      ))}
    </>
  );
}

/** The element the layer is in code (semantics.ts): its tag, inferred or chosen, and its attributes. */
function HtmlFacts({ store, node }: { store: EditorStore; node: NodeData }) {
  const element = new SemanticCode(store.doc, "html").element(node.id);
  // What copied code writes for it, prototype links included (prototype-code.ts): a layer that links becomes an <a>,
  // or holds one, or navigates on click.
  const code = new PrototypeCode(store.doc, "inline", [node.id]).decorate("<div>…</div>", node);
  const tag = /^<([\w.]+)/.exec(code)?.[1] ?? element.tag;
  const facts: [string, string][] = [["tag", `<${tag}>${element.stored ? "" : " (inferred)"}`]];
  const open = code.slice(0, code.indexOf("…"));
  const outer = open.slice(0, open.indexOf(">") + 1);
  for (const [, name, value] of outer.matchAll(/\s([\w-]+)="([^"]*)"/g)) facts.push([name as string, value as string]);
  const inner = /<a href="([^"]*)"/.exec(open.slice(outer.length))?.[1];
  if (inner) facts.push(["link inside", inner]);
  const onClick = /onClick=\{\(\) => [^(]*\("([^"]*)"/.exec(outer)?.[1];
  if (onClick !== undefined) facts.push(["on click", `goes to ${onClick}`]);
  else if (/onClick=/.test(outer)) facts.push(["on click", "goes back"]);
  return (
    <InspectSection title="HTML">
      <FactRows facts={facts} />
    </InspectSection>
  );
}

/** A page's head as its page SEO makes it (seo.ts): a breakpoint shows its base design's, which it shares. */
function PageSeoFacts({ store, node }: { store: EditorStore; node: NodeData }) {
  const page = seoPage(store.doc, node.id);
  const seo = resolveSeo(page);
  const facts: [string, string][] = [
    ["title", seo.title],
    ["path", seo.path],
  ];
  if (seo.description) facts.push(["description", seo.description]);
  if (seo.canonical) facts.push(["canonical", seo.canonical]);
  if (seo.robots) facts.push(["robots", seo.robots]);
  if (seo.image) facts.push(["social image", seo.image.url]);
  if (seo.lang) facts.push(["lang", seo.lang]);
  if (seo.jsonLd.length) facts.push(["JSON-LD", `${seo.jsonLd.length} block${seo.jsonLd.length === 1 ? "" : "s"}`]);
  return (
    <InspectSection title="Page SEO" hint={page.id === node.id ? undefined : `From ${page.name}`}>
      <FactRows facts={facts} />
    </InspectSection>
  );
}

/** What a layer does in the prototype, for whoever builds it: each trigger and what it runs. */
function InteractionFacts({ store, node }: { store: EditorStore; node: NodeData }) {
  const describe = (action: Action) => {
    const target = "destinationId" in action ? store.node(action.destinationId)?.name : undefined;
    const where =
      action.type === "openUrl"
        ? action.url
        : action.type === "changeTo"
          ? (variantName(store, action.variantId) ?? undefined)
          : target;
    const how =
      "transition" in action && action.transition.type !== "instant" ? TRANSITION_LABELS[action.transition.type] : "";
    return [ACTION_LABELS[action.type], where, how && `(${how.toLowerCase()})`].filter(Boolean).join(" ");
  };
  return (
    <InspectSection title="Interactions">
      {(node.interactions ?? []).map((interaction) => (
        <div key={interaction.id} className="flex min-w-0 flex-col gap-0.5 px-1.5 py-1">
          <span className="text-xs leading-4 text-text-2">{triggerLabel(interaction.trigger)}</span>
          <span className="text-xs leading-4 break-words text-text">
            {interaction.actions.map(describe).join(", then ")}
          </span>
        </div>
      ))}
    </InspectSection>
  );
}

/** Copies text, saying so on the row for a moment. */
function useCopy(): [string | null, (key: string, text: string) => void] {
  const toast = useToast();
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  return [
    copied,
    (key, text) => {
      navigator.clipboard.writeText(text).then(
        () => setCopied(key),
        (error: unknown) => toast(describeError(error), { tone: "error" }),
      );
    },
  ];
}

function InspectSection({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col px-2 pt-3 pb-3 shadow-[inset_0_-1px_0_var(--color-border)]">
      <header className="flex h-5 items-center justify-between gap-2 px-1.5 pb-1">
        <h3 className="text-[12.5px] leading-4 font-semibold tracking-[-0.01em] text-text">{title}</h3>
        {hint && <span className="text-xs leading-4 text-text-fade">{hint}</span>}
      </header>
      <div className="flex flex-col gap-0.5">{children}</div>
    </section>
  );
}

function StyleGroup({ title, entries }: { title: string; entries: StyleEntry[] }) {
  const [copied, copy] = useCopy();
  return (
    <InspectSection title={title} hint={title === "Layout" ? "Click a value to copy" : undefined}>
      {entries.map((item) => {
        const key = `${item.prop}`;
        const long = item.value.length > 26;
        return (
          <button
            key={key}
            type="button"
            title={item.token ? `${item.raw} = ${item.value}` : item.value}
            onClick={() => copy(key, item.raw)}
            className={cn(
              "group flex min-w-0 gap-3 rounded-[6px] px-1.5 text-left hover:bg-hover",
              long ? "flex-col items-stretch gap-0.5 py-1" : "h-6 items-center justify-between",
              copied === key && "bg-hover",
            )}
          >
            <span className="shrink-0 text-xs leading-4 text-text-2">{item.prop}</span>
            <span
              className={cn(
                "min-w-0 font-mono text-xs leading-4",
                long ? "break-words" : "truncate text-right",
                copied === key || item.token ? "text-accent-text" : "text-text",
              )}
            >
              {copied === key ? `Copied ${item.token ? item.raw : item.value}` : item.token ? item.token : item.value}
            </span>
          </button>
        );
      })}
    </InspectSection>
  );
}

/**
 * The type of the characters the caret or selection is in, while the text is being typed into (@straye/doc
 * rich-text.ts): what each run sets over the layer, Mixed where the selected runs differ. Outside editing, a
 * formatted text lists its runs and what each sets.
 */
function RunFacts({ store, node, tokens }: { store: EditorStore; node: NodeData; tokens: Record<string, string> }) {
  const range = useView((view) => (view.editingText === node.id ? view.textRange : null));
  if (range && range.id === node.id) {
    const pieces = rangeFormats(nodeRuns(node), range.start, range.end);
    const shared: Record<string, string> = {};
    const mixed: [string, string][] = [];
    for (const prop of RUN_PROPS) {
      const values = new Set(pieces.map((piece) => piece.styles[prop] ?? node.styles[prop] ?? ""));
      const [only] = values;
      if (values.size > 1) mixed.push([prop, "Mixed"]);
      else if (only && only !== node.styles[prop]) shared[prop] = only;
    }
    const link = pieces.length === 1 ? pieces[0]?.link : undefined;
    const groups = groupStyles(shared, tokens);
    const facts: [string, string][] = [...mixed];
    if (link) facts.push(["link", link.href ?? pagePathOf(store.node(link.nodeId) ?? { name: "" })]);
    const title = range.end > range.start ? "Selection" : "At the caret";
    if (!groups.typography.length && !groups.colours.length && !facts.length)
      return (
        <InspectSection title={title}>
          <p className="px-1.5 text-xs leading-4 text-text-fade">The layer's own type.</p>
        </InspectSection>
      );
    return (
      <>
        {groups.typography.length > 0 && <StyleGroup title={title} entries={groups.typography} />}
        {groups.colours.length > 0 && <ColourGroup colours={groups.colours} />}
        {facts.length > 0 && (
          <InspectSection title={groups.typography.length ? `${title}, more` : title}>
            <FactRows facts={facts} />
          </InspectSection>
        )}
      </>
    );
  }
  const runs = listedRuns(node.runs);
  if (!runs.length) return null;
  return (
    <InspectSection title="Runs" hint="Over the layer's type">
      <FactRows
        facts={runs.slice(0, 12).map((run, i) => {
          const css = Object.entries(run.styles ?? {})
            .map(([prop, value]) => `${camelToKebab(prop)}: ${value}`)
            .join("; ");
          const link = run.link
            ? `link ${run.link.href ?? pagePathOf(store.node(run.link.nodeId) ?? { name: "" })}`
            : "";
          const words = run.text.replace(/\s+/g, " ").trim().slice(0, 24) || "Spaces";
          return [`${i + 1}. ${words}`, [css, link].filter(Boolean).join("; ")];
        })}
      />
    </InspectSection>
  );
}

function TextContent({ text }: { text: string }) {
  const [copied, copy] = useCopy();
  return (
    <InspectSection title="Content" hint={copied ? "Copied" : undefined}>
      <button
        type="button"
        onClick={() => copy("text", text)}
        className="rounded-[6px] px-1.5 py-1 text-left text-xs leading-[18px] whitespace-pre-wrap text-text hover:bg-hover"
      >
        {text}
      </button>
    </InspectSection>
  );
}

function ColourGroup({ colours }: { colours: ColourEntry[] }) {
  const [copied, copy] = useCopy();
  return (
    <InspectSection title="Colours">
      {colours.map((colour, i) => {
        const key = `${colour.prop}${i}`;
        return (
          <button
            key={key}
            type="button"
            title={colour.token ? `var(--${colour.token}) = ${colour.value}` : colour.value}
            onClick={() => copy(key, colour.token ? `var(--${colour.token})` : colour.value)}
            className={cn(
              "flex h-7 min-w-0 items-center gap-2 rounded-[6px] px-1.5 text-left hover:bg-hover",
              copied === key && "bg-hover",
            )}
          >
            <span
              className="size-4 shrink-0 rounded-[4px] shadow-[inset_0_0_0_1px_var(--color-line)]"
              style={{ background: colour.value }}
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-xs leading-4",
                colour.token ? "text-accent-text" : "text-text",
              )}
            >
              {copied === key ? "Copied" : (colour.token ?? "No token")}
            </span>
            <span className="w-[86px] shrink-0 truncate text-right font-mono text-[11px] leading-4 text-text">
              {colour.value}
            </span>
            <span className="w-11 shrink-0 text-right text-xs leading-4 text-text-fade">{colour.usage}</span>
          </button>
        );
      })}
    </InspectSection>
  );
}

function VideoFacts({ node }: { node: NodeData }) {
  const video = node.video;
  if (!video) return null;
  const facts: [string, string][] = [
    ["source", video.name ?? "Video"],
    ["object-fit", video.fit],
    [
      "playback",
      [video.autoplay && "autoplay", video.loop && "loop", video.muted && "muted"].filter(Boolean).join(", ") ||
        "paused",
    ],
    ["speed", `${video.speed}x`],
    ["start", formatVideoTime(video.start)],
  ];
  if (video.duration) facts.push(["duration", formatVideoTime(video.duration)]);
  return (
    <InspectSection title="Video">
      {facts.map(([label, value]) => (
        <div key={label} className="flex h-6 items-center justify-between gap-3 px-1.5">
          <span className="text-xs leading-4 text-text-2">{label}</span>
          <span className="truncate font-mono text-xs leading-4 text-text">{value}</span>
        </div>
      ))}
    </InspectSection>
  );
}

// ---- Code ----

function codeFor(
  store: EditorStore,
  ids: string[],
  tab: CodeTab,
  name: string,
  tokens: Record<string, string>,
  animation: AnimationOutput,
): string {
  if (tab === "css") {
    const node = store.node(ids[0] ?? "");
    if (!node) return "";
    const styles = effectiveStyles(store.doc, node, { topLevel: "export", code: true });
    const vars = usedTokenCss(styles, tokens);
    // A layer as a breakpoint shows it applies inside that breakpoint's media query.
    const range = breakpointOf(store, node.id);
    const rule = cssRule(name, styles);
    const scoped = range?.media
      ? `/* ${range.name}, ${rangeLabel(range).toLowerCase()} */\n@media ${range.media} {\n${rule.replace(/^/gm, "  ")}\n}`
      : rule;
    return `${vars ? `${vars}\n\n` : ""}${scoped}`;
  }
  // As copy does: a frame with breakpoints is one component with media queries.
  // Uploaded images already have absolute URLs (convex/lib/assets.ts), so the code works in any project.
  const options = { animation };
  return tab === "tailwind"
    ? (responsiveCode(store.doc, ids, "tailwind", options) ??
        componentCode(store.doc, ids, "tailwind", options) ??
        toTailwindJsx(store.doc, ids, options))
    : (responsiveCode(store.doc, ids, "react", options) ??
        componentCode(store.doc, ids, "inline", options) ??
        toJsx(store.doc, ids, options));
}

function CodeSection({ store, ids, name }: { store: EditorStore; ids: string[]; name: string }) {
  const [tab, setTab] = useState<CodeTab>("css");
  const tokens = useTokenValues();
  const tick = useView((view) => view.layoutTick);
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const animation = useAnimationOutput();
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is the doc's change signal.
  const code = useMemo(() => {
    try {
      return codeFor(store, ids, tab, name, tokens, animation);
    } catch (error) {
      return `/* ${describeError(error)} */`;
    }
  }, [store, ids, tab, name, tokens, animation, tick]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <section className="flex flex-col gap-2.5 px-3.5 pt-3 pb-3.5 shadow-[inset_0_-1px_0_var(--color-border)]">
      <header className="flex h-5 items-center justify-between gap-2">
        <h3 className="text-[12.5px] leading-4 font-semibold tracking-[-0.01em] text-text">Code</h3>
      </header>
      <div className="flex items-center gap-2">
        <div
          role="radiogroup"
          aria-label="Code format"
          className="flex min-w-0 flex-1 gap-0.5 rounded-[8px] bg-field p-0.5"
        >
          {(
            [
              ["css", "CSS"],
              ["tailwind", "Tailwind"],
              ["react", "React"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={tab === value}
              onClick={() => setTab(value)}
              className={cn(
                "flex h-6 min-w-0 flex-1 items-center justify-center rounded-[6px] px-1.5 text-xs leading-4",
                tab === value ? "bg-plate font-semibold text-text shadow-plate" : "text-text-2 hover:text-text",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() =>
            navigator.clipboard.writeText(code).then(
              () => setCopied(true),
              (error: unknown) => toast(describeError(error), { tone: "error" }),
            )
          }
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-[8px] bg-card px-[9px] text-xs leading-4 font-semibold text-text shadow-[0_0_0_1px_var(--color-line),0_1px_2px_rgb(14_18_27/0.06)] dark:bg-[#2a2a2f]"
        >
          <CopyGlyph />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {tab !== "css" && <AnimationOutputRow store={store} ids={ids} />}
      <pre
        data-code={tab}
        className="max-h-[320px] overflow-auto rounded-[10px] bg-inset px-3 py-2.5 font-mono text-[11.5px] leading-[18px] text-body shadow-[inset_0_0_0_1px_var(--color-line-soft)]"
      >
        {code}
      </pre>
    </section>
  );
}

// ---- Assets ----

function AssetsSection({ store, ids }: { store: EditorStore; ids: string[] }) {
  const tick = useView((view) => view.layoutTick);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is the doc's change signal.
  const { assets, more } = useMemo(() => collectAssets(store, ids), [store, ids, tick]);
  return (
    <InspectSection title="Assets" hint={assets.length ? `${assets.length + more}` : undefined}>
      {assets.length === 0 ? (
        <p className="px-1.5 text-xs leading-4 text-text-fade">No pictures, SVGs or videos in this selection.</p>
      ) : (
        <div className="flex flex-col gap-1.5 px-1.5">
          {assets.map((asset) => (
            <AssetRow key={asset.key} store={store} asset={asset} />
          ))}
          {more > 0 && <p className="text-xs leading-4 text-text-fade">and {more} more</p>}
        </div>
      )}
    </InspectSection>
  );
}

const SCALES = [1, 2, 3];

function AssetRow({ store, asset }: { store: EditorStore; asset: InspectAsset }) {
  const toast = useToast();
  const formats = assetFormats(asset);
  const [format, setFormat] = useState<AssetFormat>(formats[0] as AssetFormat);
  const [scale, setScale] = useState(2);
  const [busy, setBusy] = useState(false);
  const run = () => {
    setBusy(true);
    downloadAsset(store, asset, format, scale)
      .catch((error: unknown) => toast(describeError(error), { tone: "error" }))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] bg-tray p-1.5 dark:bg-[#1c1c1f]" data-asset={asset.kind}>
      <div className="flex min-w-0 items-center gap-2">
        <AssetThumb store={store} asset={asset} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[12.5px] leading-4 text-text">{asset.name}</span>
          <span className="truncate font-mono text-[11px] leading-[14px] text-text-fade">
            {assetMeta(store, asset)}
          </span>
        </span>
      </div>
      <div className="flex items-center gap-1">
        <select
          aria-label={`Format for ${asset.name}`}
          value={format}
          onChange={(event) => setFormat(event.target.value as AssetFormat)}
          className="h-6 w-[66px] shrink-0 rounded-[6px] bg-card px-1 font-mono text-xs text-text shadow-[0_0_0_1px_var(--color-line-soft)] outline-none dark:bg-[#2a2a2f]"
        >
          {formats.map((value) => (
            <option key={value} value={value}>
              {formatLabel(asset, value)}
            </option>
          ))}
        </select>
        <div className="flex min-w-0 flex-1 gap-0.5">
          {SCALES.map((value) => (
            <button
              key={value}
              type="button"
              disabled={!scaled(format)}
              aria-pressed={scaled(format) && scale === value}
              onClick={() => setScale(value)}
              className={cn(
                "flex h-6 w-[30px] items-center justify-center rounded-[6px] font-mono text-xs leading-4 disabled:opacity-40",
                scaled(format) && scale === value
                  ? "bg-accent-tint text-accent-text shadow-[inset_0_0_0_1px_var(--color-accent-line)]"
                  : "text-text-2 hover:bg-hover hover:text-text",
              )}
            >
              {value}x
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-label={`Download ${asset.name}`}
          title="Download"
          disabled={busy}
          onClick={run}
          className="flex h-6 w-7 shrink-0 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text disabled:opacity-50"
        >
          <DownloadGlyph />
        </button>
      </div>
    </div>
  );
}

function assetMeta(store: EditorStore, asset: InspectAsset): string {
  const element = store.elements.get(asset.nodeId);
  const size = element ? `${element.offsetWidth} × ${element.offsetHeight}` : "";
  if (asset.kind === "video") {
    const length = asset.video.duration ? formatVideoTime(asset.video.duration) : "";
    return [asset.video.type === "video/webm" ? "WebM" : "MP4", length].filter(Boolean).join(" ");
  }
  if (asset.kind === "svg")
    return [asset.icon ? `${ICON_SETS[asset.icon.set].label} icon` : "SVG", size].filter(Boolean).join(" ");
  return [formatLabel(asset, "original"), size].filter(Boolean).join(" ");
}

function AssetThumb({ store, asset }: { store: EditorStore; asset: InspectAsset }) {
  const node = store.node(asset.nodeId);
  const base = "size-7 shrink-0 overflow-hidden rounded-[6px] shadow-[inset_0_0_0_1px_var(--color-line-soft)]";
  if (asset.kind === "svg")
    return (
      <span
        className={cn(base, "flex items-center justify-center bg-card p-1 [&>svg]:size-full")}
        style={{
          color: store.elements.get(asset.nodeId)
            ? getComputedStyle(store.elements.get(asset.nodeId) as Element).color
            : undefined,
        }}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised SVG markup from the document, as the canvas draws it.
        dangerouslySetInnerHTML={{ __html: sanitizeSvg(node?.svg ?? "") }}
      />
    );
  const url = asset.kind === "video" ? asset.video.poster : asset.url;
  return (
    <span
      className={cn(base, "bg-[#0E121B] bg-cover bg-center")}
      style={url ? { backgroundImage: `url("${url}")` } : undefined}
    />
  );
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

/**
 * A file from a URL, saved as the layer's name with the extension its URL has, or else the one its type says.
 * Uploads are this site's, so they fetch without CORS trouble.
 */
async function downloadUrl(url: string, name: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("That file isn't available any more.");
  const blob = await response.blob();
  const extension =
    /\.(\w{2,5})$/.exec(new URL(url, window.location.href).pathname)?.[1] ?? EXTENSIONS[blob.type] ?? "bin";
  download(blob, assetFileName(name, extension));
}

const MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const;

async function downloadAsset(store: EditorStore, asset: InspectAsset, format: AssetFormat, scale: number) {
  if (asset.kind === "video") {
    if (format === "poster" && asset.video.poster) {
      return downloadUrl(asset.video.poster, `${asset.name} poster`);
    }
    return downloadUrl(asset.video.src, asset.name);
  }
  if (asset.kind === "svg") {
    if (format === "png") {
      const blob = await renderNode(store, asset.nodeId, { format: "png", scale });
      return download(blob, assetFileName(asset.name, "png", scale));
    }
    const { exportSvg } = await import("../exporters");
    const svg = await exportSvg(store, asset.nodeId);
    return download(new Blob([svg], { type: "image/svg+xml" }), assetFileName(asset.name, "svg"));
  }
  if (format === "original" || !scaled(format)) {
    return downloadUrl(asset.url, asset.name);
  }
  // The picture as the layer shows it (its fit in the layer's box), at the chosen scale.
  const element = store.elements.get(asset.nodeId);
  if (!element) throw new Error("That layer isn't on the canvas right now.");
  const image = await loadImage(asset.url);
  const canvas = drawFitted(
    image,
    { width: image.naturalWidth, height: image.naturalHeight },
    { width: element.offsetWidth * scale, height: element.offsetHeight * scale },
    asset.fit,
  );
  const type = MIME[format];
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
  if (!blob) throw new Error("The picture came out empty.");
  download(blob, assetFileName(asset.name, format, scale));
}

function CopyGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <rect x="9" y="9" width="12" height="12" rx="2.5" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" strokeLinecap="round" />
    </svg>
  );
}

function DownloadGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14" />
    </svg>
  );
}
