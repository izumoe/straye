import {
  type Anchor,
  bendVectorSegment,
  clearVectorHandle,
  deleteVectorSegment,
  deleteVectorVertices,
  mergeVectorVertices,
  moveVectorHandle,
  moveVectorVertices,
  paths as P,
  type SubPath,
  segmentCubic,
  splitVectorSegment,
  svgPaths,
  toggleVectorVertexSmooth,
  type Vec,
  type VectorNetwork,
} from "@straye/doc";
import { hasMod } from "~/lib/platform";
import { frameAt } from "../canvas/layout";
import type { EditorStore, PathEditMode, PenDraft, PointRef } from "../store";
import {
  canJoinSelected,
  canSplitSvg,
  enterPathEdit,
  finishPenDraft,
  hasLivePenEdits,
  joinSelectedPoints,
  readLivePenDraft,
  removeAppendedSubPath,
  reverseEditedPath,
  setPathEditMode,
  smoothSelectedPoints,
  splitSvgSelection,
  syncPenDraft,
  writeContinuesPenPath,
} from "./path-commands";
import {
  applyMatrix,
  applyVector,
  CLOSE_HIT,
  clientToScreen,
  collectSnapTargets,
  DRAG,
  findOpenEndAt,
  findVectorAnchorAt,
  HIT,
  handleAnchors,
  invertMatrix,
  isEditableVector,
  type Matrix,
  type PathModel,
  readPathModels,
  refKey,
  type SnapTarget,
  sameRef,
  worldToScreen,
} from "./path-models";
import { hoverVectorFaceAt, paintVectorFaceAt, readSvgMatrix, vectorHitTest } from "./vector-edit";

type Hit =
  | { kind: "anchor"; ref: PointRef }
  | { kind: "handle"; ref: PointRef; side: "in" | "out" }
  | { kind: "segment"; path: number; sub: number; segment: number; t: number };

type Gesture =
  /** `continuing`: the press picked up an existing end, so a drag pulls only its outgoing control point. */
  | {
      kind: "pen";
      start: Vec;
      anchor: number;
      closing: boolean;
      attaching?: boolean;
      moved: boolean;
      continuing?: boolean;
    }
  | {
      kind: "points";
      start: Vec;
      models: PathModel[];
      refs: PointRef[];
      moved: boolean;
      refitOnUp?: boolean;
      targets: SnapTarget[] | null;
      dropJoin?: { path: number; from: { sub: number; anchor: number }; to: { sub: number; anchor: number } } | null;
    }
  | {
      kind: "bend";
      start: Vec;
      models: PathModel[];
      path: number;
      sub: number;
      segment: number;
      t: number;
      moved: boolean;
    }
  | { kind: "bend-anchor"; start: Vec; models: PathModel[]; ref: PointRef; moved: boolean }
  | { kind: "marquee"; start: Vec; models: PathModel[]; base: PointRef[]; inside: boolean; moved: boolean }
  | {
      kind: "handle";
      start: Vec;
      models: PathModel[];
      ref: PointRef;
      side: "in" | "out";
      mirror: "none" | "angle" | "full";
      moved: boolean;
    }
  | {
      kind: "vec-points";
      start: Vec;
      net: VectorNetwork;
      matrix: Matrix;
      vertexIds: string[];
      moved: boolean;
      refitOnUp?: boolean;
      mergeToId?: string | null;
    }
  | {
      kind: "vec-bend";
      start: Vec;
      net: VectorNetwork;
      matrix: Matrix;
      segId: string;
      t: number;
      moved: boolean;
    }
  | { kind: "vec-bend-vertex"; start: Vec; net: VectorNetwork; matrix: Matrix; vertexId: string; moved: boolean }
  | {
      kind: "vec-marquee";
      start: Vec;
      net: VectorNetwork;
      matrix: Matrix;
      base: string[];
      inside: boolean;
      moved: boolean;
    }
  | {
      kind: "vec-handle";
      start: Vec;
      net: VectorNetwork;
      matrix: Matrix;
      segId: string;
      end: "start" | "end";
      mirror: "none" | "angle" | "full";
      moved: boolean;
    };

export class PathTools {
  private gesture: Gesture | null = null;
  private lastPress: { ref: PointRef; at: number } | null = null;
  private lastVecPress: { vertexId: string; at: number } | null = null;
  private lastPenPointAt = 0;
  private modelCache: { key: string; models: PathModel[] } | null = null;

  constructor(private readonly store: EditorStore) {}

  /** Whether pointer events belong to the vector tools right now. */
  active(): boolean {
    const view = this.store.view;
    return !view.readOnly && (view.tool === "pen" || view.pathEdit !== null);
  }

  get busy(): boolean {
    return this.gesture !== null;
  }

  private modelsFor(id: string): PathModel[] {
    const { docTick, camera } = this.store.view;
    const origin = this.store.viewportOrigin();
    const key = `${id}:${docTick}:${camera.x}:${camera.y}:${camera.zoom}:${origin.left}:${origin.top}`;
    if (this.modelCache?.key === key) return this.modelCache.models;
    const models = readPathModels(this.store, id);
    this.modelCache = { key, models };
    return models;
  }

  // ---- Pointer events (the canvas hands them here first) ----

  down(event: React.PointerEvent<HTMLElement>): boolean {
    const store = this.store;
    if (!this.active() || event.button !== 0 || store.view.panning) return false;
    const client = { x: event.clientX, y: event.clientY };
    if (store.view.tool === "pen") {
      event.preventDefault();
      this.penDown(event, client);
      return true;
    }
    return this.editDown(event, client);
  }

  move(event: React.PointerEvent<HTMLElement>): boolean {
    if (!this.active()) return false;
    const client = { x: event.clientX, y: event.clientY };
    const gesture = this.gesture;
    if (!gesture) {
      if (this.store.view.tool === "pen") {
        this.penHover(client, event.shiftKey);
        if (!this.store.view.pen && this.store.view.pathEdit) this.editHover(client);
        return true;
      }
      if (this.store.view.pathEdit) this.editHover(client);
      return false;
    }
    if (!gesture.moved && Math.hypot(client.x - gesture.start.x, client.y - gesture.start.y) < DRAG) return true;
    gesture.moved = true;
    if (gesture.kind === "pen") this.penDrag(gesture, client, event.shiftKey, event.altKey);
    else if (gesture.kind === "points") this.dragPoints(gesture, client, event.shiftKey, hasMod(event));
    else if (gesture.kind === "bend") this.dragBend(gesture, client);
    else if (gesture.kind === "bend-anchor") this.dragBendAnchor(gesture, client);
    else if (gesture.kind === "marquee") this.dragMarquee(gesture, client);
    else if (gesture.kind === "handle") this.dragHandle(gesture, client, event.altKey);
    else if (gesture.kind === "vec-points") this.dragVecPoints(gesture, client, event.shiftKey, hasMod(event));
    else if (gesture.kind === "vec-bend") this.dragVecBend(gesture, client);
    else if (gesture.kind === "vec-bend-vertex") this.dragVecBendVertex(gesture, client);
    else if (gesture.kind === "vec-marquee") this.dragVecMarquee(gesture, client);
    else this.dragVecHandle(gesture, client, event.altKey);
    return true;
  }

  up(_event: React.PointerEvent<HTMLElement>): boolean {
    const gesture = this.gesture;
    if (!gesture) return this.active() && this.store.view.tool === "pen";
    this.gesture = null;
    const store = this.store;
    if (gesture.kind === "pen") {
      if (gesture.closing) this.finishPen(true);
      else if (gesture.attaching) this.finishPen(false);
      else store.checkpoint();
      return true;
    }
    const edit = store.view.pathEdit;
    if (gesture.kind === "marquee") {
      if (edit) {
        if (!gesture.moved) {
          if (gesture.inside) store.set({ pathEdit: { ...edit, selected: [], marquee: null } });
          else this.exitEdit();
        } else {
          store.set({ pathEdit: { ...edit, marquee: null } });
        }
      }
      return true;
    }
    if (gesture.kind === "bend-anchor" && !gesture.moved && edit) {
      const model = gesture.models.find((m) => m.index === gesture.ref.path);
      if (model) {
        this.write(
          edit.id,
          gesture.ref.path,
          P.toggleSmooth(model.subpaths, gesture.ref.sub, gesture.ref.anchor),
          true,
        );
        store.checkpoint();
      }
      return true;
    }
    if (gesture.kind === "vec-marquee") {
      if (edit) {
        if (!gesture.moved) {
          if (gesture.inside) store.set({ pathEdit: { ...edit, selectedVertices: [], marquee: null } });
          else this.exitEdit();
        } else {
          store.set({ pathEdit: { ...edit, marquee: null } });
        }
      }
      return true;
    }
    if (gesture.kind === "vec-bend-vertex" && !gesture.moved && edit) {
      this.writeVector(edit.id, toggleVectorVertexSmooth(gesture.net, gesture.vertexId), true);
      store.checkpoint();
      return true;
    }
    if (gesture.kind === "vec-points" && edit) {
      if (edit.snapGuides?.length || edit.snapPoint) {
        store.set({ pathEdit: { ...edit, snapGuides: undefined, snapPoint: null } });
      }
      const mergeTo = gesture.moved ? gesture.mergeToId : null;
      const fromId = gesture.vertexIds.length === 1 ? gesture.vertexIds[0] : undefined;
      const live = store.node(edit.id)?.vector ?? gesture.net;
      if (mergeTo && fromId && mergeTo !== fromId) {
        this.writeVector(edit.id, mergeVectorVertices(live, fromId, mergeTo), true);
        store.checkpoint();
        store.set({ pathEdit: { ...edit, selectedVertices: [mergeTo], snapGuides: undefined, snapPoint: null } });
        return true;
      }
      if (gesture.moved || gesture.refitOnUp) {
        this.writeVector(edit.id, live, true);
        store.checkpoint();
      }
      return true;
    }
    if ((gesture.kind === "vec-bend" || gesture.kind === "vec-bend-vertex" || gesture.kind === "vec-handle") && edit) {
      if (gesture.moved) {
        const live = store.node(edit.id)?.vector;
        if (live) this.writeVector(edit.id, live, true);
        store.checkpoint();
      }
      return true;
    }
    const refitOnUp = gesture.kind === "points" && Boolean(gesture.refitOnUp);
    if (gesture.kind === "points" && edit) {
      if (edit.snapGuides?.length || edit.snapPoint) {
        store.set({ pathEdit: { ...edit, snapGuides: undefined, snapPoint: null } });
      }
      const drop = gesture.moved ? gesture.dropJoin : null;
      if (drop) {
        const model = readPathModels(store, edit.id).find((m) => m.index === drop.path);
        const subA = model?.subpaths[drop.from.sub];
        const subB = model?.subpaths[drop.to.sub];
        if (model && subA && subB && !subA.closed && !subB.closed) {
          const out = P.clonePaths(model.subpaths);
          if (drop.from.sub === drop.to.sub) {
            const targetSub = out[drop.to.sub];
            if (targetSub && targetSub.anchors.length >= 3) {
              const moved = targetSub.anchors[drop.from.anchor];
              const kept = targetSub.anchors[drop.to.anchor];
              if (moved && kept) {
                if (drop.from.anchor === 0 && moved.out) kept.out = { ...moved.out };
                if (drop.from.anchor !== 0 && moved.in) kept.in = { ...moved.in };
              }
              targetSub.anchors.splice(drop.from.anchor, 1);
              targetSub.closed = true;
              this.write(edit.id, drop.path, out, true);
              store.checkpoint();
              store.set({ pathEdit: { ...edit, selected: [], snapGuides: undefined, snapPoint: null } });
              return true;
            }
          } else if (subA.anchors.length >= 2 && subB.anchors.length >= 2) {
            const drawn = drop.from.anchor === 0 ? P.reverseSubPath(subA).anchors : subA.anchors;
            const next = P.attachToSubPath(out, drop.to.sub, drawn, drop.to.anchor === 0);
            next.splice(drop.from.sub, 1);
            this.write(edit.id, drop.path, next, true);
            store.checkpoint();
            store.set({ pathEdit: { ...edit, selected: [], snapGuides: undefined, snapPoint: null } });
            return true;
          }
        }
      }
    }
    if (edit && (gesture.moved || refitOnUp)) {
      store.edit((doc) => doc.refitPaths(edit.id));
      store.checkpoint();
    }
    return true;
  }

  /** Keys while drawing or editing. Returns true when the key was used. */
  key(event: KeyboardEvent): boolean {
    const store = this.store;
    const view = store.view;
    if (view.commandPalette) return false;
    if (view.pen) {
      const mod = hasMod(event);
      const lower = event.key.toLowerCase();
      if (mod && lower === "z" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        if (!hasLivePenEdits(store, view.pen)) {
          this.gesture = null;
          store.set({ pen: null });
          return true;
        }
        store.undo.undo();
        store.set({ pen: readLivePenDraft(store, view.pen) });
        return true;
      }
      if (mod && ((lower === "z" && event.shiftKey) || lower === "y") && !event.altKey) {
        event.preventDefault();
        store.undo.redo();
        store.set({ pen: readLivePenDraft(store, view.pen) });
        return true;
      }
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        this.finishPen(false);
        return true;
      }
      if (!mod && !event.altKey && !event.shiftKey && lower === "v") {
        event.preventDefault();
        this.gesture = null;
        finishPenDraft(store, false, { editAfter: false });
        return true;
      }
      if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        // Carrying on a path, only the new points come off; the path it started from stays as it was.
        const keep = view.pen.continues?.count ?? 0;
        if (view.pen.anchors.length <= keep) return true;
        const anchors = view.pen.anchors.slice(0, -1);
        if (!anchors.length) {
          store.set({ pen: null });
          return true;
        }
        store.checkpoint();
        let nextPen: PenDraft = { ...view.pen, anchors, hover: null };
        if (nextPen.continues) {
          writeContinuesPenPath(store, nextPen, false);
        } else if (nextPen.appendTo) {
          nextPen = anchors.length < 2 ? removeAppendedSubPath(store, nextPen) : syncPenDraft(store, nextPen, false);
        } else if (anchors.length < 2) {
          if (nextPen.nodeId && store.node(nextPen.nodeId)) {
            const removeId = nextPen.nodeId;
            store.edit((doc) => doc.deleteNodes([removeId]));
          }
          nextPen = { ...nextPen, nodeId: null };
        } else {
          nextPen = syncPenDraft(store, nextPen, false);
        }
        store.checkpoint();
        store.set({ pen: nextPen });
        return true;
      }
      return false;
    }
    if (view.pathEdit) {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        this.exitEdit();
        return true;
      }
      const mod = hasMod(event);
      const lower = event.key.toLowerCase();
      if (mod && lower === "j" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        joinSelectedPoints(store);
        return true;
      }
      if (!mod && !event.altKey && !event.shiftKey) {
        if (lower === "v" || lower === "m") {
          event.preventDefault();
          setPathEditMode(store, "move");
          return true;
        }
        if (lower === "b") {
          event.preventDefault();
          setPathEditMode(store, "bend");
          return true;
        }
        if (lower === "x") {
          event.preventDefault();
          setPathEditMode(store, "cut");
          return true;
        }
        if (lower === "g") {
          event.preventDefault();
          setPathEditMode(store, "paint");
          return true;
        }
        if (lower === "p") {
          event.preventDefault();
          store.set({ tool: "pen" });
          return true;
        }
      }
      const hasSel = view.pathEdit.selected.length > 0 || (view.pathEdit.selectedVertices?.length ?? 0) > 0;
      if ((event.key === "Backspace" || event.key === "Delete") && hasSel) {
        event.preventDefault();
        this.deletePoints();
        return true;
      }
      if (event.key.startsWith("Arrow") && hasSel) {
        event.preventDefault();
        const step = event.shiftKey ? 8 : 1;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        this.nudgePoints(dx, dy);
        return true;
      }
    }
    return false;
  }

  // ---- Pen ----

  private snap(p: Vec): Vec {
    // Path points land on the nearest half pixel, so 1 px strokes stay crisp.
    if (!this.store.view.settings.snapToPixel) return p;
    return { x: Math.round(p.x * 2) / 2, y: Math.round(p.y * 2) / 2 };
  }

  /** Shift keeps the new segment at a multiple of 45 degrees from the last point. */
  private constrain(from: Vec | undefined, to: Vec, on: boolean): Vec {
    if (!on || !from) return to;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const length = Math.hypot(dx, dy);
    return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
  }

  private penDown(event: React.PointerEvent<HTMLElement>, client: Vec) {
    const shift = event.shiftKey;
    const store = this.store;
    const draft = store.view.pen;
    const world = store.toWorld(client.x, client.y);
    if (!draft) {
      // Pressing on an open path's end carries that path on instead of starting a new one.
      const end = findOpenEndAt(store, client);
      if (end) {
        const anchors = end.anchors;
        store.set({
          pen: {
            container: null,
            anchors,
            hover: null,
            continues: { id: end.id, path: end.path, sub: end.sub, fromStart: end.fromStart, count: anchors.length },
          },
          penEnd: null,
          selection: [end.id],
        });
        this.gesture = {
          kind: "pen",
          start: client,
          anchor: anchors.length - 1,
          closing: false,
          moved: false,
          continuing: true,
        };
        return;
      }
      // Pressing on an anchor attaches a new subpath from that point; pressing a segment/handle edits directly.
      const hitTarget = (event.target as Element | null)?.closest?.("[data-node-id]")?.getAttribute("data-node-id");
      const candidates = [store.view.pathEdit?.id, ...store.view.selection, hitTarget];
      const seen = new Set<string>();
      for (const id of candidates) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        if (store.node(id)?.pageId !== store.view.pageId || !isEditableVector(store, id)) continue;
        const models = this.modelsFor(id);
        const selected = store.view.pathEdit?.id === id ? store.view.pathEdit.selected : [];
        const hit = this.hit(models, client, selected);
        if (hit) {
          if (store.view.pathEdit?.id !== id) {
            store.select([id]);
            store.set({ pathEdit: { id, selected: [], mode: "move", marquee: null }, editingText: null });
          } else if (store.view.pathEdit.mode && store.view.pathEdit.mode !== "move") {
            store.set({ pathEdit: { ...store.view.pathEdit, mode: "move" } });
          }
          if (hit.kind === "anchor") {
            const anchor = models.find((m) => m.index === hit.ref.path)?.subpaths[hit.ref.sub]?.anchors[hit.ref.anchor];
            const model = models.find((m) => m.index === hit.ref.path);
            if (anchor && model) {
              const c = applyMatrix(model.matrix, anchor);
              const worldAt = store.toWorld(c.x, c.y);
              store.set({
                pen: {
                  container: null,
                  anchors: [{ x: worldAt.x, y: worldAt.y }],
                  hover: null,
                  appendTo: { id, path: hit.ref.path },
                },
                penEnd: null,
                selection: [id],
              });
              this.gesture = { kind: "pen", start: client, anchor: 0, closing: false, moved: false, continuing: true };
              return;
            }
          }
          this.editDown(event, client);
          return;
        }
      }
    }
    if (draft && draft.anchors.length >= 2) {
      const screen = clientToScreen(store, client);
      const firstScreen = worldToScreen(store, draft.anchors[0] as Anchor);
      if (Math.hypot(screen.x - firstScreen.x, screen.y - firstScreen.y) < CLOSE_HIT) {
        store.checkpoint();
        store.set({ pen: syncPenDraft(store, draft, true) });
        this.gesture = { kind: "pen", start: client, anchor: 0, closing: true, moved: false };
        return;
      }
      const lastScreen = worldToScreen(store, draft.anchors[draft.anchors.length - 1] as Anchor);
      if (
        Date.now() - this.lastPenPointAt < 450 &&
        Math.hypot(screen.x - lastScreen.x, screen.y - lastScreen.y) < CLOSE_HIT
      ) {
        this.finishPen(false);
        return;
      }
    }
    if (draft) {
      const targetId = draft.appendTo?.id ?? draft.continues?.id;
      const lastAnchor = draft.anchors[draft.anchors.length - 1];
      const attach = lastAnchor ? findVectorAnchorAt(store, client, { preferredId: targetId })?.match : null;
      if (
        attach &&
        lastAnchor &&
        (Math.abs(attach.world.x - lastAnchor.x) > 1e-3 || Math.abs(attach.world.y - lastAnchor.y) > 1e-3)
      ) {
        const anchors = [...draft.anchors, { x: attach.world.x, y: attach.world.y }];
        store.set({
          pen: {
            ...draft,
            anchors,
            hover: null,
            snapTarget: null,
            attachTo: {
              id: attach.id,
              path: attach.path,
              sub: attach.sub,
              anchor: attach.anchor,
              isOpenEnd: attach.isOpenEnd,
              fromStart: attach.fromStart,
            },
          },
        });
        this.gesture = {
          kind: "pen",
          start: client,
          anchor: anchors.length - 1,
          closing: false,
          attaching: true,
          moved: false,
        };
        return;
      }
    }
    this.lastPenPointAt = Date.now();
    const last = draft?.anchors[draft.anchors.length - 1];
    const point = this.snap(this.constrain(last, world, shift));
    if (!draft) {
      const activeEdit = store.view.pathEdit;
      if (activeEdit) {
        const pathIndex = this.modelsFor(activeEdit.id)[0]?.index ?? 0;
        store.set({
          pen: {
            container: null,
            anchors: [{ x: point.x, y: point.y }],
            hover: null,
            appendTo: { id: activeEdit.id, path: pathIndex },
          },
          selection: [activeEdit.id],
        });
      } else {
        const container = frameAt(store, client.x, client.y, new Set());
        store.set({ pen: { container, anchors: [{ x: point.x, y: point.y }], hover: null }, selection: [] });
      }
      this.gesture = { kind: "pen", start: client, anchor: 0, closing: false, moved: false };
      return;
    }
    const anchors = [...draft.anchors, { x: point.x, y: point.y }];
    store.checkpoint();
    const synced = syncPenDraft(store, { ...draft, anchors, hover: null, snapTarget: null }, false);
    store.set({ pen: synced });
    this.gesture = { kind: "pen", start: client, anchor: anchors.length - 1, closing: false, moved: false };
  }

  private penHover(client: Vec, shift: boolean) {
    const store = this.store;
    const draft = store.view.pen;
    if (!draft) {
      const end = findOpenEndAt(store, client)?.at ?? null;
      const current = store.view.penEnd;
      if (end?.x !== current?.x || end?.y !== current?.y) store.set({ penEnd: end });
      return;
    }
    const world = store.toWorld(client.x, client.y);
    const last = draft.anchors[draft.anchors.length - 1];
    let nextHover = this.snap(this.constrain(last, world, shift));
    let snapTarget: string | null = null;
    const first = draft.anchors[0];
    const screen = clientToScreen(store, client);
    const firstScreen = first ? worldToScreen(store, first) : null;
    const closing = Boolean(
      draft.anchors.length >= 2 &&
        firstScreen &&
        Math.hypot(screen.x - firstScreen.x, screen.y - firstScreen.y) < CLOSE_HIT,
    );
    if (!closing) {
      const attach = findVectorAnchorAt(store, client, {
        preferredId: draft.appendTo?.id ?? draft.continues?.id,
      })?.match;
      if (attach) {
        nextHover = attach.world;
        snapTarget = attach.id;
      }
    }
    if (draft.hover?.x === nextHover.x && draft.hover?.y === nextHover.y && (draft.snapTarget ?? null) === snapTarget) {
      return;
    }
    store.set({ pen: { ...draft, hover: nextHover, snapTarget } });
  }

  /** Dragging out a new point pulls its control points, mirrored unless Alt breaks them. */
  private penDrag(gesture: Extract<Gesture, { kind: "pen" }>, client: Vec, shift: boolean, alt: boolean) {
    const store = this.store;
    const draft = store.view.pen;
    if (!draft) return;
    const anchors = draft.anchors.map((anchor) => ({ ...anchor }));
    const anchor = anchors[gesture.anchor];
    if (!anchor) return;
    const world = this.snap(this.constrain(anchor, store.toWorld(client.x, client.y), shift));
    anchor.out = { x: world.x, y: world.y };
    // An end picked up from an existing path (or Alt held) keeps its incoming handle decoupled.
    if (!gesture.continuing && !alt) anchor.in = { x: 2 * anchor.x - world.x, y: 2 * anchor.y - world.y };
    // Attaching onto an existing anchor shapes only the incoming handle toward that dot.
    if (gesture.attaching) {
      anchor.in = { x: world.x, y: world.y };
      delete anchor.out;
    }
    const nextDraft = { ...draft, anchors, hover: null };
    store.set({ pen: gesture.attaching ? nextDraft : syncPenDraft(store, nextDraft, gesture.closing) });
  }

  /** Ends the pen: a path of two or more points becomes an SVG node; a single point is dropped. */
  finishPen(closed: boolean) {
    this.gesture = null;
    finishPenDraft(this.store, closed, { editAfter: true });
  }

  // ---- Path edit mode ----

  enterEdit(id: string) {
    return enterPathEdit(this.store, id);
  }

  exitEdit() {
    this.gesture = null;
    this.store.set({ pathEdit: null });
  }

  private hit(models: PathModel[], client: Vec, selected: PointRef[]): Hit | null {
    // Control points first: they sit on top.
    for (const ref of handleAnchors(models, selected)) {
      const model = models.find((m) => m.index === ref.path);
      const anchor = model?.subpaths[ref.sub]?.anchors[ref.anchor];
      if (!anchor || !model) continue;
      for (const side of ["in", "out"] as const) {
        const handle = anchor[side];
        if (!handle) continue;
        const at = applyMatrix(model.matrix, handle);
        if (Math.hypot(at.x - client.x, at.y - client.y) < HIT) return { kind: "handle", ref, side };
      }
    }
    for (const model of models) {
      for (let sub = 0; sub < model.subpaths.length; sub++) {
        const anchors = (model.subpaths[sub] as SubPath).anchors;
        for (let anchor = 0; anchor < anchors.length; anchor++) {
          const at = applyMatrix(model.matrix, anchors[anchor] as Anchor);
          if (Math.hypot(at.x - client.x, at.y - client.y) < HIT) {
            return { kind: "anchor", ref: { path: model.index, sub, anchor } };
          }
        }
      }
    }
    let best: Extract<Hit, { kind: "segment" }> | null = null;
    let bestDistance = HIT;
    for (const model of models) {
      const onScreen = P.transformPaths(model.subpaths, model.matrix);
      const near = P.nearestOnPath(onScreen, client);
      if (near && near.distance < bestDistance) {
        bestDistance = near.distance;
        best = { kind: "segment", path: model.index, sub: near.path, segment: near.segment, t: near.t };
      }
    }
    return best;
  }

  private editHover(client: Vec) {
    const store = this.store;
    const edit = store.view.pathEdit;
    if (!edit) return;
    if (edit.mode === "paint") {
      const nextFace = hoverVectorFaceAt(store, edit.id, client);
      const prevFace = edit.hoverFace ?? null;
      const sameFace =
        prevFace?.filled === nextFace?.filled &&
        (prevFace?.polygon.length ?? -1) === (nextFace?.polygon.length ?? -1) &&
        (nextFace?.polygon[0]?.x ?? 0) === (prevFace?.polygon[0]?.x ?? 0) &&
        (nextFace?.polygon[0]?.y ?? 0) === (prevFace?.polygon[0]?.y ?? 0);
      if (!sameFace || edit.hover) {
        store.set({ pathEdit: { ...edit, hover: null, hoverFace: nextFace } });
      }
      return;
    }

    let next: NonNullable<typeof edit.hover> | null = null;
    const vec = store.node(edit.id)?.vector;
    if (vec) {
      const matrix = readSvgMatrix(store, edit.id);
      const hit = matrix ? vectorHitTest(vec, matrix, client, edit.selectedVertices ?? []) : null;
      if (matrix && hit?.kind === "segment") {
        const seg = vec.segments.find((s) => s.id === hit.segId);
        const cubic = seg ? segmentCubic(vec, seg) : null;
        if (cubic) {
          const at = clientToScreen(store, applyMatrix(matrix, P.cubicPoint(cubic, hit.t)));
          next = { kind: "segment", x: at.x, y: at.y };
        }
      } else if (matrix && hit?.kind === "vertex") {
        const v = vec.vertices.find((item) => item.id === hit.vertexId);
        if (v) {
          const at = clientToScreen(store, applyMatrix(matrix, v));
          next = { kind: "anchor", x: at.x, y: at.y };
        }
      }
    } else {
      const models = this.modelsFor(edit.id);
      const hit = this.hit(models, client, edit.selected);
      if (hit?.kind === "segment") {
        const model = models.find((m) => m.index === hit.path);
        const sub = model?.subpaths[hit.sub];
        const seg = sub ? P.segments(sub)[hit.segment] : undefined;
        if (model && seg) {
          const at = clientToScreen(store, applyMatrix(model.matrix, P.cubicPoint(seg, hit.t)));
          next = { kind: "segment", x: at.x, y: at.y };
        }
      } else if (hit?.kind === "anchor") {
        const model = models.find((m) => m.index === hit.ref.path);
        const anchor = model?.subpaths[hit.ref.sub]?.anchors[hit.ref.anchor];
        if (model && anchor) {
          const at = clientToScreen(store, applyMatrix(model.matrix, anchor));
          next = { kind: "anchor", x: at.x, y: at.y };
        }
      }
    }
    const prev = edit.hover ?? null;
    const same =
      prev?.kind === next?.kind &&
      Math.abs((prev?.x ?? -1) - (next?.x ?? -1)) <= 0.5 &&
      Math.abs((prev?.y ?? -1) - (next?.y ?? -1)) <= 0.5;
    if (!same || edit.hoverFace) store.set({ pathEdit: { ...edit, hover: next, hoverFace: null } });
  }

  private editDown(event: React.PointerEvent<HTMLElement>, client: Vec): boolean {
    const store = this.store;
    const edit = store.view.pathEdit;
    if (!edit) return false;
    if (edit.hover) store.set({ pathEdit: { ...edit, hover: null } });
    const baseMode = edit.mode ?? "move";
    const mode: PathEditMode = baseMode === "move" && hasMod(event) ? "bend" : baseMode;

    if (mode === "paint") {
      const inside =
        (event.target as Element | null)?.closest?.("[data-node-id]")?.getAttribute("data-node-id") === edit.id;
      const hitFace = hoverVectorFaceAt(store, edit.id, client);
      if (!hitFace && !inside) {
        this.exitEdit();
        return false;
      }
      event.preventDefault();
      if (hitFace) {
        paintVectorFaceAt(store, edit.id, client, edit.paintColor ?? "#3b82f6");
        const nextHover = hoverVectorFaceAt(store, edit.id, client);
        store.set({ pathEdit: { ...edit, hover: null, hoverFace: nextHover } });
      }
      return true;
    }

    if (store.node(edit.id)?.vector) return this.vecEditDown(event, client, mode, baseMode);

    const models = this.modelsFor(edit.id);
    const hit = this.hit(models, client, edit.selected);

    if (!hit) {
      const inside =
        (event.target as Element | null)?.closest?.("[data-node-id]")?.getAttribute("data-node-id") === edit.id;
      if (baseMode === "move") {
        event.preventDefault();
        this.gesture = {
          kind: "marquee",
          start: client,
          models,
          base: event.shiftKey ? edit.selected : [],
          inside,
          moved: false,
        };
        return true;
      }
      if (inside) {
        event.preventDefault();
        store.set({ pathEdit: { ...edit, selected: [] } });
        return true;
      }
      this.exitEdit();
      return false;
    }

    event.preventDefault();
    store.checkpoint();

    if (mode === "cut") {
      if (hit.kind === "segment" || hit.kind === "anchor") {
        const pathIndex = hit.kind === "segment" ? hit.path : hit.ref.path;
        const model = models.find((m) => m.index === pathIndex);
        if (!model) return true;
        const nextSubpaths =
          hit.kind === "segment"
            ? P.cutSegment(model.subpaths, hit.sub, hit.segment)
            : P.cutAtAnchor(model.subpaths, hit.ref.sub, hit.ref.anchor);
        this.replaceSubpaths(edit.id, models, pathIndex, nextSubpaths);
      }
      return true;
    }

    if (mode === "bend") {
      if (hit.kind === "handle") {
        const model = models.find((m) => m.index === hit.ref.path);
        if (model) {
          this.write(edit.id, hit.ref.path, P.clearHandle(model.subpaths, hit.ref.sub, hit.ref.anchor, hit.side), true);
          store.checkpoint();
        }
        return true;
      }
      if (hit.kind === "segment") {
        this.gesture = {
          kind: "bend",
          start: client,
          models,
          path: hit.path,
          sub: hit.sub,
          segment: hit.segment,
          t: hit.t,
          moved: false,
        };
        return true;
      }
      store.set({ pathEdit: { ...edit, selected: [hit.ref] } });
      this.gesture = { kind: "bend-anchor", start: client, models, ref: hit.ref, moved: false };
      return true;
    }

    if (hit.kind === "handle") {
      this.gesture = {
        kind: "handle",
        start: client,
        models,
        ref: hit.ref,
        side: hit.side,
        mirror: "angle",
        moved: false,
      };
      return true;
    }

    if (hit.kind === "segment") {
      const model = models.find((m) => m.index === hit.path);
      if (!model) return true;
      const subpaths = P.insertAnchor(model.subpaths, hit.sub, hit.segment, hit.t);
      // Keep the pre-refit coordinate space active until pointerup so dragging uses matching matrices.
      this.write(edit.id, hit.path, subpaths, false);
      const ref = { path: hit.path, sub: hit.sub, anchor: hit.segment + 1 };
      store.set({ pathEdit: { ...edit, selected: [ref] } });
      const next = models.map((m) => (m.index === hit.path ? { ...m, subpaths } : m));
      this.gesture = {
        kind: "points",
        start: client,
        models: next,
        refs: [ref],
        moved: false,
        refitOnUp: true,
        targets: null,
      };
      return true;
    }

    const ref = hit.ref;
    const model = models.find((m) => m.index === ref.path);
    const anchor = model?.subpaths[ref.sub]?.anchors[ref.anchor];
    // Double click: corner to smooth and back. Pointer events carry no click count in Chrome, so it is timed here.
    const now = Date.now();
    const double = this.lastPress && sameRef(this.lastPress.ref, ref) && now - this.lastPress.at < 400;
    this.lastPress = double ? null : { ref, at: now };
    if (double && model) {
      this.write(edit.id, ref.path, P.toggleSmooth(model.subpaths, ref.sub, ref.anchor), true);
      store.checkpoint();
      store.set({ pathEdit: { ...edit, selected: [ref] } });
      return true;
    }
    // Alt drag from a point pulls out new control points.
    if (event.altKey && anchor) {
      store.set({ pathEdit: { ...edit, selected: [ref] } });
      this.gesture = { kind: "handle", start: client, models, ref, side: "out", mirror: "full", moved: false };
      return true;
    }
    let selected = edit.selected;
    const already = selected.some((other) => sameRef(other, ref));
    if (event.shiftKey) selected = already ? selected.filter((other) => !sameRef(other, ref)) : [...selected, ref];
    else if (!already) selected = [ref];
    store.set({ pathEdit: { ...edit, selected } });
    this.gesture = { kind: "points", start: client, models, refs: selected, moved: false, targets: null };
    return true;
  }

  private replaceSubpaths(id: string, models: PathModel[], pathIndex: number, subpaths: SubPath[]) {
    const store = this.store;
    const allEmpty = models.every((m) => (m.index === pathIndex ? subpaths : m.subpaths).length === 0);
    store.edit((doc) => {
      if (allEmpty) {
        doc.deleteNodes([id]);
        return;
      }
      doc.setPathData(id, pathIndex, P.serializePath(subpaths), { refit: false });
      doc.refitPaths(id);
    });
    store.checkpoint();
    if (store.node(id)) {
      const current = store.view.pathEdit;
      if (current) store.set({ pathEdit: { ...current, selected: [], marquee: null } });
    } else {
      store.set({ pathEdit: null, selection: [] });
    }
  }

  private dragBend(gesture: Extract<Gesture, { kind: "bend" }>, client: Vec) {
    const edit = this.store.view.pathEdit;
    const model = gesture.models.find((m) => m.index === gesture.path);
    const inverse = model ? invertMatrix(model.matrix) : null;
    if (!edit || !model || !inverse) return;
    const delta = { x: client.x - gesture.start.x, y: client.y - gesture.start.y };
    const local = applyVector(inverse, delta);
    const subpaths = P.bendSegment(model.subpaths, gesture.sub, gesture.segment, gesture.t, local);
    this.write(edit.id, model.index, subpaths, false);
  }

  private dragBendAnchor(gesture: Extract<Gesture, { kind: "bend-anchor" }>, client: Vec) {
    const edit = this.store.view.pathEdit;
    const model = gesture.models.find((m) => m.index === gesture.ref.path);
    const inverse = model ? invertMatrix(model.matrix) : null;
    if (!edit || !model || !inverse) return;
    const to = applyMatrix(inverse, client);
    const subpaths = P.moveHandle(model.subpaths, gesture.ref.sub, gesture.ref.anchor, "out", to, "full");
    this.write(edit.id, model.index, subpaths, false);
  }

  private dragMarquee(gesture: Extract<Gesture, { kind: "marquee" }>, client: Vec) {
    const edit = this.store.view.pathEdit;
    if (!edit) return;
    const minX = Math.min(gesture.start.x, client.x);
    const maxX = Math.max(gesture.start.x, client.x);
    const minY = Math.min(gesture.start.y, client.y);
    const maxY = Math.max(gesture.start.y, client.y);
    const hits: PointRef[] = [...gesture.base];
    const seen = new Set(hits.map(refKey));
    for (const model of gesture.models) {
      for (let sub = 0; sub < model.subpaths.length; sub++) {
        const anchors = model.subpaths[sub]?.anchors ?? [];
        for (let anchor = 0; anchor < anchors.length; anchor++) {
          const at = applyMatrix(model.matrix, anchors[anchor] as Anchor);
          if (at.x >= minX && at.x <= maxX && at.y >= minY && at.y <= maxY) {
            const ref: PointRef = { path: model.index, sub, anchor };
            const key = refKey(ref);
            if (!seen.has(key)) {
              seen.add(key);
              hits.push(ref);
            }
          }
        }
      }
    }
    const unchanged = hits.length === edit.selected.length && edit.selected.every((ref) => seen.has(refKey(ref)));
    const a = clientToScreen(this.store, { x: minX, y: minY });
    const b = clientToScreen(this.store, { x: maxX, y: maxY });
    this.store.set({
      pathEdit: {
        ...edit,
        selected: unchanged ? edit.selected : hits,
        marquee: { x1: a.x, y1: a.y, x2: b.x, y2: b.y },
      },
    });
  }

  private write(id: string, index: number, subpaths: SubPath[], refit: boolean) {
    this.store.edit((doc) => doc.setPathData(id, index, P.serializePath(subpaths), { refit }));
  }

  private dragPoints(gesture: Extract<Gesture, { kind: "points" }>, client: Vec, shift: boolean, bypassSnap: boolean) {
    const store = this.store;
    const edit = store.view.pathEdit;
    if (!edit) return;
    let delta = { x: client.x - gesture.start.x, y: client.y - gesture.start.y };
    if (shift) {
      const angle = Math.round(Math.atan2(delta.y, delta.x) / (Math.PI / 4)) * (Math.PI / 4);
      const length = Math.hypot(delta.x, delta.y);
      delta = { x: Math.cos(angle) * length, y: Math.sin(angle) * length };
    }

    gesture.dropJoin = null;
    const snapGuides: { x1: number; y1: number; x2: number; y2: number }[] = [];
    let snapPoint: { x: number; y: number } | null = null;

    if (!bypassSnap && gesture.refs.length === 1) {
      const ref = gesture.refs[0] as PointRef;
      const model = gesture.models.find((m) => m.index === ref.path);
      const sub = model?.subpaths[ref.sub];
      const dragged = sub?.anchors[ref.anchor];
      if (model && sub && dragged) {
        const startClient = applyMatrix(model.matrix, dragged);
        const cur = { x: startClient.x + delta.x, y: startClient.y + delta.y };
        const refIsOpenEnd = !sub.closed && (ref.anchor === 0 || ref.anchor === sub.anchors.length - 1);
        gesture.targets ??= collectSnapTargets(store, edit.id, gesture.models, ref);
        const targets = gesture.targets;

        let bestPoint: SnapTarget | null = null;
        let bestDist = HIT;
        for (const t of targets) {
          const d = Math.hypot(t.client.x - cur.x, t.client.y - cur.y);
          if (d < bestDist) {
            bestDist = d;
            bestPoint = t;
          }
        }
        if (bestPoint) {
          delta = { x: bestPoint.client.x - startClient.x, y: bestPoint.client.y - startClient.y };
          snapPoint = clientToScreen(store, bestPoint.client);
          if (refIsOpenEnd && bestPoint.samePath && bestPoint.isOpenEnd) {
            const validJoin =
              bestPoint.sub === ref.sub
                ? sub.anchors.length >= 3
                : sub.anchors.length >= 2 && bestPoint.anchorsLength >= 2;
            if (validJoin) {
              gesture.dropJoin = {
                path: ref.path,
                from: { sub: ref.sub, anchor: ref.anchor },
                to: { sub: bestPoint.sub, anchor: bestPoint.anchor },
              };
            }
          }
        } else {
          let bestDx = 5;
          let bestDy = 5;
          let alignX: Vec | null = null;
          let alignY: Vec | null = null;
          for (const t of targets) {
            const dx = t.client.x - cur.x;
            if (Math.abs(dx) < Math.abs(bestDx)) {
              bestDx = dx;
              alignX = t.client;
            }
            const dy = t.client.y - cur.y;
            if (Math.abs(dy) < Math.abs(bestDy)) {
              bestDy = dy;
              alignY = t.client;
            }
          }
          if (alignX) delta.x += bestDx;
          if (alignY) delta.y += bestDy;
          const snapped = clientToScreen(store, { x: startClient.x + delta.x, y: startClient.y + delta.y });
          if (alignX) {
            const p = clientToScreen(store, alignX);
            snapGuides.push({ x1: snapped.x, y1: snapped.y, x2: p.x, y2: p.y });
          }
          if (alignY) {
            const p = clientToScreen(store, alignY);
            snapGuides.push({ x1: snapped.x, y1: snapped.y, x2: p.x, y2: p.y });
          }
        }
      }
    }

    const prevPoint = edit.snapPoint ?? null;
    const prevGuides = edit.snapGuides ?? [];
    const guidesChanged =
      prevGuides.length !== snapGuides.length ||
      prevGuides.some(
        (g, i) =>
          g.x1 !== snapGuides[i]?.x1 ||
          g.y1 !== snapGuides[i]?.y1 ||
          g.x2 !== snapGuides[i]?.x2 ||
          g.y2 !== snapGuides[i]?.y2,
      );
    if (prevPoint?.x !== snapPoint?.x || prevPoint?.y !== snapPoint?.y || guidesChanged) {
      store.set({ pathEdit: { ...edit, snapGuides, snapPoint } });
    }

    store.edit((doc) => {
      for (const model of gesture.models) {
        const refs = gesture.refs.filter((ref) => ref.path === model.index);
        if (!refs.length) continue;
        const inverse = invertMatrix(model.matrix);
        if (!inverse) continue;
        const local = applyVector(inverse, delta);
        let subpaths = model.subpaths;
        for (const ref of refs) {
          const anchor = model.subpaths[ref.sub]?.anchors[ref.anchor];
          if (!anchor) continue;
          subpaths = P.moveAnchor(subpaths, ref.sub, ref.anchor, { x: anchor.x + local.x, y: anchor.y + local.y });
        }
        doc.setPathData(edit.id, model.index, P.serializePath(subpaths), { refit: false });
      }
    });
  }

  private dragHandle(gesture: Extract<Gesture, { kind: "handle" }>, client: Vec, alt: boolean) {
    const edit = this.store.view.pathEdit;
    const model = gesture.models.find((m) => m.index === gesture.ref.path);
    const inverse = model ? invertMatrix(model.matrix) : null;
    if (!edit || !model || !inverse) return;
    const anchor = model.subpaths[gesture.ref.sub]?.anchors[gesture.ref.anchor];
    if (!anchor) return;
    const to = applyMatrix(inverse, client);
    // A smooth point stays smooth unless Alt breaks it; a corner's control points move on their own.
    const mirror = gesture.mirror === "full" ? "full" : alt || !P.isSmooth(anchor) ? "none" : "angle";
    const subpaths = P.moveHandle(model.subpaths, gesture.ref.sub, gesture.ref.anchor, gesture.side, to, mirror);
    this.write(edit.id, model.index, subpaths, false);
  }

  // ---- VectorNetwork editing ----

  private writeVector(id: string, net: VectorNetwork, refit: boolean) {
    this.store.edit((doc) => doc.setVectorNetwork(id, net, { refit }));
  }

  private vecEditDown(
    event: React.PointerEvent<HTMLElement>,
    client: Vec,
    mode: PathEditMode,
    baseMode: PathEditMode,
  ): boolean {
    const store = this.store;
    const edit = store.view.pathEdit;
    const net = edit ? store.node(edit.id)?.vector : undefined;
    const matrix = edit ? readSvgMatrix(store, edit.id) : null;
    if (!edit || !net || !matrix) return false;

    const selected = edit.selectedVertices ?? [];
    const hit = vectorHitTest(net, matrix, client, selected);
    if (!hit) {
      const inside =
        (event.target as Element | null)?.closest?.("[data-node-id]")?.getAttribute("data-node-id") === edit.id;
      if (baseMode === "move") {
        event.preventDefault();
        this.gesture = {
          kind: "vec-marquee",
          start: client,
          net,
          matrix,
          base: event.shiftKey ? selected : [],
          inside,
          moved: false,
        };
        return true;
      }
      if (inside) {
        event.preventDefault();
        store.set({ pathEdit: { ...edit, selectedVertices: [] } });
        return true;
      }
      this.exitEdit();
      return false;
    }

    event.preventDefault();
    store.checkpoint();

    if (mode === "cut") {
      const next =
        hit.kind === "segment"
          ? deleteVectorSegment(net, hit.segId)
          : hit.kind === "vertex"
            ? deleteVectorVertices(net, [hit.vertexId])
            : null;
      if (!next) return true;
      if (next.segments.length === 0 || next.vertices.length === 0) {
        store.edit((doc) => doc.deleteNodes([edit.id]));
        store.checkpoint();
        store.set({ pathEdit: null, selection: [] });
        return true;
      }
      this.writeVector(edit.id, next, true);
      store.checkpoint();
      store.set({
        pathEdit: {
          ...edit,
          selectedVertices: hit.kind === "vertex" ? selected.filter((id) => id !== hit.vertexId) : [],
        },
      });
      return true;
    }

    if (mode === "bend") {
      if (hit.kind === "handle") {
        this.writeVector(edit.id, clearVectorHandle(net, hit.segId, hit.end), true);
        store.checkpoint();
      } else if (hit.kind === "segment") {
        this.gesture = { kind: "vec-bend", start: client, net, matrix, segId: hit.segId, t: hit.t, moved: false };
      } else {
        store.set({ pathEdit: { ...edit, selectedVertices: [hit.vertexId] } });
        this.gesture = { kind: "vec-bend-vertex", start: client, net, matrix, vertexId: hit.vertexId, moved: false };
      }
      return true;
    }

    if (hit.kind === "handle") {
      const seg = net.segments.find((s) => s.id === hit.segId);
      const vId = seg ? (hit.end === "start" ? seg.start : seg.end) : "";
      const vertex = net.vertices.find((v) => v.id === vId);
      const mirror = event.altKey
        ? "none"
        : vertex?.mirror === "full" || vertex?.mirror === "angle"
          ? vertex.mirror
          : "none";
      this.gesture = {
        kind: "vec-handle",
        start: client,
        net,
        matrix,
        segId: hit.segId,
        end: hit.end,
        mirror,
        moved: false,
      };
      return true;
    }

    if (hit.kind === "segment") {
      const split = splitVectorSegment(net, hit.segId, hit.t);
      if (!split.vertexId) return true;
      this.writeVector(edit.id, split.network, false);
      const vertexIds = [split.vertexId];
      store.set({ pathEdit: { ...edit, selectedVertices: vertexIds } });
      this.gesture = {
        kind: "vec-points",
        start: client,
        net: split.network,
        matrix,
        vertexIds,
        moved: false,
        refitOnUp: true,
      };
      return true;
    }

    const now = performance.now();
    const double =
      this.lastVecPress !== null && this.lastVecPress.vertexId === hit.vertexId && now - this.lastVecPress.at < 350;
    this.lastVecPress = double ? null : { vertexId: hit.vertexId, at: now };
    if (double) {
      this.writeVector(edit.id, toggleVectorVertexSmooth(net, hit.vertexId), true);
      store.checkpoint();
      store.set({ pathEdit: { ...edit, selectedVertices: [hit.vertexId] } });
      return true;
    }

    if (event.altKey) {
      const inc = net.segments.find((s) => s.start === hit.vertexId || s.end === hit.vertexId);
      if (inc) {
        const end = inc.start === hit.vertexId ? "start" : "end";
        store.set({ pathEdit: { ...edit, selectedVertices: [hit.vertexId] } });
        this.gesture = {
          kind: "vec-handle",
          start: client,
          net,
          matrix,
          segId: inc.id,
          end,
          mirror: "full",
          moved: false,
        };
        return true;
      }
    }

    const already = selected.includes(hit.vertexId);
    const nextSel = event.shiftKey
      ? already
        ? selected.filter((id) => id !== hit.vertexId)
        : [...selected, hit.vertexId]
      : already
        ? selected
        : [hit.vertexId];
    store.set({ pathEdit: { ...edit, selectedVertices: nextSel } });
    if (nextSel.length) {
      this.gesture = { kind: "vec-points", start: client, net, matrix, vertexIds: nextSel, moved: false };
    }
    return true;
  }

  private dragVecPoints(
    gesture: Extract<Gesture, { kind: "vec-points" }>,
    client: Vec,
    shift: boolean,
    bypassSnap: boolean,
  ) {
    const store = this.store;
    const edit = store.view.pathEdit;
    const inverse = invertMatrix(gesture.matrix);
    if (!edit || !inverse) return;

    let delta = { x: client.x - gesture.start.x, y: client.y - gesture.start.y };
    if (shift) {
      const angle = Math.round(Math.atan2(delta.y, delta.x) / (Math.PI / 4)) * (Math.PI / 4);
      const length = Math.hypot(delta.x, delta.y);
      delta = { x: Math.cos(angle) * length, y: Math.sin(angle) * length };
    }

    gesture.mergeToId = null;
    const snapGuides: { x1: number; y1: number; x2: number; y2: number }[] = [];
    let snapPoint: { x: number; y: number } | null = null;

    if (!bypassSnap && gesture.vertexIds.length === 1) {
      const dragged = gesture.net.vertices.find((v) => v.id === gesture.vertexIds[0]);
      if (dragged) {
        const startClient = applyMatrix(gesture.matrix, dragged);
        const cur = { x: startClient.x + delta.x, y: startClient.y + delta.y };
        let bestId: string | null = null;
        let bestClient: Vec | null = null;
        let bestDist = HIT;
        const others = gesture.net.vertices
          .filter((v) => v.id !== dragged.id)
          .map((v) => ({ id: v.id, client: applyMatrix(gesture.matrix, v) }));

        for (const o of others) {
          const d = Math.hypot(o.client.x - cur.x, o.client.y - cur.y);
          if (d < bestDist) {
            bestDist = d;
            bestId = o.id;
            bestClient = o.client;
          }
        }
        if (bestId && bestClient) {
          delta = { x: bestClient.x - startClient.x, y: bestClient.y - startClient.y };
          snapPoint = clientToScreen(store, bestClient);
          gesture.mergeToId = bestId;
        } else {
          let bestDx = 5;
          let bestDy = 5;
          let alignX: Vec | null = null;
          let alignY: Vec | null = null;
          for (const o of others) {
            const dx = o.client.x - cur.x;
            if (Math.abs(dx) < Math.abs(bestDx)) {
              bestDx = dx;
              alignX = o.client;
            }
            const dy = o.client.y - cur.y;
            if (Math.abs(dy) < Math.abs(bestDy)) {
              bestDy = dy;
              alignY = o.client;
            }
          }
          if (alignX) delta.x += bestDx;
          if (alignY) delta.y += bestDy;
          const snapped = clientToScreen(store, { x: startClient.x + delta.x, y: startClient.y + delta.y });
          if (alignX) {
            const p = clientToScreen(store, alignX);
            snapGuides.push({ x1: snapped.x, y1: snapped.y, x2: p.x, y2: p.y });
          }
          if (alignY) {
            const p = clientToScreen(store, alignY);
            snapGuides.push({ x1: snapped.x, y1: snapped.y, x2: p.x, y2: p.y });
          }
        }
      }
    }

    const prevPoint = edit.snapPoint ?? null;
    const prevGuides = edit.snapGuides ?? [];
    const guidesChanged =
      prevGuides.length !== snapGuides.length ||
      prevGuides.some(
        (g, i) =>
          g.x1 !== snapGuides[i]?.x1 ||
          g.y1 !== snapGuides[i]?.y1 ||
          g.x2 !== snapGuides[i]?.x2 ||
          g.y2 !== snapGuides[i]?.y2,
      );
    if (prevPoint?.x !== snapPoint?.x || prevPoint?.y !== snapPoint?.y || guidesChanged) {
      store.set({ pathEdit: { ...edit, snapGuides, snapPoint } });
    }

    const local = applyVector(inverse, delta);
    this.writeVector(edit.id, moveVectorVertices(gesture.net, gesture.vertexIds, local.x, local.y), false);
  }

  private dragVecBend(gesture: Extract<Gesture, { kind: "vec-bend" }>, client: Vec) {
    const edit = this.store.view.pathEdit;
    const inverse = invertMatrix(gesture.matrix);
    if (!edit || !inverse) return;
    const local = applyVector(inverse, { x: client.x - gesture.start.x, y: client.y - gesture.start.y });
    this.writeVector(edit.id, bendVectorSegment(gesture.net, gesture.segId, gesture.t, local), false);
  }

  private dragVecBendVertex(gesture: Extract<Gesture, { kind: "vec-bend-vertex" }>, client: Vec) {
    const edit = this.store.view.pathEdit;
    const inverse = invertMatrix(gesture.matrix);
    if (!edit || !inverse) return;
    const vertex = gesture.net.vertices.find((v) => v.id === gesture.vertexId);
    const inc = gesture.net.segments.find((s) => s.start === gesture.vertexId || s.end === gesture.vertexId);
    if (!vertex || !inc) return;
    const to = applyMatrix(inverse, client);
    const end = inc.start === gesture.vertexId ? "start" : "end";
    const offset = { x: to.x - vertex.x, y: to.y - vertex.y };
    this.writeVector(edit.id, moveVectorHandle(gesture.net, inc.id, end, offset, "full"), false);
  }

  private dragVecMarquee(gesture: Extract<Gesture, { kind: "vec-marquee" }>, client: Vec) {
    const edit = this.store.view.pathEdit;
    if (!edit) return;
    const minX = Math.min(gesture.start.x, client.x);
    const maxX = Math.max(gesture.start.x, client.x);
    const minY = Math.min(gesture.start.y, client.y);
    const maxY = Math.max(gesture.start.y, client.y);
    const hits = [...gesture.base];
    const seen = new Set(hits);
    for (const v of gesture.net.vertices) {
      const at = applyMatrix(gesture.matrix, v);
      if (at.x >= minX && at.x <= maxX && at.y >= minY && at.y <= maxY && !seen.has(v.id)) {
        seen.add(v.id);
        hits.push(v.id);
      }
    }
    const prev = edit.selectedVertices ?? [];
    const unchanged = hits.length === prev.length && prev.every((id) => seen.has(id));
    const a = clientToScreen(this.store, { x: minX, y: minY });
    const b = clientToScreen(this.store, { x: maxX, y: maxY });
    this.store.set({
      pathEdit: {
        ...edit,
        selectedVertices: unchanged ? prev : hits,
        marquee: { x1: a.x, y1: a.y, x2: b.x, y2: b.y },
      },
    });
  }

  private dragVecHandle(gesture: Extract<Gesture, { kind: "vec-handle" }>, client: Vec, alt: boolean) {
    const edit = this.store.view.pathEdit;
    const inverse = invertMatrix(gesture.matrix);
    if (!edit || !inverse) return;
    const seg = gesture.net.segments.find((s) => s.id === gesture.segId);
    const vertexId = seg ? (gesture.end === "start" ? seg.start : seg.end) : "";
    const vertex = gesture.net.vertices.find((v) => v.id === vertexId);
    if (!vertex) return;
    const to = applyMatrix(inverse, client);
    const mirror =
      gesture.mirror === "full" ? "full" : alt || vertex.mirror === "none" || !vertex.mirror ? "none" : "angle";
    const offset = { x: to.x - vertex.x, y: to.y - vertex.y };
    this.writeVector(edit.id, moveVectorHandle(gesture.net, gesture.segId, gesture.end, offset, mirror), false);
  }

  private deletePoints() {
    const store = this.store;
    const edit = store.view.pathEdit;
    if (!edit) return;
    const node = store.node(edit.id);
    if (!node?.svg) return;
    if (node.vector) {
      const ids = edit.selectedVertices ?? [];
      if (!ids.length) return;
      const next = deleteVectorVertices(node.vector, ids);
      store.checkpoint();
      if (next.segments.length === 0 || next.vertices.length === 0) {
        store.edit((doc) => doc.deleteNodes([edit.id]));
        store.checkpoint();
        store.set({ pathEdit: null, selection: [] });
      } else {
        this.writeVector(edit.id, next, true);
        store.checkpoint();
        store.set({ pathEdit: { ...edit, selectedVertices: [] } });
      }
      return;
    }
    const all = svgPaths(node.svg);
    store.checkpoint();
    store.edit((doc) => {
      const remaining = all.map((path, index) => {
        const refs = edit.selected.filter((ref) => ref.path === index);
        const subpaths = P.parsePath(path.d);
        return refs.length
          ? P.removeAnchors(
              subpaths,
              refs.map((ref) => ({ path: ref.sub, anchor: ref.anchor })),
            )
          : subpaths;
      });
      if (remaining.every((subpaths) => subpaths.length === 0)) {
        doc.deleteNodes([edit.id]);
        return;
      }
      remaining.forEach((subpaths, index) => {
        doc.setPathData(edit.id, index, P.serializePath(subpaths), { refit: false });
      });
      doc.refitPaths(edit.id);
    });
    store.checkpoint();
    if (store.node(edit.id)) store.set({ pathEdit: { ...edit, selected: [] } });
    else store.set({ pathEdit: null, selection: [] });
  }

  private nudgePoints(dx: number, dy: number) {
    const store = this.store;
    const edit = store.view.pathEdit;
    if (!edit) return;
    const zoom = store.view.camera.zoom;
    // Nudges are in canvas pixels: a screen vector of dx times the zoom.
    const delta = { x: dx * zoom, y: dy * zoom };
    const vec = store.node(edit.id)?.vector;
    if (vec) {
      const ids = edit.selectedVertices ?? [];
      const matrix = readSvgMatrix(store, edit.id);
      const inverse = matrix ? invertMatrix(matrix) : null;
      if (!ids.length || !inverse) return;
      const local = applyVector(inverse, delta);
      this.writeVector(edit.id, moveVectorVertices(vec, ids, local.x, local.y), true);
      return;
    }
    const models = readPathModels(store, edit.id);
    store.edit((doc) => {
      for (const model of models) {
        const refs = edit.selected.filter((ref) => ref.path === model.index);
        const inverse = invertMatrix(model.matrix);
        if (!refs.length || !inverse) continue;
        const local = applyVector(inverse, delta);
        let subpaths = model.subpaths;
        for (const ref of refs) {
          const anchor = subpaths[ref.sub]?.anchors[ref.anchor];
          if (anchor)
            subpaths = P.moveAnchor(subpaths, ref.sub, ref.anchor, { x: anchor.x + local.x, y: anchor.y + local.y });
        }
        doc.setPathData(edit.id, model.index, P.serializePath(subpaths), { refit: false });
      }
      doc.refitPaths(edit.id);
    });
  }
}

export {
  applyMatrix,
  canJoinSelected,
  canSplitSvg,
  enterPathEdit,
  finishPenDraft,
  handleAnchors,
  isEditableVector,
  joinSelectedPoints,
  type PathModel,
  readPathModels,
  reverseEditedPath,
  setPathEditMode,
  smoothSelectedPoints,
  splitSvgSelection,
};
