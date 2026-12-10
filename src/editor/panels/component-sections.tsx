import { Menu } from "@base-ui/react/menu";
import {
  addComponentProperty,
  addVariant,
  addVariantProperty,
  type ComponentPropertyType,
  combineAsVariants,
  describeComponent,
  filledSlots,
  instanceCount,
  instanceProperties,
  instancesOf,
  isVirtualId,
  listComponents,
  type NodeData,
  overriddenFields,
  PATH_SEP,
  renameVariantProperty,
  resetOverrides,
  setInstanceProperty,
  setSlot,
  setVariant,
  setVariantValues,
  splitVirtualId,
  swapInstance,
  updateComponentProperty,
  variantInfo,
} from "@straye/doc";
import { cn } from "@straye/ui";
import { type ReactNode, useState } from "react";
import { detachSelection, goToMain, selectMatchingLayers } from "../component-actions";
import { CloseIcon, DotsIcon, PlusIcon } from "../icons";
import { type EditorStore, useEditor, useView } from "../store";
import { ComponentGlyph, ComponentSetGlyph, InstanceGlyph, ResetGlyph, SlotGlyph } from "./component-icons";
import { fieldClass, Row, Section, SelectField, TextField } from "./controls";
import { useInspectedSelection } from "./use-selection";

// The inspector's component sections (08 Components): the instance section (variants, properties, overrides,
// swap, reset, detach, go to main), the main component section (description, variant values, properties, add
// variant, select instances), the component set section, and a note on layers inside an instance.

const titleClass = "flex min-w-0 items-center gap-1.5 text-violet";
const actionButton =
  "flex h-7 flex-1 items-center justify-center rounded-[8px] bg-field text-[12.5px] leading-4 font-medium text-text shadow-[0_0_0_1px_var(--color-line-soft)] hover:bg-hover disabled:pointer-events-none disabled:opacity-50";

export function ComponentSections() {
  const store = useEditor();
  const selection = useInspectedSelection();
  useView((view) => view.docTick);
  if (selection.length !== 1) return null;
  const node = store.node(selection[0]);
  if (!node) return null;
  if (node.instance) return <InstanceSection node={node} />;
  if (node.component) return <MainSection node={node} />;
  if (node.componentSet) return <SetSection node={node} />;
  // A breakpoint's layers are its base design's, not a component's: breakpoint-sections.tsx covers them.
  if (node.source && !node.source.breakpoint) return <InsideInstanceSection node={node} />;
  if (node.slot) return <SlotSection node={node} />;
  return null;
}

/** "backgroundColor" as "Fill", "fontSize" as "Font size". */
export function fieldLabel(field: string): string {
  const names: Record<string, string> = {
    text: "Text",
    hidden: "Visibility",
    name: "Name",
    svg: "Vector",
    swap: "Component",
    shader: "Shader",
    "styles.backgroundColor": "Fill",
    "styles.backgroundImage": "Image fill",
    "styles.color": "Text color",
    "styles.borderRadius": "Radius",
  };
  if (names[field]) return names[field];
  const prop = field.replace(/^styles\./, "");
  const words = prop.replace(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The swap picker: every component this file can use, this file's first. */
function useComponentOptions(store: EditorStore) {
  return listComponents(store.doc).map((info) => ({
    value: info.ref,
    label: info.library ? `${info.name} (${store.doc.librariesMap.get(info.library)?.name ?? "library"})` : info.name,
  }));
}

function MoreMenu({ items }: { items: { label: string; onClick: () => void; shortcut?: string; danger?: boolean }[] }) {
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label="More"
        className="flex size-6 items-center justify-center rounded-[6px] text-text-2 outline-none hover:bg-hover hover:text-text data-[popup-open]:bg-hover"
      >
        <DotsIcon size={13} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-50 outline-none">
          <Menu.Popup className="min-w-[200px] rounded-[12px] bg-card p-[5px] shadow-popup outline-none">
            {items.map((item) => (
              <Menu.Item
                key={item.label}
                onClick={item.onClick}
                className={cn(
                  "flex h-7 cursor-default items-center justify-between gap-3 rounded-[8px] px-2.5 text-[12.5px] leading-4 outline-none select-none",
                  item.danger
                    ? "text-danger-text data-[highlighted]:bg-danger-bg"
                    : "text-text data-[highlighted]:bg-tray",
                )}
              >
                {item.label}
                {item.shortcut && <span className="text-xs text-text-fade">{item.shortcut}</span>}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function PropRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="w-[72px] shrink-0 truncate text-xs leading-4 text-text-2" title={label}>
        {label}
      </span>
      <div className="flex min-w-0 flex-1">{children}</div>
    </div>
  );
}

function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex h-4 w-7 items-center rounded-full p-0.5 transition-colors disabled:opacity-60",
        checked ? "bg-accent" : "bg-border-strong dark:bg-[#3a3a40]",
      )}
    >
      <span
        className={cn(
          "size-3 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.15)] transition-transform",
          checked && "translate-x-3",
        )}
      />
    </button>
  );
}

/** A main's display name: its set's for a variant. */
function componentName(store: EditorStore, ref: string): string {
  const info = listComponents(store.doc).find((entry) => entry.ref === ref);
  return info?.setName ?? info?.name ?? "Missing component";
}

function InstanceSection({ node }: { node: NodeData }) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const instance = node.instance;
  const options = useComponentOptions(store);
  if (!instance) return null;
  const ref = instance.componentId;
  const variants = instance.missing ? null : variantInfo(store.doc, ref);
  const properties = instance.missing ? [] : instanceProperties(store.doc, node.id);
  const edit = (fn: () => void) => {
    store.checkpoint();
    store.edit(fn);
    store.checkpoint();
  };
  const nested = isVirtualId(node.id);

  return (
    <Section
      title={
        <span className={titleClass}>
          <InstanceGlyph />
          <span className="truncate">{componentName(store, ref)}</span>
        </span>
      }
      action={
        <MoreMenu
          items={[
            { label: "Go to main component", onClick: () => goToMain(store, node.id) },
            { label: "Select matching layers", onClick: () => selectMatchingLayers(store) },
            ...(readOnly
              ? []
              : [
                  { label: "Reset all changes", onClick: () => edit(() => resetOverrides(store.doc, node.id)) },
                  ...(nested
                    ? []
                    : [{ label: "Detach instance", shortcut: "Ctrl Alt B", onClick: () => detachSelection(store) }]),
                ]),
          ]}
        />
      }
    >
      {instance.missing && (
        <p className="text-xs leading-4 text-text-fade">
          Its main component isn't in this file anymore. Detach it to keep these layers.
        </p>
      )}
      <div className="flex flex-col gap-1.5">
        {!variants && !instance.missing && (
          <PropRow label="Component">
            <SelectField
              label="Swap component"
              className="w-full"
              value={ref}
              options={options}
              disabled={readOnly}
              onChange={(next) => edit(() => swapInstance(store.doc, node.id, next))}
            />
          </PropRow>
        )}
        {variants?.properties.map((prop) => (
          <PropRow key={prop.name} label={prop.name}>
            <SelectField
              label={prop.name}
              className="w-full"
              value={variants.values[prop.name] ?? null}
              options={prop.options.map((option) => ({ value: option, label: option }))}
              disabled={readOnly}
              onChange={(value) => edit(() => setVariant(store.doc, node.id, prop.name, value))}
            />
          </PropRow>
        ))}
        {properties.map(({ property, value }) => (
          <PropRow key={property.id} label={property.name}>
            {property.type === "text" ? (
              <TextField
                className="w-full"
                mono={false}
                value={String(value)}
                disabled={readOnly}
                onCommit={(text) => edit(() => setInstanceProperty(store.doc, node.id, property.id, text))}
              />
            ) : property.type === "boolean" ? (
              <span className="flex h-7 items-center">
                <Switch
                  label={property.name}
                  checked={value === true}
                  disabled={readOnly}
                  onChange={(on) => edit(() => setInstanceProperty(store.doc, node.id, property.id, on))}
                />
              </span>
            ) : (
              <SelectField
                label={property.name}
                className="w-full"
                value={String(value)}
                options={options}
                disabled={readOnly}
                onChange={(next) => edit(() => setInstanceProperty(store.doc, node.id, property.id, next))}
              />
            )}
          </PropRow>
        ))}
      </div>
      <OverridesList node={node} />
      {!readOnly && (
        <Row className="gap-1.5 pt-0.5">
          <button type="button" className={actionButton} onClick={() => goToMain(store, node.id)}>
            Go to main
          </button>
          <button
            type="button"
            className={actionButton}
            disabled={nested}
            title={nested ? "Detach the outer instance first" : "Ctrl Alt B"}
            onClick={() => detachSelection(store)}
          >
            Detach
          </button>
        </Row>
      )}
    </Section>
  );
}

type OverrideRow = { layer: string; layerName: string; field: string; count?: number };

/** The overrides an instance (or a layer inside one) stores, one row per property, each with its reset. */
function overrideRows(store: EditorStore, node: NodeData): OverrideRow[] {
  const { instanceId, key } = isVirtualId(node.id) ? splitVirtualId(node.id) : { instanceId: node.id, key: "" };
  const raw = store.doc.rawNode(instanceId);
  if (!raw?.instance) return [];
  const rows: OverrideRow[] = [];
  if (!key) {
    // The instance's own style map: overrides of the main's root, apart from where the instance sits.
    const placement = new Set([
      "position",
      "left",
      "top",
      "right",
      "bottom",
      "inset",
      "flexGrow",
      "flexShrink",
      "flexBasis",
      "flex",
      "alignSelf",
      "order",
      "zIndex",
    ]);
    for (const prop of Object.keys(raw.styles))
      if (!placement.has(prop)) rows.push({ layer: instanceId, layerName: raw.name, field: `styles.${prop}` });
    if (raw.shader || raw.instance.noShader) rows.push({ layer: instanceId, layerName: raw.name, field: "shader" });
  }
  for (const [path, override] of Object.entries(raw.instance.overrides)) {
    if (key && path !== key && !path.startsWith(`${key}${PATH_SEP}`)) continue;
    const layer = `${instanceId}${PATH_SEP}${path}`;
    const name = store.node(layer)?.name;
    if (!name) continue; // A layer the main no longer has: its override is inert.
    for (const field of overriddenFields(override)) rows.push({ layer, layerName: name, field });
  }
  // Slots the instance filled with its own layers: resetting one clears them.
  for (const [path, count] of filledSlots(store.doc, instanceId)) {
    if (key && path !== key && !path.startsWith(`${key}${PATH_SEP}`)) continue;
    const layer = `${instanceId}${PATH_SEP}${path}`;
    const name = store.node(layer)?.name;
    if (name) rows.push({ layer, layerName: name, field: "slot", count });
  }
  return rows;
}

function OverridesList({ node }: { node: NodeData }) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const rows = overrideRows(store, node);
  if (!rows.length) return null;
  const reset = (layer?: string, field?: string) => {
    store.checkpoint();
    store.edit((doc) => resetOverrides(doc, layer ?? node.id, field));
    store.checkpoint();
  };
  return (
    <div className="flex flex-col gap-0.5 pt-1">
      <div className="flex h-6 items-center justify-between">
        <span className="text-xs leading-4 font-semibold text-text">Overrides</span>
        {!readOnly && (
          <button type="button" className="text-xs leading-4 text-accent-text hover:underline" onClick={() => reset()}>
            Reset all
          </button>
        )}
      </div>
      {rows.map((row) => (
        <div key={`${row.layer}|${row.field}`} className="flex h-[26px] items-center gap-2">
          <span className="size-1.5 shrink-0 rounded-full bg-violet" />
          <span className="min-w-0 flex-1 truncate text-xs leading-4 text-text">{row.layerName}</span>
          <span className="shrink-0 text-xs leading-4 text-text-fade">
            {row.count ? `Slot, ${row.count} ${row.count === 1 ? "layer" : "layers"}` : fieldLabel(row.field)}
          </span>
          {!readOnly && (
            <button
              type="button"
              aria-label={`Reset ${fieldLabel(row.field)} on ${row.layerName}`}
              title="Reset"
              onClick={() => reset(row.layer, row.field)}
              className="flex size-5 shrink-0 items-center justify-center rounded-[5px] text-text-2 hover:bg-hover hover:text-text"
            >
              <ResetGlyph />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function DescriptionField({ id, value }: { id: string; value: string }) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <textarea
      aria-label="Description"
      rows={2}
      disabled={readOnly}
      value={draft ?? value}
      placeholder={readOnly ? "No description" : "Describe when to use it"}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onKeyDown={(event) => event.stopPropagation()}
      onBlur={(event) => {
        const text = event.currentTarget.value;
        setDraft(null);
        if (text !== value) store.edit((doc) => describeComponent(doc, id, text));
      }}
      className={cn(fieldClass, "h-auto min-h-11 resize-none py-[7px] text-xs leading-4 placeholder:text-text-3")}
    />
  );
}

const TYPE_LABEL: Record<ComponentPropertyType, string> = { text: "Text", boolean: "Bool", instance: "Swap" };

function MainSection({ node }: { node: NodeData }) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  // A paged file counts the other pages' instances from their meta.
  const count = instanceCount(store.doc, node.id);
  const parent = node.parentId ? store.node(node.parentId) : null;
  const inSet = !!parent?.componentSet;
  const values = node.component?.variant ?? {};
  const properties = node.component?.properties ?? [];
  const edit = <T,>(fn: () => T) => {
    store.checkpoint();
    const out = store.edit(fn);
    store.checkpoint();
    return out;
  };
  const layers = store.doc
    .rawSubtreeIds(node.id)
    .slice(1)
    .map((id) => store.doc.rawNode(id))
    .filter((layer): layer is NodeData => !!layer);
  const candidates: Record<ComponentPropertyType, NodeData[]> = {
    text: layers.filter((layer) => layer.type === "text"),
    boolean: layers,
    instance: layers.filter((layer) => layer.instance),
  };

  return (
    <Section
      title={
        <span className={titleClass}>
          <ComponentGlyph />
          <span className="truncate">Main component</span>
        </span>
      }
      action={
        <span className="text-xs leading-4 text-text-fade">{count === 1 ? "1 instance" : `${count} instances`}</span>
      }
    >
      <DescriptionField id={node.id} value={node.component?.description ?? ""} />
      {inSet && (
        <div className="flex flex-col gap-1.5">
          {Object.entries(values).map(([prop, value]) => (
            <PropRow key={prop} label={prop}>
              <TextField
                className="w-full"
                mono={false}
                value={value}
                disabled={readOnly}
                onCommit={(text) =>
                  text.trim() && edit(() => setVariantValues(store.doc, node.id, { ...values, [prop]: text.trim() }))
                }
              />
            </PropRow>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-0.5 pt-1">
        <div className="flex h-6 items-center justify-between">
          <span className="text-xs leading-4 font-semibold text-text">Properties</span>
          {!readOnly && (
            <Menu.Root>
              <Menu.Trigger
                aria-label="Add property"
                className="flex size-6 items-center justify-center rounded-[6px] text-text-2 outline-none hover:bg-hover hover:text-text"
              >
                <PlusIcon size={12} />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-50 outline-none">
                  <Menu.Popup className="max-h-[360px] min-w-[220px] overflow-y-auto rounded-[12px] bg-card p-[5px] shadow-popup outline-none">
                    {(["text", "boolean", "instance"] as const).map((type) => (
                      <div key={type}>
                        <div className="px-2.5 pt-1.5 pb-1 text-[11px] leading-[14px] font-semibold tracking-[0.02em] text-text-fade uppercase">
                          {type === "text" ? "Text of" : type === "boolean" ? "Show or hide" : "Swap"}
                        </div>
                        {candidates[type].length === 0 && (
                          <div className="px-2.5 pb-1.5 text-xs text-text-3">
                            {type === "instance" ? "No nested instances" : "No text layers"}
                          </div>
                        )}
                        {candidates[type].map((layer) => (
                          <Menu.Item
                            key={layer.id}
                            onClick={() =>
                              edit(() =>
                                addComponentProperty(store.doc, node.id, {
                                  name: uniqueName(
                                    layer.name,
                                    properties.map((prop) => prop.name),
                                    type,
                                  ),
                                  type,
                                  targets: [layer.id],
                                }),
                              )
                            }
                            className="flex h-7 cursor-default items-center rounded-[8px] px-2.5 text-[12.5px] leading-4 text-text outline-none select-none data-[highlighted]:bg-tray"
                          >
                            <span className="truncate">{layer.name}</span>
                          </Menu.Item>
                        ))}
                      </div>
                    ))}
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          )}
        </div>
        {properties.length === 0 && (
          <span className="text-xs leading-4 text-text-3">None yet. Add one to let instances change a layer.</span>
        )}
        {properties.map((property) => (
          <div key={property.id} className="group flex h-[26px] items-center gap-2">
            <span className="w-9 shrink-0 font-mono text-[11px] leading-[14px] text-text-fade">
              {TYPE_LABEL[property.type]}
            </span>
            <TextField
              className="h-6 flex-1 bg-transparent px-1 dark:bg-transparent"
              mono={false}
              value={property.name}
              disabled={readOnly}
              onCommit={(name) =>
                name.trim() && edit(() => updateComponentProperty(store.doc, node.id, property.id, { name }))
              }
            />
            <span className="max-w-[72px] shrink-0 truncate text-xs leading-4 text-text-3">
              {property.targets.map((target) => store.node(target)?.name ?? "Missing").join(", ")}
            </span>
            {!readOnly && (
              <button
                type="button"
                aria-label={`Remove ${property.name}`}
                onClick={() => edit(() => updateComponentProperty(store.doc, node.id, property.id, null))}
                className="invisible flex size-5 items-center justify-center rounded-[5px] text-text-2 group-hover:visible hover:bg-hover"
              >
                <CloseIcon size={10} />
              </button>
            )}
          </div>
        ))}
      </div>
      {!readOnly && (
        <Row className="gap-1.5 pt-0.5">
          <button
            type="button"
            className={actionButton}
            onClick={() => {
              const added = edit(() => {
                const setId = inSet && node.parentId ? node.parentId : combineAsVariants(store.doc, [node.id]);
                return addVariant(store.doc, inSet ? node.id : setId);
              });
              if (added) store.select([added]);
            }}
          >
            Add variant
          </button>
          <button
            type="button"
            className={actionButton}
            disabled={count === 0}
            onClick={() => {
              const all = instancesOf(store.doc, node.id);
              const here = all.filter((id) => store.node(id)?.pageId === store.view.pageId);
              store.select(here);
              const elsewhere = Math.max(count, all.length) - here.length;
              if (elsewhere > 0) store.notify?.(`${elsewhere} more on other pages`);
            }}
          >
            Select instances
          </button>
        </Row>
      )}
    </Section>
  );
}

function uniqueName(base: string, taken: string[], type: ComponentPropertyType): string {
  const root = type === "boolean" ? `Show ${base}` : base;
  let name = root;
  let n = 2;
  while (taken.includes(name)) name = `${root} ${n++}`;
  return name;
}

function SetSection({ node }: { node: NodeData }) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const variants = store.doc.rawChildIds(node.id).filter((id) => store.doc.rawNode(id)?.component);
  const info = variants[0] ? variantInfo(store.doc, variants[0]) : null;
  const edit = <T,>(fn: () => T) => {
    store.checkpoint();
    try {
      return store.edit(fn);
    } catch (error) {
      store.onError?.(error);
      return undefined;
    } finally {
      store.checkpoint();
    }
  };
  return (
    <Section
      title={
        <span className={titleClass}>
          <ComponentSetGlyph />
          <span className="truncate">Component set</span>
        </span>
      }
      action={
        <span className="text-xs leading-4 text-text-fade">
          {variants.length === 1 ? "1 variant" : `${variants.length} variants`}
        </span>
      }
    >
      <DescriptionField id={node.id} value={node.componentSet?.description ?? ""} />
      {info?.properties.map((prop) => (
        <div key={prop.name} className="flex min-w-0 items-center gap-2">
          <TextField
            className="h-7 w-[96px] shrink-0"
            mono={false}
            value={prop.name}
            disabled={readOnly}
            onCommit={(name) => edit(() => renameVariantProperty(store.doc, node.id, prop.name, name))}
          />
          <span className="min-w-0 flex-1 truncate text-xs leading-4 text-text" title={prop.options.join(", ")}>
            {prop.options.join(", ")}
          </span>
        </div>
      ))}
      {!readOnly && (
        <Row className="gap-1.5 pt-0.5">
          <button
            type="button"
            className={actionButton}
            onClick={() => {
              const added = edit(() => addVariant(store.doc, node.id));
              if (added) store.select([added]);
            }}
          >
            Add variant
          </button>
          <button
            type="button"
            className={actionButton}
            title="Adds a variant property to every variant, set to Default"
            onClick={() => edit(() => addVariantProperty(store.doc, node.id))}
          >
            Add property
          </button>
        </Row>
      )}
    </Section>
  );
}

function InsideInstanceSection({ node }: { node: NodeData }) {
  const store = useEditor();
  const owner = node.source ? store.node(node.source.instanceId) : null;
  return (
    <Section
      title={
        <span className={titleClass}>
          <InstanceGlyph />
          <span className="truncate">In {owner?.name ?? "an instance"}</span>
        </span>
      }
      action={
        <button
          type="button"
          className="text-xs leading-4 text-accent-text hover:underline"
          onClick={() => goToMain(store, node.id)}
        >
          Go to main
        </button>
      }
    >
      <p className="text-xs leading-4 text-text-fade">
        {node.slot
          ? "A slot: drop, paste or draw layers here to put this instance's own content in it."
          : "Changes here are overrides on this instance. Its structure comes from the main."}
      </p>
      <OverridesList node={node} />
    </Section>
  );
}

/** A slot in a main (08 Components, "Slots"): its name, how many instances filled it, and the way back. */
function SlotSection({ node }: { node: NodeData }) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const main = store.ancestors(node.id).find((id) => store.node(id)?.component);
  const filledIn = main
    ? instancesOf(store.doc, main).filter((inst) => filledSlots(store.doc, inst).has(node.id)).length
    : 0;
  const edit = (fn: () => void) => {
    store.checkpoint();
    store.edit(fn);
    store.checkpoint();
  };
  return (
    <Section
      title={
        <span className={titleClass}>
          <SlotGlyph />
          <span className="truncate">Slot</span>
        </span>
      }
      action={
        <span className="text-xs leading-4 text-text-fade">
          {filledIn === 0
            ? "Not filled yet"
            : filledIn === 1
              ? "Filled in 1 instance"
              : `Filled in ${filledIn} instances`}
        </span>
      }
    >
      <PropRow label="Name">
        <TextField
          className="w-full"
          mono={false}
          value={node.slot?.name ?? ""}
          disabled={readOnly}
          onCommit={(name) => name.trim() && edit(() => setSlot(store.doc, [node.id], { name }))}
        />
      </PropRow>
      <p className="text-xs leading-4 text-text-fade">
        Instances can put their own layers here. Its children show until they do. In code it is the{" "}
        {slotPropName(node.slot?.name ?? "")} prop.
      </p>
      {!readOnly && (
        <Row className="pt-0.5">
          <button
            type="button"
            className={actionButton}
            onClick={() => edit(() => setSlot(store.doc, [node.id], null))}
          >
            Make a plain frame
          </button>
        </Row>
      )}
    </Section>
  );
}

/** The prop a slot becomes in code (component-code.ts names it the same way). */
function slotPropName(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "children";
  const pascal = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}
