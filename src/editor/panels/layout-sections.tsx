import { px } from "@straye/doc";
import { cn } from "@straye/ui";
import { useState } from "react";
import { setFlex, setGrid, toggleHidden } from "../actions";
import { tokenName } from "../color";
import { followFrame, snapshotChildren } from "../constraints";
import { AngleIcon, CornersIcon, EyeIcon, EyeOffIcon, GapIcon, MinusIcon, OpacityIcon, PaddingIcon } from "../icons";
import { useView } from "../store";
import { IconAction, NumberField, Row, Section, Seg, SelectField, TextField, Toggle } from "./controls";
import { isBoxy } from "./paint-sections";
import { TokenNumberField } from "./token-field";
import { allPreserve, Conflicted, PRESERVE_REASON } from "./transform-section";
import {
  common,
  paddingSides,
  paddingStyles,
  readPadding,
  rotation,
  type SizeMode,
  sizeMode,
  sizeStyles,
  useSelection,
} from "./use-selection";

export function LayoutSection() {
  const { store, nodes, readOnly, set } = useSelection();
  // Sizes and places are measured from the canvas, which shows a change a frame after the doc has it.
  useView((view) => view.layoutTick);
  const first = nodes[0];
  if (!first) return null;
  const frames = nodes.every((node) => node.type === "frame");
  const preserve = allPreserve(nodes);
  const clip = common(nodes, (node) => node.styles.overflow === "hidden" || node.styles.overflow === "clip");
  const flexChildren = nodes.every((node) => store.isLayoutParent(node.parentId));
  const absolute = common(nodes, (node) => node.styles.position === "absolute");
  const rects = nodes.map((node) => store.rect(node.id));

  // X and Y: left and top for placed nodes; for children in a flow, where they sit in their parent (read only).
  const position = nodes.map((node, i) => {
    const rect = rects[i];
    if (node.parentId === null || node.styles.position === "absolute") {
      return { x: px(node.styles.left) ?? 0, y: px(node.styles.top) ?? 0, placed: true };
    }
    const parent = store.rect(node.parentId);
    return { x: rect && parent ? rect.x - parent.x : 0, y: rect && parent ? rect.y - parent.y : 0, placed: false };
  });
  const x = common(position, (p) => Math.round(p.x));
  const y = common(position, (p) => Math.round(p.y));
  const inFlow = position.some((p) => !p.placed) && nodes.some((node) => store.inFlow(node.id));
  const angle = common(nodes, (node) => rotation(node));

  const setPosition = (axis: "left" | "top", value: number) => {
    store.edit((doc) => {
      nodes.forEach((node, i) => {
        const p = position[i];
        if (!p) return;
        const styles: Record<string, string | number | null> = { [axis]: value };
        if (!p.placed) {
          styles.position = "absolute";
          styles[axis === "left" ? "top" : "left"] = Math.round(axis === "left" ? p.y : p.x);
        }
        doc.updateStyles(node.id, styles);
      });
    });
  };

  const size = (axis: "width" | "height") => {
    const mode = common(nodes, (node) => sizeMode(store, node, axis));
    // Relative sizes show their percentage; everything else its size in pixels.
    const values = nodes.map((node, i) =>
      mode === "relative"
        ? Number.parseFloat(node.styles[axis] ?? "0")
        : (px(node.styles[axis]) ?? Math.round((rects[i]?.[axis] ?? 0) * 100) / 100),
    );
    const value = values.every((v) => v === values[0]) ? (values[0] ?? null) : null;
    const canFill = nodes.every((node) => node.parentId !== null);
    return { value, mode, canFill };
  };
  const width = size("width");
  const height = size("height");

  const setSize = (axis: "width" | "height", value: number) => {
    if ((axis === "width" ? width : height).mode === "relative") {
      set({ [axis]: `${Math.max(0, value)}%` });
      return;
    }
    store.edit((doc) => {
      nodes.forEach((node, i) => {
        // A frame's placed children follow their constraints, as they do when it is resized on the canvas.
        const children = snapshotChildren(store, node.id);
        doc.updateStyles(node.id, sizeStyles(store, node, axis, "fixed", value));
        const rect = rects[i];
        if (children.length && rect) followFrame(doc, children, rect, { ...rect, [axis]: value }, false);
      });
    });
  };
  const setMode = (axis: "width" | "height", mode: SizeMode) => {
    store.edit((doc) => {
      nodes.forEach((node, i) => {
        doc.updateStyles(node.id, sizeStyles(store, node, axis, mode, rects[i]?.[axis] ?? 0));
      });
    });
  };
  const modeOptions = (canFill: boolean) => [
    { value: "fixed" as const, label: "Fixed" },
    { value: "fit" as const, label: "Fit" },
    ...(canFill ? [{ value: "fill" as const, label: "Fill" }] : []),
    ...(canFill ? [{ value: "relative" as const, label: "Relative" }] : []),
  ];

  return (
    <Section
      title="Layout"
      action={
        frames && !readOnly ? (
          <button
            type="button"
            className={cn(
              "text-xs leading-4 text-text-2 hover:text-text disabled:pointer-events-none disabled:opacity-45",
              clip && "font-semibold text-accent-text",
            )}
            aria-pressed={!!clip}
            disabled={preserve}
            title={preserve ? PRESERVE_REASON : "Clip content (Alt C)"}
            onClick={() => set({ overflow: clip ? null : "hidden" })}
          >
            Clip content
          </button>
        ) : undefined
      }
    >
      <Row>
        <NumberField
          label="X"
          value={x}
          onChange={(v) => setPosition("left", v)}
          disabled={readOnly || inFlow}
          title={inFlow ? "Placed by its flex or grid parent" : undefined}
          placeholder="Mixed"
        />
        <NumberField
          label="Y"
          value={y}
          onChange={(v) => setPosition("top", v)}
          disabled={readOnly || inFlow}
          placeholder="Mixed"
        />
        <NumberField
          label={<AngleIcon />}
          value={angle}
          suffix="°"
          onChange={(v) =>
            store.edit((doc) =>
              doc.setTransform(
                nodes.map((node) => node.id),
                { rotate: v || null },
              ),
            )
          }
          disabled={readOnly}
          placeholder="Mixed"
        />
      </Row>
      <Row>
        <SizeField
          axis="W"
          size={width}
          disabled={readOnly}
          onValue={(v) => setSize("width", v)}
          onMode={(m) => setMode("width", m)}
          options={modeOptions(width.canFill)}
        />
        <SizeField
          axis="H"
          size={height}
          disabled={readOnly}
          onValue={(v) => setSize("height", v)}
          onMode={(m) => setMode("height", m)}
          options={modeOptions(height.canFill)}
        />
      </Row>
      {flexChildren && !readOnly && (
        <Toggle
          label="Absolute position"
          checked={!!absolute}
          onChange={(on) => {
            store.edit((doc) => {
              nodes.forEach((node, i) => {
                const rect = rects[i];
                const parent = store.rect(node.parentId ?? "");
                if (on && rect && parent) {
                  doc.updateStyles(node.id, {
                    position: "absolute",
                    left: Math.round(rect.x - parent.x),
                    top: Math.round(rect.y - parent.y),
                  });
                } else doc.updateStyles(node.id, { position: null, left: null, top: null });
              });
            });
          }}
        />
      )}
    </Section>
  );
}

function SizeField({
  axis,
  size,
  disabled,
  onValue,
  onMode,
  options,
}: {
  axis: string;
  size: { value: number | null; mode: SizeMode | null };
  disabled: boolean;
  onValue: (value: number) => void;
  onMode: (mode: SizeMode) => void;
  options: { value: SizeMode; label: string }[];
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center rounded-[8px] bg-field">
      <NumberField
        label={axis}
        value={size.value}
        onChange={onValue}
        min={0}
        suffix={size.mode === "relative" ? "%" : undefined}
        disabled={disabled}
        className="min-w-0 flex-1 gap-1! bg-transparent! pr-0! pl-1.5! dark:bg-transparent!"
        placeholder="Mixed"
      />
      <SelectField
        label={`${axis === "W" ? "Width" : "Height"} sizing`}
        value={size.mode}
        options={options}
        onChange={onMode}
        disabled={disabled}
        className="w-[50px] shrink-0 gap-0.5! bg-transparent! pr-1.5! pl-0! text-[11px] text-text-2 dark:bg-transparent!"
      />
    </div>
  );
}

const JUSTIFY = ["flex-start", "center", "flex-end"] as const;
const normal = (value: string | undefined) =>
  value === "center" ? "center" : value === "flex-end" || value === "end" ? "flex-end" : "flex-start";

export function FlexSection() {
  const { store, nodes, readOnly, set } = useSelection();
  const [paddingOpen, setPaddingOpen] = useState(false);
  if (!nodes.length || !nodes.every((node) => node.type === "frame")) return null;
  const flex = nodes.every((node) => node.styles.display === "flex");
  // A grid has its own section (grid-sections.tsx); a frame with neither offers both.
  if (nodes.some((node) => node.styles.display === "grid")) return null;
  if (!flex) {
    return (
      <div className="flex h-10 w-full shrink-0 items-center justify-between px-3.5 shadow-[inset_0_-1px_0_var(--color-border)]">
        <span className="text-[12.5px] leading-4 tracking-[-0.01em] text-text-2">Layout</span>
        {!readOnly && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setFlex(store, true)}
              className="flex h-6 items-center rounded-[6px] bg-field px-2 text-xs font-medium text-text-2 hover:bg-hover hover:text-text"
            >
              Flex
            </button>
            <button
              type="button"
              onClick={() => setGrid(store)}
              className="flex h-6 items-center rounded-[6px] bg-field px-2 text-xs font-medium text-text-2 hover:bg-hover hover:text-text"
            >
              Grid
            </button>
          </div>
        )}
      </div>
    );
  }

  const direction = common(nodes, (node) =>
    (node.styles.flexDirection ?? "row").startsWith("column") ? "column" : "row",
  );
  const reverse = common(nodes, (node) => (node.styles.flexDirection ?? "").endsWith("reverse"));
  const gapRaw = common(nodes, (node) => node.styles.gap ?? node.styles.rowGap ?? "0");
  const gap = gapRaw === null ? null : (px(gapRaw) ?? (tokenName(gapRaw) ? null : 0));
  const rowGap = common(nodes, (node) => px(node.styles.rowGap ?? node.styles.gap) ?? 0);
  const columnGap = common(nodes, (node) => px(node.styles.columnGap ?? node.styles.gap) ?? 0);
  const splitGap = nodes.some((node) => node.styles.rowGap !== undefined || node.styles.columnGap !== undefined);
  const padding = common(nodes, (node) => readPadding(node.styles));
  const wrap = common(nodes, (node) => node.styles.flexWrap === "wrap");
  const between = common(nodes, (node) => node.styles.justifyContent === "space-between");
  const baseline = common(nodes, (node) => node.styles.alignItems === "baseline");
  const first = nodes[0];
  const justify = normal(first?.styles.justifyContent);
  const align = normal(first?.styles.alignItems);
  const isColumn = direction === "column";

  const pick = (col: number, row: number) => {
    const main = isColumn ? row : col;
    const cross = isColumn ? col : row;
    set({ justifyContent: between ? "space-between" : JUSTIFY[main], alignItems: JUSTIFY[cross] });
  };
  const setDirection = (next: "row" | "column", reversed: boolean) =>
    set({ flexDirection: `${next}${reversed ? "-reverse" : ""}` });
  const setSide = (index: number, value: number) => {
    const next = paddingSides(first?.styles ?? {});
    next[index] = value;
    const styles = paddingStyles(next.join(" "));
    if (styles) set(styles);
  };
  const activeCol = isColumn ? JUSTIFY.indexOf(align) : JUSTIFY.indexOf(justify);
  const activeRow = isColumn ? JUSTIFY.indexOf(justify) : JUSTIFY.indexOf(align);

  return (
    <Section
      title="Flex"
      action={
        <IconAction label="Remove flex" onClick={() => setFlex(store, false)} disabled={readOnly}>
          <MinusIcon size={13} />
        </IconAction>
      }
    >
      <div className="flex gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Seg
            label="Direction"
            value={direction}
            disabled={readOnly}
            options={[
              { value: "row", label: "Row" },
              { value: "column", label: "Column" },
            ]}
            onChange={(value) => setDirection(value, !!reverse)}
          />
          {wrap && splitGap ? (
            <Row>
              <NumberField
                label="X"
                title="Horizontal gap"
                value={columnGap}
                onChange={(v) => set({ columnGap: v, rowGap: rowGap ?? 0, gap: null })}
                disabled={readOnly}
                placeholder="Mixed"
              />
              <NumberField
                label="Y"
                title="Vertical gap"
                value={rowGap}
                onChange={(v) => set({ rowGap: v, columnGap: columnGap ?? 0, gap: null })}
                disabled={readOnly}
                placeholder="Mixed"
              />
            </Row>
          ) : (
            <TokenNumberField
              label={<GapIcon />}
              title="Gap between elements"
              raw={gapRaw}
              value={gap}
              types={["spacing"]}
              onChange={(v) => set({ gap: v, rowGap: null, columnGap: null })}
              onToken={(value) => set({ gap: value, rowGap: null, columnGap: null })}
              disabled={readOnly}
              placeholder="Mixed"
            />
          )}
          <div className="flex min-w-0 items-center gap-1">
            <TextField
              className="min-w-0 flex-1"
              label={<PaddingIcon />}
              value={padding ?? ""}
              placeholder="Mixed"
              disabled={readOnly}
              onCommit={(text) => {
                const styles = paddingStyles(text);
                if (styles) set(styles);
              }}
            />
            <IconAction
              label={paddingOpen ? "Hide individual padding" : "Individual padding"}
              active={paddingOpen}
              disabled={readOnly}
              onClick={() => setPaddingOpen(!paddingOpen)}
            >
              <CornersIcon />
            </IconAction>
          </div>
        </div>
        <div
          className="grid size-[88px] shrink-0 grid-cols-3 grid-rows-3 place-items-center rounded-[10px] bg-field p-2.5"
          role="group"
          aria-label="Alignment"
        >
          {[0, 1, 2].flatMap((row) =>
            [0, 1, 2].map((col) => {
              const active = !between && activeCol === col && activeRow === row;
              return (
                <button
                  key={`${row}${col}`}
                  type="button"
                  disabled={readOnly}
                  aria-label={`Align ${["top", "middle", "bottom"][row]} ${["left", "centre", "right"][col]}`}
                  aria-pressed={active}
                  onClick={() => pick(col, row)}
                  className={cn(
                    "group flex size-[18px] items-center justify-center rounded-[4px]",
                    active ? "bg-accent" : "hover:bg-hover",
                  )}
                >
                  {active ? (
                    <span className={cn("rounded-[2px] bg-white", isColumn ? "h-[3px] w-2.5" : "h-2.5 w-[3px]")} />
                  ) : (
                    <span className="size-1 rounded-full bg-text-3 group-hover:bg-text-2" />
                  )}
                </button>
              );
            }),
          )}
        </div>
      </div>
      {paddingOpen && (
        <Row>
          {(["Top", "Right", "Bottom", "Left"] as const).map((side, i) => (
            <NumberField
              key={side}
              label={side[0]}
              title={`${side} padding`}
              value={common(nodes, (node) => paddingSides(node.styles)[i] ?? 0)}
              min={0}
              disabled={readOnly}
              placeholder="–"
              onChange={(v) => setSide(i, v)}
            />
          ))}
        </Row>
      )}
      <Row className="flex-wrap gap-x-4 gap-y-1.5">
        <Toggle
          label="Wrap"
          checked={!!wrap}
          disabled={readOnly}
          onChange={(on) => set({ flexWrap: on ? "wrap" : null, rowGap: null, columnGap: null })}
        />
        <Toggle
          label="Reverse"
          checked={!!reverse}
          disabled={readOnly}
          onChange={(on) => setDirection(isColumn ? "column" : "row", on)}
        />
        <Toggle
          label="Space between"
          checked={!!between}
          disabled={readOnly}
          onChange={(on) => set({ justifyContent: on ? "space-between" : "flex-start" })}
        />
        {!isColumn && (
          <Toggle
            label="Align to baseline"
            checked={!!baseline}
            disabled={readOnly}
            onChange={(on) => set({ alignItems: on ? "baseline" : null })}
          />
        )}
        {wrap && (
          <Toggle
            label="Separate gaps"
            checked={splitGap}
            disabled={readOnly}
            onChange={(on) =>
              set(
                on
                  ? { rowGap: gap ?? 0, columnGap: gap ?? 0, gap: null }
                  : { gap: rowGap ?? 0, rowGap: null, columnGap: null },
              )
            }
          />
        )}
      </Row>
    </Section>
  );
}

const CORNERS = [
  { label: "Top left", prop: "borderTopLeftRadius", turn: 0 },
  { label: "Top right", prop: "borderTopRightRadius", turn: 90 },
  { label: "Bottom right", prop: "borderBottomRightRadius", turn: 180 },
  { label: "Bottom left", prop: "borderBottomLeftRadius", turn: 270 },
] as const;

/** The four corner radii in px, top left clockwise, from the shorthand (one to four values) or the longhands. */
export function cornerRadii(styles: Record<string, string>): (number | null)[] {
  const shorthand = styles.borderRadius;
  let out: (number | null)[] = [0, 0, 0, 0];
  if (shorthand && !tokenName(shorthand)) {
    const values = shorthand
      .split("/")[0]
      ?.trim()
      .split(/\s+/)
      .map((value) => px(value));
    const [a = 0, b = a, c = a, d = b] = values ?? [];
    out = [a, b, c, d];
  } else if (shorthand) out = [null, null, null, null];
  return out.map((value, i) => {
    const own = styles[CORNERS[i]?.prop ?? ""];
    return own !== undefined ? px(own) : value;
  });
}

const BLEND_MODES = [
  "normal",
  "darken",
  "multiply",
  "color-burn",
  "lighten",
  "screen",
  "color-dodge",
  "plus-lighter",
  "overlay",
  "soft-light",
  "hard-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
] as const;

const label = (mode: string) => mode.replace(/-/g, " ").replace(/^./, (char) => char.toUpperCase());

export function parseOpacityPercent(opacityRaw: string | null): number | null {
  if (opacityRaw === null || tokenName(opacityRaw) !== null) return null;
  const trimmed = opacityRaw.trim();
  if (!trimmed) return null;
  const n = trimmed.endsWith("%") ? Number(trimmed.slice(0, -1)) : Number(trimmed) * 100;
  return Number.isFinite(n) ? Math.round(n) : null;
}

export function AppearanceSection({ preserve = false }: { preserve?: boolean }) {
  const { store, nodes, readOnly, set } = useSelection();
  const [open, setOpen] = useState(false);
  if (!nodes.length) return null;

  const opacityRaw = common(nodes, (node) => node.styles.opacity ?? "1");
  const opacity = parseOpacityPercent(opacityRaw);
  const blend = common(nodes, (node) => node.styles.mixBlendMode ?? "normal");
  const hidden = common(nodes, (node) => node.hidden);

  const hasRadius = nodes.every(isBoxy);
  const raw = hasRadius ? common(nodes, (node) => node.styles.borderRadius ?? "0") : null;
  const corners = hasRadius ? CORNERS.map((_, i) => common(nodes, (node) => cornerRadii(node.styles)[i] ?? null)) : [];
  const uneven = corners.some((corner) => corner !== corners[0]);
  const individual = open || uneven;
  const single = raw !== null && !uneven ? px(raw) : null;
  const clearCorners = {
    borderTopLeftRadius: null,
    borderTopRightRadius: null,
    borderBottomRightRadius: null,
    borderBottomLeftRadius: null,
  };
  const setCorner = (index: number, value: number) => {
    const next = corners.map((corner) => corner ?? 0);
    next[index] = value;
    set({ ...clearCorners, borderRadius: next.every((n) => n === 0) ? null : next.map((n) => `${n}px`).join(" ") });
  };

  return (
    <Section
      title="Appearance"
      action={
        <div className="flex items-center gap-0.5">
          {hasRadius && (
            <IconAction
              label={individual ? "Same radius on every corner" : "Individual corners"}
              active={individual}
              disabled={readOnly}
              onClick={() => {
                // Folding back to one radius keeps the first corner's.
                if (individual && uneven) set({ ...clearCorners, borderRadius: corners[0] ? `${corners[0]}px` : null });
                setOpen(!individual);
              }}
            >
              <CornersIcon />
            </IconAction>
          )}
          <IconAction label={hidden ? "Show" : "Hide"} onClick={() => toggleHidden(store)} disabled={readOnly}>
            {hidden ? <EyeOffIcon /> : <EyeIcon />}
          </IconAction>
        </div>
      }
    >
      <Conflicted on={preserve}>
        <Row>
          <TokenNumberField
            label={<OpacityIcon />}
            className="w-[108px] shrink-0"
            raw={opacityRaw}
            value={opacity}
            types={["opacity"]}
            suffix="%"
            min={0}
            max={100}
            disabled={readOnly}
            placeholder="Mixed"
            onChange={(v) => set({ opacity: v >= 100 ? null : v / 100 })}
            onToken={(value) => set({ opacity: value })}
            toNumber={(css) => (css.endsWith("%") ? Number.parseFloat(css) : Number.parseFloat(css) * 100)}
          />
          <SelectField
            label="Blend mode"
            className="flex-1"
            value={blend}
            disabled={readOnly}
            options={BLEND_MODES.map((mode) => ({ value: mode, label: label(mode) }))}
            onChange={(mode) => set({ mixBlendMode: mode === "normal" ? null : mode })}
          />
        </Row>
      </Conflicted>
      {hasRadius &&
        (individual ? (
          <div className="grid grid-cols-2 gap-1.5">
            {CORNERS.map((corner, i) => (
              <NumberField
                key={corner.prop}
                title={corner.label}
                label={
                  <span
                    className="block size-2 rounded-tl-[3px] border-t-[1.5px] border-l-[1.5px] border-current"
                    style={{ transform: `rotate(${corner.turn}deg)` }}
                  />
                }
                value={corners[i]}
                min={0}
                disabled={readOnly}
                placeholder="Mixed"
                onChange={(v) => setCorner(i, v)}
              />
            ))}
          </div>
        ) : (
          <Row className="gap-2.5">
            <input
              type="range"
              aria-label="Radius"
              min={0}
              max={100}
              disabled={readOnly || single === null}
              value={Math.min(100, single ?? 0)}
              onChange={(event) => set({ ...clearCorners, borderRadius: Number(event.target.value) || null })}
              className="straye-range min-w-0 flex-1"
            />
            <TokenNumberField
              className="w-[96px] shrink-0"
              raw={raw}
              value={single}
              types={["radius"]}
              min={0}
              disabled={readOnly}
              placeholder="Mixed"
              onChange={(v) => set({ ...clearCorners, borderRadius: v || null })}
              onToken={(value) => set({ ...clearCorners, borderRadius: value })}
            />
          </Row>
        ))}
    </Section>
  );
}
