import { type Anchor, paths as P, px, type SubPath, splitSvgToPaths, svgPaths, type Vec } from "@straye/doc";
import { contentOrigin } from "../canvas/layout";
import type { EditorStore, PathEditMode, PointRef } from "../store";
import {
  applyMatrix,
  invertMatrix,
  isEditableVector,
  type Matrix,
  type PathModel,
  readPathModels,
  worldToClient,
} from "./path-models";

export function enterPathEdit(store: EditorStore, id: string): boolean {
  // A boolean group's path is worked out from its children: Enter selects them instead.
  if (!isEditableVector(store, id) || store.view.readOnly) return false;
  store.select([id]);
  store.set({ pathEdit: { id, selected: [], mode: "move", marquee: null }, tool: "move", editingText: null });
  return true;
}

function mapWorldAnchors(anchors: Anchor[], inverse: Matrix, store: EditorStore): Anchor[] {
  const toLocal = (p: Vec) => applyMatrix(inverse, worldToClient(store, p));
  return anchors.map((anchor): Anchor => {
    const out: Anchor = toLocal(anchor);
    if (anchor.in) out.in = toLocal(anchor.in);
    if (anchor.out) out.out = toLocal(anchor.out);
    return out;
  });
}

function readTargetPath(
  store: EditorStore,
  id: string,
  pathIndex: number,
  worldAnchors: Anchor[],
): { model: PathModel; anchors: Anchor[] } | null {
  const model = readPathModels(store, id).find((m) => m.index === pathIndex);
  const inverse = model ? invertMatrix(model.matrix) : null;
  if (!model || !inverse) return null;
  return { model, anchors: mapWorldAnchors(worldAnchors, inverse, store) };
}

function commitToExistingPath(
  store: EditorStore,
  id: string,
  pathIndex: number,
  subpaths: SubPath[],
  editAfter: boolean,
): string {
  store.checkpoint();
  store.edit((doc) => doc.setPathData(id, pathIndex, P.serializePath(subpaths)));
  store.checkpoint();
  store.select([id]);
  store.set({
    ...(editAfter || store.view.tool === "pen" ? { tool: "move" } : {}),
    pathEdit: editAfter ? { id, selected: [], mode: "move", marquee: null, hover: null } : null,
  });
  return id;
}

function exitPenWithoutCommit(store: EditorStore) {
  store.set({
    ...(store.view.tool === "pen" ? { tool: "move" } : {}),
    pathEdit: null,
  });
}

/**
 * Commits an active pen draft (appending a subpath, continuing an open subpath, or creating a new SVG), clears `pen`
 * state, and optionally enters vector edit mode on the resulting SVG node.
 */
export function finishPenDraft(store: EditorStore, closed: boolean, options?: { editAfter?: boolean }): string | null {
  const draft = store.view.pen;
  const editAfter = options?.editAfter ?? true;
  store.set({ pen: null, penEnd: null });

  if (draft?.continues) {
    const continues = draft.continues;
    if (draft.anchors.length <= continues.count && !closed) {
      if (!editAfter) exitPenWithoutCommit(store);
      return null;
    }
    const target = readTargetPath(store, continues.id, continues.path, draft.anchors);
    if (!target) return null;
    const attachSame =
      draft.attachTo &&
      draft.attachTo.id === continues.id &&
      draft.attachTo.path === continues.path &&
      draft.attachTo.isOpenEnd
        ? draft.attachTo
        : null;
    let closePath = closed;
    let contAnchors = target.anchors;
    if (attachSame && attachSame.sub === continues.sub && contAnchors.length > continues.count) {
      const last = contAnchors[contAnchors.length - 1] as Anchor;
      const head = contAnchors[0] as Anchor;
      if (last.in) contAnchors[0] = { ...head, in: { ...last.in } };
      contAnchors = contAnchors.slice(0, -1);
      closePath = true;
    }
    let subpaths = P.continueSubPath(target.model.subpaths, continues.sub, contAnchors, continues.fromStart, closePath);
    if (attachSame && attachSame.sub !== continues.sub && !closePath) {
      const cont = subpaths[continues.sub];
      if (cont) {
        const drawn = continues.fromStart ? P.reverseSubPath(cont).anchors : cont.anchors;
        subpaths = P.attachToSubPath(subpaths, attachSame.sub, drawn, attachSame.fromStart);
        subpaths.splice(continues.sub, 1);
      }
    }
    return commitToExistingPath(store, continues.id, continues.path, subpaths, editAfter);
  }

  if (draft?.attachTo) {
    const attach = draft.attachTo;
    if (draft.anchors.length < 2) {
      if (!editAfter) exitPenWithoutCommit(store);
      return null;
    }
    const target = readTargetPath(store, attach.id, attach.path, draft.anchors);
    if (!target) return null;
    const subpaths: SubPath[] = attach.isOpenEnd
      ? P.attachToSubPath(target.model.subpaths, attach.sub, target.anchors, attach.fromStart)
      : [...target.model.subpaths, { anchors: target.anchors, closed }];
    return commitToExistingPath(store, attach.id, attach.path, subpaths, editAfter);
  }

  if (draft?.appendTo) {
    const append = draft.appendTo;
    if (draft.anchors.length < 2) {
      if (!editAfter) exitPenWithoutCommit(store);
      return null;
    }
    const target = readTargetPath(store, append.id, append.path, draft.anchors);
    if (!target) return null;
    const subpaths: SubPath[] = [...target.model.subpaths, { anchors: target.anchors, closed }];
    return commitToExistingPath(store, append.id, append.path, subpaths, editAfter);
  }

  if (!draft || draft.anchors.length < 2) {
    if (!editAfter && store.view.pathEdit) exitPenWithoutCommit(store);
    return null;
  }

  let origin = { x: 0, y: 0 };
  if (draft.container) {
    const content = contentOrigin(store, draft.container);
    if (content) origin = content;
  }
  const d = P.serializePath(P.translatePaths([{ anchors: draft.anchors, closed }], -origin.x, -origin.y));
  store.checkpoint();
  const id = store.edit((doc) =>
    doc.createPath(
      d,
      { parentId: draft.container, pageId: store.view.pageId },
      { style: { stroke: "#000000", strokeWidth: 1.5 } },
    ),
  );
  store.checkpoint();
  if (!id) return null;
  if (editAfter) enterPathEdit(store, id);
  else {
    exitPenWithoutCommit(store);
    store.select([id]);
  }
  return id;
}

export function setPathEditMode(store: EditorStore, mode: PathEditMode) {
  const edit = store.view.pathEdit;
  if (!edit) return;
  store.set({ tool: "move", pen: null, pathEdit: { ...edit, mode, marquee: null, hover: null, hoverFace: null } });
}

export function smoothSelectedPoints(store: EditorStore) {
  const edit = store.view.pathEdit;
  if (!edit?.selected.length) return;
  const node = store.node(edit.id);
  if (!node?.svg) return;
  const paths = svgPaths(node.svg);
  store.checkpoint();
  store.edit((doc) => {
    for (const [index, entry] of paths.entries()) {
      const refs = edit.selected.filter((ref) => ref.path === index);
      if (!refs.length) continue;
      let subpaths = P.parsePath(entry.d);
      for (const ref of refs) subpaths = P.toggleSmooth(subpaths, ref.sub, ref.anchor);
      doc.setPathData(edit.id, index, P.serializePath(subpaths), { refit: false });
    }
    doc.refitPaths(edit.id);
  });
  store.checkpoint();
}

export function reverseEditedPath(store: EditorStore) {
  const edit = store.view.pathEdit;
  if (!edit) return;
  const node = store.node(edit.id);
  if (!node?.svg) return;
  const paths = svgPaths(node.svg);
  store.checkpoint();
  store.edit((doc) => {
    for (const [index, entry] of paths.entries()) {
      const subpaths = P.parsePath(entry.d);
      const selectedSubs = new Set(edit.selected.filter((ref) => ref.path === index).map((ref) => ref.sub));
      if (edit.selected.length && !selectedSubs.size) continue;
      const next = subpaths.map((sub, s) => (!selectedSubs.size || selectedSubs.has(s) ? P.reverseSubPath(sub) : sub));
      doc.setPathData(edit.id, index, P.serializePath(next), { refit: false });
    }
  });
  store.checkpoint();
  store.set({ pathEdit: { ...edit, selected: [] } });
}

export function canJoinSelected(store: EditorStore): boolean {
  const edit = store.view.pathEdit;
  if (edit?.selected.length !== 2) return false;
  const [a, b] = edit.selected as [PointRef, PointRef];
  if (a.path !== b.path) return false;
  const node = store.node(edit.id);
  const entry = node?.svg ? svgPaths(node.svg)[a.path] : undefined;
  if (!entry) return false;
  const subpaths = P.parsePath(entry.d);
  const subA = subpaths[a.sub];
  const subB = subpaths[b.sub];
  if (!subA || !subB || subA.closed || subB.closed) return false;
  if (subA.anchors.length < 2 || subB.anchors.length < 2) return false;
  const aEnd = a.anchor === 0 || a.anchor === subA.anchors.length - 1;
  const bEnd = b.anchor === 0 || b.anchor === subB.anchors.length - 1;
  if (!aEnd || !bEnd) return false;
  return a.sub !== b.sub || a.anchor !== b.anchor;
}

export function joinSelectedPoints(store: EditorStore): boolean {
  if (!canJoinSelected(store)) return false;
  const edit = store.view.pathEdit;
  if (!edit) return false;
  const [a, b] = edit.selected as [PointRef, PointRef];
  const node = store.node(edit.id);
  const entry = node?.svg ? svgPaths(node.svg)[a.path] : undefined;
  if (!entry) return false;
  const next = P.joinSubPaths(
    P.parsePath(entry.d),
    { path: a.sub, anchor: a.anchor },
    { path: b.sub, anchor: b.anchor },
  );
  store.checkpoint();
  store.edit((doc) => {
    doc.setPathData(edit.id, a.path, P.serializePath(next), { refit: false });
    doc.refitPaths(edit.id);
  });
  store.checkpoint();
  store.set({ pathEdit: { ...edit, selected: [] } });
  return true;
}

function splittableSvg(store: EditorStore) {
  if (store.view.readOnly || store.view.selection.length !== 1) return null;
  const id = store.view.selection[0];
  const node = id ? store.node(id) : undefined;
  if (node?.type !== "svg" || node.boolean || node.source || !node.svg || store.isLocked(node.id)) return null;
  const rect = store.rect(node.id);
  const width = px(node.styles.width) ?? rect?.width ?? 100;
  const height = px(node.styles.height) ?? rect?.height ?? 100;
  const pieces = splitSvgToPaths(node.svg, width, height);
  return pieces.length > 1 ? { node, width, height, pieces } : null;
}

export function canSplitSvg(store: EditorStore): boolean {
  return splittableSvg(store) !== null;
}

export function splitSvgSelection(store: EditorStore): boolean {
  const target = splittableSvg(store);
  if (!target) return false;
  const { node, width, height, pieces } = target;
  const siblingIndex = store.childIds(node.parentId, node.pageId).indexOf(node.id);
  store.checkpoint();
  let frameId = "";
  store.edit((doc) => {
    frameId = doc.createNode(
      {
        type: "frame",
        name: node.name,
        styles: { ...node.styles, width, height },
        ...(node.transform ? { transform: node.transform } : {}),
        ...(node.constraints ? { constraints: node.constraints } : {}),
      },
      { parentId: node.parentId, pageId: node.pageId, ...(siblingIndex >= 0 ? { index: siblingIndex } : {}) },
    );
    pieces.forEach((piece, i) => {
      doc.createNode(
        {
          type: "svg",
          name: piece.name ?? `Path ${i + 1}`,
          svg: piece.svg,
          styles: {
            position: "absolute",
            left: piece.box.x,
            top: piece.box.y,
            width: piece.box.width,
            height: piece.box.height,
          },
        },
        { parentId: frameId, pageId: node.pageId },
      );
    });
    doc.deleteNodes([node.id]);
  });
  store.checkpoint();
  if (!frameId) return false;
  const expanded = new Set(store.view.expanded);
  expanded.add(frameId);
  store.set({ pathEdit: null, tool: "move", expanded });
  store.select([frameId]);
  return true;
}
