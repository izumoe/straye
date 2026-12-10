import {
  type NodeData,
  preserves3d,
  readTransform,
  type ScenePatch,
  type Transform,
  type TransformPatch,
} from "@straye/doc";
import { cn } from "@straye/ui";
import { type ReactNode, useState } from "react";
import { EmptySection, IconAction, NumberField, Row, Section, Seg, Toggle } from "./controls";
import { common, useSelection } from "./use-selection";

// 3D transforms (Figma's 3D transform and perspective, @straye/doc transform.ts): a layer's turn about X, Y and Z, its
// depth, origin, backface and flips; and a frame's camera, with whether the layers inside share one 3D space.

const ORIGINS: [number, number][] = [
  [0, 0],
  [0.5, 0],
  [1, 0],
  [0, 0.5],
  [0.5, 0.5],
  [1, 0.5],
  [0, 1],
  [0.5, 1],
  [1, 1],
];

const pct = (value: number) => Math.round(value * 1000) / 10;

export function TransformSection({ defaultOpen = false }: { defaultOpen?: boolean } = {}) {
  const { store, ids, nodes, readOnly } = useSelection();
  const [opened, setOpened] = useState<string | null>(null);
  if (!nodes.length) return null;
  const transforms = nodes.map((node) => readTransform(node));
  const field = <K extends keyof Transform>(key: K, fallback: NonNullable<Transform[K]>) =>
    common(transforms, (t) => JSON.stringify(t[key] ?? fallback));
  const number = (key: "rotateX" | "rotateY" | "depth") => {
    const value = field(key, 0);
    return value === null ? null : (JSON.parse(value) as number);
  };
  const origin = field("origin", [0.5, 0.5]);
  const [ox, oy] = origin ? (JSON.parse(origin) as [number, number]) : [null, null];
  const backface = field("backface", "visible");
  const flipX = field("flipX", false) === "true";
  const flipY = field("flipY", false) === "true";
  const write = (patch: TransformPatch) => store.edit((doc) => doc.setTransform(ids, patch));
  const raw = common(nodes, (node) => node.styles.transform ?? "");
  // A plain turn is the Layout section's angle: only what that can't show opens this section.
  const set = transforms.some((t) => Object.keys(t).some((key) => key !== "rotate"));
  const key = ids.join(" ");
  if (!set && !raw && !defaultOpen && opened !== key)
    return <EmptySection label="Transform" onAdd={() => setOpened(key)} disabled={readOnly} />;

  return (
    <Section
      title="Transform"
      action={
        set && !readOnly ? (
          <button
            type="button"
            className="text-xs leading-4 text-text-2 hover:text-text"
            title="Reset rotation, depth, origin, backface and flips"
            onClick={() =>
              write({
                rotate: null,
                rotateX: null,
                rotateY: null,
                depth: null,
                origin: null,
                backface: null,
                flipX: null,
                flipY: null,
              })
            }
          >
            Reset
          </button>
        ) : undefined
      }
    >
      <Row>
        <NumberField
          label="X"
          title="Rotate about X (tilt forward and back). On the canvas, drag the upright ring; Shift snaps to 15°."
          value={number("rotateX")}
          suffix="°"
          onChange={(v) => write({ rotateX: v || null })}
          disabled={readOnly}
          placeholder="Mixed"
        />
        <NumberField
          label="Y"
          title="Rotate about Y (turn left and right). On the canvas, drag the flat ring; Shift snaps to 15°."
          value={number("rotateY")}
          suffix="°"
          onChange={(v) => write({ rotateY: v || null })}
          disabled={readOnly}
          placeholder="Mixed"
        />
        <NumberField
          label="D"
          title="Depth in px: toward the camera (translateZ)"
          value={number("depth")}
          onChange={(v) => write({ depth: v || null })}
          disabled={readOnly}
          placeholder="Mixed"
        />
      </Row>
      <Row className="items-start">
        <OriginGrid
          value={origin ? (JSON.parse(origin) as [number, number]) : null}
          disabled={readOnly}
          onChange={(next) => write({ origin: next[0] === 0.5 && next[1] === 0.5 ? null : next })}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Row>
            <NumberField
              label="X"
              title="Origin: across the layer"
              value={ox === null ? null : pct(ox)}
              suffix="%"
              onChange={(v) => write({ origin: [v / 100, oy ?? 0.5] })}
              disabled={readOnly}
              placeholder="Mixed"
            />
            <NumberField
              label="Y"
              title="Origin: down the layer"
              value={oy === null ? null : pct(oy)}
              suffix="%"
              onChange={(v) => write({ origin: [ox ?? 0.5, v / 100] })}
              disabled={readOnly}
              placeholder="Mixed"
            />
          </Row>
          <Row className="justify-between">
            <Toggle
              label="Hide backface"
              checked={backface === JSON.stringify("hidden")}
              disabled={readOnly}
              onChange={(on) => write({ backface: on ? "hidden" : null })}
            />
            <Row className="gap-0.5">
              <FlipButton
                label="Flip horizontal"
                active={flipX}
                disabled={readOnly}
                onClick={() => write({ flipX: !flipX || null })}
              >
                <FlipGlyph />
              </FlipButton>
              <FlipButton
                label="Flip vertical"
                active={flipY}
                disabled={readOnly}
                onClick={() => write({ flipY: !flipY || null })}
              >
                <FlipGlyph vertical />
              </FlipButton>
            </Row>
          </Row>
        </div>
      </Row>
      {raw && (
        <p
          className="truncate font-mono text-[11px] leading-[14px] text-text-fade"
          title={`Raw CSS, read only: ${raw}`}
        >
          + {raw}
        </p>
      )}
    </Section>
  );
}

function FlipButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <IconAction label={label} onClick={onClick} disabled={disabled} active={active}>
      {children}
    </IconAction>
  );
}

function FlipGlyph({ vertical }: { vertical?: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden
      style={vertical ? { rotate: "90deg" } : undefined}
    >
      <path d="M7 1.5v11" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.5 1.5" />
      <path d="M5 3.5 1.5 10.5H5z" fill="currentColor" />
      <path d="M9 3.5l3.5 7H9z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}

/** Nine preset origins: corners, edge middles and the centre. */
function OriginGrid({
  value,
  disabled,
  onChange,
}: {
  value: [number, number] | null;
  disabled: boolean;
  onChange: (value: [number, number]) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Origin"
      className={cn(
        "grid size-[58px] shrink-0 grid-cols-3 gap-0.5 rounded-[8px] bg-field p-1",
        disabled && "opacity-60",
      )}
    >
      {ORIGINS.map(([x, y]) => {
        const active = value !== null && value[0] === x && value[1] === y;
        return (
          <button
            key={`${x},${y}`}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={`Origin ${pct(x)}% ${pct(y)}%`}
            title={`Origin ${pct(x)}% ${pct(y)}%`}
            disabled={disabled}
            onClick={() => onChange([x, y])}
            className={cn(
              "flex items-center justify-center rounded-[4px]",
              active ? "bg-plate shadow-plate" : "hover:bg-hover",
            )}
          >
            <span className={cn("size-1.5 rounded-full", active ? "bg-text" : "bg-text-fade/50")} />
          </button>
        );
      })}
    </div>
  );
}

/**
 * The perspective range for a frame, from its size (Figma's rule): the near end keeps the camera out of the layers,
 * the far end is barely 3D at all.
 */
export function perspectiveRange(size: number): { min: number; max: number } {
  const side = Math.max(size, 40);
  return { min: Math.round(side * 0.6), max: Math.round(side * 8) };
}

/** Frames: the camera over the layers inside, and whether they keep their 3D. */
export function SceneSection({ defaultOpen = false }: { defaultOpen?: boolean } = {}) {
  const { store, ids, nodes, readOnly } = useSelection();
  const [opened, setOpened] = useState<string | null>(null);
  if (!nodes.length || !nodes.every((node) => node.type === "frame")) return null;
  const scenes = nodes.map((node) => node.scene3d ?? {});
  const perspective = common(scenes, (scene) => scene.perspective ?? 0);
  const po = common(scenes, (scene) => JSON.stringify(scene.perspectiveOrigin ?? [0.5, 0.5]));
  const [px, py] = po ? (JSON.parse(po) as [number, number]) : [null, null];
  const mode = common(scenes, (scene) => scene.mode ?? "flat");
  const write = (patch: ScenePatch) => store.edit((doc) => doc.setScene3d(ids, patch));
  const sizes = ids.map((id) => store.rect(id)).map((rect) => (rect ? Math.max(rect.width, rect.height) : 400));
  const range = perspectiveRange(Math.max(...sizes));
  const any = scenes.some((scene) => Object.keys(scene).length > 0);
  if (!any && readOnly) return null;
  const key = ids.join(" ");
  if (!any && !defaultOpen && opened !== key) return <EmptySection label="3D scene" onAdd={() => setOpened(key)} />;

  return (
    <Section
      title="3D scene"
      action={
        any && !readOnly ? (
          <button
            type="button"
            className="text-xs leading-4 text-text-2 hover:text-text"
            title="Remove the camera and flatten"
            onClick={() => write({ perspective: null, perspectiveOrigin: null, mode: null })}
          >
            Reset
          </button>
        ) : undefined
      }
    >
      <Row className="gap-2.5">
        <input
          type="range"
          aria-label="Perspective"
          className="straye-range min-w-0 flex-1"
          min={range.min}
          max={range.max}
          // Near is strong: the slider runs from barely there (left) to strong (right).
          value={range.max + range.min - Math.min(range.max, Math.max(range.min, perspective || range.max))}
          disabled={readOnly}
          onChange={(event) => write({ perspective: range.max + range.min - Number(event.currentTarget.value) })}
        />
        <NumberField
          label="P"
          title="Perspective in px: the camera's distance. Empty is none."
          className="w-[96px] shrink-0"
          value={perspective === null ? null : perspective || null}
          min={0}
          onChange={(v) => write({ perspective: v || null })}
          disabled={readOnly}
          placeholder={perspective === null ? "Mixed" : "None"}
        />
      </Row>
      <Row>
        <NumberField
          label="X"
          title="Camera origin: across the frame"
          value={px === null ? null : pct(px)}
          suffix="%"
          onChange={(v) => write({ perspectiveOrigin: [v / 100, py ?? 0.5] })}
          disabled={readOnly}
          placeholder="Mixed"
        />
        <NumberField
          label="Y"
          title="Camera origin: down the frame"
          value={py === null ? null : pct(py)}
          suffix="%"
          onChange={(v) => write({ perspectiveOrigin: [px ?? 0.5, v / 100] })}
          disabled={readOnly}
          placeholder="Mixed"
        />
      </Row>
      <Seg
        label="Nested layers"
        value={mode}
        disabled={readOnly}
        onChange={(next) => write({ mode: next === "preserve" ? "preserve" : null })}
        options={[
          { value: "flat", label: "Flatten" },
          { value: "preserve", label: "Keep nested 3D" },
        ]}
      />
    </Section>
  );
}

/** Why a section is off on a frame keeping nested layers 3D (the conflict rules, transform.ts). */
export const PRESERVE_REASON =
  "Off while Keep nested 3D is on: it would flatten the 3D space. Flatten the frame's 3D scene to use it.";

/** Whether every selected layer is a frame keeping its nested layers 3D. */
export function allPreserve(nodes: (NodeData | undefined)[]): boolean {
  return nodes.length > 0 && nodes.every((node) => preserves3d(node));
}

/** A section shown but disabled under the conflict rules, with the reason as its tooltip. */
export function Conflicted({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return (
    <div data-conflict="" title={PRESERVE_REASON} className="cursor-not-allowed">
      <div className="pointer-events-none opacity-45" aria-disabled>
        {children}
      </div>
    </div>
  );
}

/** Fills and strokes are hidden on a frame keeping nested layers 3D: one line says so in their place. */
export function HiddenByPreserve() {
  return (
    <div
      className="flex h-10 items-center px-3.5 text-[12px] leading-4 text-text-fade shadow-[inset_0_-1px_0_var(--color-border)]"
      title={PRESERVE_REASON}
    >
      Fills, strokes and shadows are hidden while Keep nested 3D is on
    </div>
  );
}
