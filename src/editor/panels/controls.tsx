import { Select as BaseSelect } from "@base-ui/react/select";
import { cn } from "@straye/ui";
import { memo, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, ChevronDown, PlusIcon } from "../icons";

/**
 * Runs `fn` with the latest arguments once per frame. A drag reports a pointermove up to a thousand times a second,
 * and each write to the doc re-renders the canvas, the inspector and the layers, and goes out to everyone in the
 * file; one write a frame looks the same. `flush` runs a waiting call now (on release, so the last value lands).
 */
export function useFrameThrottle<A extends unknown[]>(fn: (...args: A) => void) {
  const latest = useRef(fn);
  latest.current = fn;
  const state = useRef<{ frame: number; args: A | null }>({ frame: 0, args: null });
  const [throttle] = useState(() => ({
    schedule(...args: A) {
      const current = state.current;
      current.args = args;
      if (current.frame) return;
      current.frame = requestAnimationFrame(() => {
        current.frame = 0;
        const waiting = current.args;
        current.args = null;
        if (waiting) latest.current(...waiting);
      });
    },
    flush() {
      const current = state.current;
      if (current.frame) cancelAnimationFrame(current.frame);
      current.frame = 0;
      const waiting = current.args;
      current.args = null;
      if (waiting) latest.current(...waiting);
    },
  }));
  useEffect(() => () => cancelAnimationFrame(state.current.frame), []);
  return throttle;
}

// The inspector's compact controls, per the 03 Editor boards: 28 px fields on the tray colour with 8 px corners,
// numbers in Geist Mono, 12 px labels inside the field, 12.5 px section titles.

export const fieldClass =
  "flex h-7 min-w-0 items-center gap-1.5 rounded-[8px] bg-field px-2 text-text shadow-[inset_0_0_0_1px_transparent] transition-shadow focus-within:shadow-[0_0_0_1px_var(--color-accent),0_0_0_3px_var(--color-accent-tint)]";

export const editorPopupClass = "rounded-[14px] bg-card p-[5px] shadow-popup outline-none";

export const editorMenuItemClass =
  "flex h-7 cursor-default items-center justify-between gap-3 rounded-[8px] px-2 text-[12.5px] leading-4 text-text outline-none select-none data-[disabled]:text-text-3 data-[highlighted]:bg-tray";

export function Section({
  title,
  action,
  children,
  className,
}: {
  title: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn("flex flex-col gap-2 px-3.5 pt-3 pb-3.5 shadow-[inset_0_-1px_0_var(--color-border)]", className)}
    >
      <header className="flex h-5 items-center justify-between gap-2">
        <h3 className="text-[12.5px] leading-4 font-semibold tracking-[-0.01em] text-text">{title}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}

/** A section with nothing set: its name and a plus to add it. */
export function EmptySection({ label, onAdd, disabled }: { label: string; onAdd: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onAdd}
      className="flex h-10 w-full shrink-0 items-center justify-between px-3.5 text-left text-[12.5px] leading-4 tracking-[-0.01em] text-text-2 shadow-[inset_0_-1px_0_var(--color-border)] hover:text-text disabled:pointer-events-none"
    >
      {label}
      {!disabled && <PlusIcon size={13} />}
    </button>
  );
}

export function IconAction({
  label,
  onClick,
  children,
  disabled,
  active,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  active?: boolean;
}) {
  if (disabled) return null;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-[6px] transition-[background,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-hover active:scale-[0.92] active:duration-75 motion-reduce:active:scale-100",
        active ? "text-accent-text" : "text-text-2 hover:text-text",
      )}
    >
      {children}
    </button>
  );
}

/** The part of a number that is typed; "Mixed" and empty values show as the placeholder. */
function display(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "";
  return String(Math.round(value * 100) / 100);
}

export function NumberField({
  label,
  value,
  onChange,
  suffix,
  placeholder,
  min,
  max,
  step = 1,
  disabled,
  className,
  title,
}: {
  label?: ReactNode;
  value: number | null | undefined;
  onChange: (value: number) => void;
  suffix?: ReactNode;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  className?: string;
  title?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clampValue = (next: number) =>
    Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, next));
  const commit = (text: string) => {
    setDraft(null);
    const trimmed = text.trim();
    if (!trimmed) return;
    const next = evaluate(trimmed);
    if (next === null || !Number.isFinite(next)) return;
    const clamped = clampValue(next);
    if (clamped !== value) onChange(clamped);
  };

  // Drag the label sideways to scrub the value.
  const scrub = useRef<{ x: number; start: number } | null>(null);
  const scrubTo = useFrameThrottle((clientX: number, shift: boolean) => {
    const state = scrub.current;
    if (!state) return;
    const delta = Math.round((clientX - state.x) / 2) * step * (shift ? 10 : 1);
    const next = clampValue(state.start + delta);
    if (next !== value) onChange(next);
  });

  return (
    <label className={cn(fieldClass, disabled && "opacity-60", className)} title={title}>
      {label !== undefined && (
        <span
          className={cn(
            "flex min-w-2.5 shrink-0 items-center justify-center text-xs leading-4 text-text-fade select-none",
            !disabled && "cursor-ew-resize",
          )}
          onPointerDown={(event) => {
            if (disabled) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            scrub.current = { x: event.clientX, start: value ?? 0 };
          }}
          onPointerMove={(event) => {
            if (scrub.current) scrubTo.schedule(event.clientX, event.shiftKey);
          }}
          onPointerUp={() => {
            scrubTo.flush();
            scrub.current = null;
          }}
        >
          {label}
        </span>
      )}
      <input
        className="w-full min-w-0 bg-transparent font-mono text-xs leading-4 text-text tabular-nums outline-none placeholder:text-text-fade disabled:cursor-default"
        inputMode="decimal"
        disabled={disabled}
        value={draft ?? display(value)}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            commit(event.currentTarget.value);
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setDraft(null);
            event.currentTarget.blur();
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const delta = (event.key === "ArrowUp" ? 1 : -1) * step * (event.shiftKey ? 10 : 1);
            const next = clampValue((value ?? 0) + delta);
            setDraft(null);
            onChange(Math.round(next * 100) / 100);
          }
        }}
      />
      {suffix !== undefined && <span className="shrink-0 text-[11px] leading-[14px] text-text-fade">{suffix}</span>}
    </label>
  );
}

/** Numbers and simple sums: "24", "24+8", "100/3". */
function evaluate(text: string): number | null {
  const clean = text
    .replace(/px|%|°/g, "")
    .replace(/,/g, ".")
    .replace(/\s+/g, "");
  const tokens = clean.match(/(^-)?\d*\.?\d+|[+\-*/]/g);
  if (!tokens || tokens.join("") !== clean) return null;
  // Multiply and divide first, then add and subtract, left to right.
  const terms: number[] = [];
  const ops: string[] = [];
  let pending: string | null = null;
  for (const token of tokens) {
    if (/^[+\-*/]$/.test(token)) {
      if (pending !== null) return null;
      pending = token;
      continue;
    }
    const n = Number(token);
    if (pending === "*" || pending === "/") {
      const last = terms.pop();
      if (last === undefined) return null;
      terms.push(pending === "*" ? last * n : last / n);
    } else {
      if (pending) ops.push(pending);
      terms.push(n);
    }
    pending = null;
  }
  if (pending !== null || terms.length === 0) return null;
  return terms.slice(1).reduce((sum, n, i) => (ops[i] === "-" ? sum - n : sum + n), terms[0] as number);
}

export function TextField({
  value,
  onCommit,
  placeholder,
  label,
  disabled,
  mono = true,
  className,
}: {
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  label?: ReactNode;
  disabled?: boolean;
  mono?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    setDraft(null);
    if (text !== value) onCommit(text);
  };
  return (
    <label className={cn(fieldClass, disabled && "opacity-60", className)}>
      {label !== undefined && (
        <span className="flex shrink-0 items-center text-xs leading-4 text-text-fade">{label}</span>
      )}
      <input
        className={cn(
          "w-full min-w-0 bg-transparent text-xs leading-4 text-text outline-none placeholder:text-text-fade",
          mono ? "font-mono" : "text-[12.5px]",
        )}
        disabled={disabled}
        value={draft ?? value}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            commit(event.currentTarget.value);
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setDraft(null);
            event.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}

type SelectFieldProps<T extends string> = {
  value: T | null;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
  label: string;
  mono?: boolean;
  className?: string;
  placeholder?: string;
};

/**
 * A select in the inspector. The inspector renders on every edit to the selection, each frame of a drag, and its
 * sections hand their selects fresh option lists and callbacks every time; a select (Base UI's, with its popup,
 * positioner and items) only re-renders when what it shows changes.
 */
export function SelectField<T extends string>(props: SelectFieldProps<T>) {
  const latest = useRef(props.onChange);
  latest.current = props.onChange;
  const onChange = useCallback((next: T) => latest.current(next), []);
  const kept = useRef(props.options);
  if (!sameOptions(kept.current, props.options)) kept.current = props.options;
  return <SelectFieldView {...props} options={kept.current} onChange={onChange} />;
}

function sameOptions<T extends string>(
  a: ReadonlyArray<{ value: T; label: string }>,
  b: ReadonlyArray<{ value: T; label: string }>,
): boolean {
  return (
    a === b ||
    (a.length === b.length && a.every((option, i) => option.value === b[i]?.value && option.label === b[i]?.label))
  );
}

const SelectFieldView = memo(function SelectFieldView<T extends string>({
  value,
  options,
  onChange,
  disabled,
  label,
  mono,
  className,
  placeholder,
}: SelectFieldProps<T>) {
  const current = options.find((option) => option.value === value);
  return (
    <BaseSelect.Root value={value} onValueChange={(next) => next !== null && onChange(next as T)} disabled={disabled}>
      <BaseSelect.Trigger
        aria-label={label}
        className={cn(
          fieldClass,
          "cursor-default justify-between text-left outline-none data-[disabled]:opacity-60 data-[popup-open]:shadow-[0_0_0_1px_var(--color-accent),0_0_0_3px_var(--color-accent-tint)]",
          className,
        )}
      >
        <span className={cn("truncate", mono ? "font-mono text-xs" : "text-[12.5px] leading-4")}>
          {current?.label ?? <span className="text-text-fade">{placeholder ?? "Mixed"}</span>}
        </span>
        <span className="shrink-0 text-text-2">
          <ChevronDown size={11} stroke={2} />
        </span>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner sideOffset={4} alignItemWithTrigger={false} align="start" className="z-50 outline-none">
          <BaseSelect.Popup className="max-h-[min(360px,var(--available-height))] min-w-[var(--anchor-width)] overflow-y-auto rounded-[12px] bg-card p-[5px] shadow-popup outline-none">
            {options.map((option) => (
              <BaseSelect.Item
                key={option.value}
                value={option.value}
                className="flex h-7 cursor-default items-center gap-1 rounded-[7px] pr-2 pl-1.5 text-[12.5px] leading-4 text-text outline-none select-none data-[highlighted]:bg-tray"
              >
                <span className="flex w-4 shrink-0 text-accent">
                  <BaseSelect.ItemIndicator>
                    <CheckIcon size={11} />
                  </BaseSelect.ItemIndicator>
                </span>
                <BaseSelect.ItemText>{option.label}</BaseSelect.ItemText>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}) as <T extends string>(props: SelectFieldProps<T>) => ReactNode;

/** A compact segmented control: tray track, the active item on a card chip. */
export function Seg<T extends string>({
  options,
  value,
  onChange,
  disabled,
  label,
  className,
}: {
  options: ReadonlyArray<{ value: T; label: string; icon?: ReactNode }>;
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("flex h-7 gap-0.5 rounded-[8px] bg-field p-0.5", disabled && "opacity-60", className)}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={option.icon ? option.label : undefined}
            title={option.icon ? option.label : undefined}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex h-6 min-w-0 flex-1 items-center justify-center rounded-[6px] px-1.5 text-xs leading-4 transition-colors",
              active ? "bg-plate font-semibold text-text shadow-plate" : "text-text-2 hover:text-text",
            )}
          >
            {option.icon ?? option.label}
          </button>
        );
      })}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex h-5 items-center gap-1.5 text-xs leading-4 text-text-2 hover:text-text disabled:pointer-events-none"
    >
      <span
        className={cn(
          "flex size-3.5 items-center justify-center rounded-[4px]",
          checked ? "bg-accent text-white" : "shadow-[inset_0_0_0_1px_var(--color-line-strong)]",
        )}
      >
        {checked && <CheckIcon size={10} />}
      </span>
      {label}
    </button>
  );
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex min-w-0 items-center gap-1.5", className)}>{children}</div>;
}

/** `value`, once it has stopped changing for `delay` ms. */
export function useDebounced<T>(value: T, delay: number): T {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setOut(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return out;
}

/** A ref that focuses its input once, when it mounts (popovers and dialogs that open for typing). */
export const focusOnMount = (element: HTMLInputElement | null) => element?.focus();
