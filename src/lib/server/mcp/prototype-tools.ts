import {
  type Action,
  actionProblem,
  type CanvasDoc,
  cleanInteractions,
  cleanPresentation,
  cleanScroll,
  findMain,
  isVirtualId,
  listFlows,
  type NodeData,
  ownInteractions,
  PrototypeError,
  pageInteractions,
  Refusal,
  setFlowStart,
  setInteractions,
  setPresentation,
  setScrollBehavior,
} from "@straye/doc";
import { data, nodeNotFound, ToolError } from "./results";
import type { RoomCall, RoomDeps, RoomOutcome } from "./room-tools";

// The prototyping tools (prototype-tool-definitions.ts), run in the file's room like the node tools. Writes go
// through the doc's own prototype operations, so the editor, these tools and the tests refuse the same things.

type Handler = (doc: CanvasDoc, call: RoomCall, deps: RoomDeps) => Promise<Omit<RoomOutcome, "header">>;

const ok = (value: unknown, extra: Omit<RoomOutcome, "header" | "result"> = { touched: [] }) => ({
  result: { content: [data(value)] },
  ...extra,
});

/** The page a call reads: the one asked for, the one the user is looking at, or the first. */
function pageFor(doc: CanvasDoc, call: RoomCall, pageId: unknown): string {
  if (typeof pageId === "string" && pageId) {
    if (!doc.page(pageId))
      throw new ToolError(
        `Page not found: "${pageId}". Use get_basic_info to list the pages in the currently open file.`,
      );
    return pageId;
  }
  const focused = call.focus?.pageId;
  if (focused && doc.page(focused)) return focused;
  const first = doc.pages()[0];
  if (!first) throw new ToolError("This file has no pages yet. Open it in Nollie once, then try again.");
  return first.id;
}

/** The artboard a layer sits in, for the working indicator. */
function artboardOf(doc: CanvasDoc, id: string): string | null {
  if (!doc.has(id)) return null;
  const top = doc.topLevelOf(id);
  return doc.isArtboard(top) ? top : null;
}

/** An action with the names of where it goes, so a reader needn't look each id up. */
function describeAction(doc: CanvasDoc, action: Action) {
  const out: Record<string, unknown> = { ...action };
  if ("destinationId" in action) out.destinationName = doc.node(action.destinationId)?.name ?? null;
  if (action.type === "setEmbedInput") out.targetName = doc.node(action.targetId)?.name ?? null;
  if (action.type === "changeTo")
    out.variantName =
      findMain(doc.componentSource, action.variantId)?.node.name ?? doc.node(action.variantId)?.name ?? null;
  return out;
}

function describe(doc: CanvasDoc, node: NodeData) {
  const own = new Set(ownInteractions(doc, node.id).map((interaction) => interaction.id));
  const out: Record<string, unknown> = {
    nodeId: node.id,
    name: node.name,
    interactions: (node.interactions ?? []).map((interaction) => ({
      id: interaction.id,
      trigger: interaction.trigger,
      actions: interaction.actions.map((action) => describeAction(doc, action)),
      ...(node.instance && !own.has(interaction.id) ? { inherited: true } : {}),
    })),
  };
  if (node.scroll) out.scroll = node.scroll;
  if (node.flowStart) out.flowStart = node.flowStart;
  if (node.presentation) out.presentation = node.presentation;
  return out;
}

/** Top-level frames a frame leads to by navigating or opening overlays, following links from layer to frame. */
function reachable(doc: CanvasDoc, start: string): string[] {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const frame = queue.shift() as string;
    for (const id of doc.subtreeIds(frame))
      for (const interaction of doc.node(id)?.interactions ?? [])
        for (const action of interaction.actions)
          if (
            (action.type === "navigate" || action.type === "openOverlay" || action.type === "swapOverlay") &&
            doc.isArtboard(action.destinationId) &&
            !seen.has(action.destinationId)
          ) {
            seen.add(action.destinationId);
            queue.push(action.destinationId);
          }
  }
  return [...seen];
}

export const prototypeTools: Record<string, Handler> = {
  async set_interactions(doc, call) {
    const updates = Array.isArray(call.args.updates) ? (call.args.updates as Record<string, unknown>[]) : [];
    if (!updates.length) throw new ToolError("Pass updates: one entry per layer, each with a nodeId.");
    const done: Record<string, unknown>[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    const touched = new Set<string>();
    for (const update of updates) {
      const id = typeof update.nodeId === "string" ? update.nodeId : "";
      const node = doc.node(id);
      if (!node) {
        errors.push({ nodeId: id, error: nodeNotFound(id) });
        continue;
      }
      try {
        // Everything is checked before anything is written, so a refused part leaves the layer as it was (a Yjs
        // transaction can't be rolled back once it has written).
        check(doc, id, update);
        doc.transact(() => {
          if (update.interactions !== undefined) {
            const list = Array.isArray(update.interactions) ? update.interactions : [];
            if (update.append) {
              const own = ownInteractions(doc, id);
              setInteractions(doc, id, [...own, ...list]);
            } else setInteractions(doc, id, list);
          }
          if (update.scroll !== undefined) {
            if (isVirtualId(id)) throw new Refusal("Layers inside an instance scroll like their main's.");
            setScrollBehavior(doc, [id], update.scroll as Parameters<typeof setScrollBehavior>[2]);
          }
          if (update.flowStart !== undefined)
            setFlowStart(doc, id, update.flowStart as Parameters<typeof setFlowStart>[2]);
          if (update.presentation !== undefined)
            setPresentation(doc, id, update.presentation as Parameters<typeof setPresentation>[2]);
        });
        const after = doc.node(id);
        if (after) done.push(describe(doc, after));
        const board = artboardOf(doc, id);
        if (board) touched.add(board);
      } catch (error) {
        if (!(error instanceof Refusal) && !(error instanceof Error)) throw error;
        errors.push({ nodeId: id, error: (error as Error).message });
      }
    }
    return ok(
      { updated: done, ...(errors.length ? { errors } : {}) },
      { touched: [...touched], wrote: done.length > 0 },
    );
  },

  async get_interactions(doc, call) {
    const asked = Array.isArray(call.args.nodeIds)
      ? (call.args.nodeIds as unknown[]).filter((id): id is string => typeof id === "string")
      : [];
    if (asked.length) {
      const nodes: Record<string, unknown>[] = [];
      const errors: { nodeId: string; error: string }[] = [];
      for (const id of asked) {
        const node = doc.node(id);
        if (node) nodes.push(describe(doc, node));
        else errors.push({ nodeId: id, error: nodeNotFound(id) });
      }
      return ok({ nodes, ...(errors.length ? { errors } : {}) });
    }
    const pageId = pageFor(doc, call, call.args.pageId);
    const ids = new Set(pageInteractions(doc, pageId).map((entry) => entry.nodeId));
    for (const id of doc.childIds(null, pageId)) {
      const node = doc.node(id);
      if (node?.flowStart || node?.presentation || node?.scroll) ids.add(id);
    }
    for (const id of doc.childIds(null, pageId))
      for (const layer of doc.subtreeIds(id)) if (doc.node(layer)?.scroll) ids.add(layer);
    const nodes = [...ids].map((id) => doc.node(id)).filter((node): node is NodeData => !!node);
    return ok({ pageId, nodes: nodes.map((node) => describe(doc, node)), count: nodes.length });
  },

  async list_flows(doc, call) {
    const pages =
      typeof call.args.pageId === "string" && call.args.pageId
        ? [pageFor(doc, call, call.args.pageId)]
        : doc.pages().map((page) => page.id);
    const flows = pages.flatMap((pageId) => listFlows(doc, pageId));
    const frames = pages.flatMap((pageId) =>
      doc
        .childIds(null, pageId)
        .filter((id) => doc.isArtboard(id))
        .map((id) => doc.requireNode(id)),
    );
    const incoming = new Map<string, number>();
    for (const pageId of pages)
      for (const { interaction } of pageInteractions(doc, pageId))
        for (const action of interaction.actions)
          if ("destinationId" in action && doc.isArtboard(action.destinationId))
            incoming.set(action.destinationId, (incoming.get(action.destinationId) ?? 0) + 1);
    return ok({
      flows: flows.map((flow) => ({
        nodeId: flow.id,
        name: flow.name,
        description: flow.description,
        pageId: flow.pageId,
        frameName: doc.node(flow.id)?.name ?? "",
        device: doc.node(flow.id)?.presentation?.device ?? "none",
        reaches: reachable(doc, flow.id).map((id) => ({ nodeId: id, name: doc.node(id)?.name ?? "" })),
      })),
      frames: frames.map((frame) => ({
        nodeId: frame.id,
        name: frame.name,
        pageId: frame.pageId,
        linksIn: incoming.get(frame.id) ?? 0,
        interactiveLayers: doc.subtreeIds(frame.id).filter((id) => doc.node(id)?.interactions?.length).length,
      })),
      count: flows.length,
      howToPlay:
        "In the editor, select a frame and press Ctrl Alt Enter. To share, the file's share link plays as a prototype at /proto/<slug> (Share, then Share prototype).",
    });
  },
};

/** Throws what the doc would refuse in an update, without writing anything. */
function check(doc: CanvasDoc, id: string, update: Record<string, unknown>) {
  const node = doc.requireNode(id);
  const clean = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (error) {
      if (error instanceof PrototypeError) throw new Refusal(error.message);
      throw error;
    }
  };
  if (update.interactions !== undefined) {
    if (isVirtualId(id))
      throw new Refusal(
        "Layers inside an instance do what their main component does. Set interactions on the main, or on the instance itself.",
      );
    const list = clean(() => cleanInteractions(update.interactions));
    for (const interaction of list)
      for (const action of interaction.actions) {
        const problem = actionProblem(doc, node, action);
        if (problem) throw new Refusal(problem);
      }
  }
  if (update.scroll !== undefined && update.scroll !== null) clean(() => cleanScroll(update.scroll));
  const screenOnly = (what: string) => {
    if (!doc.isArtboard(id)) throw new Refusal(`${what} go on top-level frames, and "${node.name}" is inside a frame.`);
  };
  if (update.flowStart !== undefined) screenOnly("Flow starting points");
  if (update.presentation !== undefined) {
    screenOnly("Presentation settings");
    if (update.presentation !== null) clean(() => cleanPresentation(update.presentation));
  }
}
