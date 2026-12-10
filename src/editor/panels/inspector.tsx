import { Menu } from "@base-ui/react/menu";
import {
  baseOf,
  canHaveBreakpoints,
  DEFAULT_GUIDE,
  type NodeData,
  normalizeAnimation,
  px,
  readTransform,
  renameLayer,
} from "@straye/doc";
import { cn, Tooltip } from "@straye/ui";
import { type ReactNode, useDeferredValue, useEffect, useState } from "react";
import { zoomStep, zoomTo100, zoomToFit, zoomToSelection } from "../actions";
import { useCollab } from "../collab";
import { CommentsButton } from "../comments/panel";
import { CheckIcon, ChevronDown, EyeIcon, PlusIcon } from "../icons";
import { InspectPanel } from "../inspect/panel";
import { useReducedMotion } from "../motion/clock";
import { usePresence } from "../presence";
import { PresentTopButton } from "../prototype/inspector-tabs";
import { PrototypePanel } from "../prototype/panel";
import { type ToggleSetting, useEditor, usePages, useView } from "../store";
import { writeTextStyles } from "../text-format";
import { applyClipPreset, CLIP_PRESETS, hasMask } from "../tools/masks";
import { AnimationSection } from "./animation-section";
import { BooleanSection } from "./boolean-section";
import { BreakpointOverridesSection, BreakpointsSection } from "./breakpoint-sections";
import { ColorField } from "./color-picker";
import { ComponentSections } from "./component-sections";
import { Section } from "./controls";
import { strokeStyles } from "./css-values";
import { EmbedSection } from "./embed-section";
import { ExportSection } from "./export-section";
import {
  ConstraintsSection,
  FontFeaturesSection,
  FontVariationsSection,
  formatFeatures,
  formatVariations,
  GuidesSection,
  OtherStylesSection,
  TextDecorationSection,
  TextStrokeSection,
  ThemeModeSection,
} from "./extra-sections";
import { FramePresets } from "./frame-presets";
import { GridItemSection, GridSection } from "./grid-sections";
import { AppearanceSection, FlexSection, LayoutSection } from "./layout-sections";
import { MaskSection } from "./mask-section";
import {
  addEffectToSelection,
  BorderSection,
  EffectsSection,
  FillSection,
  getEffectsState,
  OutlineSection,
} from "./paint-sections";
import { PresenceAvatars } from "./people";
import { RightTabs } from "./right-tabs";
import { SelectionColorsSection } from "./selection-colors-section";
import { PageSeoSection, SemanticsSection } from "./semantics-section";
import { SvgPaintSection } from "./svg-section";
import { FormattingSection, LinkSection, TextSection } from "./text-sections";
import { allPreserve, Conflicted, HiddenByPreserve, SceneSection, TransformSection } from "./transform-section";
import { InspectedSelection, useInspectedSelection } from "./use-selection";
import { VideoSection } from "./video-section";

// The right panel: the top bar (people here, zoom, share) above the inspector, whose sections follow the
// selected node's type. With nothing selected it shows the page.

export function Inspector() {
  const live = useView((view) => view.selection);
  const selection = useDeferredValue(live);
  // While the sections still show the previous selection, they take no clicks: an action there would land on the
  // layers just selected, not the ones on screen. It lasts until the deferred render commits, a frame or two.
  const stale = selection !== live;
  const tool = useView((view) => view.tool);
  const tab = useView((view) => view.rightTab);
  return (
    // Focus moving in here keeps a text in edit mode, so its selected characters can be styled (text-editor.tsx).
    <aside
      data-keeps-text-edit
      className="flex h-full w-[272px] shrink-0 flex-col bg-card shadow-[inset_1px_0_0_var(--color-border)] max-md:hidden"
    >
      <TopBar />
      <RightTabs />
      {tab === "inspect" ? (
        <InspectPanel />
      ) : (
        <div
          className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6", stale && "pointer-events-none")}
          aria-busy={stale || undefined}
        >
          {tab === "prototype" ? (
            <PrototypePanel />
          ) : tool === "frame" ? (
            <FramePresets />
          ) : selection.length === 0 ? (
            <PageSection />
          ) : (
            <InspectedSelection.Provider value={selection}>
              <NodeSections />
            </InspectedSelection.Provider>
          )}
        </div>
      )}
    </aside>
  );
}

function SelectionTitle({ nodes, readOnly }: { nodes: NodeData[]; readOnly: boolean }) {
  const store = useEditor();
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const single = nodes.length === 1 ? nodes[0] : undefined;
  const canRename = Boolean(single && !readOnly && !single.source);
  const isEditing = Boolean(single && editing?.id === single.id);

  const commit = () => {
    if (!single || !editing || editing.id !== single.id) return;
    const trimmed = editing.draft.trim();
    if (trimmed && trimmed !== single.name) {
      store.checkpoint();
      store.edit((doc) => renameLayer(doc, single.id, trimmed));
      store.checkpoint();
    }
    setEditing(null);
  };

  return (
    <div className="flex h-10 shrink-0 items-center px-3.5 shadow-[inset_0_-1px_0_var(--color-border)]">
      {isEditing && single && editing ? (
        <input
          ref={(el) => {
            if (!el || el.dataset.ready) return;
            el.dataset.ready = "1";
            el.focus();
            el.select();
          }}
          aria-label="Layer name"
          value={editing.draft}
          onChange={(event) => setEditing({ id: single.id, draft: event.target.value })}
          onBlur={commit}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setEditing(null);
            }
          }}
          className="h-7 w-full rounded-[8px] bg-field px-2 text-[13px] leading-4 font-semibold tracking-[-0.01em] text-text shadow-[0_0_0_1px_var(--color-accent),0_0_0_3px_var(--color-accent-tint)] outline-none"
        />
      ) : single && canRename ? (
        <button
          type="button"
          title="Click to rename"
          onClick={() => setEditing({ id: single.id, draft: single.name })}
          className="-mx-1.5 flex h-7 min-w-0 flex-1 items-center rounded-[7px] px-1.5 text-left text-[13px] leading-4 font-semibold tracking-[-0.01em] text-text transition-colors hover:bg-tray"
        >
          <span className="truncate">{single.name}</span>
        </button>
      ) : (
        <span className="truncate text-[13px] leading-4 font-semibold tracking-[-0.01em] text-text">
          {single ? single.name : `${nodes.length} layers`}
        </span>
      )}
    </div>
  );
}

function hasValues(record: Record<string, unknown> | undefined): boolean {
  return Boolean(record && Object.values(record).some((v) => v !== undefined && v !== null && v !== "" && v !== false));
}

function NodeSections() {
  const store = useEditor();
  const selection = useInspectedSelection();
  const readOnly = useView((view) => view.readOnly);
  useView((view) => view.docTick);
  const [revealed, setRevealed] = useState<{ key: string; items: string[] }>({ key: "", items: [] });

  const nodes = selection.map((id) => store.node(id)).filter((node): node is NodeData => !!node);
  if (!nodes.length) return null;

  const selKey = selection.join(",");
  const isRevealed = (id: string) => revealed.key === selKey && revealed.items.includes(id);
  const reveal = (id: string) =>
    setRevealed((prev) => ({
      key: selKey,
      items: prev.key === selKey ? (prev.items.includes(id) ? prev.items : [...prev.items, id]) : [id],
    }));
  const isShown = (id: string, active: boolean) => active || isRevealed(id);

  const allFrames = nodes.every((node) => node.type === "frame");
  // Layers inside an instance take overrides of their styles only: constraints, guides and export settings are
  // the main's.
  const inInstance = nodes.some((node) => node.source);
  // A frame keeping nested layers 3D can't have what would flatten them (Figma's rule, @straye/doc transform.ts).
  const preserve = allPreserve(nodes);
  const { text, allBoxy, canShadow, canInner, hasDrop, hasInner, hasFilters, hasAnyEffect } = getEffectsState(
    nodes,
    preserve,
  );

  const single = nodes.length === 1 ? nodes[0] : undefined;
  const top = single ? store.path(single.id)[0] : undefined;
  const topRaw = top ? store.doc.rawNode(top) : null;
  const canBreakpoints = Boolean(
    single && top === single.id && topRaw && (topRaw.breakpoint || canHaveBreakpoints(topRaw)),
  );
  const hasBreakpoints = Boolean(single && top && (topRaw?.breakpoint || store.isResponsive(top)));

  const hasTransform = nodes.some(
    (node) => Object.keys(readTransform(node)).some((key) => key !== "rotate") || Boolean(node.styles.transform),
  );
  const hasScene = allFrames && nodes.some((node) => Object.keys(node.scene3d ?? {}).length > 0);
  const hasAnimation = nodes.some((node) => (node.animation?.length ?? 0) > 0);
  const hasOutline =
    !preserve &&
    !text &&
    allBoxy &&
    nodes.some((node) =>
      Boolean(node.styles.outline || node.styles.outlineWidth || node.styles.outlineStyle || node.styles.outlineColor),
    );
  const hasTextDecoration =
    !preserve &&
    text &&
    nodes.some((node) => {
      const line = node.styles.textDecorationLine ?? node.styles.textDecoration ?? "";
      if (line !== "" && line !== "none") return true;
      return node.runs?.some((run) => {
        const runLine = run.styles?.textDecorationLine ?? "";
        return runLine !== "" && runLine !== "none";
      });
    });
  const hasTextStroke = !preserve && text && nodes.some((node) => Boolean(px(node.styles.WebkitTextStrokeWidth)));
  const hasFontFeatures = text && nodes.some((node) => Boolean(node.styles.fontFeatureSettings));
  const hasFontVariations = text && nodes.some((node) => Boolean(node.styles.fontVariationSettings));
  const hasGuides = !inInstance && single?.type === "frame" && (single.guides?.length ?? 0) > 0;
  const hasThemeMode = allFrames && nodes.some((node) => Boolean(node.themeMode));
  const hasSemantics = nodes.some((node) => hasValues(node.semantics));
  const canSeo = single?.parentId === null && single?.type === "frame";
  const seoFrame = canSeo && single ? (store.node(baseOf(store.doc, single.id)) ?? single) : null;
  const hasSeo = Boolean(seoFrame && hasValues(seoFrame.seo));
  const nodeHasMask = !preserve && hasMask(nodes);

  const moreItems: { id: string; label: string; onSelect: () => void }[] = [];
  if (hasAnyEffect && !readOnly) {
    if (canShadow && !preserve && !hasDrop)
      moreItems.push({
        id: "fx-drop",
        label: "Drop shadow",
        onSelect: () => addEffectToSelection(store, nodes, "drop"),
      });
    if (canInner && !preserve && !hasInner)
      moreItems.push({
        id: "fx-inner",
        label: "Inner shadow",
        onSelect: () => addEffectToSelection(store, nodes, "inner"),
      });
    if (!preserve && !hasFilters)
      moreItems.push({
        id: "fx-filter",
        label: "Blur / Filters",
        onSelect: () => addEffectToSelection(store, nodes, "filter"),
      });
  }
  if (!preserve && !readOnly && !isShown("mask", nodeHasMask))
    moreItems.push({
      id: "mask",
      label: "Mask",
      onSelect: () => applyClipPreset(store, CLIP_PRESETS[0].value),
    });
  if (!preserve && !text && allBoxy && !readOnly && !isShown("outline", hasOutline))
    moreItems.push({
      id: "outline",
      label: "Outline",
      onSelect: () =>
        store.edit((doc) =>
          doc.updateStyles(
            selection,
            strokeStyles("outline", { width: 1, style: "solid", color: "#000000", offset: 0 }),
          ),
        ),
    });
  if (!preserve && text && !readOnly && !isShown("textDecoration", hasTextDecoration))
    moreItems.push({
      id: "textDecoration",
      label: "Text decoration",
      onSelect: () => writeTextStyles(store, selection, { textDecorationLine: "underline", textDecoration: null }),
    });
  if (!preserve && text && !readOnly && !isShown("textStroke", hasTextStroke))
    moreItems.push({
      id: "textStroke",
      label: "Text stroke",
      onSelect: () =>
        store.edit((doc) =>
          doc.updateStyles(selection, {
            WebkitTextStrokeWidth: 1,
            WebkitTextStrokeColor: "#000000",
            WebkitTextStroke: null,
          }),
        ),
    });
  if (text && !readOnly && !isShown("fontFeatures", hasFontFeatures))
    moreItems.push({
      id: "fontFeatures",
      label: "Font features",
      onSelect: () =>
        store.edit((doc) =>
          doc.updateStyles(selection, { fontFeatureSettings: formatFeatures(new Map([["tnum", true]])) }),
        ),
    });
  if (text && !readOnly && !isShown("fontVariations", hasFontVariations))
    moreItems.push({
      id: "fontVariations",
      label: "Variable font axes",
      onSelect: () =>
        store.edit((doc) =>
          doc.updateStyles(selection, { fontVariationSettings: formatVariations(new Map([["wght", 400]])) }),
        ),
    });
  if (!readOnly && !isShown("transform", hasTransform))
    moreItems.push({ id: "transform", label: "3D transform", onSelect: () => reveal("transform") });
  if (allFrames && !readOnly && !isShown("scene", hasScene))
    moreItems.push({ id: "scene", label: "3D scene", onSelect: () => reveal("scene") });
  if (!readOnly && !isShown("animation", hasAnimation))
    moreItems.push({
      id: "animation",
      label: "Animation",
      onSelect: () => {
        store.edit((doc) => doc.setAnimation(selection, [normalizeAnimation({ name: "fade" })]));
        reveal("animation");
      },
    });
  if (!inInstance && single?.type === "frame" && !readOnly && !isShown("guides", hasGuides))
    moreItems.push({
      id: "guides",
      label: "Layout guides",
      onSelect: () => {
        if (!store.view.settings.layoutGuides) store.setSettings({ layoutGuides: true });
        store.edit((doc) => doc.setGuides(single.id, [DEFAULT_GUIDE]));
      },
    });
  if (allFrames && !readOnly && !isShown("themeMode", hasThemeMode))
    moreItems.push({ id: "themeMode", label: "Theme mode", onSelect: () => reveal("themeMode") });
  if (canBreakpoints && !isShown("breakpoints", hasBreakpoints))
    moreItems.push({ id: "breakpoints", label: "Breakpoints", onSelect: () => reveal("breakpoints") });
  if (!isShown("semantics", hasSemantics))
    moreItems.push({ id: "semantics", label: "HTML & Accessibility", onSelect: () => reveal("semantics") });
  if (canSeo && !isShown("seo", hasSeo))
    moreItems.push({ id: "seo", label: "Page SEO", onSelect: () => reveal("seo") });
  if (nodes.length === 1 && !isShown("video", false))
    moreItems.push({ id: "video", label: "Video export", onSelect: () => reveal("video") });

  return (
    <>
      <SelectionTitle nodes={nodes} readOnly={readOnly} />
      <ComponentSections />
      <BreakpointOverridesSection />
      <LayoutSection />
      <GridItemSection />
      {!text && (
        <>
          <FlexSection />
          <GridSection />
        </>
      )}
      {!inInstance && <ConstraintsSection />}
      {!inInstance && <BooleanSection />}
      {text && (
        <>
          <TextSection />
          <LinkSection />
          <FormattingSection />
        </>
      )}
      <AppearanceSection preserve={preserve} />
      <SvgPaintSection />
      {preserve ? (
        <HiddenByPreserve />
      ) : (
        <>
          <FillSection />
          {!text && <BorderSection />}
        </>
      )}
      <EffectsSection preserve={preserve} />
      {!preserve && isShown("mask", nodeHasMask) && <MaskSection />}
      <SelectionColorsSection />
      <Conflicted on={preserve}>
        <EmbedSection />
      </Conflicted>
      <OtherStylesSection />
      {!preserve && !text && isShown("outline", hasOutline) && <OutlineSection />}
      {!preserve && text && isShown("textDecoration", hasTextDecoration) && <TextDecorationSection />}
      {!preserve && text && isShown("textStroke", hasTextStroke) && <TextStrokeSection />}
      {text && isShown("fontFeatures", hasFontFeatures) && <FontFeaturesSection />}
      {text && isShown("fontVariations", hasFontVariations) && <FontVariationsSection />}
      {isShown("transform", hasTransform) && <TransformSection defaultOpen={isRevealed("transform")} />}
      {isShown("scene", hasScene) && <SceneSection defaultOpen={isRevealed("scene")} />}
      {isShown("animation", hasAnimation) && <AnimationSection />}
      {!inInstance && isShown("guides", hasGuides) && <GuidesSection />}
      {allFrames && isShown("themeMode", hasThemeMode) && <ThemeModeSection />}
      {isShown("breakpoints", hasBreakpoints) && <BreakpointsSection />}
      {isShown("semantics", hasSemantics) && <SemanticsSection />}
      {isShown("seo", hasSeo) && <PageSeoSection />}
      {isShown("video", false) && (
        <Conflicted on={preserve}>
          <VideoSection />
        </Conflicted>
      )}
      {moreItems.length > 0 && (
        <Menu.Root>
          <Menu.Trigger className="flex h-10 w-full shrink-0 items-center justify-between px-3.5 text-left text-[12.5px] leading-4 tracking-[-0.01em] text-text-2 shadow-[inset_0_-1px_0_var(--color-border)] hover:text-text data-[popup-open]:text-text">
            More properties
            <PlusIcon size={13} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-50 outline-none">
              <Menu.Popup className="w-[216px] rounded-[14px] bg-card p-[5px] shadow-popup outline-none">
                {moreItems.map((item) => (
                  <Menu.Item key={item.id} className={cn(rowClass, "pl-2")} onClick={item.onSelect}>
                    {item.label}
                  </Menu.Item>
                ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
      {!inInstance && <ExportSection />}
    </>
  );
}

/** The canvas's own colour, which a page without a background of its own shows: light grey, or near black in dark. */
const readCanvasColor = () =>
  typeof document === "undefined"
    ? ""
    : getComputedStyle(document.documentElement).getPropertyValue("--color-canvas").trim();

function useCanvasColor(): string {
  const [color, setColor] = useState(readCanvasColor);
  useEffect(() => {
    const update = () => setColor(readCanvasColor());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return color || "#F4F4F5";
}

function PageSection() {
  const store = useEditor();
  const pages = usePages();
  const pageId = useView((view) => view.pageId);
  const readOnly = useView((view) => view.readOnly);
  const canvas = useCanvasColor();
  const page = pages.find((candidate) => candidate.id === pageId);
  if (!page) return null;
  return (
    <Section title="Page">
      <ColorField
        value={page.background || canvas.toUpperCase()}
        disabled={readOnly}
        onChange={(value) => store.edit((doc) => doc.setPageBackground(page.id, value))}
      />
    </Section>
  );
}

function TopBar() {
  const presence = usePresence();
  const collab = useCollab();
  const readOnly = useView((view) => view.readOnly);
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 pr-2.5 pl-3.5 shadow-[inset_0_-1px_0_var(--color-border)]">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {presence && (
          <PresenceAvatars
            me={{ name: presence.me.name, avatarUrl: presence.me.avatarUrl ?? null }}
            // The bar is 272 px: with the view only mark in it, two faces and a count are what fit.
            shown={readOnly ? 2 : 5}
          />
        )}
        {readOnly && (
          <Tooltip label="View only">
            <span
              role="img"
              aria-label="View only"
              className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-tray px-2 text-text-2"
            >
              <EyeIcon size={13} />
            </span>
          </Tooltip>
        )}
      </div>
      <PresentTopButton />
      <CommentsButton />
      <ZoomMenu />
      {collab.guest ? null : collab.member ? (
        <Tooltip label="Share">
          <button type="button" onClick={() => collab.set({ sharing: true })} className={shareClass}>
            Share
          </button>
        </Tooltip>
      ) : (
        <a href={`/sign-in?redirect=${encodeURIComponent(window.location.pathname)}`} className={shareClass}>
          Sign in
        </a>
      )}
    </div>
  );
}

const shareClass =
  "flex h-7 items-center rounded-[8px] bg-primary px-[11px] text-[12.5px] leading-4 font-semibold text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.2),0_0_0_1px_var(--color-accent)]";

/** reducedMotionOnly: shown only while the system asks for reduced motion (motion/clock.ts). */
const TOGGLES: { key: ToggleSetting; label: string; shortcut?: string; reducedMotionOnly?: boolean }[][] = [
  [
    { key: "zoomCentersSelection", label: "Zoom centers selection" },
    { key: "numberKeysZoom", label: "Zoom using number keys" },
    { key: "invertZoom", label: "Invert zoom direction" },
    { key: "wheelZooms", label: "Scroll wheel zooms" },
    { key: "rightClickPan", label: "Right click to pan" },
  ],
  [
    { key: "pixelGrid", label: "Show pixel grid", shortcut: "Ctrl '" },
    { key: "snapToPixel", label: "Snap to pixel", shortcut: "Ctrl Shift '" },
    { key: "layoutGuides", label: "Layout guides", shortcut: "Shift G" },
    { key: "cursors", label: "Multiplayer cursors", shortcut: "Shift M" },
    { key: "deepSelection", label: "Use deep selection" },
  ],
  [
    { key: "comments", label: "Show comments", shortcut: "Shift C" },
    { key: "playMotion", label: "Play motion" },
    { key: "motionDespiteReducedMotion", label: "Play despite reduced motion", reducedMotionOnly: true },
    { key: "reduceAgentMotion", label: "Reduce agent animations" },
  ],
];

const rowClass =
  "flex h-7 cursor-default items-center gap-0 rounded-[8px] pr-2 text-[12.5px] leading-4 text-text outline-none select-none data-[highlighted]:bg-tray";

function MenuRow({
  children,
  shortcut,
  checked,
  onClick,
}: {
  children: ReactNode;
  shortcut?: string;
  checked?: boolean;
  onClick: () => void;
}) {
  const content = (
    <>
      <span className="flex w-[18px] shrink-0 justify-center text-accent">{checked && <CheckIcon size={12} />}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <span className="shrink-0 pl-3 text-xs leading-4 text-text-fade">{shortcut}</span>}
    </>
  );
  if (checked !== undefined) {
    return (
      <Menu.CheckboxItem
        className={cn(rowClass, "pl-2")}
        checked={checked}
        onCheckedChange={onClick}
        closeOnClick={false}
      >
        {content}
      </Menu.CheckboxItem>
    );
  }
  return (
    <Menu.Item className={cn(rowClass, "pl-2")} onClick={onClick}>
      {content}
    </Menu.Item>
  );
}

function ZoomMenu() {
  const store = useEditor();
  const zoom = useView((view) => view.camera.zoom);
  const settings = useView((view) => view.settings);
  const reducedMotion = useReducedMotion();
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label="Zoom"
        className="flex h-7 items-center gap-[3px] rounded-[8px] px-1.5 text-text outline-none hover:bg-tray data-[popup-open]:bg-tray"
      >
        <span className="font-mono text-xs leading-4">
          {zoom < 0.1 ? Math.round(zoom * 1000) / 10 : Math.round(zoom * 100)}%
        </span>
        <span className="text-text-2">
          <ChevronDown size={11} stroke={2} />
        </span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={6} className="z-50 outline-none">
          <Menu.Popup className="w-[248px] rounded-[14px] bg-card p-[5px] shadow-popup outline-none">
            <MenuRow shortcut="Ctrl =" onClick={() => zoomStep(store, 1)}>
              Zoom in
            </MenuRow>
            <MenuRow shortcut="Ctrl -" onClick={() => zoomStep(store, -1)}>
              Zoom out
            </MenuRow>
            <MenuRow shortcut="Shift 0" onClick={() => zoomTo100(store)}>
              Zoom to 100%
            </MenuRow>
            <MenuRow shortcut="Shift 1" onClick={() => zoomToFit(store)}>
              Zoom to fit
            </MenuRow>
            <MenuRow shortcut="Shift 2" onClick={() => zoomToSelection(store)}>
              Zoom to selection
            </MenuRow>
            {TOGGLES.map((group) => (
              <div key={group[0]?.key}>
                <div className="px-2 py-1">
                  <div className="h-px bg-border" />
                </div>
                {group.map((toggle) =>
                  toggle.reducedMotionOnly && !reducedMotion ? null : (
                    <MenuRow
                      key={toggle.key}
                      shortcut={toggle.shortcut}
                      checked={settings[toggle.key]}
                      onClick={() => store.setSettings({ [toggle.key]: !store.view.settings[toggle.key] })}
                    >
                      {toggle.label}
                    </MenuRow>
                  ),
                )}
              </div>
            ))}
            <div className="px-2 py-1">
              <div className="h-px bg-border" />
            </div>
            <MenuRow shortcut="Ctrl Shift ?" onClick={() => store.set({ hotkeys: true })}>
              Keyboard shortcuts
            </MenuRow>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
