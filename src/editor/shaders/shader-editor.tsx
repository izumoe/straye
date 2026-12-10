import { Popover } from "@base-ui/react/popover";
import {
  newShaderFill,
  numberRange,
  SHADER_GROUPS,
  SHADERS,
  type ShaderControl,
  type ShaderFill,
  type ShaderParamValue,
  shaderDef,
  shaderDraw,
  shaderParams,
} from "@straye/doc";
import { cn } from "@straye/ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { MinusIcon, PlusIcon } from "../icons";
import { ColorField } from "../panels/color-picker";
import { IconAction, NumberField, Row, SelectField, Toggle } from "../panels/controls";
import { useEditor, useView } from "../store";
import { useTokenResolver } from "./layer";
import { withShaderImage } from "./process";
import { shaderPlayer } from "./scheduler";

// The Fill section's shader row and its editor (09 Shaders, "Shader editor"): a live preview, the shader and its
// presets, colours (tokens allowed), the shader's own controls, then motion and placement. Every change writes the
// whole fill to every selected layer.

/** A CSS picture of a fill for small swatches: its colours as a gradient (the live canvas is for the preview). */
export function shaderSwatch(fill: ShaderFill, resolve: (css: string) => string): string {
  const params = shaderParams(fill);
  const colors = [
    ...(Array.isArray(params.colors) ? params.colors : []),
    ...Object.entries(params)
      .filter(([key, value]) => /^color/.test(key) && typeof value === "string")
      .map(([, value]) => value as string),
  ].map(resolve);
  if (colors.length === 0) return "var(--color-tray)";
  if (colors.length === 1) return colors[0] as string;
  return `linear-gradient(135deg, ${colors.slice(0, 5).join(", ")})`;
}

/** A small live canvas of a fill, drawn by the shared player at the screen's density. */
export function ShaderPreview({ fill, className }: { fill: ShaderFill; className?: string }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const handle = useRef<ReturnType<typeof shaderPlayer.mount> | null>(null);
  const resolve = useTokenResolver();
  const draw = useMemo(() => shaderDraw(fill, resolve), [fill, resolve]);
  useEffect(() => {
    if (!canvas.current) return;
    const mounted = shaderPlayer.mount(canvas.current, "preview", { ratio: Math.max(1, window.devicePixelRatio || 1) });
    handle.current = mounted;
    return () => mounted.dispose();
  }, []);
  useEffect(() => handle.current?.update(draw), [draw]);
  return (
    <canvas
      ref={canvas}
      aria-hidden
      className={cn("block w-full rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-line-soft)]", className)}
    />
  );
}

export function ShaderRow({
  fill,
  onChange,
  disabled,
  header,
  nodeId,
}: {
  fill: ShaderFill;
  onChange: (fill: ShaderFill) => void;
  disabled: boolean;
  header: ReactNode;
  /** The layer whose mesh spots show on the canvas while the editor is open. */
  nodeId: string;
}) {
  const store = useEditor();
  const resolve = useTokenResolver();
  const def = shaderDef(fill.shader);
  return (
    <Popover.Root
      onOpenChange={(open, details) => {
        // Dragging a mesh spot on the canvas keeps the editor open.
        const target = details.event?.target as Element | null;
        if (!open && details.reason === "outside-press" && target?.closest?.("[data-mesh-handle]")) {
          details.cancel();
          return;
        }
        if (!open && store.view.meshEdit) store.set({ meshEdit: null });
      }}
    >
      <Popover.Trigger
        disabled={disabled}
        className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[8px] bg-field pr-2 pl-1.5 text-left"
      >
        <span
          className="size-4 shrink-0 rounded-[4px] shadow-[inset_0_0_0_1px_var(--color-line)]"
          style={{ background: shaderSwatch(fill, resolve) }}
        />
        <span className="min-w-0 flex-1 truncate text-[12.5px] leading-4 text-text">{def?.label ?? fill.shader}</span>
        <span className="font-mono text-xs text-text-2">Shader</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="left" align="start" sideOffset={16} collisionPadding={12} className="z-50">
          <Popover.Popup className="flex max-h-[min(720px,calc(100vh-24px))] w-[252px] flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-[14px] bg-card p-2.5 shadow-popup outline-none">
            {header}
            <ShaderEditor fill={fill} onChange={onChange} nodeId={nodeId} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const SHADER_OPTIONS = SHADER_GROUPS.flatMap((group) =>
  SHADERS.filter((def) => def.group === group.id).map((def) => ({ value: def.id, label: def.label })),
);

export function ShaderEditor({
  fill,
  onChange,
  nodeId,
}: {
  fill: ShaderFill;
  onChange: (fill: ShaderFill) => void;
  nodeId: string;
}) {
  const store = useEditor();
  const meshEdit = useView((view) => view.meshEdit);
  const def = shaderDef(fill.shader);
  if (!def) return <p className="text-xs leading-4 text-text-fade">This shader isn't available.</p>;
  const params = shaderParams(fill);
  const set = (key: string, value: ShaderParamValue) => onChange({ ...fill, params: { ...fill.params, [key]: value } });
  const sizing: ShaderControl[] = [
    { kind: "number", key: "scale", label: "Scale", ...range("scale", params.scale) },
    { kind: "number", key: "rotation", label: "Rotation", unit: "°", ...range("rotation", params.rotation) },
    { kind: "number", key: "offsetX", label: "Offset X", ...range("offsetX", params.offsetX) },
    { kind: "number", key: "offsetY", label: "Offset Y", ...range("offsetY", params.offsetY) },
    { kind: "select", key: "fit", label: "Fit", options: ["none", "contain", "cover"] },
  ];
  const own = def.controls.filter((control) => control.kind !== "colors" && control.kind !== "color");
  const colorControls = def.controls.filter((control) => control.kind === "colors" || control.kind === "color");
  const pointsOpen = meshEdit === nodeId;

  return (
    <div className="flex flex-col gap-2.5">
      <ShaderPreview fill={fill} className="h-24" />
      <Row>
        <SelectField
          label="Shader"
          className="min-w-0 flex-1"
          value={def.id}
          options={SHADER_OPTIONS}
          onChange={(id) => {
            const next = newShaderFill(id);
            // Colours carry over where both shaders take a list, so a palette survives trying shaders.
            if (Array.isArray(fill.params.colors) && Array.isArray(next.params.colors))
              next.params.colors = fill.params.colors.slice(0, maxColors(id));
            onChange(next);
          }}
        />
        <SelectField
          label="Preset"
          className="w-[92px] shrink-0"
          value={null}
          placeholder="Presets"
          options={def.presets.map((preset) => ({ value: preset.name, label: preset.name }))}
          onChange={(name) => onChange({ shader: def.id, params: { ...newShaderFill(def.id, name).params } })}
        />
      </Row>
      {colorControls.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {colorControls.map((control) =>
            control.kind === "colors" ? (
              <ColorList
                key={control.key}
                label={control.label}
                max={control.max}
                colors={Array.isArray(params.colors) ? params.colors : []}
                onChange={(colors) => {
                  const next: ShaderFill = { ...fill, params: { ...fill.params, colors } };
                  // Spots follow their colours; extra spots start where the library puts them.
                  if (fill.points) next.points = fill.points.slice(0, colors.length);
                  onChange(next);
                }}
              />
            ) : (
              <Row key={control.key}>
                <span className="w-[64px] shrink-0 truncate text-xs leading-4 text-text-2">{control.label}</span>
                <ColorField value={String(params[control.key] ?? "#000000")} onChange={(v) => set(control.key, v)} />
              </Row>
            ),
          )}
        </div>
      )}
      <div className="flex flex-col gap-2 pt-2.5 shadow-[inset_0_1px_0_var(--color-border)]">
        <ControlRow
          control={{ kind: "number", key: "speed", label: "Speed", ...range("speed", params.speed) }}
          value={params.speed}
          onChange={set}
        />
        {own.map((control) =>
          control.kind === "image" ? (
            <ImageInput key={control.key} fill={fill} onChange={onChange} logo={def.processed} />
          ) : (
            <ControlRow key={control.key} control={control} value={params[control.key]} onChange={set} />
          ),
        )}
      </div>
      <div className="flex flex-col gap-2 pt-2.5 shadow-[inset_0_1px_0_var(--color-border)]">
        {sizing.map((control) => (
          <ControlRow key={control.key} control={control} value={params[control.key]} onChange={set} />
        ))}
      </div>
      <Row>
        <NumberField
          className="min-w-0 flex-1"
          label="Frame"
          title="Where the animation starts, in milliseconds"
          value={typeof params.frame === "number" ? params.frame : 0}
          min={0}
          onChange={(frame) => set("frame", frame)}
        />
        {def.id === "mesh-gradient" && (
          <button
            type="button"
            aria-pressed={pointsOpen}
            onClick={() => store.set({ meshEdit: pointsOpen ? null : nodeId })}
            className={cn(
              "flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[8px] bg-field text-xs leading-4 text-text hover:bg-hover",
              pointsOpen && "bg-accent-tint text-accent-text dark:bg-[#13213D]",
            )}
          >
            <span className="size-[7px] rounded-full bg-white shadow-[0_0_0_1.5px_var(--color-accent)]" />
            {pointsOpen ? "Done" : "Edit points"}
          </button>
        )}
      </Row>
      {def.id === "mesh-gradient" && fill.points && (
        <button
          type="button"
          onClick={() => {
            const { points: _, ...rest } = fill;
            onChange(rest);
          }}
          className="self-start text-xs leading-4 text-text-2 hover:text-text"
        >
          Reset points
        </button>
      )}
    </div>
  );
}

const maxColors = (id: string) => {
  const control = shaderDef(id)?.controls.find((c) => c.kind === "colors");
  return control?.kind === "colors" ? control.max : 10;
};

function range(key: string, value: ShaderParamValue | undefined) {
  const [min, max, step] = numberRange(key, typeof value === "number" ? value : 0);
  return { min, max, step };
}

function ControlRow({
  control,
  value,
  onChange,
}: {
  control: ShaderControl;
  value: ShaderParamValue | undefined;
  onChange: (key: string, value: ShaderParamValue) => void;
}) {
  const label = <span className="w-[64px] shrink-0 truncate text-xs leading-4 text-text-2">{control.label}</span>;
  if (control.kind === "number") {
    const number = typeof value === "number" ? value : 0;
    return (
      <Row className="gap-2">
        {label}
        <input
          type="range"
          aria-label={control.label}
          min={control.min}
          max={control.max}
          step={control.step}
          value={Math.min(control.max, Math.max(control.min, number))}
          onChange={(event) => onChange(control.key, Number(event.target.value))}
          className="straye-range min-w-0 flex-1"
        />
        <NumberField
          className="w-[54px] shrink-0"
          value={Math.round(number * 1000) / 1000}
          step={control.step}
          suffix={control.unit}
          onChange={(next) => onChange(control.key, next)}
        />
      </Row>
    );
  }
  if (control.kind === "select") {
    return (
      <Row className="gap-2">
        {label}
        <SelectField
          label={control.label}
          className="min-w-0 flex-1"
          value={String(value ?? control.options[0])}
          options={control.options.map((option) => ({ value: option, label: optionLabel(option) }))}
          onChange={(next) => onChange(control.key, next)}
        />
      </Row>
    );
  }
  if (control.kind === "toggle") {
    return (
      <Row className="justify-between gap-2">
        {label}
        <Toggle label={control.label} checked={value === true} onChange={(next) => onChange(control.key, next)} />
      </Row>
    );
  }
  return null;
}

/**
 * The fill's picture: upload one (to R2, like image fills; logo shaders process it first), replace or remove it.
 * Without one, image filters draw the layer's image fill and logo shaders their built-in shape.
 */
function ImageInput({
  fill,
  onChange,
  logo,
}: {
  fill: ShaderFill;
  onChange: (fill: ShaderFill) => void;
  logo: boolean;
}) {
  const store = useEditor();
  const input = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const image = typeof fill.params.image === "string" ? fill.params.image : "";
  const shown = fill.processed || image;
  const pick = async (file: File) => {
    setBusy(true);
    try {
      onChange(await withShaderImage(store, fill, file));
    } catch (error) {
      store.onError?.(error);
    } finally {
      setBusy(false);
    }
  };
  const empty = logo ? "Upload a logo" : "The layer's image fill";
  return (
    <Row className="gap-2">
      <span className="w-[64px] shrink-0 truncate text-xs leading-4 text-text-2">{logo ? "Logo" : "Image"}</span>
      <button
        type="button"
        disabled={busy}
        onClick={() => input.current?.click()}
        title={image ? "Replace the picture" : "Upload a picture"}
        className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[8px] bg-field pr-2 pl-1.5 text-left hover:bg-hover disabled:opacity-60"
      >
        <span
          className="size-4 shrink-0 rounded-[4px] bg-cover bg-center shadow-[inset_0_0_0_1px_var(--color-line)]"
          style={shown ? { backgroundImage: `url("${shown}")` } : undefined}
        />
        <span className="min-w-0 flex-1 truncate text-xs leading-4 text-text">
          {busy ? "Processing the picture" : image ? "Replace picture" : empty}
        </span>
      </button>
      {image && !busy && (
        <IconAction
          label="Remove picture"
          onClick={() => {
            const { processed: _, ...rest } = fill;
            onChange({ ...rest, params: { ...fill.params, image: "" } });
          }}
        >
          <MinusIcon size={13} />
        </IconAction>
      )}
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif,image/avif"
        aria-label="Shader picture"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void pick(file);
        }}
      />
    </Row>
  );
}

/** "4x4" and "corners" read as they are; camelCase options get spaces. */
const optionLabel = (option: string) => {
  const words = option.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function ColorList({
  label,
  colors,
  max,
  onChange,
}: {
  label: string;
  colors: string[];
  max: number;
  onChange: (colors: string[]) => void;
}) {
  return (
    <>
      <div className="flex items-center justify-between pt-0.5">
        <span className="text-xs leading-4 text-text-2">{label}</span>
        {colors.length < max && (
          <button
            type="button"
            className="flex items-center gap-1 text-xs leading-4 text-text-2 hover:text-text"
            onClick={() => onChange([...colors, colors[colors.length - 1] ?? "#FFFFFF"])}
          >
            <PlusIcon size={11} /> Colour
          </button>
        )}
      </div>
      {colors.map((color, i) => (
        <Row key={i}>
          <ColorField value={color} onChange={(value) => onChange(colors.map((c, j) => (j === i ? value : c)))} />
          {colors.length > 1 && (
            <IconAction label="Remove colour" onClick={() => onChange(colors.filter((_, j) => j !== i))}>
              <MinusIcon size={13} />
            </IconAction>
          )}
        </Row>
      ))}
    </>
  );
}
