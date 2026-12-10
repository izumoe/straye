import { Popover } from "@base-ui/react/popover";
import { cn } from "@straye/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { formatColor, type HSVA, hsvToRgb, parseColor, rgbToHsv, toHexDigits, tokenName } from "../color";
import { CloseIcon, TokensIcon } from "../icons";
import { useEditor, useTokens, useView } from "../store";
import { fieldClass, NumberField, SelectField, useFrameThrottle } from "./controls";

// The colour picker (03 Editor, board 898-0): saturation square, hue and opacity sliders, a hex, RGB or HSL field,
// and this file's colour tokens underneath. Picking a token binds the property to var(--token).

const CHECKER = "repeating-conic-gradient(#d4d4d8 0% 25%, #ffffff 0% 50%) 50% / 8px 8px";

/** Resolves var(--token) to the token's value for the canvas preview theme, so swatches show real colours. */
export function useResolve(): (value: string) => string {
  const tokens = useTokens();
  const preview = useView((view) => view.preview);
  // Stable while the tokens and theme are: the picker's sync effect depends on it.
  return useCallback(
    (value: string) => {
      let current = value;
      for (let depth = 0; depth < 5; depth++) {
        const name = tokenName(current);
        if (!name) break;
        const token = tokens.find((candidate) => candidate.name === name);
        if (!token) break;
        current = preview === "dark" ? token.dark : token.light;
      }
      return current;
    },
    [tokens, preview],
  );
}

export function Swatch({ value, size = 16, className }: { value: string; size?: number; className?: string }) {
  const resolve = useResolve();
  return (
    <span
      className={cn(
        "relative shrink-0 overflow-hidden rounded-[4px] shadow-[inset_0_0_0_1px_var(--color-line)]",
        className,
      )}
      style={{ width: size, height: size, background: CHECKER }}
    >
      <span className="absolute inset-0" style={{ background: resolve(value) }} />
    </span>
  );
}

/** A colour row: swatch, hex and opacity, or the bound token's name with a detach button. Opens the picker. */
export function ColorField({
  value,
  onChange,
  disabled,
  trailing,
  header,
  mixed,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  trailing?: ReactNode;
  /** The selection holds several colours (runs of a text, @straye/doc rich-text.ts): shown as Mixed until one is set. */
  mixed?: boolean;
  /** Shown above the picker, like the Solid, Gradient, Image switch on fills. */
  header?: ReactNode;
}) {
  const resolve = useResolve();
  const token = tokenName(value);
  const color = parseColor(resolve(value));
  const [open, setOpen] = useState(false);

  if (token && !mixed) {
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
          <Popover.Trigger
            disabled={disabled}
            className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[8px] bg-accent-tint pr-2 pl-1.5 text-left shadow-[inset_0_0_0_1px_var(--color-accent-line)]"
          >
            <Swatch value={value} />
            <span className="min-w-0 flex-1 truncate text-[12.5px] leading-4 font-semibold text-accent-text">
              {token}
            </span>
          </Popover.Trigger>
          <PickerPopup value={value} onChange={onChange} header={header} />
        </Popover.Root>
        {!disabled && (
          <button
            type="button"
            aria-label="Detach token"
            title="Detach token"
            className="flex size-6 items-center justify-center rounded-[6px] text-accent-text hover:bg-hover"
            onClick={() => onChange(formatColor(color ?? { r: 0, g: 0, b: 0, a: 1 }))}
          >
            <CloseIcon />
          </button>
        )}
        {trailing}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <div
        className={cn(
          fieldClass,
          "min-w-0 flex-1 gap-2 pr-2 pl-1.5",
          // Important: the field's own focus ring shadow would otherwise win or lose by stylesheet order.
          open && "shadow-[0_0_0_1px_var(--color-accent),0_0_0_3px_var(--color-accent-tint)]!",
        )}
      >
        <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
          <Popover.Trigger disabled={disabled} aria-label="Edit colour" className="flex shrink-0 cursor-default">
            <Swatch value={value} />
          </Popover.Trigger>
          <PickerPopup value={value} onChange={onChange} header={header} />
        </Popover.Root>
        <HexInput value={value} onChange={onChange} disabled={disabled} mixed={mixed} />
        {!mixed && <AlphaInput value={value} onChange={onChange} disabled={disabled} />}
      </div>
      {trailing}
    </div>
  );
}

function HexInput({
  value,
  onChange,
  disabled,
  mixed,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  mixed?: boolean;
}) {
  const color = parseColor(value);
  const shown = mixed ? "" : color ? toHexDigits(color) : value;
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    setDraft(null);
    const trimmed = text.trim();
    if (!trimmed || trimmed === shown) return;
    const parsed = parseColor(/^[0-9a-f]{3,8}$/i.test(trimmed) ? `#${trimmed}` : trimmed);
    if (parsed) onChange(formatColor({ ...parsed, a: parsed.a < 1 ? parsed.a : (color?.a ?? 1) }));
    else onChange(trimmed);
  };
  return (
    <input
      aria-label="Hex colour"
      placeholder={mixed ? "Mixed" : undefined}
      disabled={disabled}
      className="w-full min-w-0 flex-1 bg-transparent font-mono text-xs leading-4 text-text uppercase outline-none placeholder:font-sans placeholder:text-text-fade placeholder:normal-case"
      value={draft ?? shown}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          setDraft(null);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function AlphaInput({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const color = parseColor(value);
  const [draft, setDraft] = useState<string | null>(null);
  if (!color) return null;
  const shown = `${Math.round(color.a * 100)}%`;
  const commit = (text: string) => {
    setDraft(null);
    const n = Number.parseFloat(text);
    if (!Number.isFinite(n)) return;
    const a = Math.min(100, Math.max(0, n)) / 100;
    if (a !== color.a) onChange(formatColor({ ...color, a }));
  };
  return (
    <input
      aria-label="Opacity"
      disabled={disabled}
      className="w-10 shrink-0 bg-transparent text-right font-mono text-xs leading-4 text-text-2 outline-none"
      value={draft ?? shown}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}

export function PickerPopup({
  value,
  onChange,
  header,
}: {
  value: string;
  onChange: (value: string) => void;
  header?: ReactNode;
}) {
  return (
    <Popover.Portal>
      <Popover.Positioner side="left" align="start" sideOffset={16} collisionPadding={12} className="z-50">
        <Popover.Popup className="flex w-[252px] flex-col gap-2.5 rounded-[14px] bg-card p-2.5 shadow-popup outline-none">
          {header}
          <ColorPicker value={value} onChange={onChange} />
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}

type Mode = "hex" | "rgb" | "hsl";

export function ColorPicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const store = useEditor();
  const resolve = useResolve();
  const tokens = useTokens();
  const bound = tokenName(value);
  const incoming = parseColor(resolve(value)) ?? { r: 0, g: 0, b: 0, a: 1 };
  // Hue is kept locally: grey and black have no hue of their own, and the slider shouldn't jump back to red.
  const [hsva, setHsva] = useState<HSVA>(() => rgbToHsv(incoming));
  const lastSent = useRef<string | null>(null);
  const [mode, setMode] = useState<Mode>("hex");

  useEffect(() => {
    if (value === lastSent.current) return;
    const next = rgbToHsv(parseColor(resolve(value)) ?? { r: 0, g: 0, b: 0, a: 1 });
    setHsva((previous) => {
      const merged = next.s === 0 || next.v === 0 ? { ...next, h: previous.h } : next;
      const same =
        merged.h === previous.h && merged.s === previous.s && merged.v === previous.v && merged.a === previous.a;
      return same ? previous : merged;
    });
  }, [value, resolve]);

  const send = (next: HSVA) => {
    setHsva(next);
    const out = formatColor(hsvToRgb(next));
    lastSent.current = out;
    onChange(out);
  };

  const rgb = hsvToRgb(hsva);
  const hueColor = formatColor(hsvToRgb({ h: hsva.h, s: 1, v: 1, a: 1 }));
  const colorTokens = tokens.filter((token) => token.type === "color");
  const readOnly = store.view.readOnly;

  return (
    <div className="flex flex-col gap-2.5">
      <Area
        className="h-40 rounded-[8px]"
        style={{
          background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${hueColor})`,
        }}
        x={hsva.s}
        y={1 - hsva.v}
        onChange={(x, y) => send({ ...hsva, s: x, v: 1 - y })}
        thumb={
          <span className="block size-3.5 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.25),0_1px_3px_rgb(0_0_0/0.3)]" />
        }
      />
      <Area
        className="h-2.5 rounded-full"
        style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
        x={hsva.h / 360}
        onChange={(x) => send({ ...hsva, h: Math.min(359.9, x * 360) })}
        thumb={
          <span
            className="block size-4 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.2)]"
            style={{ background: hueColor }}
          />
        }
      />
      <Area
        className="h-2.5 rounded-full shadow-[inset_0_0_0_1px_var(--color-line-soft)]"
        style={{ background: `linear-gradient(to right, transparent, ${formatColor({ ...rgb, a: 1 })}), ${CHECKER}` }}
        x={hsva.a}
        onChange={(x) => send({ ...hsva, a: Math.round(x * 100) / 100 })}
        thumb={
          <span
            className="block size-4 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.2)]"
            style={{ background: formatColor(rgb) }}
          />
        }
      />
      <div className="flex items-center gap-1.5">
        <SelectField
          label="Colour format"
          className="w-[62px] shrink-0 text-text-2"
          value={mode}
          options={[
            { value: "hex", label: "Hex" },
            { value: "rgb", label: "RGB" },
            { value: "hsl", label: "HSL" },
          ]}
          onChange={setMode}
        />
        {mode === "hex" && (
          <div className={cn(fieldClass, "flex-1")}>
            <HexInput value={formatColor(rgb)} onChange={onChange} disabled={readOnly} />
          </div>
        )}
        {mode === "rgb" &&
          (["r", "g", "b"] as const).map((channel) => (
            <NumberField
              key={channel}
              className="flex-1 px-1.5!"
              value={rgb[channel]}
              min={0}
              max={255}
              onChange={(n) => send(rgbToHsv({ ...rgb, [channel]: Math.round(n) }))}
            />
          ))}
        {mode === "hsl" && (
          <>
            <NumberField
              className="flex-1 px-1.5!"
              value={Math.round(hsva.h)}
              min={0}
              max={360}
              onChange={(h) => send({ ...hsva, h })}
            />
            <NumberField
              className="flex-1 px-1.5!"
              value={Math.round(hsva.s * 100)}
              min={0}
              max={100}
              onChange={(s) => send({ ...hsva, s: s / 100 })}
            />
            <NumberField
              className="flex-1 px-1.5!"
              value={Math.round(hsva.v * 100)}
              min={0}
              max={100}
              onChange={(v) => send({ ...hsva, v: v / 100 })}
            />
          </>
        )}
        <NumberField
          className="w-[52px] shrink-0"
          value={Math.round(hsva.a * 100)}
          suffix="%"
          min={0}
          max={100}
          onChange={(a) => send({ ...hsva, a: a / 100 })}
        />
      </div>

      <div className="flex flex-col gap-1.5 pt-1 shadow-[inset_0_1px_0_var(--color-border)]">
        <div className="flex items-center justify-between pt-2 text-xs leading-4 text-text-2">
          <span className="flex items-center gap-1.5">
            <TokensIcon size={12} />
            This file's theme
          </span>
          {!readOnly && (
            <button
              type="button"
              className="hover:text-text"
              onClick={() => {
                const taken = new Set(tokens.map((token) => token.name));
                let n = colorTokens.length + 1;
                while (taken.has(`color-${n}`)) n++;
                const name = `color-${n}`;
                const literal = formatColor(rgb);
                store.edit((doc) => doc.createTokens([{ name, type: "color", light: literal, dark: literal }]));
                onChange(`var(--${name})`);
              }}
            >
              + Token
            </button>
          )}
        </div>
        {colorTokens.length === 0 ? (
          <p className="pb-1 text-xs leading-4 text-text-fade">No colour tokens yet.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {colorTokens.map((token) => (
              <button
                key={token.name}
                type="button"
                title={token.name}
                aria-label={`Use ${token.name}`}
                disabled={readOnly}
                onClick={() => onChange(`var(--${token.name})`)}
                className={cn(
                  "size-5 rounded-[6px] shadow-[inset_0_0_0_1px_var(--color-line)]",
                  bound === token.name && "shadow-[0_0_0_2px_var(--color-card),0_0_0_3.5px_var(--color-accent)]",
                )}
                style={{ background: resolve(`var(--${token.name})`) }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** A draggable 1D or 2D area: x (and y) from 0 to 1. */
function Area({
  className,
  style,
  x,
  y,
  onChange,
  thumb,
}: {
  className?: string;
  style?: React.CSSProperties;
  x: number;
  y?: number;
  onChange: (x: number, y: number) => void;
  thumb: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const update = (clientX: number, clientY: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const nx = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    const ny = Math.min(1, Math.max(0, (clientY - box.top) / box.height));
    onChange(nx, ny);
  };
  const drag = useFrameThrottle(update);
  return (
    <div
      ref={ref}
      className={cn("relative shrink-0 cursor-crosshair touch-none", className)}
      style={style}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        update(event.clientX, event.clientY);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) drag.schedule(event.clientX, event.clientY);
      }}
      onPointerUp={() => drag.flush()}
    >
      <span
        className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
        style={{ left: `${x * 100}%`, top: y === undefined ? "50%" : `${y * 100}%` }}
      >
        {thumb}
      </span>
    </div>
  );
}
