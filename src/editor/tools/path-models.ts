import { type Anchor, paths as P, type SubPath, svgPaths, type Vec } from "@straye/doc";
import type { EditorStore, PointRef } from "../store";

export const HIT = 7;
export const CLOSE_HIT = 9;
export const DRAG = 3;

export type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };

export type PathModel = { index: number; subpaths: SubPath[]; matrix: Matrix };

export type SnapTarget = {
  client: Vec;
  samePath: boolean;
  sub: number;
  anchor: number;
  isOpenEnd: boolean;
  anchorsLength: number;
};

export type VectorAnchorMatch = {
  id: string;
  path: number;
  sub: number;
  anchor: number;
  isOpenEnd: boolean;
  fromStart: boolean;
  world: Vec;
};

/** An open path's end the pen can carry on from: which path, and the subpath's anchors in world coordinates. */
export type OpenEnd = { id: string; path: number; sub: number; fromStart: boolean; anchors: Anchor[]; at: Vec };

export const sameRef = (a: PointRef, b: PointRef) => a.path === b.path && a.sub === b.sub && a.anchor === b.anchor;

export const refKey = (ref: PointRef) => `${ref.path}:${ref.sub}:${ref.anchor}`;

export const applyMatrix = (m: Matrix, p: Vec): Vec => ({
  x: m.a * p.x + m.c * p.y + m.e,
  y: m.b * p.x + m.d * p.y + m.f,
});

export function invertMatrix(m: Matrix): Matrix | null {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) return null;
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

/** A vector (no translation) through a matrix: for turning a screen drag into a path-space drag. */
export const applyVector = (m: Matrix, v: Vec): Vec => ({ x: m.a * v.x + m.c * v.y, y: m.b * v.x + m.d * v.y });

export function worldToScreen(store: EditorStore, p: Vec): Vec {
  const { camera } = store.view;
  return { x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y };
}

export function worldToClient(store: EditorStore, p: Vec): Vec {
  const origin = store.viewportOrigin();
  const screen = worldToScreen(store, p);
  return { x: screen.x + origin.left, y: screen.y + origin.top };
}

export function clientToScreen(store: EditorStore, client: Vec): Vec {
  const origin = store.viewportOrigin();
  return { x: client.x - origin.left, y: client.y - origin.top };
}

export function isEditableVector(store: EditorStore, id: string | null | undefined): boolean {
  if (!id || store.isLocked(id)) return false;
  const node = store.node(id);
  return Boolean(
    node?.type === "svg" && !node.boolean && !node.hidden && (node.vector || (node.svg && svgPaths(node.svg).length)),
  );
}

/** The SVG node's paths, parsed, each with its user-units-to-client matrix. */
export function readPathModels(store: EditorStore, id: string): PathModel[] {
  const node = store.node(id);
  const element = store.elements.get(id);
  if (!node?.svg || !element) return [];
  const elements = Array.from(element.querySelectorAll("path"));
  return svgPaths(node.svg).flatMap((path, index) => {
    const el = elements[index];
    const ctm = el?.getScreenCTM?.();
    if (!ctm) return [];
    return [
      {
        index,
        subpaths: P.parsePath(path.d),
        matrix: { a: ctm.a, b: ctm.b, c: ctm.c, d: ctm.d, e: ctm.e, f: ctm.f },
      },
    ];
  });
}

/** Anchors whose control points show: the selected ones and their neighbours. */
export function handleAnchors(models: PathModel[], selected: PointRef[]): PointRef[] {
  const out: PointRef[] = [];
  const seen = new Set<string>();
  const add = (ref: PointRef) => {
    const key = refKey(ref);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(ref);
    }
  };
  for (const ref of selected) {
    const sub = models.find((model) => model.index === ref.path)?.subpaths[ref.sub];
    if (!sub) continue;
    const count = sub.anchors.length;
    add(ref);
    if (ref.anchor > 0 || sub.closed) add({ ...ref, anchor: (ref.anchor - 1 + count) % count });
    if (ref.anchor < count - 1 || sub.closed) add({ ...ref, anchor: (ref.anchor + 1) % count });
  }
  return out;
}

export function candidateSvgIds(store: EditorStore, client?: Vec, preferredId?: string | null): string[] {
  const ids = new Set<string>();
  const addIfValid = (id: string | null | undefined) => {
    if (id && store.node(id)?.pageId === store.view.pageId && isEditableVector(store, id)) ids.add(id);
  };
  addIfValid(preferredId);
  addIfValid(store.view.pathEdit?.id);
  for (const id of store.view.selection) addIfValid(id);
  const world = client ? store.toWorld(client.x, client.y) : null;
  const margin = CLOSE_HIT / store.view.camera.zoom;
  for (const node of store.allNodes()) {
    if (node.pageId !== store.view.pageId || !isEditableVector(store, node.id)) continue;
    if (world) {
      const rect = store.rect(node.id);
      if (
        !rect ||
        world.x < rect.x - margin ||
        world.x > rect.x + rect.width + margin ||
        world.y < rect.y - margin ||
        world.y > rect.y + rect.height + margin
      ) {
        continue;
      }
    }
    ids.add(node.id);
  }
  return [...ids];
}

export function collectSnapTargets(
  store: EditorStore,
  editId: string,
  models: PathModel[],
  ref: PointRef,
): SnapTarget[] {
  const targets: SnapTarget[] = [];
  for (const m of models) {
    for (let s = 0; s < m.subpaths.length; s++) {
      const sp = m.subpaths[s] as SubPath;
      for (let a = 0; a < sp.anchors.length; a++) {
        if (m.index === ref.path && s === ref.sub && a === ref.anchor) continue;
        const isOpenEnd = !sp.closed && (a === 0 || a === sp.anchors.length - 1);
        targets.push({
          client: applyMatrix(m.matrix, sp.anchors[a] as Anchor),
          samePath: m.index === ref.path,
          sub: s,
          anchor: a,
          isOpenEnd,
          anchorsLength: sp.anchors.length,
        });
      }
    }
  }
  for (const otherId of candidateSvgIds(store)) {
    if (otherId === editId) continue;
    for (const m of readPathModels(store, otherId)) {
      for (let s = 0; s < m.subpaths.length; s++) {
        const sp = m.subpaths[s] as SubPath;
        for (let a = 0; a < sp.anchors.length; a++) {
          targets.push({
            client: applyMatrix(m.matrix, sp.anchors[a] as Anchor),
            samePath: false,
            sub: s,
            anchor: a,
            isOpenEnd: false,
            anchorsLength: sp.anchors.length,
          });
        }
      }
    }
  }
  return targets;
}

/** Finds an editable anchor (open endpoints preferred) near `client` across page SVGs. */
export function findVectorAnchorAt(
  store: EditorStore,
  client: Vec,
  options?: { preferredId?: string | null; openEndOnly?: boolean },
): { match: VectorAnchorMatch; model: PathModel; subpath: SubPath } | null {
  let fallback: { match: VectorAnchorMatch; model: PathModel; subpath: SubPath } | null = null;
  for (const id of candidateSvgIds(store, client, options?.preferredId)) {
    for (const model of readPathModels(store, id)) {
      for (let sub = 0; sub < model.subpaths.length; sub++) {
        const subpath = model.subpaths[sub] as SubPath;
        if (options?.openEndOnly && (subpath.closed || !subpath.anchors.length)) continue;
        for (let anchor = 0; anchor < subpath.anchors.length; anchor++) {
          const isOpenEnd = !subpath.closed && (anchor === 0 || anchor === subpath.anchors.length - 1);
          if (options?.openEndOnly && !isOpenEnd) continue;
          const at = applyMatrix(model.matrix, subpath.anchors[anchor] as Anchor);
          if (Math.hypot(at.x - client.x, at.y - client.y) >= CLOSE_HIT) continue;
          const entry = {
            match: {
              id,
              path: model.index,
              sub,
              anchor,
              isOpenEnd,
              fromStart: isOpenEnd && anchor === 0,
              world: store.toWorld(at.x, at.y),
            },
            model,
            subpath,
          };
          if (isOpenEnd) return entry;
          if (!fallback) fallback = entry;
        }
      }
    }
  }
  return fallback;
}

export function findOpenEndAt(store: EditorStore, client: Vec): OpenEnd | null {
  const hit = findVectorAnchorAt(store, client, { openEndOnly: true });
  if (!hit) return null;
  const { match, model, subpath } = hit;
  const ordered = match.fromStart ? P.reverseSubPath(subpath) : subpath;
  const toWorld = (p: Vec) => {
    const c = applyMatrix(model.matrix, p);
    return store.toWorld(c.x, c.y);
  };
  const anchors = ordered.anchors.map((anchor): Anchor => {
    const out: Anchor = toWorld(anchor);
    if (anchor.in) out.in = toWorld(anchor.in);
    if (anchor.out) out.out = toWorld(anchor.out);
    return out;
  });
  return {
    id: match.id,
    path: match.path,
    sub: match.sub,
    fromStart: match.fromStart,
    anchors,
    at: match.world,
  };
}
