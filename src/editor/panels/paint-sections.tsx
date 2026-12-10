import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import { type CanvasDoc, type NodeData, newShaderFill, px, type ShaderFill, type VideoFill } from "@straye/doc";
import { useRef, useState } from "react";
import { formatColor, parseColor } from "../color";
import { CornersIcon, MinusIcon, PlusIcon, TokensIcon } from "../icons";
import { withShaderLibrary } from "../shaders/library";
import { ShaderRow } from "../shaders/shader-editor";
import type { EditorStore } from "../store";
import { useVideoPicker, VideoRow } from "../video-fill/video-row";
import { ColorField, useResolve } from "./color-picker";
import { EmptySection, IconAction, NumberField, Row, Section, Seg, SelectField } from "./controls";
import {
  FILTERS,
  type Filter,
  type FilterKind,
  formatFilters,
  formatGradient,
  formatLayers,
  formatShadows,
  type Gradient,
  type Layer,
  parseFilters,
  parseLayers,
  parseShadows,
  readStroke,
  type Shadow,
  type Stroke,
  strokeStyles,
} from "./css-values";
import { moveItem, useReorder } from "./reorder";
import { Conflicted } from "./transform-section";
import { common, useSelection } from "./use-selection";

export const isBoxy = (node: NodeData) => node.type === "frame" || node.type === "rectangle" || node.type === "svg";

// ---- Fill ----

export function FillSection() {
  const { store, nodes, readOnly, set, texts, setText } = useSelection();
  const fileInput = useRef<HTMLInputElement | null>(null);
  const reorder = useReorder();
  // A video fill (video-fill/): the fill a type switch to Video replaces, and the clip picker.
  const replacing = useRef<{ current: string; layerIndex?: number; at: number } | null>(null);
  const onVideo = useRef<(fill: VideoFill) => void>(() => {});
  const videoPicker = useVideoPicker(store, (fill) => onVideo.current(fill));
  if (!nodes.length) return null;

  if (nodes.every((node) => node.type === "text")) {
    // Each run's colour counts (or the selected characters'), so a word in a token colour reads as Mixed.
    const color = common(texts, (node) => node.styles.color ?? "#000000");
    return (
      <Section title="Fill">
        <ColorField
          value={color ?? texts[0]?.styles.color ?? "#000000"}
          mixed={color === null}
          disabled={readOnly}
          onChange={(value) => setText({ color: value })}
          trailing={<TokenSlot />}
        />
      </Section>
    );
  }
  if (!nodes.every(isBoxy)) return null;

  const first = nodes[0] as NodeData;
  const solid = common(nodes, (node) => node.styles.backgroundColor ?? "");
  const image = common(nodes, (node) => node.styles.backgroundImage ?? "");
  const layers = parseLayers(image ?? "");
  const mixed = solid === null || image === null;
  const setLayers = (next: Layer[]) => set({ backgroundImage: formatLayers(next) });

  const upload = async (file: File) => {
    if (!store.upload) return;
    try {
      const url = await store.upload(file);
      const layer: Layer = { kind: "image", url, raw: `url("${url}")` };
      store.edit((doc) =>
        doc.updateStyles(
          nodes.map((node) => node.id),
          {
            backgroundImage: formatLayers([layer, ...layers.filter((l) => l.kind !== "image")]),
            backgroundSize: first.styles.backgroundSize ?? "cover",
            backgroundPosition: first.styles.backgroundPosition ?? "center",
            backgroundRepeat: "no-repeat",
          },
        ),
      );
    } catch (error) {
      store.onError?.(error);
    }
  };

  // A shader fill takes a place in the stack like any fill (shaders/shader-editor.tsx, @straye/doc fills.ts): its
  // position counts the CSS fills above it. Switching a fill to Shader puts the shader in that fill's place.
  const shaderKey = common(nodes, (node) => JSON.stringify(node.shader ?? null));
  const shader = shaderKey ? (JSON.parse(shaderKey) as ShaderFill | null) : null;
  const stackSize = layers.length + (solid ? 1 : 0);
  const position = shader ? Math.max(0, Math.min(stackSize, shader.position ?? 0)) : 0;
  const placed = (fill: ShaderFill, at: number): ShaderFill => {
    const { position: _, ...rest } = fill;
    return at > 0 ? { ...rest, position: at } : rest;
  };
  /** Whether the shader draws over a video fill at the same place (the video draws over it otherwise). */
  const overVideo = (fill: ShaderFill, on: boolean): ShaderFill => {
    const { overVideo: _, ...rest } = fill;
    return on ? { ...rest, overVideo: true } : rest;
  };
  const setShader = (fill: ShaderFill | null) =>
    store.edit((doc) =>
      doc.setShader(
        nodes.map((node) => node.id),
        fill,
      ),
    );
  // A video fill takes a place in the stack the same way (@straye/doc fills.ts), drawn over a shader at the same place.
  const videoKey = common(nodes, (node) => JSON.stringify(node.video ?? null));
  const videoFill = videoKey ? (JSON.parse(videoKey) as VideoFill | null) : null;
  const canVideo = nodes.every((node) => node.type === "frame" || node.type === "rectangle");
  const videoPosition = videoFill ? Math.max(0, Math.min(stackSize, videoFill.position ?? 0)) : 0;
  const placedVideo = (fill: VideoFill, at: number): VideoFill => {
    const { position: _, ...rest } = fill;
    return at > 0 ? { ...rest, position: at } : rest;
  };
  /**
   * A CSS fill was added (delta 1) or removed (delta -1) at stack index `at`: a shader or video lower in the stack
   * moves with it, so it keeps its place among the fills. `except` is one being set in the same change.
   */
  const shiftMedia = (doc: CanvasDoc, ids: string[], at: number, delta: number, except?: "shader" | "video") => {
    if (shader && except !== "shader" && position > at)
      doc.setShader(ids, placed(shader, Math.max(0, position + delta)));
    if (videoFill && except !== "video" && videoPosition > at)
      doc.setVideo(ids, placedVideo(videoFill, Math.max(0, videoPosition + delta)));
  };
  /** New background layers, after one was added or removed at `change.at`. */
  const writeLayers = (next: Layer[], change: { at: number; delta: number }) =>
    store.edit((doc) => {
      const ids = nodes.map((node) => node.id);
      doc.updateStyles(ids, { backgroundImage: formatLayers(next) });
      shiftMedia(doc, ids, change.at, change.delta);
    });

  onVideo.current = (fill) =>
    store.edit((doc) => {
      const ids = nodes.map((node) => node.id);
      // Switching a fill to Video puts the video in that fill's place, which it replaces.
      const from = replacing.current;
      replacing.current = null;
      // A replaced clip keeps the old one's place.
      doc.setVideo(ids, placedVideo(fill, from ? from.at : videoPosition));
      if (from?.current === "solid") doc.updateStyles(ids, { backgroundColor: null });
      else if (from?.current === "shader") doc.setShader(ids, null);
      else if (from?.layerIndex !== undefined) {
        doc.updateStyles(ids, { backgroundImage: formatLayers(layers.filter((_, i) => i !== from.layerIndex)) });
        shiftMedia(doc, ids, from.layerIndex, -1, "video");
      }
      // A shader right over the replaced fill stays over the clip that takes its place.
      if (shader && from && from.current !== "shader") {
        const on = position === from.at;
        const at = from.layerIndex !== undefined && position > from.layerIndex ? position - 1 : position;
        if (on !== !!shader.overVideo) doc.setShader(ids, overVideo(placed(shader, at), on));
      }
    });

  const typeSwitch = (current: "solid" | "gradient" | "image" | "video" | "shader", layerIndex?: number) => (
    <Seg
      label="Fill type"
      value={current}
      options={[
        { value: "solid", label: "Solid" },
        { value: "gradient", label: "Gradient" },
        { value: "image", label: "Image" },
        ...(canVideo ? [{ value: "video" as const, label: "Video" }] : []),
        { value: "shader", label: "Shader" },
      ]}
      onChange={(type) => {
        if (type === current) return;
        if (type === "video") {
          // In the converted fill's place, as a shader would be.
          const at = current === "shader" ? position : current === "solid" ? layers.length : (layerIndex ?? 0);
          replacing.current = { current, layerIndex, at };
          videoPicker.open();
          return;
        }
        if (current === "video") {
          // From a video to another fill: the video goes, the new fill takes its place.
          withShaderLibrary(
            () =>
              store.edit((doc) => {
                const ids = nodes.map((node) => node.id);
                doc.setVideo(ids, null);
                if (type === "solid" && !solid) doc.updateStyles(ids, { backgroundColor: "#D9D9D9" });
                if (type === "shader") doc.setShader(ids, placed(newShaderFill("mesh-gradient"), videoPosition));
                if (type === "gradient") {
                  const gradient: Gradient = {
                    kind: "linear",
                    angle: 180,
                    stops: [
                      { color: "#FFFFFF", at: 0 },
                      { color: "#000000", at: 100 },
                    ],
                  };
                  const at = Math.min(videoPosition, layers.length);
                  doc.updateStyles(ids, {
                    backgroundImage: formatLayers([
                      ...layers.slice(0, at),
                      { kind: "gradient", gradient, raw: formatGradient(gradient) },
                      ...layers.slice(at),
                    ]),
                  });
                  shiftMedia(doc, ids, at, 1, "video");
                }
              }),
            type === "shader",
          );
          if (type === "image") fileInput.current?.click();
          return;
        }
        if (type === "shader") {
          // In the converted fill's place: under the layers above it (a solid sits under every layer), and over a
          // video right under that fill, which then shares its place.
          const at = current === "solid" ? layers.length : (layerIndex ?? 0);
          withShaderLibrary(() => {
            const fill = overVideo(placed(newShaderFill("mesh-gradient"), at), !!videoFill && videoPosition === at + 1);
            store.edit((doc) => {
              const ids = nodes.map((node) => node.id);
              doc.setShader(ids, fill);
              if (current === "solid") doc.updateStyles(ids, { backgroundColor: null });
              else if (layerIndex !== undefined) {
                doc.updateStyles(ids, { backgroundImage: formatLayers(layers.filter((_, i) => i !== layerIndex)) });
                shiftMedia(doc, ids, layerIndex, -1, "shader");
              }
            });
          });
          return;
        }
        if (current === "shader") {
          // From a shader to a CSS fill: the shader goes, the new fill takes its place.
          store.edit((doc) => {
            const ids = nodes.map((node) => node.id);
            doc.setShader(ids, null);
            if (type === "solid" && !solid) doc.updateStyles(ids, { backgroundColor: "#D9D9D9" });
            if (type === "gradient") {
              const gradient: Gradient = {
                kind: "linear",
                angle: 180,
                stops: [
                  { color: "#FFFFFF", at: 0 },
                  { color: "#000000", at: 100 },
                ],
              };
              // Where the shader was in the stack.
              const at = Math.min(position, layers.length);
              doc.updateStyles(ids, {
                backgroundImage: formatLayers([
                  ...layers.slice(0, at),
                  { kind: "gradient", gradient, raw: formatGradient(gradient) },
                  ...layers.slice(at),
                ]),
              });
              shiftMedia(doc, ids, at, 1, "shader");
            }
          });
          if (type === "image") fileInput.current?.click();
          return;
        }
        if (type === "image") {
          fileInput.current?.click();
          return;
        }
        if (type === "gradient") {
          const base = parseColor(solid ?? "") ?? { r: 217, g: 217, b: 217, a: 1 };
          const gradient: Gradient = {
            kind: "linear",
            angle: 180,
            stops: [
              { color: formatColor(base), at: 0 },
              { color: formatColor({ ...base, a: 0 }), at: 100 },
            ],
          };
          const next = layers.filter((_, i) => i !== layerIndex);
          store.edit((doc) =>
            doc.updateStyles(
              nodes.map((node) => node.id),
              {
                backgroundImage: formatLayers([{ kind: "gradient", gradient, raw: formatGradient(gradient) }, ...next]),
                backgroundColor: current === "solid" ? null : undefined,
              },
            ),
          );
          return;
        }
        // To solid: the gradient's first colour becomes the fill.
        const layer = layerIndex !== undefined ? layers[layerIndex] : undefined;
        const color = layer?.kind === "gradient" ? (layer.gradient.stops[0]?.color ?? "#D9D9D9") : "#D9D9D9";
        store.edit((doc) =>
          doc.updateStyles(
            nodes.map((node) => node.id),
            { backgroundImage: formatLayers(layers.filter((_, i) => i !== layerIndex)), backgroundColor: color },
          ),
        );
      }}
    />
  );

  // A background shorthand from pasted HTML that isn't a single fill shows as written, removable.
  const shorthand = common(nodes, (node) => node.styles.background ?? "");
  const empty = !mixed && !solid && layers.length === 0 && !shorthand && shaderKey === "null" && videoKey === "null";
  const add = () => {
    if (!solid) set({ backgroundColor: "#D9D9D9" });
    else {
      const gradient: Gradient = {
        kind: "linear",
        angle: 180,
        stops: [
          { color: "#FFFFFF", at: 0 },
          { color: "#000000", at: 100 },
        ],
      };
      // A new fill goes on top of the whole stack, over a shader or video on top too (at -1 moves every one of them
      // down a place, which also keeps one under other fills in its place among them).
      writeLayers([{ kind: "gradient", gradient, raw: formatGradient(gradient) }, ...layers], { at: -1, delta: 1 });
    }
  };

  // The stack as the panel lists it, top first: background layers, the colour, and the shader and video at their
  // places (the video over the shader at the same place, as they draw, unless the shader is over the video).
  type Entry = { kind: "shader" } | { kind: "video" } | { kind: "layer"; index: number } | { kind: "solid" };
  const css: Entry[] = [
    ...layers.map((_, index) => ({ kind: "layer" as const, index })),
    ...(solid ? [{ kind: "solid" as const }] : []),
  ];
  const entries: Entry[] = [];
  const shaderFirst = !!shader?.overVideo;
  for (let i = 0; i <= css.length; i++) {
    if (shaderFirst && shader && position === i) entries.push({ kind: "shader" });
    if (videoFill && videoPosition === i) entries.push({ kind: "video" });
    if (!shaderFirst && shader && position === i) entries.push({ kind: "shader" });
    const entry = css[i];
    if (entry) entries.push(entry);
  }
  // Dragging any row: the shader and the video can go anywhere; background layers reorder among themselves, and the
  // colour stays under every layer, since CSS paints it there (a move that would lift it is ignored).
  const moveFill = (from: number, to: number) => {
    const next = moveItem(entries, from, to);
    const isMedia = (entry: Entry) => entry.kind === "shader" || entry.kind === "video";
    const rest = next.filter((entry) => !isMedia(entry));
    if (solid && rest[rest.length - 1]?.kind !== "solid") return;
    const order = rest.flatMap((entry) => (entry.kind === "layer" ? [layers[entry.index] as Layer] : []));
    // A shader's or video's new place: how many CSS fills are listed above it.
    const placeOf = (kind: "shader" | "video") => {
      const at = next.findIndex((entry) => entry.kind === kind);
      return next.slice(0, at).filter((entry) => !isMedia(entry)).length;
    };
    // Listed over the video at the same place, the shader draws over it.
    const on =
      !!videoFill &&
      placeOf("shader") === placeOf("video") &&
      next.findIndex((entry) => entry.kind === "shader") < next.findIndex((entry) => entry.kind === "video");
    store.edit((doc) => {
      const ids = nodes.map((node) => node.id);
      if (order.some((layer, i) => layer !== layers[i]))
        doc.updateStyles(ids, { backgroundImage: formatLayers(order) });
      if (shader && (placeOf("shader") !== position || on !== !!shader.overVideo))
        doc.setShader(ids, overVideo(placed(shader, placeOf("shader")), on));
      if (videoFill && placeOf("video") !== videoPosition) doc.setVideo(ids, placedVideo(videoFill, placeOf("video")));
    });
  };
  const layerRow = (i: number) => {
    const layer = layers[i];
    if (!layer) return null;
    return (
      <Row>
        {layer.kind === "gradient" && (
          <GradientRow
            gradient={layer.gradient}
            header={typeSwitch("gradient", i)}
            disabled={readOnly}
            onOpenChange={(open) => store.set({ gradientEdit: open ? { id: first.id, layer: i } : null })}
            onChange={(gradient) => {
              const next = [...layers];
              next[i] = { kind: "gradient", gradient, raw: formatGradient(gradient) };
              setLayers(next);
            }}
          />
        )}
        {layer.kind === "image" && (
          <ImageRow
            url={layer.url}
            fit={first.styles.backgroundSize ?? "cover"}
            disabled={readOnly}
            onFit={(fit) => set({ backgroundSize: fit, backgroundPosition: "center" })}
            onReplace={() => fileInput.current?.click()}
          />
        )}
        {layer.kind === "other" && (
          <span className="min-w-0 flex-1 truncate font-mono text-xs leading-4 text-text-2" title={layer.raw}>
            {layer.raw}
          </span>
        )}
        <IconAction
          label="Remove fill"
          disabled={readOnly}
          onClick={() =>
            writeLayers(
              layers.filter((_, j) => j !== i),
              { at: i, delta: -1 },
            )
          }
        >
          <MinusIcon size={13} />
        </IconAction>
      </Row>
    );
  };

  return (
    <>
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      {videoPicker.element}
      {empty ? (
        <EmptySection label="Fill" onAdd={add} disabled={readOnly} />
      ) : (
        <Section
          title="Fill"
          action={
            <IconAction label="Add fill" onClick={add} disabled={readOnly || mixed}>
              <PlusIcon size={13} />
            </IconAction>
          }
        >
          {mixed && <p className="text-xs leading-4 text-text-fade">Mixed fills. Set one to replace them all.</p>}
          {shaderKey === null && <p className="text-xs leading-4 text-text-fade">Mixed shaders.</p>}
          {videoKey === null && <p className="text-xs leading-4 text-text-fade">Mixed videos.</p>}
          {entries.map((entry, row) =>
            reorder.row(
              row,
              entry.kind === "shader" && shader ? (
                <Row>
                  <ShaderRow
                    fill={shader}
                    nodeId={first.id}
                    disabled={readOnly}
                    header={typeSwitch("shader")}
                    onChange={(fill) => setShader(overVideo(placed(fill, position), !!shader.overVideo))}
                  />
                  <IconAction label="Remove fill" disabled={readOnly} onClick={() => setShader(null)}>
                    <MinusIcon size={13} />
                  </IconAction>
                </Row>
              ) : entry.kind === "video" && videoFill ? (
                <Row>
                  <VideoRow
                    store={store}
                    fill={videoFill}
                    disabled={readOnly}
                    busy={videoPicker.busy}
                    header={typeSwitch("video")}
                    onChange={(fill) =>
                      store.edit((doc) =>
                        doc.setVideo(
                          nodes.map((node) => node.id),
                          placedVideo(fill, videoPosition),
                        ),
                      )
                    }
                    onReplace={() => {
                      replacing.current = null;
                      videoPicker.open(videoFill);
                    }}
                  />
                  <IconAction
                    label="Remove fill"
                    disabled={readOnly}
                    onClick={() =>
                      store.edit((doc) =>
                        doc.setVideo(
                          nodes.map((node) => node.id),
                          null,
                        ),
                      )
                    }
                  >
                    <MinusIcon size={13} />
                  </IconAction>
                </Row>
              ) : entry.kind === "solid" && solid ? (
                <Row>
                  <ColorField
                    value={solid}
                    disabled={readOnly}
                    onChange={(value) => set({ backgroundColor: value })}
                    header={typeSwitch("solid")}
                    trailing={<TokenSlot />}
                  />
                  <IconAction label="Remove fill" disabled={readOnly} onClick={() => set({ backgroundColor: null })}>
                    <MinusIcon size={13} />
                  </IconAction>
                </Row>
              ) : entry.kind === "layer" ? (
                layerRow(entry.index)
              ) : null,
              moveFill,
              readOnly || mixed || entries.length < 2,
            ),
          )}
          {shorthand && (
            <Row>
              <span className="min-w-0 flex-1 truncate font-mono text-xs leading-4 text-text-2" title={shorthand}>
                {shorthand}
              </span>
              <IconAction label="Remove fill" disabled={readOnly} onClick={() => set({ background: null })}>
                <MinusIcon size={13} />
              </IconAction>
            </Row>
          )}
        </Section>
      )}
    </>
  );
}

/** The 24 px slot after a colour field where the board puts the tokens mark. */
function TokenSlot() {
  return (
    <span className="flex w-6 shrink-0 justify-center text-text-2" title="Pick a token in the colour picker">
      <TokensIcon />
    </span>
  );
}

function GradientRow({
  gradient,
  onChange,
  disabled,
  header,
  onOpenChange,
}: {
  gradient: Gradient;
  onChange: (gradient: Gradient) => void;
  disabled: boolean;
  header: React.ReactNode;
  /** The on-canvas gradient handles show while this is open. */
  onOpenChange?: (open: boolean) => void;
}) {
  const resolve = useResolve();
  const resolved = { ...gradient, stops: gradient.stops.map((stop) => ({ ...stop, color: resolve(stop.color) })) };
  const css = formatGradient(resolved);
  // The editor's strip runs left to right whatever the kind, blending in the gradient's own colour space.
  const strip = formatGradient({ kind: "linear", angle: 90, stops: resolved.stops, space: resolved.space });
  return (
    <Popover.Root
      onOpenChange={(open, details) => {
        // Dragging a gradient handle on the canvas keeps the editor open.
        const target = details.event?.target as Element | null;
        if (!open && details.reason === "outside-press" && target?.closest?.("[data-gradient-handle]")) {
          details.cancel();
          return;
        }
        onOpenChange?.(open);
      }}
    >
      <Popover.Trigger
        disabled={disabled}
        className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[8px] bg-field pr-2 pl-1.5 text-left"
      >
        <span
          className="size-4 shrink-0 rounded-[4px] shadow-[inset_0_0_0_1px_var(--color-line)]"
          style={{ background: css }}
        />
        <span className="flex-1 text-[12.5px] leading-4 text-text">
          {gradient.kind === "linear" ? "Linear" : gradient.kind === "radial" ? "Radial" : "Conic"}
        </span>
        <span className="font-mono text-xs text-text-2">{gradient.kind === "radial" ? "" : `${gradient.angle}°`}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="left" align="start" sideOffset={16} collisionPadding={12} className="z-50">
          <Popover.Popup className="flex w-[252px] flex-col gap-2.5 rounded-[14px] bg-card p-2.5 shadow-popup outline-none">
            {header}
            <div
              className="h-10 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-line-soft)]"
              style={{ background: strip }}
            />
            <Row>
              <SelectField
                label="Gradient type"
                className="flex-1"
                value={gradient.kind}
                options={[
                  { value: "linear", label: "Linear" },
                  { value: "radial", label: "Radial" },
                  { value: "conic", label: "Conic" },
                ]}
                onChange={(kind) => onChange({ ...gradient, kind })}
              />
              {gradient.kind !== "radial" && (
                <NumberField
                  className="w-[76px] shrink-0"
                  label="∠"
                  value={gradient.angle}
                  suffix="°"
                  onChange={(angle) => onChange({ ...gradient, angle })}
                />
              )}
            </Row>
            <SelectField
              label="Interpolation"
              value={gradient.space ?? "srgb"}
              options={[
                { value: "srgb", label: "sRGB" },
                { value: "oklab", label: "Average colour (OKLAB)" },
                { value: "oklch", label: "Nearest hue (OKLCH)" },
              ]}
              onChange={(space) => {
                const { space: _, ...rest } = gradient;
                onChange(space === "srgb" ? rest : { ...rest, space });
              }}
            />
            {gradient.stops.map((stop, i) => (
              <Row key={i}>
                <NumberField
                  className="w-[58px] shrink-0"
                  value={stop.at}
                  suffix="%"
                  min={0}
                  max={100}
                  onChange={(at) =>
                    onChange({ ...gradient, stops: gradient.stops.map((s, j) => (j === i ? { ...s, at } : s)) })
                  }
                />
                <ColorField
                  value={stop.color}
                  onChange={(color) =>
                    onChange({ ...gradient, stops: gradient.stops.map((s, j) => (j === i ? { ...s, color } : s)) })
                  }
                />
                {gradient.stops.length > 2 && (
                  <IconAction
                    label="Remove stop"
                    onClick={() => onChange({ ...gradient, stops: gradient.stops.filter((_, j) => j !== i) })}
                  >
                    <MinusIcon size={13} />
                  </IconAction>
                )}
              </Row>
            ))}
            <button
              type="button"
              className="flex h-7 items-center justify-center gap-1.5 rounded-[8px] bg-field text-xs leading-4 text-text hover:bg-hover"
              onClick={() => {
                const last = gradient.stops[gradient.stops.length - 1];
                onChange({ ...gradient, stops: [...gradient.stops, { color: last?.color ?? "#000000", at: 100 }] });
              }}
            >
              <PlusIcon size={12} /> Add colour stop
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ImageRow({
  url,
  fit,
  onFit,
  onReplace,
  disabled,
}: {
  url: string;
  fit: string;
  onFit: (fit: string) => void;
  onReplace: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <button
        type="button"
        disabled={disabled}
        title="Replace image"
        onClick={onReplace}
        className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[8px] bg-field pr-2 pl-1.5 text-left"
      >
        <span
          className="size-4 shrink-0 rounded-[4px] bg-cover bg-center shadow-[inset_0_0_0_1px_var(--color-line)]"
          style={{ backgroundImage: `url("${url}")` }}
        />
        <span className="flex-1 text-[12.5px] leading-4 text-text">Image</span>
      </button>
      <SelectField
        label="Image fit"
        className="w-[84px] shrink-0"
        value={fit === "contain" ? "contain" : fit === "100% 100%" ? "100% 100%" : fit === "cover" ? "cover" : "crop"}
        disabled={disabled}
        options={[
          { value: "cover", label: "Cover" },
          { value: "contain", label: "Contain" },
          { value: "100% 100%", label: "Stretch" },
          // A size in pixels is a crop (Ctrl while resizing); picking another fit undoes it.
          ...(fit === "cover" || fit === "contain" || fit === "100% 100%" ? [] : [{ value: "crop", label: "Crop" }]),
        ]}
        onChange={(value) => value !== "crop" && onFit(value)}
      />
    </div>
  );
}

// ---- Outline and border ----

const SIDES = ["Top", "Right", "Bottom", "Left"] as const;
const clearSides = { borderTopWidth: null, borderRightWidth: null, borderBottomWidth: null, borderLeftWidth: null };

/** A border's width on each side, top clockwise: the side's own width, else the shared one. */
function borderSides(styles: Record<string, string>, fallback: number): number[] {
  return SIDES.map((side) => px(styles[`border${side}Width`]) ?? px(styles.borderWidth) ?? fallback);
}

function StrokeSection({ kind }: { kind: "outline" | "border" }) {
  const { nodes, readOnly, set } = useSelection();
  const [sidesOpen, setSidesOpen] = useState(false);
  if (!nodes.length || !nodes.every(isBoxy)) return null;
  const title = kind === "outline" ? "Outline" : "Border";
  const strokes = nodes.map((node) => readStroke(node.styles, kind));
  const stroke = strokes[0] ?? null;
  const same = strokes.every((s) => JSON.stringify(s) === JSON.stringify(stroke));
  // Per-side border widths (All, Top, Bottom, Left, Right) are written as the four longhands.
  const sideWidths = SIDES.map((_, i) => common(nodes, (node) => borderSides(node.styles, stroke?.width ?? 1)[i] ?? 0));
  const unevenSides = kind === "border" && sideWidths.some((width) => width !== sideWidths[0]);
  const perSide = kind === "border" && (sidesOpen || unevenSides);
  const write = (next: Stroke | null, sides = perSide) => {
    const base = strokeStyles(kind, next);
    if (kind !== "border") set(base);
    // Per side, the shared width stays out of the way of the four longhands.
    else if (next && sides) set({ ...base, borderWidth: null });
    else set({ ...base, ...clearSides });
  };
  const writeSide = (index: number, width: number) => {
    const next = sideWidths.map((value) => value ?? 0);
    next[index] = width;
    set({
      borderWidth: null,
      borderTopWidth: next[0],
      borderRightWidth: next[1],
      borderBottomWidth: next[2],
      borderLeftWidth: next[3],
    });
  };
  if (!stroke && same) {
    return (
      <EmptySection
        label={title}
        disabled={readOnly}
        onAdd={() => write({ width: 1, style: "solid", color: "#000000", offset: 0 })}
      />
    );
  }
  const current = stroke ?? { width: 1, style: "solid", color: "#000000", offset: 0 };
  return (
    <Section
      title={title}
      action={
        <IconAction label={`Remove ${title.toLowerCase()}`} disabled={readOnly} onClick={() => write(null)}>
          <MinusIcon size={13} />
        </IconAction>
      }
    >
      <Row>
        <ColorField value={current.color} disabled={readOnly} onChange={(color) => write({ ...current, color })} />
      </Row>
      <Row>
        <SelectField
          label={`${title} style`}
          className="flex-1"
          value={current.style}
          disabled={readOnly}
          options={[
            { value: "solid", label: "Solid" },
            { value: "dashed", label: "Dashed" },
            { value: "dotted", label: "Dotted" },
          ]}
          onChange={(style) => write({ ...current, style })}
        />
        {!perSide && (
          <NumberField
            className="w-[64px] shrink-0"
            label="W"
            title={`${title} width`}
            value={same ? current.width : null}
            min={0}
            disabled={readOnly}
            onChange={(width) => write({ ...current, width })}
          />
        )}
        {kind === "border" && (
          <IconAction
            label={perSide ? "Same width on every side" : "Width per side"}
            active={perSide}
            disabled={readOnly}
            onClick={() => {
              if (perSide) {
                // Back to one width: the top side's.
                write({ ...current, width: sideWidths[0] ?? current.width }, false);
                setSidesOpen(false);
              } else setSidesOpen(true);
            }}
          >
            <CornersIcon />
          </IconAction>
        )}
        {kind === "outline" && (
          <NumberField
            className="w-[64px] shrink-0"
            label="O"
            title="Outline offset"
            value={same ? (current.offset ?? 0) : null}
            disabled={readOnly}
            onChange={(offset) => write({ ...current, offset })}
          />
        )}
      </Row>
      {perSide && (
        <Row>
          {SIDES.map((side, i) => (
            <NumberField
              key={side}
              label={side[0]}
              title={`${side} border width`}
              value={sideWidths[i]}
              min={0}
              disabled={readOnly}
              placeholder="–"
              onChange={(width) => writeSide(i, width)}
            />
          ))}
        </Row>
      )}
    </Section>
  );
}

export const OutlineSection = () => <StrokeSection kind="outline" />;
export const BorderSection = () => <StrokeSection kind="border" />;

// ---- Shadows ----

function ShadowSection({ inner }: { inner: boolean }) {
  const { nodes, readOnly, set } = useSelection();
  const reorder = useReorder();
  if (!nodes.length) return null;
  const text = nodes.every((node) => node.type === "text");
  if (inner && !nodes.every(isBoxy)) return null;
  if (!text && !nodes.every(isBoxy)) return null;
  const prop = text ? "textShadow" : "boxShadow";
  const raw = common(nodes, (node) => node.styles[prop] ?? "");
  const title = inner ? "Inner shadow" : "Shadow";
  if (raw === null) {
    return (
      <Section title={title}>
        <p className="text-xs leading-4 text-text-fade">Mixed shadows.</p>
      </Section>
    );
  }
  const all = parseShadows(raw);
  const mine = all.filter((shadow) => shadow.inset === inner);
  const others = all.filter((shadow) => shadow.inset !== inner);
  const write = (next: Shadow[]) =>
    set({ [prop]: formatShadows(inner ? [...others, ...next] : [...next, ...others], text) });
  const add = () =>
    write([
      ...mine,
      { inset: inner, x: 0, y: inner ? 2 : 4, blur: inner ? 4 : 12, spread: 0, color: "rgb(0 0 0 / 0.15)" },
    ]);
  if (!mine.length) return null;
  return (
    <Section
      title={title}
      action={
        <IconAction label={`Add ${title.toLowerCase()}`} disabled={readOnly} onClick={add}>
          <PlusIcon size={13} />
        </IconAction>
      }
    >
      {mine.map((shadow, i) => {
        const update = (patch: Partial<Shadow>) => write(mine.map((s, j) => (j === i ? { ...s, ...patch } : s)));
        return reorder.row(
          i,
          <>
            <Row>
              <ColorField value={shadow.color} disabled={readOnly} onChange={(color) => update({ color })} />
              <IconAction
                label="Remove shadow"
                disabled={readOnly}
                onClick={() => write(mine.filter((_, j) => j !== i))}
              >
                <MinusIcon size={13} />
              </IconAction>
            </Row>
            <Row>
              <NumberField
                label="X"
                title="Horizontal offset"
                value={shadow.x}
                disabled={readOnly}
                onChange={(x) => update({ x })}
              />
              <NumberField
                label="Y"
                title="Vertical offset"
                value={shadow.y}
                disabled={readOnly}
                onChange={(y) => update({ y })}
              />
              <NumberField
                label="B"
                title="Blur"
                value={shadow.blur}
                min={0}
                disabled={readOnly}
                onChange={(blur) => update({ blur })}
              />
              {!text && (
                <NumberField
                  label="S"
                  title="Spread"
                  value={shadow.spread}
                  disabled={readOnly}
                  onChange={(spread) => update({ spread })}
                />
              )}
            </Row>
          </>,
          (from, to) => write(moveItem(mine, from, to)),
          readOnly || mine.length < 2,
        );
      })}
    </Section>
  );
}

export function addEffectToSelection(store: EditorStore, nodes: NodeData[], kind: "drop" | "inner" | "filter") {
  store.edit((doc) => {
    if (kind === "filter") {
      for (const node of nodes) {
        const current = parseFilters(node.styles.filter ?? "");
        doc.updateStyles(node.id, {
          filter: formatFilters([...current, { kind: "blur", amount: FILTERS.blur.initial }]),
        });
      }
      return;
    }
    const inner = kind === "inner";
    const text = nodes.every((node) => node.type === "text");
    const prop = text ? "textShadow" : "boxShadow";
    const added: Shadow = {
      inset: inner,
      x: 0,
      y: inner ? 2 : 4,
      blur: inner ? 4 : 12,
      spread: 0,
      color: "rgb(0 0 0 / 0.15)",
    };
    for (const node of nodes) {
      const current = parseShadows(node.styles[prop] ?? "");
      const mine = current.filter((shadow) => shadow.inset === inner);
      const others = current.filter((shadow) => shadow.inset !== inner);
      const combined = inner ? [...others, ...mine, added] : [...mine, added, ...others];
      doc.updateStyles(node.id, { [prop]: formatShadows(combined, text) });
    }
  });
}

export function getEffectsState(nodes: NodeData[], preserve = false) {
  const text = nodes.every((node) => node.type === "text");
  const allBoxy = nodes.every(isBoxy);
  const canShadow = text || allBoxy;
  const canInner = !text && allBoxy;
  const prop = text ? "textShadow" : "boxShadow";
  const hasDrop =
    canShadow &&
    !preserve &&
    nodes.some((node) => parseShadows(node.styles[prop] ?? "").some((shadow) => !shadow.inset));
  const hasInner =
    canInner && !preserve && nodes.some((node) => parseShadows(node.styles[prop] ?? "").some((shadow) => shadow.inset));
  const hasFilters = nodes.some((node) => Boolean(node.styles.filter || node.styles.backdropFilter));
  return {
    text,
    allBoxy,
    canShadow,
    canInner,
    hasDrop,
    hasInner,
    hasFilters,
    hasAnyEffect: hasDrop || hasInner || hasFilters,
  };
}

export function EffectsSection({ preserve = false }: { preserve?: boolean }) {
  const { store, nodes, readOnly } = useSelection();
  if (!nodes.length) return null;
  const { canShadow, canInner, hasDrop, hasInner, hasFilters, hasAnyEffect } = getEffectsState(nodes, preserve);

  if (!hasAnyEffect) {
    if (preserve) return null;
    if (readOnly) {
      return (
        <div className="flex h-10 w-full shrink-0 items-center justify-between px-3.5 text-[12.5px] leading-4 tracking-[-0.01em] text-text-2 shadow-[inset_0_-1px_0_var(--color-border)]">
          Effects
        </div>
      );
    }
    return (
      <Menu.Root>
        <Menu.Trigger className="flex h-10 w-full shrink-0 items-center justify-between px-3.5 text-left text-[12.5px] leading-4 tracking-[-0.01em] text-text-2 shadow-[inset_0_-1px_0_var(--color-border)] hover:text-text data-[popup-open]:text-text">
          Effects
          <PlusIcon size={13} />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-50 outline-none">
            <Menu.Popup className="w-[180px] rounded-[14px] bg-card p-[5px] shadow-popup outline-none">
              {canShadow && !preserve && (
                <Menu.Item
                  className="flex h-7 cursor-default items-center rounded-[8px] px-2 text-[12.5px] leading-4 text-text outline-none select-none data-[highlighted]:bg-tray"
                  onClick={() => addEffectToSelection(store, nodes, "drop")}
                >
                  Drop shadow
                </Menu.Item>
              )}
              {canInner && !preserve && (
                <Menu.Item
                  className="flex h-7 cursor-default items-center rounded-[8px] px-2 text-[12.5px] leading-4 text-text outline-none select-none data-[highlighted]:bg-tray"
                  onClick={() => addEffectToSelection(store, nodes, "inner")}
                >
                  Inner shadow
                </Menu.Item>
              )}
              {!preserve && (
                <Menu.Item
                  className="flex h-7 cursor-default items-center rounded-[8px] px-2 text-[12.5px] leading-4 text-text outline-none select-none data-[highlighted]:bg-tray"
                  onClick={() => addEffectToSelection(store, nodes, "filter")}
                >
                  Blur / Filters
                </Menu.Item>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    );
  }

  return (
    <>
      {hasDrop && <ShadowSection inner={false} />}
      {hasInner && <ShadowSection inner />}
      {hasFilters && (
        <Conflicted on={preserve}>
          <FiltersSection />
        </Conflicted>
      )}
    </>
  );
}

function FiltersSection() {
  const { ids, nodes, readOnly, set } = useSelection();
  const reorder = useReorder();
  // Which list the section edits; a layer can have both (Layer and Backdrop), each kept as it is. A new
  // selection starts on the list it has.
  const [picked, setPicked] = useState<{ key: string; target: "filter" | "backdropFilter" } | null>(null);
  const key = ids.join(",");
  if (!nodes.length) return null;
  const layer = common(nodes, (node) => node.styles.filter ?? "");
  const backdrop = common(nodes, (node) => node.styles.backdropFilter ?? "");
  const target = (picked?.key === key ? picked.target : null) ?? (backdrop && !layer ? "backdropFilter" : "filter");
  const raw = target === "filter" ? layer : backdrop;
  if (raw === null) {
    return (
      <Section title="Filters">
        <p className="text-xs leading-4 text-text-fade">Mixed filters.</p>
      </Section>
    );
  }
  const filters = parseFilters(raw);
  const write = (next: Filter[]) => set({ [target]: formatFilters(next) });
  const add = () => write([...filters, { kind: "blur", amount: FILTERS.blur.initial }]);
  if (!filters.length && !layer && !backdrop) return null;
  const count = (value: string | null) => (value ? parseFilters(value).length : 0);
  return (
    <Section
      title="Filters"
      action={
        <IconAction label="Add filter" disabled={readOnly} onClick={add}>
          <PlusIcon size={13} />
        </IconAction>
      }
    >
      <Seg
        label="Filter target"
        value={target === "filter" ? "layer" : "backdrop"}
        options={[
          { value: "layer", label: count(layer) ? `Layer · ${count(layer)}` : "Layer" },
          { value: "backdrop", label: count(backdrop) ? `Backdrop · ${count(backdrop)}` : "Backdrop" },
        ]}
        onChange={(value) => setPicked({ key, target: value === "layer" ? "filter" : "backdropFilter" })}
      />
      {!filters.length && (
        <p className="text-xs leading-4 text-text-fade">
          {target === "filter" ? "No filters on the layer itself." : "Nothing blurs or tints what is behind."}
        </p>
      )}
      {filters.map((filter, i) =>
        reorder.row(
          i,
          <Row>
            <SelectField
              label="Filter"
              className="flex-1"
              value={filter.kind}
              disabled={readOnly}
              options={(Object.keys(FILTERS) as FilterKind[]).map((kind) => ({
                value: kind,
                label: FILTERS[kind].label,
              }))}
              onChange={(kind) => write(filters.map((f, j) => (j === i ? { kind, amount: FILTERS[kind].initial } : f)))}
            />
            <NumberField
              className="w-[76px] shrink-0"
              value={filter.amount}
              suffix={FILTERS[filter.kind].unit === "deg" ? "°" : FILTERS[filter.kind].unit}
              min={0}
              disabled={readOnly}
              onChange={(amount) => write(filters.map((f, j) => (j === i ? { ...f, amount } : f)))}
            />
            <IconAction
              label="Remove filter"
              disabled={readOnly}
              onClick={() => write(filters.filter((_, j) => j !== i))}
            >
              <MinusIcon size={13} />
            </IconAction>
          </Row>,
          (from, to) => write(moveItem(filters, from, to)),
          readOnly || filters.length < 2,
        ),
      )}
      {filters.some((filter) => filter.kind === "blur" && filter.amount > 40) && (
        <p className="text-xs leading-4 text-text-fade">Large blurs may affect performance.</p>
      )}
    </Section>
  );
}
