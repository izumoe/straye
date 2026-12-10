import { Popover } from "@base-ui/react/popover";
import {
  ACTION_LABELS,
  ACTION_TYPES,
  type Action,
  type ActionType,
  cleanTransition,
  DEFAULT_OVERLAY,
  DEFAULT_TRANSITION,
  DEVICE_IDS,
  DEVICES,
  type DeviceId,
  DIRECTIONS,
  EASING_LABELS,
  EASING_NAMES,
  type Easing,
  findMain,
  type Interaction,
  keyLabel,
  listFlows,
  type NodeData,
  OVERLAY_POSITIONS,
  type OverlayPosition,
  type OverlaySettings,
  type RiveEmbed,
  setFlowStart,
  setInteractions,
  setPresentation,
  setScrollBehavior,
  TRANSITION_LABELS,
  TRANSITION_TYPES,
  TRIGGER_TYPES,
  type Transition,
  type TransitionType,
  type Trigger,
  type TriggerType,
  triggerLabel,
  variantInfo,
} from "@straye/doc";
import { cn } from "@straye/ui";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { rivePlayer } from "../embeds/rive-player";
import { cachedRiveContents, useRiveContents } from "../embeds/rive-runtime";
import { splinePlayer, useSplineContents } from "../embeds/spline-player";
import type { SplineContents } from "../embeds/spline-runtime";
import { CloseIcon, MinusIcon, PlusIcon } from "../icons";
import { ColorField } from "../panels/color-picker";
import { IconAction, NumberField, Row, Section, Seg, SelectField, TextField, Toggle } from "../panels/controls";
import { useSelection } from "../panels/use-selection";
import { type EditorStore, useEditor, useView } from "../store";
import { ArrowIcon, PlayIcon, TriggerIcon } from "./icons";
import { prototypeState, usePrototype } from "./state";

// The inspector's Prototype tab (10 Prototyping, "Editor / Prototype tab"): a layer's interactions, its hover and
// pressed states for components with variants, scroll behaviour, and for top-level frames the flow starting point
// and how the frame is presented. With nothing selected it lists the page's flows.

export function PrototypePanel() {
  const { nodes, readOnly } = useSelection();
  if (nodes.length === 0) return <FlowsSection />;
  if (nodes.length > 1)
    return (
      <Section title="Interactions">
        <p className="text-xs leading-4 text-text-2">Select one layer to see and edit its interactions.</p>
      </Section>
    );
  const node = nodes[0] as NodeData;
  const top = node.parentId === null && node.type === "frame";
  return (
    <>
      <InteractionsSection node={node} readOnly={readOnly} />
      <StatesSection node={node} readOnly={readOnly} />
      <ScrollSection node={node} readOnly={readOnly} top={top} />
      {top && <FlowStartSection node={node} readOnly={readOnly} />}
      {top && <PresentingSection node={node} readOnly={readOnly} />}
    </>
  );
}

/** Writes a node's whole interaction list as one undo step. */
function writeInteractions(store: EditorStore, id: string, next: unknown[]) {
  store.edit((doc) => setInteractions(doc, id, next));
  store.checkpoint();
}

/** Top-level frames on the page, for destinations. */
function pageFrames(store: EditorStore, pageId: string): NodeData[] {
  return store
    .childIds(null, pageId)
    .map((id) => store.node(id))
    .filter((node): node is NodeData => node?.type === "frame");
}

/** A first interaction: on click, navigate to the next frame on the page (or back, when there is none). */
export function newInteraction(store: EditorStore, node: NodeData): Omit<Interaction, "id"> {
  const screen = store.path(node.id)[0];
  const frames = pageFrames(store, node.pageId).filter((frame) => frame.id !== screen);
  const action: Action = frames[0]
    ? { type: "navigate", destinationId: frames[0].id, transition: { ...DEFAULT_TRANSITION } }
    : { type: "back" };
  return { trigger: { type: "click" }, actions: [action] };
}

function InteractionsSection({ node, readOnly }: { node: NodeData; readOnly: boolean }) {
  const store = useEditor();
  const editing = usePrototype((view) => view.editing);
  const interactions = node.interactions ?? [];
  const inInstance = !!node.source;
  const add = () => {
    const next = [...interactions, newInteraction(store, node)];
    writeInteractions(store, node.id, next);
    const added = store.node(node.id)?.interactions?.at(-1);
    if (added) prototypeState(store).set({ editing: { nodeId: node.id, interactionId: added.id } });
  };
  return (
    <Section
      title="Interactions"
      action={
        <IconAction label="Add interaction" onClick={add} disabled={readOnly || inInstance}>
          <PlusIcon size={13} />
        </IconAction>
      }
    >
      {inInstance && (
        <p className="text-xs leading-4 text-text-2">
          {node.source?.breakpoint
            ? "Layers in a breakpoint do what they do in the base design, at every width. Edit them there."
            : "Layers inside an instance do what their main component does. Edit the main, or the instance itself."}
        </p>
      )}
      {!inInstance && interactions.length === 0 && (
        <p className="text-xs leading-4 text-text-2">
          Nothing happens when this is clicked. Add an interaction, or drag from the circle on the canvas to a frame.
        </p>
      )}
      {interactions.map((interaction) => (
        <InteractionRow
          key={interaction.id}
          node={node}
          interaction={interaction}
          readOnly={readOnly || inInstance}
          open={editing?.nodeId === node.id && editing.interactionId === interaction.id}
        />
      ))}
    </Section>
  );
}

/** "Navigate to About", "Change to Hover": what an action does, in a few words. */
export function actionSummary(store: EditorStore, action: Action): string {
  const name = (id: string) => store.node(id)?.name ?? "a missing layer";
  switch (action.type) {
    case "navigate":
    case "openOverlay":
    case "swapOverlay":
    case "scrollTo":
      return `${ACTION_LABELS[action.type]} ${name(action.destinationId)}`;
    case "openUrl":
      return `Open ${action.url.replace(/^https?:\/\//, "")}`;
    case "changeTo":
      return `Change to ${variantName(store, action.variantId) ?? "a variant"}`;
    case "setEmbedInput":
      return action.value === undefined
        ? `${store.node(action.targetId)?.embed?.kind === "spline" ? "Emit" : "Fire"} ${action.input} on ${name(action.targetId)}`
        : `Set ${action.input} to ${String(action.value)} on ${name(action.targetId)}`;
    default:
      return ACTION_LABELS[action.type];
  }
}

/** A variant by its value ("Hover" for "State=Hover"), in this file or a team library. */
export function variantName(store: EditorStore, variantId: string): string | null {
  const variant = findMain(store.doc.componentSource, variantId)?.node ?? store.node(variantId);
  return variant?.name.split(",").at(-1)?.split("=").at(-1)?.trim() ?? null;
}

function InteractionRow({
  node,
  interaction,
  readOnly,
  open,
}: {
  node: NodeData;
  interaction: Interaction;
  readOnly: boolean;
  open: boolean;
}) {
  const store = useEditor();
  const state = prototypeState(store);
  const interactions = node.interactions ?? [];
  const remove = () => {
    if (open) state.set({ editing: null });
    writeInteractions(
      store,
      node.id,
      interactions.filter((other) => other.id !== interaction.id),
    );
  };
  const first = interaction.actions[0];
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => state.set({ editing: next ? { nodeId: node.id, interactionId: interaction.id } : null })}
    >
      <div
        className={cn(
          "flex h-10 items-center gap-2 rounded-[8px] pr-1 pl-2",
          open ? "bg-selected shadow-[0_0_0_1px_var(--color-accent-line)]" : "bg-field",
        )}
      >
        <Popover.Trigger className="flex min-w-0 flex-1 cursor-default items-center gap-2 text-left">
          <span
            className={cn(
              "flex size-[22px] shrink-0 items-center justify-center rounded-[6px]",
              interaction.trigger.type === "click"
                ? "bg-accent text-white"
                : "bg-card text-text-2 shadow-[0_0_0_1px_var(--color-line-soft)]",
            )}
          >
            <TriggerIcon trigger={interaction.trigger} size={11} />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-xs leading-4 text-text">{triggerLabel(interaction.trigger)}</span>
            <span className="truncate text-xs leading-4 text-text-2">
              {first ? actionSummary(store, first) : "Does nothing"}
              {interaction.actions.length > 1 ? `, and ${interaction.actions.length - 1} more` : ""}
            </span>
          </span>
        </Popover.Trigger>
        <IconAction label="Remove interaction" onClick={remove} disabled={readOnly}>
          <MinusIcon size={13} />
        </IconAction>
      </div>
      <Popover.Portal>
        <Popover.Positioner side="left" align="start" sideOffset={16} collisionPadding={12} className="z-50">
          <Popover.Popup className="flex max-h-[min(640px,var(--available-height))] w-[252px] flex-col gap-2.5 overflow-y-auto rounded-[14px] bg-card p-2.5 shadow-[0_0_0_1px_var(--color-line-soft),0_1px_2px_rgb(14_18_27/0.06),0_16px_40px_-12px_rgb(14_18_27/0.26)] outline-none dark:shadow-popup">
            <InteractionEditor node={node} interaction={interaction} readOnly={readOnly} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const TRIGGER_LABELS: Record<TriggerType, string> = {
  click: "On click",
  hover: "While hovering",
  press: "While pressing",
  afterDelay: "After delay",
  key: "Key",
  embedEvent: "On embed event",
};

/** The triggers a layer can take: an embed's events only on the layer holding the embed. */
function triggerOptions(node: NodeData) {
  return TRIGGER_TYPES.filter((type) => type !== "embedEvent" || node.embed).map((type) => ({
    value: type,
    label: TRIGGER_LABELS[type],
  }));
}

function defaultTrigger(node: NodeData, type: TriggerType): Trigger {
  if (type === "afterDelay") return { type, delay: 800 };
  if (type === "key") return { type, key: "ArrowRight" };
  if (type === "embedEvent") {
    if (node.embed?.kind === "spline") return { type, name: splineEventNames(node.embed.scene)[0] ?? "mouseDown" };
    return { type, name: (node.embed && rivePlayer.eventsSeen(node.embed.asset)[0]) || "Event" };
  }
  return { type };
}

/** The events a Spline scene defines, as embedEvent names: "mouseDown:Cube" for each object, then "mouseDown". */
function splineEventNames(scene: string, contents = splinePlayer.knownContents(scene)): string[] {
  const out: string[] = [];
  for (const event of contents?.events ?? []) {
    for (const object of event.objects) out.push(`${event.name}:${object.name}`);
    out.push(event.name);
  }
  return [...new Set(out)];
}

/** Event names the layer's embed has reported on the canvas so far: Rive files don't list their events. */
function useEventsSeen(asset: string | undefined): string[] {
  const seen = useSyncExternalStore(
    (listener) => rivePlayer.subscribeEvents(listener),
    () => (asset ? rivePlayer.eventsSeen(asset).join("\n") : ""),
  );
  return seen ? seen.split("\n") : [];
}

function EmbedEventField({
  node,
  name,
  readOnly,
  onChange,
}: {
  node: NodeData;
  name: string;
  readOnly: boolean;
  onChange: (name: string) => void;
}) {
  const spline = node.embed?.kind === "spline" ? node.embed : null;
  const rive = useEventsSeen(node.embed?.kind === "rive" ? node.embed.asset : undefined);
  const { contents } = useSplineContents(spline?.scene);
  const seen = spline ? splineEventNames(spline.scene, contents) : rive;
  return (
    <>
      <TextField
        label="Event"
        value={name}
        mono={false}
        placeholder={spline ? "mouseDown, or mouseDown:Object" : "The event's name in the Rive file"}
        disabled={readOnly}
        onCommit={(next) => next.trim() && onChange(next.trim())}
      />
      {seen.length > 0 && (
        <div className="flex flex-wrap gap-1 px-0.5">
          {seen.map((event) => (
            <button
              key={event}
              type="button"
              disabled={readOnly}
              className={cn(
                "h-6 rounded-[6px] px-2 text-xs leading-4",
                event === name ? "bg-selected text-text" : "bg-field text-text-2 hover:text-text",
              )}
              onClick={() => onChange(event)}
            >
              {event}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** The editor in the popover: trigger, then each action with its destination and animation. */
export function InteractionEditor({
  node,
  interaction,
  readOnly,
}: {
  node: NodeData;
  interaction: Interaction;
  readOnly: boolean;
}) {
  const store = useEditor();
  const update = (patch: Partial<Interaction>) =>
    writeInteractions(
      store,
      node.id,
      (node.interactions ?? []).map((other) => (other.id === interaction.id ? { ...other, ...patch } : other)),
    );
  const setAction = (index: number, action: Action) =>
    update({ actions: interaction.actions.map((other, i) => (i === index ? action : other)) });
  return (
    <>
      <header className="flex h-5 items-center justify-between px-0.5">
        <h3 className="text-[12.5px] leading-4 font-semibold text-text">Interaction</h3>
        <button
          type="button"
          aria-label="Close"
          className="flex size-5 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text"
          onClick={() => prototypeState(store).set({ editing: null })}
        >
          <CloseIcon />
        </button>
      </header>
      <SelectField
        label="Trigger"
        value={interaction.trigger.type}
        options={triggerOptions(node)}
        disabled={readOnly}
        onChange={(type) => update({ trigger: defaultTrigger(node, type) })}
      />
      {interaction.trigger.type === "embedEvent" && (
        <EmbedEventField
          node={node}
          name={interaction.trigger.name}
          readOnly={readOnly}
          onChange={(name) => update({ trigger: { type: "embedEvent", name } })}
        />
      )}
      {interaction.trigger.type === "afterDelay" && (
        <NumberField
          label="Delay"
          suffix="ms"
          min={0}
          step={50}
          value={interaction.trigger.delay}
          disabled={readOnly}
          onChange={(delay) => update({ trigger: { type: "afterDelay", delay } })}
        />
      )}
      {interaction.trigger.type === "key" && (
        <KeyField
          value={interaction.trigger.key}
          disabled={readOnly}
          onChange={(key) => update({ trigger: { type: "key", key } })}
        />
      )}
      {interaction.actions.map((action, index) => (
        <ActionEditor
          key={index}
          node={node}
          action={action}
          readOnly={readOnly}
          onChange={(next) => setAction(index, next)}
          onRemove={
            interaction.actions.length > 1
              ? () => update({ actions: interaction.actions.filter((_, i) => i !== index) })
              : undefined
          }
        />
      ))}
      {!readOnly && (
        <button
          type="button"
          className="flex h-7 items-center justify-center gap-1.5 rounded-[8px] text-xs leading-4 text-text-2 hover:bg-tray hover:text-text"
          onClick={() => update({ actions: [...interaction.actions, { type: "back" }] })}
        >
          <PlusIcon size={12} /> Add action
        </button>
      )}
    </>
  );
}

function KeyField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (key: string) => void;
  disabled: boolean;
}) {
  const [listening, setListening] = useState(false);
  return (
    <button
      type="button"
      disabled={disabled}
      className={cn(
        "flex h-7 items-center justify-between rounded-[8px] bg-field px-2 text-xs leading-4 text-text outline-none",
        listening && "shadow-[0_0_0_1px_var(--color-accent),0_0_0_3px_var(--color-accent-tint)]",
      )}
      onClick={() => setListening(true)}
      onBlur={() => setListening(false)}
      onKeyDown={(event) => {
        if (!listening) return;
        event.preventDefault();
        event.stopPropagation();
        if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
        onChange(event.key);
        setListening(false);
      }}
    >
      <span className="text-text-2">Key</span>
      <span className="font-mono">{listening ? "Press a key" : keyLabel(value)}</span>
    </button>
  );
}

const ACTION_OPTIONS = ACTION_TYPES.map((type) => ({ value: type, label: ACTION_LABELS[type] }));

/** The new action when its type changes, keeping the destination and animation where they still make sense. */
function retype(store: EditorStore, node: NodeData, action: Action, type: ActionType): Action {
  const transition = "transition" in action ? action.transition : { ...DEFAULT_TRANSITION };
  const screen = store.path(node.id)[0] ?? "";
  const frames = pageFrames(store, node.pageId);
  const destination =
    "destinationId" in action && store.node(action.destinationId)?.parentId === null
      ? action.destinationId
      : (frames.find((frame) => frame.id !== screen)?.id ?? frames[0]?.id ?? "");
  switch (type) {
    case "navigate":
    case "swapOverlay":
      return { type, destinationId: destination, transition };
    case "openOverlay":
      return { type, destinationId: destination, transition, overlay: { ...DEFAULT_OVERLAY } };
    case "scrollTo":
      return { type, destinationId: screen, transition };
    case "openUrl":
      return { type, url: "https://", newTab: true };
    case "changeTo": {
      const ref = node.instance?.componentId ?? (node.component ? node.id : null);
      const info = ref ? variantInfo(store.doc, ref) : null;
      const other = info?.variants.find((variant) => variant.ref !== ref) ?? info?.variants[0];
      return { type, variantId: other?.ref ?? "", transition: { ...transition, type: "smartAnimate" } };
    }
    case "setEmbedInput": {
      const target = node.embed ? node : embedLayers(store, node)[0];
      const input = target?.embed ? firstInput(target.embed) : null;
      return { type, targetId: target?.id ?? "", input: input?.name ?? "Input", ...(input ? defaultValue(input) : {}) };
    }
    default:
      return { type };
  }
}

function ActionEditor({
  node,
  action,
  readOnly,
  onChange,
  onRemove,
}: {
  node: NodeData;
  action: Action;
  readOnly: boolean;
  onChange: (action: Action) => void;
  onRemove?: () => void;
}) {
  const store = useEditor();
  return (
    <div className="flex flex-col gap-1.5 pt-2.5 shadow-[inset_0_1px_0_var(--color-border)]">
      <Row>
        <SelectField
          label="Action"
          className="flex-1"
          value={action.type}
          options={ACTION_OPTIONS}
          disabled={readOnly}
          onChange={(type) => onChange(retype(store, node, action, type))}
        />
        {onRemove && !readOnly && (
          <IconAction label="Remove action" onClick={onRemove}>
            <MinusIcon size={13} />
          </IconAction>
        )}
      </Row>
      <ActionTarget node={node} action={action} readOnly={readOnly} onChange={onChange} />
      {action.type === "openOverlay" && (
        <OverlayEditor
          overlay={action.overlay}
          readOnly={readOnly}
          onChange={(overlay) => onChange({ ...action, overlay })}
        />
      )}
      {"transition" in action && (
        <TransitionEditor
          transition={action.transition}
          scroll={action.type === "scrollTo"}
          readOnly={readOnly}
          onChange={(transition) => onChange({ ...action, transition })}
        />
      )}
    </div>
  );
}

function ActionTarget({
  node,
  action,
  readOnly,
  onChange,
}: {
  node: NodeData;
  action: Action;
  readOnly: boolean;
  onChange: (action: Action) => void;
}) {
  const store = useEditor();
  if (action.type === "navigate" || action.type === "openOverlay" || action.type === "swapOverlay") {
    const frames = pageFrames(store, node.pageId).map((frame) => ({ value: frame.id, label: frame.name }));
    return (
      <SelectField
        label="Destination"
        value={action.destinationId}
        options={frames}
        placeholder="Pick a frame"
        disabled={readOnly}
        onChange={(destinationId) => onChange({ ...action, destinationId })}
      />
    );
  }
  if (action.type === "scrollTo") {
    const screen = store.path(node.id)[0];
    const options: { value: string; label: string }[] = [];
    const walk = (id: string, depth: number) => {
      const layer = store.node(id);
      if (!layer || depth > 4) return;
      options.push({ value: id, label: `${"  ".repeat(depth)}${layer.name}` });
      for (const child of store.childIds(id)) walk(child, depth + 1);
    };
    if (screen) walk(screen, 0);
    return (
      <SelectField
        label="Scroll to"
        value={action.destinationId}
        options={options}
        placeholder="Pick a layer"
        disabled={readOnly}
        onChange={(destinationId) => onChange({ ...action, destinationId })}
      />
    );
  }
  if (action.type === "openUrl") {
    return (
      <>
        <TextField
          value={action.url}
          mono={false}
          placeholder="https://"
          disabled={readOnly}
          onCommit={(url) => onChange({ ...action, url: url.trim() })}
        />
        <Toggle
          label="Open in a new tab"
          checked={action.newTab}
          disabled={readOnly}
          onChange={(newTab) => onChange({ ...action, newTab })}
        />
      </>
    );
  }
  if (action.type === "setEmbedInput")
    return <EmbedInputTarget node={node} action={action} readOnly={readOnly} onChange={onChange} />;
  if (action.type === "changeTo") {
    const ref = node.instance?.componentId ?? (node.component ? node.id : null);
    const info = ref ? variantInfo(store.doc, ref) : null;
    if (!info) return <p className="px-0.5 text-xs leading-4 text-text-2">Only instances with variants can change.</p>;
    return (
      <SelectField
        label="Variant"
        value={action.variantId}
        options={info.variants.map((variant) => ({ value: variant.ref, label: variant.name }))}
        disabled={readOnly}
        onChange={(variantId) => onChange({ ...action, variantId })}
      />
    );
  }
  return null;
}

/**
 * What setEmbedInput can set on an embed: a Rive state machine's number, boolean and trigger inputs, or a Spline
 * scene's variables (number, boolean, text) and events (emitted on an object, "mouseDown:Cube").
 */
type EmbedInput = {
  name: string;
  type: "number" | "boolean" | "trigger" | "text" | "event";
  value: number | boolean | string | null;
  label?: string;
};

/** Layers with an embed in the same top-level frame as `node`: what setEmbedInput can reach. */
function embedLayers(store: EditorStore, node: NodeData): NodeData[] {
  const screen = store.path(node.id)[0];
  const out: NodeData[] = [];
  const walk = (id: string) => {
    const layer = store.node(id);
    if (!layer) return;
    if (layer.embed) out.push(layer);
    for (const child of store.childIds(id)) walk(child);
  };
  if (screen) walk(screen);
  return out;
}

/** The inputs of a Rive embed's state machine (its own, else the artboard's first), from its file once read. */
function riveInputs(embed: RiveEmbed, contents: ReturnType<typeof cachedRiveContents>): EmbedInput[] {
  const artboard = embed.artboard
    ? contents?.artboards.find((entry) => entry.name === embed.artboard)
    : contents?.artboards[0];
  const machine = embed.stateMachine
    ? artboard?.stateMachines.find((entry) => entry.name === embed.stateMachine)
    : embed.animation
      ? undefined
      : artboard?.stateMachines[0];
  return (machine?.inputs ?? []) as EmbedInput[];
}

/** A Spline scene's variables, then its events on each object. */
function splineInputs(contents: SplineContents | null): EmbedInput[] {
  const out: EmbedInput[] = [];
  for (const [name, value] of Object.entries(contents?.variables ?? {}))
    out.push({
      name,
      type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "text",
      value,
    });
  for (const event of contents?.events ?? [])
    for (const object of event.objects)
      out.push({
        name: `${event.name}:${object.name}`,
        type: "event",
        value: null,
        label: `${event.name} on ${object.name}`,
      });
  return out;
}

/** An embed's inputs from what is known of it already. */
function knownInputs(embed: NonNullable<NodeData["embed"]>): EmbedInput[] {
  if (embed.kind === "spline") return splineInputs(splinePlayer.knownContents(embed.scene));
  return riveInputs(embed, cachedRiveContents(embed.asset));
}

function firstInput(embed: NonNullable<NodeData["embed"]>): EmbedInput | null {
  return knownInputs(embed)[0] ?? null;
}

/**
 * A new setEmbedInput's value: a trigger fires and an event is emitted (none), a boolean turns on, a number or text
 * keeps its starting value.
 */
function defaultValue(input: EmbedInput): { value?: number | boolean | string } {
  if (input.type === "trigger" || input.type === "event") return {};
  if (input.type === "boolean") return { value: true };
  if (input.type === "text") return { value: typeof input.value === "string" ? input.value : "" };
  return { value: typeof input.value === "number" ? input.value : 0 };
}

function EmbedInputTarget({
  node,
  action,
  readOnly,
  onChange,
}: {
  node: NodeData;
  action: Extract<Action, { type: "setEmbedInput" }>;
  readOnly: boolean;
  onChange: (action: Action) => void;
}) {
  const store = useEditor();
  const layers = embedLayers(store, node);
  const target = store.node(action.targetId);
  const embed = target?.embed;
  const rive = useRiveContents(embed?.kind === "rive" ? embed.asset : undefined);
  const spline = useSplineContents(embed?.kind === "spline" ? embed.scene : undefined);
  const { contents, error } = embed?.kind === "spline" ? spline : rive;
  if (!layers.length)
    return <p className="px-0.5 text-xs leading-4 text-text-2">No layer in this frame has a Rive or Spline embed.</p>;
  const inputs = !embed
    ? []
    : embed.kind === "spline"
      ? splineInputs(spline.contents)
      : riveInputs(embed, rive.contents);
  const input = inputs.find((entry) => entry.name === action.input);
  const options = inputs.map((entry) => ({ value: entry.name, label: `${entry.label ?? entry.name} (${entry.type})` }));
  if (!input && action.input) options.push({ value: action.input, label: action.input });
  return (
    <>
      <SelectField
        label="Embed"
        value={action.targetId}
        options={layers.map((layer) => ({ value: layer.id, label: layer.name }))}
        placeholder="Pick a layer"
        disabled={readOnly}
        onChange={(targetId) => {
          const picked = store.node(targetId)?.embed;
          const first = picked ? knownInputs(picked)[0] : undefined;
          onChange({
            type: "setEmbedInput",
            targetId,
            input: first?.name ?? action.input,
            ...(first ? defaultValue(first) : {}),
          });
        }}
      />
      <SelectField
        label={embed?.kind === "spline" ? "Variable or event" : "Input"}
        value={action.input}
        options={options}
        placeholder={error ? "The file didn't load" : contents ? "No inputs" : "Loading"}
        disabled={readOnly}
        onChange={(name) => {
          const next = inputs.find((entry) => entry.name === name);
          onChange({
            type: "setEmbedInput",
            targetId: action.targetId,
            input: name,
            ...(next ? defaultValue(next) : {}),
          });
        }}
      />
      {input?.type === "number" && (
        <NumberField
          label="Value"
          value={typeof action.value === "number" ? action.value : 0}
          step={1}
          disabled={readOnly}
          onChange={(value) => onChange({ ...action, value })}
        />
      )}
      {input?.type === "boolean" && (
        <Toggle
          label="On"
          checked={action.value === true}
          disabled={readOnly}
          onChange={(value) => onChange({ ...action, value })}
        />
      )}
      {input?.type === "text" && (
        <TextField
          label="Value"
          mono={false}
          value={typeof action.value === "string" ? action.value : ""}
          disabled={readOnly}
          onCommit={(value) => onChange({ ...action, value })}
        />
      )}
      {input?.type === "trigger" && <p className="px-0.5 text-xs leading-4 text-text-2">Fires the trigger.</p>}
      {input?.type === "event" && <p className="px-0.5 text-xs leading-4 text-text-2">Emits the scene's event.</p>}
    </>
  );
}

const POSITION_LABELS: Record<OverlayPosition, string> = {
  center: "Centered",
  topLeft: "Top left",
  topCenter: "Top center",
  topRight: "Top right",
  bottomLeft: "Bottom left",
  bottomCenter: "Bottom center",
  bottomRight: "Bottom right",
  manual: "Next to the layer",
};

function OverlayEditor({
  overlay,
  readOnly,
  onChange,
}: {
  overlay: OverlaySettings;
  readOnly: boolean;
  onChange: (overlay: OverlaySettings) => void;
}) {
  return (
    <>
      <SelectField
        label="Overlay position"
        value={overlay.position}
        options={OVERLAY_POSITIONS.map((value) => ({ value, label: POSITION_LABELS[value] }))}
        disabled={readOnly}
        onChange={(position) =>
          onChange({
            ...overlay,
            position,
            ...(position === "manual" ? { offset: overlay.offset ?? { x: 0, y: 0 } } : {}),
          })
        }
      />
      {overlay.position === "manual" && (
        <Row>
          <NumberField
            label="X"
            value={overlay.offset?.x ?? 0}
            disabled={readOnly}
            onChange={(x) => onChange({ ...overlay, offset: { x, y: overlay.offset?.y ?? 0 } })}
          />
          <NumberField
            label="Y"
            value={overlay.offset?.y ?? 0}
            disabled={readOnly}
            onChange={(y) => onChange({ ...overlay, offset: { x: overlay.offset?.x ?? 0, y } })}
          />
        </Row>
      )}
      <Toggle
        label="Close when clicking outside"
        checked={overlay.closeOnOutside}
        disabled={readOnly}
        onChange={(closeOnOutside) => onChange({ ...overlay, closeOnOutside })}
      />
      <Toggle
        label="Dim the background"
        checked={!!overlay.background}
        disabled={readOnly}
        onChange={(on) => {
          const next = { ...overlay };
          if (on) next.background = "rgb(0 0 0 / 40%)";
          else delete next.background;
          onChange(next);
        }}
      />
      {overlay.background && (
        <ColorField
          value={overlay.background}
          disabled={readOnly}
          onChange={(background) => onChange({ ...overlay, background })}
        />
      )}
    </>
  );
}

const DIRECTIONAL: TransitionType[] = ["moveIn", "moveOut", "push", "slideIn", "slideOut"];

function TransitionEditor({
  transition,
  scroll,
  readOnly,
  onChange,
}: {
  transition: Transition;
  scroll: boolean;
  readOnly: boolean;
  onChange: (transition: Transition) => void;
}) {
  // Scrolling animates or jumps; the screen transitions don't apply to it.
  const types = scroll ? (["instant", "smartAnimate"] as TransitionType[]) : [...TRANSITION_TYPES];
  const labels = scroll ? { instant: "Instant", smartAnimate: "Animate" } : TRANSITION_LABELS;
  return (
    <div className="flex flex-col gap-1.5">
      <Row className="justify-between px-0.5 pt-1">
        <span className="text-xs leading-4 text-text-2">Animation</span>
        {transition.type !== "instant" && (
          <span className="font-mono text-xs leading-4 text-text-fade">{transition.duration}ms</span>
        )}
      </Row>
      <SelectField
        label="Animation"
        value={transition.type}
        options={types.map((type) => ({ value: type, label: (labels as Record<string, string>)[type] ?? type }))}
        disabled={readOnly}
        onChange={(type) => onChange(cleanTransition({ ...transition, type }))}
      />
      {transition.type !== "instant" && (
        <Row>
          <SelectField
            label="Easing"
            className="flex-1"
            value={transition.easing}
            options={EASING_NAMES.map((easing: Easing) => ({ value: easing, label: EASING_LABELS[easing] }))}
            disabled={readOnly}
            onChange={(easing) => onChange({ ...transition, easing })}
          />
          <NumberField
            label="ms"
            className="w-[84px] shrink-0"
            min={0}
            max={10000}
            step={50}
            value={transition.duration}
            disabled={readOnly}
            onChange={(duration) => onChange({ ...transition, duration })}
          />
        </Row>
      )}
      {DIRECTIONAL.includes(transition.type) && (
        <Seg
          label="Direction"
          value={transition.direction ?? "left"}
          disabled={readOnly}
          options={DIRECTIONS.map((direction) => ({
            value: direction,
            label: `From the ${{ left: "right", right: "left", top: "bottom", bottom: "top" }[direction]}`,
            icon: <ArrowIcon direction={direction} />,
          }))}
          onChange={(direction) => onChange({ ...transition, direction })}
        />
      )}
    </div>
  );
}

/**
 * Hover and pressed states, wired through variants: picking a variant writes the "while hovering" or "while
 * pressing" interaction that changes to it, with a quick smart animate, on the main (so every instance follows) or
 * on the instance.
 */
function StatesSection({ node, readOnly }: { node: NodeData; readOnly: boolean }) {
  const store = useEditor();
  if (node.source) return null;
  const ref = node.instance?.componentId ?? (node.component ? node.id : null);
  const info = ref ? variantInfo(store.doc, ref) : null;
  if (!ref || !info || info.variants.length < 2) return null;
  const interactions = node.interactions ?? [];
  const current = (type: "hover" | "press") => {
    const found = interactions.find((interaction) => interaction.trigger.type === type);
    const action = found?.actions[0];
    return action?.type === "changeTo" ? action.variantId : "none";
  };
  const set = (type: "hover" | "press", variantId: string) => {
    const others = interactions.filter((interaction) => interaction.trigger.type !== type);
    const next =
      variantId === "none"
        ? others
        : [
            ...others,
            {
              trigger: { type },
              actions: [
                {
                  type: "changeTo",
                  variantId,
                  transition: { type: "smartAnimate", duration: 150, easing: "easeOut" },
                },
              ],
            },
          ];
    writeInteractions(store, node.id, next);
  };
  const options = [
    { value: "none", label: "None" },
    ...info.variants
      .filter((variant) => variant.ref !== ref)
      .map((variant) => ({ value: variant.ref, label: variant.name })),
  ];
  return (
    <Section title="States">
      <LabelRow label="Hover">
        <SelectField
          label="Hover state"
          value={current("hover")}
          options={options}
          disabled={readOnly}
          onChange={(v) => set("hover", v)}
        />
      </LabelRow>
      <LabelRow label="Pressed">
        <SelectField
          label="Pressed state"
          value={current("press")}
          options={options}
          disabled={readOnly}
          onChange={(v) => set("press", v)}
        />
      </LabelRow>
    </Section>
  );
}

function LabelRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2">
      <span className="text-xs leading-4 text-text-2">{label}</span>
      {children}
    </div>
  );
}

const POSITION_OPTIONS = [
  { value: "scroll", label: "Scroll with parent" },
  { value: "fixed", label: "Fixed while scrolling" },
  { value: "sticky", label: "Sticky at the top" },
] as const;

const OVERFLOW_OPTIONS = [
  { value: "none", label: "No scrolling" },
  { value: "vertical", label: "Vertical" },
  { value: "horizontal", label: "Horizontal" },
  { value: "both", label: "Both directions" },
] as const;

function ScrollSection({ node, readOnly, top }: { node: NodeData; readOnly: boolean; top: boolean }) {
  const store = useEditor();
  if (node.source) return null;
  const write = (patch: Parameters<typeof setScrollBehavior>[2]) => {
    store.edit((doc) => setScrollBehavior(doc, [node.id], patch));
    store.checkpoint();
  };
  return (
    <Section title="Scroll behaviour">
      {!top && (
        <LabelRow label="Position">
          <SelectField
            label="Position while scrolling"
            value={node.scroll?.position ?? "scroll"}
            options={POSITION_OPTIONS}
            disabled={readOnly}
            onChange={(position) => write({ position })}
          />
        </LabelRow>
      )}
      {node.type === "frame" && !top && (
        <LabelRow label="Overflow">
          <SelectField
            label="Overflow scrolling"
            value={node.scroll?.overflow ?? "none"}
            options={OVERFLOW_OPTIONS}
            disabled={readOnly}
            onChange={(overflow) => write({ overflow })}
          />
        </LabelRow>
      )}
      {top && (
        <p className="text-xs leading-4 text-text-2">
          A frame taller or wider than its device scrolls while presenting. Set layers inside it to stay fixed.
        </p>
      )}
    </Section>
  );
}

function FlowStartSection({ node, readOnly }: { node: NodeData; readOnly: boolean }) {
  const store = useEditor();
  const write = (flow: Parameters<typeof setFlowStart>[2]) => {
    store.edit((doc) => setFlowStart(doc, node.id, flow));
    store.checkpoint();
  };
  if (!node.flowStart)
    return (
      <Section
        title="Flow starting point"
        action={
          <IconAction label="Add starting point" onClick={() => write({})} disabled={readOnly}>
            <PlusIcon size={13} />
          </IconAction>
        }
      />
    );
  return (
    <Section
      title="Flow starting point"
      action={
        <IconAction label="Remove starting point" onClick={() => write(null)} disabled={readOnly}>
          <MinusIcon size={13} />
        </IconAction>
      }
    >
      <TextField
        label={<PlayIcon size={12} filled />}
        mono={false}
        value={node.flowStart.name}
        disabled={readOnly}
        onCommit={(name) => write({ name })}
      />
      <TextField
        mono={false}
        placeholder="Description"
        value={node.flowStart.description ?? ""}
        disabled={readOnly}
        onCommit={(description) => write({ description })}
      />
    </Section>
  );
}

function PresentingSection({ node, readOnly }: { node: NodeData; readOnly: boolean }) {
  const store = useEditor();
  const write = (patch: Parameters<typeof setPresentation>[2]) => {
    store.edit((doc) => setPresentation(doc, node.id, patch));
    store.checkpoint();
  };
  return (
    <Section title="Presenting">
      <LabelRow label="Device">
        <SelectField
          label="Device"
          value={node.presentation?.device ?? "none"}
          options={DEVICE_IDS.map((id: DeviceId) => ({
            value: id,
            label: id === "none" ? "None" : `${DEVICES[id].name}, ${DEVICES[id].width} by ${DEVICES[id].height}`,
          }))}
          disabled={readOnly}
          onChange={(device) => write({ device })}
        />
      </LabelRow>
      <LabelRow label="Backdrop">
        <ColorField
          value={node.presentation?.background ?? "#1D1D1D"}
          disabled={readOnly}
          onChange={(background) => write({ background })}
        />
      </LabelRow>
      <PresentButton frameId={node.id} />
    </Section>
  );
}

export function PresentButton({ frameId, label = "Present" }: { frameId?: string; label?: string }) {
  const store = useEditor();
  return (
    <button
      type="button"
      className="flex h-7 items-center justify-center gap-1.5 rounded-[8px] bg-field text-xs leading-4 text-text hover:bg-hover"
      onClick={() => present(store, frameId)}
    >
      <PlayIcon size={11} filled />
      {label}
      <span className="text-text-fade">Ctrl Alt Enter</span>
    </button>
  );
}

/** Opens the player at a frame (the selection's, else the page's first flow or frame). */
export function present(store: EditorStore, frameId?: string) {
  const start = frameId ?? startFrame(store);
  if (!start) {
    store.notify?.("Add a frame to present.");
    return;
  }
  prototypeState(store).set({ presenting: { frameId: start }, editing: null, drag: null });
}

function startFrame(store: EditorStore): string | null {
  const selected = store.view.selection[0];
  if (selected) {
    const top = store.path(selected)[0];
    if (top && store.node(top)?.type === "frame") return top;
  }
  const flows = listFlows(store.doc, store.view.pageId);
  if (flows[0]) return flows[0].id;
  return pageFrames(store, store.view.pageId)[0]?.id ?? null;
}

function FlowsSection() {
  const store = useEditor();
  const pageId = useView((view) => view.pageId);
  useView((view) => view.layoutTick);
  const flows = listFlows(store.doc, pageId);
  return (
    <Section title="Flows">
      {flows.length === 0 ? (
        <p className="text-xs leading-4 text-text-2">
          Select a top-level frame and add a flow starting point to name where a prototype begins.
        </p>
      ) : (
        flows.map((flow) => (
          <div key={flow.id} className="flex h-7 items-center gap-2 rounded-[8px] bg-field pr-1 pl-2">
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-default items-center gap-2 text-left text-xs leading-4"
              onClick={() => store.select([flow.id])}
            >
              <span className="text-accent">
                <PlayIcon size={11} filled />
              </span>
              <span className="min-w-0 flex-1 truncate text-text">{flow.name}</span>
              <span className="max-w-[90px] truncate text-text-fade">{store.node(flow.id)?.name}</span>
            </button>
            <IconAction label={`Present ${flow.name}`} onClick={() => present(store, flow.id)}>
              <PlayIcon size={12} />
            </IconAction>
          </div>
        ))
      )}
      <PresentButton />
    </Section>
  );
}
