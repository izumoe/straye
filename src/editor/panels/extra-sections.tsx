import { type Constraint, camelToKebab, DEFAULT_GUIDE, type LayoutGuide, px, type ThemeMode } from "@straye/doc";
import { useState } from "react";
import { EyeIcon, EyeOffIcon, MinusIcon, PlusIcon } from "../icons";
import { ColorField } from "./color-picker";
import { EmptySection, fieldClass, IconAction, NumberField, Row, Section, Seg, SelectField, Toggle } from "./controls";
import { common, useSelection } from "./use-selection";

// The remaining inspector sections: Text decoration and Text stroke for text, Constraints for placed
// children, Layout guides for frames, and Other styles (CSS no section edits, like what agents paste in).

// ---- Text decoration ----

const LINES = [
  { value: "underline", label: "Underline" },
  { value: "overline", label: "Overline" },
  { value: "line-through", label: "Strike" },
] as const;

export function TextDecorationSection() {
  const { nodes: layers, texts: nodes, readOnly, setText: set } = useSelection();
  if (!layers.length || !layers.every((node) => node.type === "text")) return null;
  const line = common(nodes, (node) => node.styles.textDecorationLine ?? node.styles.textDecoration ?? "none");
  if (line === "none" || line === "") {
    return (
      <EmptySection
        label="Text decoration"
        disabled={readOnly}
        onAdd={() => set({ textDecorationLine: "underline", textDecoration: null })}
      />
    );
  }
  const style = common(nodes, (node) => node.styles.textDecorationStyle ?? "solid");
  const color = common(nodes, (node) => node.styles.textDecorationColor ?? "currentColor");
  const thickness = common(nodes, (node) => px(node.styles.textDecorationThickness) ?? null);
  const offset = common(nodes, (node) => px(node.styles.textUnderlineOffset) ?? null);
  const skipInk = common(nodes, (node) => node.styles.textDecorationSkipInk !== "none");
  return (
    <Section
      title="Text decoration"
      action={
        <IconAction
          label="Remove text decoration"
          disabled={readOnly}
          onClick={() =>
            set({
              textDecoration: null,
              textDecorationLine: null,
              textDecorationStyle: null,
              textDecorationColor: null,
              textDecorationThickness: null,
              textUnderlineOffset: null,
              textDecorationSkipInk: null,
            })
          }
        >
          <MinusIcon size={13} />
        </IconAction>
      }
    >
      <Seg
        label="Line"
        value={line?.split(" ")[0] ?? null}
        disabled={readOnly}
        options={LINES}
        onChange={(value) => set({ textDecorationLine: value, textDecoration: null })}
      />
      <Row>
        <SelectField
          label="Line style"
          className="flex-1"
          value={style}
          disabled={readOnly}
          options={[
            { value: "solid", label: "Solid" },
            { value: "dotted", label: "Dotted" },
            { value: "dashed", label: "Dashed" },
            { value: "wavy", label: "Wavy" },
            { value: "double", label: "Double" },
          ]}
          onChange={(value) => set({ textDecorationStyle: value === "solid" ? null : value })}
        />
        <NumberField
          className="w-[72px] shrink-0"
          label="T"
          title="Thickness"
          value={thickness}
          placeholder="Auto"
          min={0}
          disabled={readOnly}
          onChange={(value) => set({ textDecorationThickness: value ? `${value}px` : null })}
        />
        <NumberField
          className="w-[72px] shrink-0"
          label="O"
          title="Offset"
          value={offset}
          placeholder="Auto"
          disabled={readOnly}
          onChange={(value) => set({ textUnderlineOffset: `${value}px` })}
        />
      </Row>
      <ColorField
        value={color === "currentColor" || color === null ? "#000000" : color}
        disabled={readOnly}
        onChange={(value) => set({ textDecorationColor: value })}
      />
      <Toggle
        label="Skip ink"
        checked={skipInk ?? true}
        disabled={readOnly}
        onChange={(on) => set({ textDecorationSkipInk: on ? null : "none" })}
      />
    </Section>
  );
}

// ---- Text stroke ----

export function TextStrokeSection() {
  const { nodes, readOnly, set } = useSelection();
  if (!nodes.length || !nodes.every((node) => node.type === "text")) return null;
  const width = common(nodes, (node) => px(node.styles.WebkitTextStrokeWidth) ?? 0);
  if (!width) {
    return (
      <EmptySection
        label="Text stroke"
        disabled={readOnly}
        onAdd={() => set({ WebkitTextStrokeWidth: 1, WebkitTextStrokeColor: "#000000", WebkitTextStroke: null })}
      />
    );
  }
  const color = common(nodes, (node) => node.styles.WebkitTextStrokeColor ?? "#000000");
  const behind = common(nodes, (node) => node.styles.paintOrder === "stroke fill");
  return (
    <Section
      title="Text stroke"
      action={
        <IconAction
          label="Remove text stroke"
          disabled={readOnly}
          onClick={() =>
            set({ WebkitTextStrokeWidth: null, WebkitTextStrokeColor: null, WebkitTextStroke: null, paintOrder: null })
          }
        >
          <MinusIcon size={13} />
        </IconAction>
      }
    >
      <Row>
        <div className="min-w-0 flex-1">
          <ColorField
            value={color ?? "#000000"}
            disabled={readOnly}
            onChange={(value) => set({ WebkitTextStrokeColor: value })}
          />
        </div>
        <NumberField
          className="w-[72px] shrink-0"
          label="W"
          title="Stroke width"
          value={width}
          min={0}
          step={0.5}
          placeholder="Mixed"
          disabled={readOnly}
          onChange={(value) => set({ WebkitTextStrokeWidth: value || null })}
        />
      </Row>
      <Toggle
        label="Behind the fill"
        checked={!!behind}
        disabled={readOnly}
        onChange={(on) => set({ paintOrder: on ? "stroke fill" : null })}
      />
    </Section>
  );
}

// ---- Constraints ----

const HORIZONTAL: { value: Constraint; label: string }[] = [
  { value: "start", label: "Left" },
  { value: "end", label: "Right" },
  { value: "both", label: "Left and right" },
  { value: "center", label: "Center" },
  { value: "scale", label: "Scale" },
];
const VERTICAL: { value: Constraint; label: string }[] = [
  { value: "start", label: "Top" },
  { value: "end", label: "Bottom" },
  { value: "both", label: "Top and bottom" },
  { value: "center", label: "Center" },
  { value: "scale", label: "Scale" },
];

/** How placed layers follow their frame when it's resized ("Control how an element responds…"). */
export function ConstraintsSection() {
  const { store, nodes, readOnly } = useSelection();
  if (!nodes.length) return null;
  const placedInFrame = nodes.every(
    (node) =>
      node.parentId !== null && node.styles.position === "absolute" && store.node(node.parentId)?.type === "frame",
  );
  if (!placedInFrame) return null;
  const horizontal = common(nodes, (node) => node.constraints?.horizontal ?? "start");
  const vertical = common(nodes, (node) => node.constraints?.vertical ?? "start");
  const ids = nodes.map((node) => node.id);
  return (
    <Section title="Constraints">
      <Row>
        <SelectField
          label="Horizontal constraint"
          className="flex-1"
          value={horizontal}
          disabled={readOnly}
          options={HORIZONTAL}
          onChange={(value) => store.edit((doc) => doc.setConstraints(ids, { horizontal: value }))}
        />
        <SelectField
          label="Vertical constraint"
          className="flex-1"
          value={vertical}
          disabled={readOnly}
          options={VERTICAL}
          onChange={(value) => store.edit((doc) => doc.setConstraints(ids, { vertical: value }))}
        />
      </Row>
    </Section>
  );
}

// ---- Layout guides ----

export function GuidesSection() {
  const { store, nodes, readOnly } = useSelection();
  const node = nodes[0];
  if (nodes.length !== 1 || node?.type !== "frame") return null;
  const guides = node.guides ?? [];
  const save = (next: LayoutGuide[]) => store.edit((doc) => doc.setGuides(node.id, next));
  const change = (i: number, patch: Partial<LayoutGuide>) =>
    save(guides.map((guide, j) => (j === i ? { ...guide, ...patch } : guide)));
  const add = () => {
    // Showing guides you just added: the zoom menu's toggle comes on with them.
    if (!store.view.settings.layoutGuides) store.setSettings({ layoutGuides: true });
    save([...guides, DEFAULT_GUIDE]);
  };
  if (!guides.length) return <EmptySection label="Layout guides" onAdd={add} disabled={readOnly} />;
  return (
    <Section
      title="Layout guides"
      action={
        <IconAction label="Add layout guide" onClick={add} disabled={readOnly}>
          <PlusIcon size={13} />
        </IconAction>
      }
    >
      {guides.map((guide, i) => (
        <div key={i} className="flex flex-col gap-1.5">
          <Row>
            <Seg
              label="Guide type"
              className="flex-1"
              value={guide.kind}
              disabled={readOnly}
              options={[
                { value: "columns", label: "Columns" },
                { value: "rows", label: "Rows" },
                { value: "grid", label: "Grid" },
              ]}
              onChange={(kind) => change(i, { kind, size: kind === "grid" ? 8 : guide.size })}
            />
            <IconAction
              label={guide.hidden ? "Show guide" : "Hide guide"}
              disabled={readOnly}
              onClick={() => change(i, { hidden: !guide.hidden })}
            >
              {guide.hidden ? <EyeOffIcon /> : <EyeIcon />}
            </IconAction>
            <IconAction label="Remove guide" disabled={readOnly} onClick={() => save(guides.filter((_, j) => j !== i))}>
              <MinusIcon size={13} />
            </IconAction>
          </Row>
          {guide.kind === "grid" ? (
            <NumberField
              label="Size"
              title="Grid size"
              value={guide.size}
              min={1}
              disabled={readOnly}
              onChange={(size) => change(i, { size })}
            />
          ) : (
            <>
              <Row>
                <NumberField
                  label="#"
                  title="Number of tracks"
                  value={guide.count}
                  min={1}
                  disabled={readOnly}
                  onChange={(count) => change(i, { count: Math.round(count) })}
                />
                <NumberField
                  label="Gap"
                  title="Gap between tracks"
                  value={guide.gap}
                  min={0}
                  disabled={readOnly}
                  onChange={(gap) => change(i, { gap })}
                />
                <NumberField
                  label="M"
                  title="Margin from the edge"
                  value={guide.margin}
                  min={0}
                  disabled={readOnly}
                  onChange={(margin) => change(i, { margin })}
                />
              </Row>
              <Row>
                <SelectField
                  label="Placement"
                  className="flex-1"
                  value={guide.placement}
                  disabled={readOnly}
                  options={[
                    { value: "stretch", label: "Stretch" },
                    { value: "start", label: guide.kind === "columns" ? "Left" : "Top" },
                    { value: "center", label: "Center" },
                    { value: "end", label: guide.kind === "columns" ? "Right" : "Bottom" },
                  ]}
                  onChange={(placement) => change(i, { placement })}
                />
                {guide.placement !== "stretch" && (
                  <NumberField
                    className="w-[88px] shrink-0"
                    label={guide.kind === "columns" ? "W" : "H"}
                    title="Track size"
                    value={guide.size}
                    min={1}
                    disabled={readOnly}
                    onChange={(size) => change(i, { size })}
                  />
                )}
              </Row>
            </>
          )}
          <ColorField value={guide.color} disabled={readOnly} onChange={(color) => change(i, { color })} />
        </div>
      ))}
    </Section>
  );
}

// ---- Font features ----

/** OpenType features worth a switch in the Font features section. */
const FEATURES: { tag: string; label: string; on?: boolean }[] = [
  { tag: "liga", label: "Ligatures", on: true },
  { tag: "dlig", label: "Extra ligatures" },
  { tag: "tnum", label: "Tabular figures" },
  { tag: "lnum", label: "Lining figures" },
  { tag: "onum", label: "Oldstyle figures" },
  { tag: "zero", label: "Slashed zero" },
  { tag: "frac", label: "Fractions" },
  { tag: "case", label: "Case forms" },
  { tag: "smcp", label: "Small caps" },
  { tag: "ss01", label: "Stylistic set 1" },
  { tag: "ss02", label: "Stylistic set 2" },
  { tag: "ss03", label: "Stylistic set 3" },
  { tag: "cv01", label: "Character variant 1" },
];

/** font-feature-settings as tag to on or off. */
export function readFeatures(value: string | undefined): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const match of (value ?? "").matchAll(/["']([a-z0-9]{4})["']\s*(on|off|\d+)?/gi)) {
    const setting = (match[2] ?? "1").toLowerCase();
    out.set((match[1] ?? "").toLowerCase(), setting !== "off" && setting !== "0");
  }
  return out;
}

export function formatFeatures(features: Map<string, boolean>): string | null {
  const parts = Array.from(features, ([tag, on]) => `"${tag}" ${on ? 1 : 0}`);
  return parts.length ? parts.join(", ") : null;
}

/**
 * Font features (OpenType): switches written to font-feature-settings. A feature back at the font's own
 * default is dropped, so the CSS only says what differs. Google Fonts' subsets may leave some features out.
 */
export function FontFeaturesSection() {
  const { nodes, readOnly, set } = useSelection();
  if (!nodes.length || !nodes.every((node) => node.type === "text")) return null;
  const raw = common(nodes, (node) => node.styles.fontFeatureSettings ?? "");
  const features = readFeatures(raw ?? "");
  if (!features.size && raw !== null) {
    return (
      <EmptySection
        label="Font features"
        disabled={readOnly}
        onAdd={() => set({ fontFeatureSettings: formatFeatures(new Map([["tnum", true]])) })}
      />
    );
  }
  return (
    <Section
      title="Font features"
      action={
        <IconAction label="Remove font features" disabled={readOnly} onClick={() => set({ fontFeatureSettings: null })}>
          <MinusIcon size={13} />
        </IconAction>
      }
    >
      {raw === null && <p className="text-xs leading-4 text-text-fade">Mixed features. Set one to replace them all.</p>}
      <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
        {FEATURES.map((feature) => {
          const on = features.get(feature.tag) ?? !!feature.on;
          return (
            <Toggle
              key={feature.tag}
              label={feature.label}
              checked={on}
              disabled={readOnly}
              onChange={(next) => {
                const map = new Map(features);
                if (next === !!feature.on) map.delete(feature.tag);
                else map.set(feature.tag, next);
                set({ fontFeatureSettings: formatFeatures(map) });
              }}
            />
          );
        })}
      </div>
    </Section>
  );
}

// ---- Variable font axes ----

export const VARIABLE_AXES: { tag: string; label: string; min: number; max: number; step: number; fallback: number }[] =
  [
    { tag: "wght", label: "Weight", min: 100, max: 900, step: 1, fallback: 400 },
    { tag: "wdth", label: "Width", min: 50, max: 200, step: 1, fallback: 100 },
    { tag: "opsz", label: "Optical", min: 8, max: 144, step: 1, fallback: 14 },
    { tag: "slnt", label: "Slant", min: -15, max: 15, step: 0.5, fallback: 0 },
    { tag: "GRAD", label: "Grade", min: -50, max: 150, step: 1, fallback: 0 },
  ];

export function isValidAxisTag(tag: string): boolean {
  if (tag.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    const code = tag.charCodeAt(i);
    if (code < 0x20 || code > 0x7e || tag[i] === '"' || tag[i] === "'") return false;
  }
  return true;
}

const STANDARD_AXIS_TAGS = new Set(VARIABLE_AXES.map((axis) => axis.tag));

/** font-variation-settings as axis tag to numeric value (case-sensitive 4-char OpenType tags). */
export function readVariations(value: string | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const match of (value ?? "").matchAll(/["']([^"']{4})["']\s*(-?\d+(?:\.\d+)?)/g)) {
    const tag = match[1] ?? "";
    const num = Number(match[2]);
    if (isValidAxisTag(tag) && Number.isFinite(num)) out.set(tag, num);
  }
  return out;
}

export function formatVariations(axes: Map<string, number>): string | null {
  const parts = Array.from(axes, ([tag, val]) => `"${tag}" ${Number.isInteger(val) ? val : Number(val.toFixed(2))}`);
  return parts.length ? parts.join(", ") : null;
}

/** Variable font axes written to font-variation-settings. */
export function FontVariationsSection() {
  const { nodes, readOnly, set } = useSelection();
  const [customTag, setCustomTag] = useState("");
  const [customValue, setCustomValue] = useState("");
  if (!nodes.length || !nodes.every((node) => node.type === "text")) return null;
  const raw = common(nodes, (node) => node.styles.fontVariationSettings ?? "");
  const axes = readVariations(raw ?? "");
  if (!axes.size && raw !== null) {
    return (
      <EmptySection
        label="Variable font axes"
        disabled={readOnly}
        onAdd={() => set({ fontVariationSettings: formatVariations(new Map([["wght", 400]])) })}
      />
    );
  }
  const updateAxis = (tag: string, nextVal: number) => {
    const map = new Map(axes);
    map.set(tag, nextVal);
    set({ fontVariationSettings: formatVariations(map) });
  };
  const removeAxis = (tag: string) => {
    const map = new Map(axes);
    map.delete(tag);
    set({ fontVariationSettings: formatVariations(map) });
  };
  const customAxes = Array.from(axes.entries()).filter(([tag]) => !STANDARD_AXIS_TAGS.has(tag));
  const canAddCustom = isValidAxisTag(customTag);
  const addCustomAxis = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canAddCustom) return;
    const parsed = customValue.trim() === "" ? 0 : Number(customValue);
    if (!Number.isFinite(parsed)) return;
    updateAxis(customTag, parsed);
    setCustomTag("");
    setCustomValue("");
  };
  return (
    <Section
      title="Variable font axes"
      action={
        <IconAction
          label="Remove variable axes"
          disabled={readOnly}
          onClick={() => set({ fontVariationSettings: null })}
        >
          <MinusIcon size={13} />
        </IconAction>
      }
    >
      {raw === null && <p className="text-xs leading-4 text-text-fade">Mixed axes. Adjust one to replace them all.</p>}
      <div className="flex flex-col gap-1.5">
        {VARIABLE_AXES.map((axis) => {
          const active = axes.has(axis.tag);
          const value = active ? (axes.get(axis.tag) ?? axis.fallback) : axis.fallback;
          const clamped = Math.min(axis.max, Math.max(axis.min, value));
          return (
            <Row key={axis.tag} className="gap-2">
              <span className="w-12 shrink-0 text-xs leading-4 text-text-2" title={`${axis.label} (${axis.tag})`}>
                {axis.label}
              </span>
              <input
                type="range"
                aria-label={axis.label}
                className="straye-range min-w-0 flex-1"
                min={axis.min}
                max={axis.max}
                step={axis.step}
                value={clamped}
                disabled={readOnly}
                onChange={(event) => updateAxis(axis.tag, Number(event.currentTarget.value))}
              />
              <NumberField
                className="w-16 shrink-0"
                title={`${axis.label} (${axis.tag})`}
                value={active ? value : null}
                placeholder={String(axis.fallback)}
                min={axis.min}
                max={axis.max}
                step={axis.step}
                disabled={readOnly}
                onChange={(next) => updateAxis(axis.tag, next)}
              />
            </Row>
          );
        })}
        {customAxes.map(([tag, value]) => (
          <Row key={tag} className="gap-2">
            <span className="w-12 shrink-0 font-mono text-xs leading-4 text-text" title={`Custom axis (${tag})`}>
              {tag}
            </span>
            <NumberField
              className="min-w-0 flex-1"
              title={`Custom axis (${tag})`}
              value={value}
              step={1}
              disabled={readOnly}
              onChange={(next) => updateAxis(tag, next)}
            />
            <IconAction label={`Remove ${tag} axis`} disabled={readOnly} onClick={() => removeAxis(tag)}>
              <MinusIcon size={13} />
            </IconAction>
          </Row>
        ))}
        {!readOnly && (
          <form onSubmit={addCustomAxis} className="flex items-center gap-2">
            <label className={`${fieldClass} w-14 shrink-0`} title="4-character OpenType axis tag (e.g. CHRP)">
              <input
                className="w-full min-w-0 bg-transparent font-mono text-xs leading-4 text-text outline-none placeholder:text-text-fade"
                maxLength={4}
                value={customTag}
                placeholder="CHRP"
                aria-label="Custom axis tag"
                onChange={(event) => setCustomTag(event.currentTarget.value)}
              />
            </label>
            <label className={`${fieldClass} min-w-0 flex-1`} title="Custom axis value">
              <input
                type="number"
                step="any"
                className="w-full min-w-0 bg-transparent font-mono text-xs leading-4 text-text outline-none placeholder:text-text-fade"
                value={customValue}
                placeholder="0"
                aria-label="Custom axis value"
                onChange={(event) => setCustomValue(event.currentTarget.value)}
              />
            </label>
            <button
              type="submit"
              aria-label="Add custom axis"
              title="Add custom axis"
              disabled={!canAddCustom}
              className="flex size-6 shrink-0 items-center justify-center rounded-[6px] text-text-2 transition-[background,color] duration-150 ease-[var(--ease-out)] hover:bg-hover hover:text-text disabled:pointer-events-none disabled:opacity-40"
            >
              <PlusIcon size={13} />
            </button>
          </form>
        )}
      </div>
    </Section>
  );
}

// ---- Theme mode ----

/** Frame token resolution mode: overrides CSS custom properties for this frame and its descendants. */
export function ThemeModeSection() {
  const { store, ids, nodes, readOnly } = useSelection();
  if (!nodes.length || !nodes.every((node) => node.type === "frame")) return null;
  const mode = common(nodes, (node) => (node.themeMode ?? "auto") as ThemeMode | "auto");
  const setMode = (next: ThemeMode | "auto") =>
    store.edit((doc) => doc.setThemeMode(ids, next === "auto" ? null : next));
  return (
    <Section
      title="Theme mode"
      action={
        mode !== "auto" ? (
          <IconAction label="Reset theme mode" disabled={readOnly} onClick={() => setMode("auto")}>
            <MinusIcon size={13} />
          </IconAction>
        ) : undefined
      }
    >
      <Seg
        label="Theme mode"
        value={mode}
        disabled={readOnly}
        options={[
          { value: "auto", label: "Auto" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
        onChange={(next) => setMode(next)}
      />
    </Section>
  );
}

// ---- Other styles ----

/** Properties some section already edits. Anything else shows in Other styles. */
const HANDLED = new Set([
  "left",
  "top",
  "position",
  "width",
  "height",
  "transform",
  "overflow",
  "flexGrow",
  "flexBasis",
  "alignSelf",
  "display",
  "flexDirection",
  "gap",
  "rowGap",
  "columnGap",
  "padding",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "flexWrap",
  "justifyContent",
  "alignItems",
  // The Grid and Grid item sections.
  "gridTemplateColumns",
  "gridTemplateRows",
  "gridTemplateAreas",
  "gridAutoFlow",
  "justifyItems",
  "gridColumn",
  "gridRow",
  "gridArea",
  "justifySelf",
  "borderRadius",
  "opacity",
  "mixBlendMode",
  "backgroundColor",
  "backgroundImage",
  "backgroundSize",
  "backgroundPosition",
  "backgroundRepeat",
  "background",
  "color",
  "outline",
  "outlineWidth",
  "outlineStyle",
  "outlineColor",
  "outlineOffset",
  "border",
  "borderWidth",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomRightRadius",
  "borderBottomLeftRadius",
  "borderStyle",
  "borderColor",
  "boxShadow",
  "textShadow",
  "filter",
  "backdropFilter",
  "fontFamily",
  "fontWeight",
  "fontStyle",
  "fontFeatureSettings",
  "wordBreak",
  "fontSize",
  "lineHeight",
  "letterSpacing",
  "textAlign",
  "textTransform",
  "textWrap",
  "WebkitLineClamp",
  "WebkitBoxOrient",
  "textDecoration",
  "textDecorationLine",
  "textDecorationStyle",
  "textDecorationColor",
  "textDecorationThickness",
  "textUnderlineOffset",
  "textDecorationSkipInk",
  "WebkitTextStroke",
  "WebkitTextStrokeWidth",
  "WebkitTextStrokeColor",
  "paintOrder",
  "boxSizing",
  "clipPath",
  "maskImage",
  "WebkitMaskImage",
  "maskSize",
  "WebkitMaskSize",
  "maskRepeat",
  "WebkitMaskRepeat",
  "maskPosition",
  "WebkitMaskPosition",
  "maskMode",
  "fontVariationSettings",
]);

/** Other styles: the CSS on a layer that no section edits yet, listed so nothing is hidden. */
export function OtherStylesSection() {
  const { nodes, readOnly, set } = useSelection();
  if (nodes.length !== 1) return null;
  const node = nodes[0];
  if (!node) return null;
  const rest = Object.entries(node.styles).filter(([prop]) => !HANDLED.has(prop));
  if (!rest.length) return null;
  return (
    <Section title="Other styles">
      {rest.map(([prop, value]) => (
        <Row key={prop}>
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs leading-4 text-text-2"
            title={`${camelToKebab(prop)}: ${value}`}
          >
            <span className="text-text">{camelToKebab(prop)}</span>: {value}
          </span>
          <IconAction label={`Remove ${camelToKebab(prop)}`} disabled={readOnly} onClick={() => set({ [prop]: null })}>
            <MinusIcon size={13} />
          </IconAction>
        </Row>
      ))}
    </Section>
  );
}
