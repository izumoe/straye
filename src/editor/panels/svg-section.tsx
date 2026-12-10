import { cloneVectorNetwork, findEnclosedFaces, setSvgPathAttrs, svgPaths } from "@straye/doc";
import { MinusIcon } from "../icons";
import { useView } from "../store";
import { canSplitSvg, enterPathEdit, isEditableVector, splitSvgSelection } from "../tools/path-tools";
import { ColorField } from "./color-picker";
import { EmptySection, IconAction, NumberField, Row, Section } from "./controls";
import { common, useSelection } from "./use-selection";

// The "Shape" sections for SVGs: the fill and stroke of the paths inside, written as SVG attributes so the
// markup stays a plain, portable SVG. Box fills, borders and shadows on the SVG node itself stay in Fill and the
// other sections.

const isPaint = (value: string | undefined) => !!value && value !== "none";

export function SvgPaintSection() {
  const { store, nodes, readOnly } = useSelection();
  const pathEditId = useView((view) => view.pathEdit?.id ?? null);
  if (!nodes.length || !nodes.every((node) => node.type === "svg" && node.svg)) return null;
  const parsed = new Map(nodes.map((node) => [node.id, node.vector ? [] : svgPaths(node.svg ?? "")]));
  const hasPaths = nodes.every((node) => (parsed.get(node.id)?.length ?? 0) > 0 || Boolean(node.vector));
  const single = nodes.length === 1 ? nodes[0] : undefined;
  const canEditVector = Boolean(!readOnly && single && isEditableVector(store, single.id));
  const editing = Boolean(single && pathEditId === single.id);
  const canSplit = Boolean(!readOnly && single && canSplitSvg(store));
  if (!hasPaths && !canSplit) return null;
  const first = (id: string) => parsed.get(id)?.[0]?.attrs ?? {};
  const fill = common(nodes, (node) =>
    node.vector ? (node.vector.regions[0]?.fill ?? "none") : (first(node.id).fill ?? "#000000"),
  );
  const stroke = common(nodes, (node) =>
    node.vector ? (node.vector.stroke ?? "none") : (first(node.id).stroke ?? "none"),
  );
  const width = common(nodes, (node) =>
    node.vector ? (node.vector.strokeWidth ?? 1.5) : Number.parseFloat(first(node.id)["stroke-width"] ?? "1"),
  );

  /** Writes attributes on every path or VectorNetwork of every selected SVG. */
  const setAll = (attrs: Record<string, string | null>) => {
    store.edit((doc) => {
      for (const node of nodes) {
        const cur = store.node(node.id);
        if (cur?.vector) {
          const next = cloneVectorNetwork(cur.vector);
          if ("fill" in attrs) {
            const val = attrs.fill;
            if (!val || val === "none") next.regions = [];
            else if (next.regions.length === 0) {
              next.regions = findEnclosedFaces(next).map((face, idx) => ({
                id: `r${idx + 1}`,
                loops: [face.loop],
                fill: val,
              }));
            } else {
              next.regions = next.regions.map((region) => ({ ...region, fill: val }));
            }
          }
          if ("stroke" in attrs) {
            if (!attrs.stroke || attrs.stroke === "none") delete next.stroke;
            else next.stroke = attrs.stroke;
          }
          if ("stroke-width" in attrs) {
            const parsed = Number.parseFloat(attrs["stroke-width"] ?? "");
            if (Number.isFinite(parsed) && parsed > 0) next.strokeWidth = parsed;
            else if (attrs["stroke-width"] === null) delete next.strokeWidth;
          }
          doc.setVectorNetwork(node.id, next, { refit: false });
          continue;
        }
        let markup = cur?.svg ?? "";
        svgPaths(markup).forEach((_, index) => {
          markup = setSvgPathAttrs(markup, index, attrs);
        });
        doc.setSvg(node.id, markup);
      }
    });
    if (attrs.fill && attrs.fill !== "none" && store.view.pathEdit && pathEditId === single?.id) {
      store.set({ pathEdit: { ...store.view.pathEdit, paintColor: attrs.fill } });
    }
  };

  return (
    <>
      {(canEditVector || canSplit) && single && (
        <div className="flex items-center gap-1.5 px-3.5 py-2.5 shadow-[inset_0_-1px_0_var(--color-border)]">
          {canEditVector && (
            <button
              type="button"
              onClick={() => (editing ? store.set({ pathEdit: null, tool: "move" }) : enterPathEdit(store, single.id))}
              className="flex h-7 flex-1 items-center justify-center rounded-[8px] bg-field text-[12.5px] leading-4 font-medium text-text hover:bg-hover"
            >
              {editing ? "Done editing vector" : "Edit vector"}
            </button>
          )}
          {canSplit && (
            <button
              type="button"
              title="Split SVG shapes and subpaths into separate path layers"
              onClick={() => splitSvgSelection(store)}
              className={`flex h-7 items-center justify-center rounded-[8px] bg-field text-[12.5px] leading-4 font-medium text-text hover:bg-hover ${
                canEditVector ? "shrink-0 px-2.5" : "flex-1"
              }`}
            >
              {canEditVector ? "Split" : "Split into paths"}
            </button>
          )}
        </div>
      )}
      {hasPaths && (
        <>
          {isPaint(fill ?? undefined) ? (
            <Section
              title="SVG fill"
              action={
                <IconAction label="Remove SVG fill" onClick={() => setAll({ fill: "none" })} disabled={readOnly}>
                  <MinusIcon size={13} />
                </IconAction>
              }
            >
              <ColorField value={fill ?? "#000000"} disabled={readOnly} onChange={(value) => setAll({ fill: value })} />
            </Section>
          ) : (
            <EmptySection label="SVG fill" onAdd={() => setAll({ fill: "#D9D9D9" })} disabled={readOnly} />
          )}
          {isPaint(stroke ?? undefined) ? (
            <Section
              title="Stroke"
              action={
                <IconAction
                  label="Remove stroke"
                  onClick={() => setAll({ stroke: null, "stroke-width": null })}
                  disabled={readOnly}
                >
                  <MinusIcon size={13} />
                </IconAction>
              }
            >
              <Row>
                <div className="min-w-0 flex-1">
                  <ColorField
                    value={stroke ?? "#000000"}
                    disabled={readOnly}
                    onChange={(value) => setAll({ stroke: value })}
                  />
                </div>
                <NumberField
                  className="w-[72px] shrink-0"
                  title="Stroke width"
                  label="W"
                  value={width}
                  min={0}
                  step={0.5}
                  placeholder="Mixed"
                  disabled={readOnly}
                  onChange={(value) => setAll({ "stroke-width": String(value) })}
                />
              </Row>
            </Section>
          ) : (
            <EmptySection
              label="Stroke"
              onAdd={() => setAll({ stroke: "#000000", "stroke-width": "1" })}
              disabled={readOnly}
            />
          )}
        </>
      )}
    </>
  );
}
