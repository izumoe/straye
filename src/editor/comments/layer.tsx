import { Avatar, cn } from "@straye/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type Id } from "~/lib/api";
import { useMutation, useQuery } from "~/lib/live";
import { portraitFor } from "~/lib/people";
import { type Collab, type CommentDraft, useCollab, useCollabView } from "../collab";
import { SparkIcon } from "../panels/people";
import { usePresence } from "../presence";
import { type EditorStore, useEditor, useView } from "../store";
import { ResolvedIcon } from "./icons";

type PersonRef = { userId: string; name: string; email: string | null; kind: "person" | "agent"; guest: boolean };
export type Thread = {
  _id: string;
  pageId: string;
  nodeId: string | null;
  offset: { x: number; y: number };
  x: number;
  y: number;
  createdAt: number;
  author: PersonRef;
  body: string;
  replyCount: number;
  lastActivityAt: number;
  resolved: boolean;
  unread: boolean;
  participants: string[];
};

const NO_THREADS: Thread[] = [];

export function useThreads(): Thread[] {
  const collab = useCollab();
  const threads = useQuery(api.comments.threads, collab.member ? { fileId: collab.fileId as Id<"files"> } : "skip");
  return threads ?? NO_THREADS;
}

/** Where a pin points, in world coordinates: on its node when the node is still on the page, else where it was left. */
export function pinPoint(
  store: EditorStore,
  pin: { nodeId: string | null; offset: { x: number; y: number }; x: number; y: number; pageId: string },
) {
  const node = pin.nodeId ? store.node(pin.nodeId) : undefined;
  if (node && node.pageId === pin.pageId) {
    const rect = store.rect(node.id);
    if (rect) return { x: rect.x + pin.offset.x, y: rect.y + pin.offset.y };
  }
  return { x: pin.x, y: pin.y };
}

/** The deepest node under a screen point, for anchoring a new comment. */
function nodeAt(clientX: number, clientY: number): string | null {
  for (const element of document.elementsFromPoint(clientX, clientY)) {
    const holder = (element as HTMLElement).closest?.<HTMLElement>("[data-world] [data-node-id]");
    if (holder?.dataset.nodeId) return holder.dataset.nodeId;
  }
  return null;
}

export function draftAt(store: EditorStore, clientX: number, clientY: number): CommentDraft {
  const point = store.toWorld(clientX, clientY);
  const nodeId = nodeAt(clientX, clientY);
  const rect = nodeId ? store.rect(nodeId) : null;
  return {
    pageId: store.view.pageId,
    nodeId: rect ? nodeId : null,
    offset: rect ? { x: point.x - rect.x, y: point.y - rect.y } : { x: 0, y: 0 },
    x: point.x,
    y: point.y,
  };
}

export function openThread(collab: Collab, store: EditorStore, thread: Thread, focus = false) {
  if (thread.pageId !== store.view.pageId) store.setPage(thread.pageId);
  collab.set({ thread: thread._id, draft: null, ...(thread.resolved ? { showResolved: true } : {}) });
  if (!focus) return;
  // Bring the pin into view once the page has laid out.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const viewport = store.viewport;
      if (!viewport) return;
      const point = pinPoint(store, thread);
      const { zoom } = store.view.camera;
      store.set({
        camera: {
          zoom,
          // Leave room on the right for the thread card, where there is room for it.
          x: viewport.clientWidth / 2 - (viewport.clientWidth > 700 ? 160 : 0) - point.x * zoom,
          y: viewport.clientHeight / (viewport.clientWidth > 700 ? 2 : 4) - point.y * zoom,
        },
      });
    }),
  );
}

/** `only` narrows the pins shown (the player shows those on the layers it is presenting). */
export function CommentsLayer({ only }: { only?: (thread: Thread) => boolean } = {}) {
  const store = useEditor();
  const collab = useCollab();
  const threads = useThreads();
  const camera = useView((view) => view.camera);
  const pageId = useView((view) => view.pageId);
  const tick = useView((view) => view.layoutTick);
  const show = useView((view) => view.settings.comments);
  const { thread: open, draft, showResolved } = useCollabView((view) => view);
  const ref = useRef<HTMLDivElement | null>(null);
  const presence = usePresence();
  const moveThread = useMutation(api.comments.move);
  const latest = useRef(threads);
  latest.current = threads;
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const [points, setPoints] = useState<Map<string, { x: number; y: number }>>(new Map());

  // Placing comments, and opening them from their pins, before the canvas's own pointer handling sees the press.
  useEffect(() => {
    const canvas = ref.current?.parentElement;
    if (!canvas || !collab.member) return;
    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const pin = (event.target as Element | null)?.closest?.<HTMLElement>("[data-comment-pin]");
      if (pin) {
        event.stopPropagation();
        event.preventDefault();
        const id = pin.dataset.commentPin ?? "";
        // A press opens the thread; the person who started it can also drag the pin somewhere else.
        const thread = latest.current.find((candidate) => candidate._id === id);
        const movable = !!thread && thread.author.userId === presence?.me.id;
        const start = { x: event.clientX, y: event.clientY };
        let moved = false;
        const onMove = (move: PointerEvent) => {
          if (!movable) return;
          if (!moved && Math.hypot(move.clientX - start.x, move.clientY - start.y) < 4) return;
          moved = true;
          const origin = canvas.getBoundingClientRect();
          setDrag({ id, x: move.clientX - origin.left, y: move.clientY - origin.top });
        };
        const onUp = (up: PointerEvent) => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          if (!moved) {
            collab.set({ thread: collab.view.thread === id ? null : id, draft: null });
            return;
          }
          // Dropped off the canvas (on a panel): the pin stays where it was.
          const bounds = canvas.getBoundingClientRect();
          const inside =
            up.clientX >= bounds.left &&
            up.clientX <= bounds.right &&
            up.clientY >= bounds.top &&
            up.clientY <= bounds.bottom;
          if (!inside) return setDrag(null);
          const spot = draftAt(store, up.clientX, up.clientY);
          void moveThread({
            threadId: id as Id<"commentThreads">,
            ...(spot.nodeId ? { nodeId: spot.nodeId } : {}),
            offset: spot.offset,
            x: spot.x,
            y: spot.y,
          })
            .catch((error: unknown) => store.onError?.(error))
            .finally(() => setDrag(null));
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        return;
      }
      if (store.view.tool !== "comment" || store.view.panning) return;
      event.stopPropagation();
      event.preventDefault();
      store.setSettings({ comments: true });
      collab.set({ thread: null, draft: draftAt(store, event.clientX, event.clientY) });
    };
    canvas.addEventListener("pointerdown", down, true);
    return () => canvas.removeEventListener("pointerdown", down, true);
  }, [store, collab, presence, moveThread]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measures as the layout moves.
  useLayoutEffect(() => {
    const next = new Map<string, { x: number; y: number }>();
    for (const thread of threads) {
      if (thread.pageId === pageId) next.set(thread._id, pinPoint(store, thread));
    }
    setPoints((previous) => (JSON.stringify([...previous]) === JSON.stringify([...next]) ? previous : next));
  }, [threads, pageId, tick, store]);

  // A copied comment link (#comment-<id>) opens its thread once the threads are in.
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current || threads === NO_THREADS) return;
    const id = window.location.hash.match(/^#comment-(\w+)$/)?.[1];
    if (!id) return;
    linked.current = true;
    const thread = threads.find((candidate) => candidate._id === id);
    if (thread) openThread(collab, store, thread, true);
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }, [threads, collab, store]);

  // A thread that was deleted closes.
  useEffect(() => {
    if (open && threads !== NO_THREADS && !threads.some((thread) => thread._id === open)) collab.set({ thread: null });
  }, [open, threads, collab]);

  // Visitors on a shared link can't comment: the C key leaves them on the move tool.
  const tool = useView((view) => view.tool);
  useEffect(() => {
    if (!collab.member && tool === "comment") store.set({ tool: "move" });
  }, [collab, tool, store]);

  if (!collab.member) return <div ref={ref} hidden />;
  const visible = show
    ? threads.filter(
        (thread) =>
          thread.pageId === pageId &&
          (!thread.resolved || showResolved || thread._id === open) &&
          (!only || only(thread)),
      )
    : [];

  return (
    <div ref={ref} className="pointer-events-none absolute inset-0 overflow-hidden" data-comments-layer>
      {visible.map((thread) => {
        const point = points.get(thread._id);
        if (!point) return null;
        const dragged = drag?.id === thread._id ? drag : null;
        return (
          <Pin
            key={thread._id}
            thread={thread}
            open={thread._id === open}
            x={dragged ? dragged.x : point.x * camera.zoom + camera.x}
            y={dragged ? dragged.y : point.y * camera.zoom + camera.y}
          />
        );
      })}
      {draft && draft.pageId === pageId && (
        <DraftPin
          x={pinPoint(store, draft).x * camera.zoom + camera.x}
          y={pinPoint(store, draft).y * camera.zoom + camera.y}
        />
      )}
    </div>
  );
}

/** Rounded on three corners, pointed at the bottom left, where the comment is. */
const BUBBLE = "rounded-tl-[17px] rounded-tr-[17px] rounded-br-[17px] rounded-bl-[4px]";

function Pin({ thread, open, x, y }: { thread: Thread; open: boolean; x: number; y: number }) {
  const size = open ? 34 : 30;
  const author = thread.author;
  return (
    <button
      type="button"
      data-comment-pin={thread._id}
      aria-label={`Comment by ${author.name}: ${thread.body}`}
      className={cn(
        "pointer-events-auto absolute flex items-center justify-center transition-[width,height] duration-100",
        BUBBLE,
        open
          ? "bg-accent shadow-[0_0_0_3px_var(--color-accent-tint),0_6px_14px_-6px_rgb(14_18_27/0.4)]"
          : thread.unread
            ? "bg-card shadow-[0_0_0_2px_var(--color-accent),0_4px_12px_-4px_rgb(14_18_27/0.3)]"
            : "bg-card shadow-[0_0_0_1px_var(--color-line),0_4px_12px_-4px_rgb(14_18_27/0.3)]",
        thread.resolved && !open && "opacity-50",
      )}
      style={{ left: x, top: y - size, width: size, height: size }}
    >
      {thread.resolved && !open ? (
        <span className="text-text-2">
          <ResolvedIcon size={14} />
        </span>
      ) : author.kind === "agent" ? (
        <span className="grid size-[22px] place-items-center rounded-full bg-violet">
          <SparkIcon size={10} />
        </span>
      ) : (
        <Avatar name={author.name} src={portraitFor(author.email)} size={open ? 26 : 22} />
      )}
    </button>
  );
}

function DraftPin({ x, y }: { x: number; y: number }) {
  return (
    <div
      className={cn(
        "absolute flex size-[34px] items-center justify-center bg-accent text-white shadow-[0_0_0_3px_var(--color-accent-tint)]",
        BUBBLE,
      )}
      style={{ left: x, top: y - 34 }}
    >
      <span className="text-[18px] leading-none font-semibold">+</span>
    </div>
  );
}
