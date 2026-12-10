import { Menu } from "@base-ui/react/menu";
import {
  BREAKPOINT_PRESETS,
  type BreakpointFrame,
  breakpointFrames,
  breakpointKey,
  breakpointOverrideList,
  canHaveBreakpoints,
  counterpartIds,
  createBreakpoint,
  rangeLabel,
  resetBreakpointOverrides,
  setBreakpointFrom,
} from "@straye/doc";
import { cn } from "@straye/ui";
import { useState } from "react";
import { DesktopIcon, EyeIcon, EyeOffIcon, MinusIcon, PhoneIcon, PlusIcon, ResetIcon, TabletIcon } from "../icons";
import { type EditorStore, useEditor, useView } from "../store";
import { fieldLabel } from "./component-sections";
import { IconAction, NumberField, Section } from "./controls";
import { useInspectedSelection } from "./use-selection";

// The inspector's responsive sections (11 Responsive and grid): a design's breakpoints (add from presets or any
// width, change widths, remove, preview any width live on the canvas), and the selected layer's overrides in each
// breakpoint, with reset. Breakpoints are the doc's (packages/doc/src/breakpoints.ts).

/** The responsive design the selection is part of: the top-level frame holding it, when it can have breakpoints. */
function designOf(store: EditorStore, id: string | undefined): string | null {
  if (!id || !store.node(id)) return null;
  const top = store.path(id)[0];
  const raw = top ? store.doc.rawNode(top) : null;
  if (!top || !raw) return null;
  return raw.breakpoint || canHaveBreakpoints(raw) ? top : null;
}

function DeviceIcon({ width }: { width: number }) {
  if (width >= 1024) return <DesktopIcon />;
  if (width >= 600) return <TabletIcon />;
  return <PhoneIcon />;
}

const rowClass =
  "flex h-7 min-w-0 cursor-default items-center gap-2 rounded-[8px] bg-field pr-1 pl-2 text-xs leading-4";
const menuRow =
  "flex h-7 cursor-default items-center gap-2 rounded-[8px] px-2 text-[12.5px] leading-4 text-text outline-none select-none data-[disabled]:text-text-3 data-[highlighted]:bg-tray";

export function BreakpointsSection() {
  const store = useEditor();
  const selection = useInspectedSelection();
  const readOnly = useView((view) => view.readOnly);
  const preview = useView((view) => view.widthPreview);
  useView((view) => view.layoutTick);
  const [custom, setCustom] = useState(false);
  if (selection.length !== 1) return null;
  const selected = selection[0] as string;
  const design = designOf(store, selected);
  if (!design) return null;
  // Most layers are in no responsive design: told from the cache, before reading the doc's breakpoints (which, after
  // every edit, scans the whole file) on each frame of a drag.
  if (design !== selected && !store.isResponsive(design)) return null;
  const frames = breakpointFrames(store.doc, design);
  const responsive = frames.length > 1;
  // A frame without breakpoints offers them only when it is what is selected, not from every layer inside it.
  if (!responsive && design !== selected) return null;
  const base = frames.find((frame) => frame.base) as BreakpointFrame;
  const current = breakpointKey(store.doc, selected).frameId;

  const add = (width: number, name?: string) => {
    const id = store.edit((doc) => createBreakpoint(doc, design, { width, name }));
    store.checkpoint();
    setCustom(false);
    if (id) store.select([id]);
  };
  const goTo = (frame: BreakpointFrame) => {
    // The same layer in that frame, when a layer is selected; else the frame.
    const { key } = breakpointKey(store.doc, selected);
    const target = key
      ? (counterpartIds(store.doc, selected).find((id) => id === key || id.startsWith(`${frame.id};`)) ?? frame.id)
      : frame.id;
    store.select([target]);
  };

  return (
    <Section
      title="Breakpoints"
      action={
        readOnly ? undefined : (
          <Menu.Root>
            <Menu.Trigger
              aria-label="Add breakpoint"
              title="Add breakpoint"
              className="flex size-6 items-center justify-center rounded-[6px] text-text-2 outline-none hover:bg-hover hover:text-text data-[popup-open]:bg-hover"
            >
              <PlusIcon size={13} />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner side="bottom" align="end" sideOffset={6} className="z-50 outline-none">
                <Menu.Popup className="w-[220px] rounded-[14px] bg-card p-[5px] shadow-popup outline-none">
                  <div className="px-2 pt-1.5 pb-1 text-[11.5px] leading-4 text-text-fade">Add breakpoint</div>
                  {BREAKPOINT_PRESETS.map((preset) => {
                    const taken = frames.some((frame) => frame.width === preset.width);
                    return (
                      <Menu.Item
                        key={preset.width}
                        className={menuRow}
                        disabled={taken}
                        onClick={() => add(preset.width, preset.name)}
                      >
                        <span className="min-w-0 flex-1">{preset.name}</span>
                        <span className="font-mono text-xs text-text-2">{preset.width}</span>
                      </Menu.Item>
                    );
                  })}
                  <div className="px-2 py-1">
                    <div className="h-px bg-border" />
                  </div>
                  <Menu.Item className={menuRow} onClick={() => setCustom(true)}>
                    Custom width
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        )
      }
    >
      {frames.map((frame) => {
        const active = frame.id === current;
        return (
          <div
            key={frame.id}
            role="button"
            tabIndex={0}
            data-breakpoint-row={frame.width}
            className={cn(
              rowClass,
              active && "bg-selected text-accent-text shadow-[0_0_0_1px_var(--color-accent-line)]",
            )}
            onClick={() => goTo(frame)}
            onKeyDown={(event) => {
              if (event.key === "Enter") goTo(frame);
            }}
          >
            <span className={cn("shrink-0", active ? "text-accent-text" : "text-text-2")}>
              <DeviceIcon width={frame.width} />
            </span>
            <span
              className="min-w-0 flex-1 truncate"
              title={`Applies to screens ${rangeLabel(frame).toLowerCase()} px`}
            >
              {frame.name}
            </span>
            <span className="shrink-0 font-mono text-[11px] text-text-fade" title={`Designed at ${frame.width} px`}>
              {frame.width}
            </span>
            <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
              <NumberField
                className="h-6 w-[78px] shrink-0 gap-1! bg-transparent! pr-1! pl-1! dark:bg-transparent!"
                label="From"
                title="The narrowest screen width this layout applies to"
                value={frame.from}
                min={0}
                max={7680}
                disabled={readOnly}
                onChange={(from) => {
                  if (frames.some((other) => other.id !== frame.id && other.from === Math.round(from))) return;
                  store.edit((doc) => setBreakpointFrom(doc, frame.id, from));
                  store.checkpoint();
                }}
              />
            </span>
            {frame.base ? (
              <span className="w-6 shrink-0 text-center text-[11px] text-text-fade">Base</span>
            ) : (
              <span className="shrink-0">
                <IconAction
                  label={`Remove ${frame.name}`}
                  disabled={readOnly}
                  onClick={() => {
                    store.edit((doc) => doc.deleteNodes([frame.id]));
                    store.checkpoint();
                    store.select([base.id]);
                  }}
                >
                  <MinusIcon size={12} />
                </IconAction>
              </span>
            )}
          </div>
        );
      })}
      {custom && !readOnly && (
        <div className="flex items-center gap-1.5">
          <NumberField
            className="min-w-0 flex-1"
            label="W"
            title="Width of the new breakpoint"
            value={null}
            min={120}
            max={7680}
            placeholder="600"
            onChange={(width) => add(width)}
          />
          <button
            type="button"
            className="text-xs leading-4 text-text-2 hover:text-text"
            onClick={() => setCustom(false)}
          >
            Cancel
          </button>
        </div>
      )}
      {responsive ? (
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <p className="min-w-0 text-[11.5px] leading-4 text-text-fade">
            Each applies from its From width up to the next frame's. Narrower ones take every change from the wider
            ones.
          </p>
          <button
            type="button"
            aria-pressed={!!preview}
            className={cn(
              "shrink-0 rounded-[6px] px-1.5 py-1 text-xs leading-4 hover:bg-hover",
              preview ? "font-semibold text-accent-text" : "text-text-2",
            )}
            onClick={() =>
              store.set({ widthPreview: preview ? null : { baseId: base.id, width: Math.round(base.width * 0.7) } })
            }
          >
            Preview
          </button>
        </div>
      ) : (
        <p className="text-[11.5px] leading-4 text-text-fade">
          Show this design at other widths. Each breakpoint keeps only what you change in it.
        </p>
      )}
    </Section>
  );
}

function valueLabel(value: unknown): string {
  if (typeof value === "boolean") return value ? "Hidden" : "Shown";
  if (typeof value === "string") return value.replace(/px$/, "");
  return "Changed";
}

export function BreakpointOverridesSection() {
  const store = useEditor();
  const selection = useInspectedSelection();
  const readOnly = useView((view) => view.readOnly);
  useView((view) => view.layoutTick);
  if (selection.length !== 1) return null;
  const selected = selection[0] as string;
  const design = designOf(store, selected);
  if (!design || !store.isResponsive(design)) return null;
  const frames = breakpointFrames(store.doc, design);
  if (frames.length < 2) return null;
  const { frameId, key } = breakpointKey(store.doc, selected);
  const rows = frames
    .filter((frame) => !frame.base)
    .flatMap((frame) =>
      breakpointOverrideList(store.doc, frame.id)
        .filter((entry) => entry.layer === key)
        .map((entry) => ({ ...entry, frame })),
    );
  const here = frames.find((frame) => frame.id === frameId);
  const inBreakpoint = !!here && !here.base;
  const hidden = !!store.node(selected)?.hidden;
  const reset = (frame: string, field?: string) => {
    store.edit((doc) => resetBreakpointOverrides(doc, key ? `${frame};${key}` : frame, field ? [field] : undefined));
    store.checkpoint();
  };
  return (
    <Section
      title="Breakpoint overrides"
      action={
        rows.length && !readOnly ? (
          <button
            type="button"
            className="text-xs leading-4 text-text-2 hover:text-text"
            onClick={() => {
              store.edit((doc) => {
                for (const frame of new Set(rows.map((row) => row.frame.id)))
                  resetBreakpointOverrides(doc, key ? `${frame};${key}` : frame);
              });
              store.checkpoint();
            }}
          >
            Reset all
          </button>
        ) : undefined
      }
    >
      {inBreakpoint && here && (
        <p className="text-[11.5px] leading-4 text-text-fade">
          Changes here apply to {here.name} ({rangeLabel(here).toLowerCase()} px) and narrower breakpoints that don't
          set their own.
        </p>
      )}
      {!inBreakpoint && (
        <p className="text-[11.5px] leading-4 text-text-fade">
          This is the base design: changes here reach every breakpoint that doesn't override them.
        </p>
      )}
      {rows.map((row) => (
        <div
          key={`${row.frame.id}${row.field}`}
          className="flex h-6 min-w-0 items-center gap-2 px-0.5 text-xs leading-4"
          data-override-row={`${row.frame.width}:${row.field}`}
        >
          <span className="w-[52px] shrink-0 truncate text-text-2">{row.frame.name}</span>
          <span className="min-w-0 flex-1 truncate text-text">{fieldLabel(row.field)}</span>
          <span className="max-w-[92px] truncate font-mono text-text" title={String(row.value)}>
            {valueLabel(row.value)}
          </span>
          {!readOnly && (
            <button
              type="button"
              aria-label={`Reset ${fieldLabel(row.field)} on ${row.frame.name}`}
              title="Reset to inherited"
              className="flex size-5 shrink-0 items-center justify-center rounded-[5px] text-text-fade hover:bg-hover hover:text-text"
              onClick={() => reset(row.frame.id, row.field)}
            >
              <ResetIcon />
            </button>
          )}
        </div>
      ))}
      {!rows.length && <p className="text-[11.5px] leading-4 text-text-3">No breakpoint changes this layer.</p>}
      {inBreakpoint && here && key && !readOnly && (
        <button
          type="button"
          className="flex h-7 items-center justify-center gap-1.5 rounded-[8px] bg-field text-xs leading-4 text-text hover:bg-hover"
          onClick={() => {
            store.edit((doc) => doc.setHidden([selected], !hidden));
            store.checkpoint();
          }}
        >
          {hidden ? <EyeIcon size={12} /> : <EyeOffIcon size={12} />}
          {hidden ? `Show on ${here.name}` : `Hide on ${here.name}`}
        </button>
      )}
    </Section>
  );
}
