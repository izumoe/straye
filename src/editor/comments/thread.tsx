import { Menu } from "@base-ui/react/menu";
import { Avatar, cn, MenuItem, MenuPopup, MenuSeparator, useToast } from "@straye/ui";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Tag } from "~/components/tag";
import { api, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useMutation, useQuery } from "~/lib/live";
import { portraitFor } from "~/lib/people";
import { useCollab, useCollabView } from "../collab";
import { SparkIcon } from "../panels/people";
import { type EditorStore, useEditor, useView } from "../store";
import { DotsIcon } from "./icons";
import { pinPoint, type Thread, useThreads } from "./layer";
import { CommentBody, type Member, MentionInput, useMembers } from "./mention-input";
import { shortAgo } from "./time";

type Comment = {
  _id: string;
  author: { userId: string; name: string; email: string | null; kind: "person" | "agent"; guest: boolean };
  body: string;
  mentions: string[];
  createdAt: number;
  editedAt: number | null;
  mine: boolean;
  canDelete: boolean;
};

const WIDTH = 320;

/** What a comment is about: its node's artboard, else the page. */
export function placeName(store: EditorStore, pin: { nodeId: string | null; pageId: string }): string {
  const node = pin.nodeId ? store.node(pin.nodeId) : undefined;
  if (node) {
    const top = [...store.ancestors(node.id)].pop() ?? node.id;
    return store.node(top)?.name ?? node.name;
  }
  return store.pages().find((page) => page.id === pin.pageId)?.name ?? "This page";
}

export function ThreadPopover() {
  const store = useEditor();
  const collab = useCollab();
  const { thread: openId, draft } = useCollabView((view) => view);
  const show = useView((view) => view.settings.comments);
  const pageId = useView((view) => view.pageId);
  const camera = useView((view) => view.camera);
  const tick = useView((view) => view.layoutTick);
  const threads = useThreads();
  const thread = openId ? threads.find((candidate) => candidate._id === openId) : undefined;
  const pin = draft ?? thread;
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(200);

  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the pin as the layout moves.
  useLayoutEffect(() => {
    setPoint(pin && pin.pageId === pageId ? pinPoint(store, pin) : null);
  }, [pin, pageId, tick, store]);

  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  });

  // Esc closes the card (the comment tool stays on, ready for the next one).
  useEffect(() => {
    if (!openId && !draft) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("textarea, input")) return;
      event.stopPropagation();
      collab.set({ thread: null, draft: null });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openId, draft, collab]);

  // Opening a thread reads it.
  const setRead = useMutation(api.comments.setRead);
  useEffect(() => {
    if (thread?.unread) void setRead({ threadId: thread._id, read: true }).catch(() => {});
  }, [thread?._id, thread?.unread, setRead]);

  if (!show || !pin || !point) return null;
  const viewport = store.viewport;
  const bounds = { width: viewport?.clientWidth ?? 1200, height: viewport?.clientHeight ?? 800 };
  const screen = { x: point.x * camera.zoom + camera.x, y: point.y * camera.zoom + camera.y };
  // Beside the pin where it fits; under it, full width, on a phone.
  const narrow = bounds.width < 500;
  const width = narrow ? bounds.width - 24 : WIDTH;
  const fitsRight = screen.x + 48 + WIDTH < bounds.width - 12;
  const left = narrow ? 12 : fitsRight ? screen.x + 48 : Math.max(12, screen.x - WIDTH - 12);
  const top = narrow
    ? Math.max(12, Math.min(screen.y + 12, bounds.height - height - 12))
    : Math.max(12, Math.min(screen.y - 44, bounds.height - height - 12));

  return (
    <div
      ref={card}
      role="dialog"
      aria-label={draft ? "New comment" : "Comment thread"}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      className="absolute z-30 flex max-h-[min(560px,calc(100%-24px))] flex-col rounded-lg bg-card shadow-popup"
      style={{ left, top, width }}
    >
      {draft ? <NewComment /> : thread ? <ThreadCard thread={thread} /> : null}
    </div>
  );
}

function CardHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-center justify-between gap-2 px-3.5 shadow-[inset_0_-1px_0_var(--color-border)]">
      <span className="min-w-0 truncate text-[13px] leading-4 font-semibold text-text">{title}</span>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}

function NewComment() {
  const store = useEditor();
  const collab = useCollab();
  const toast = useToast();
  const draft = useCollabView((view) => view.draft);
  const create = useMutation(api.comments.create);
  const [busy, setBusy] = useState(false);
  if (!draft) return null;
  return (
    <>
      <CardHeader title={placeName(store, draft)}>
        <button
          type="button"
          onClick={() => collab.set({ draft: null })}
          className="h-[26px] rounded-[7px] px-[9px] text-xs leading-4 text-text-2 hover:bg-hover hover:text-text"
        >
          Cancel
        </button>
      </CardHeader>
      <div className="p-2.5">
        <MentionInput
          autoFocus
          busy={busy}
          placeholder="Add a comment. @ to mention someone"
          onCancel={() => collab.set({ draft: null })}
          onSubmit={(body, mentions) => {
            setBusy(true);
            return create({
              fileId: collab.fileId as Id<"files">,
              pageId: draft.pageId,
              ...(draft.nodeId ? { nodeId: draft.nodeId } : {}),
              offset: draft.offset,
              x: draft.x,
              y: draft.y,
              body,
              mentions,
            })
              .then((threadId) => {
                collab.set({ draft: null, thread: threadId });
                // On a phone, one comment at a time: back to looking around.
                if (window.matchMedia("(max-width: 639px)").matches) store.set({ tool: "move" });
              })
              .catch((error: unknown) => {
                toast(errorMessage(error), { tone: "error" });
                throw error;
              })
              .finally(() => setBusy(false));
          }}
        />
      </div>
    </>
  );
}

function ThreadCard({ thread }: { thread: Thread }) {
  const store = useEditor();
  const collab = useCollab();
  const toast = useToast();
  const members = useMembers();
  const comments = useQuery(api.comments.thread, { threadId: thread._id });
  const reply = useMutation(api.comments.reply);
  const setResolved = useMutation(api.comments.setResolved);
  const setRead = useMutation(api.comments.setRead);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement | null>(null);

  // New replies scroll into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the count changes.
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [comments?.length]);

  const fail = (error: unknown) => toast(errorMessage(error), { tone: "error" });

  return (
    <>
      <CardHeader title={placeName(store, thread)}>
        <button
          type="button"
          onClick={() => {
            void setResolved({ threadId: thread._id, resolved: !thread.resolved })
              .then(() => {
                if (!thread.resolved) {
                  collab.set({ thread: null });
                  toast("Resolved. Find it under resolved comments.");
                }
              })
              .catch(fail);
          }}
          className="flex h-[26px] items-center rounded-[7px] px-[9px] text-xs leading-4 font-semibold text-text shadow-[0_0_0_1px_var(--color-line)] hover:bg-hover"
        >
          {thread.resolved ? "Reopen" : "Resolve"}
        </button>
        <Menu.Root>
          <Menu.Trigger
            aria-label="Thread actions"
            className="flex size-[26px] items-center justify-center rounded-[7px] text-text-2 hover:bg-hover hover:text-text data-[popup-open]:bg-hover"
          >
            <DotsIcon />
          </Menu.Trigger>
          <MenuPopup>
            <MenuItem
              onClick={() => {
                void setRead({ threadId: thread._id, read: false })
                  .then(() => collab.set({ thread: null }))
                  .catch(fail);
              }}
            >
              Mark as unread
            </MenuItem>
            <MenuItem
              onClick={() => {
                void navigator.clipboard
                  .writeText(`${window.location.origin}${window.location.pathname}#comment-${thread._id}`)
                  .then(() => toast("Link to the comment copied."));
              }}
            >
              Copy link
            </MenuItem>
          </MenuPopup>
        </Menu.Root>
      </CardHeader>
      <div ref={list} className="flex min-h-0 flex-col gap-3.5 overflow-y-auto overscroll-contain p-3.5">
        {comments === undefined ? (
          <span className="h-4 w-40 animate-pulse rounded bg-skeleton-soft" />
        ) : (
          comments?.map((comment) => (
            <CommentRow key={comment._id} comment={comment} members={members} threadId={thread._id} />
          ))
        )}
      </div>
      <div className="shrink-0 px-2.5 pb-2.5">
        <MentionInput
          compact
          // Opening a thread puts the caret in its reply, so what's typed next is the reply and not a string of
          // canvas shortcuts. Not on touch screens, where it would throw up the keyboard over the canvas.
          autoFocus={!window.matchMedia("(pointer: coarse)").matches}
          busy={busy}
          placeholder="Reply"
          submitLabel="Reply"
          onCancel={() => collab.set({ thread: null })}
          onSubmit={(body, mentions) => {
            setBusy(true);
            return reply({ threadId: thread._id, body, mentions })
              .catch((error: unknown) => {
                fail(error);
                throw error;
              })
              .finally(() => setBusy(false));
          }}
        />
      </div>
    </>
  );
}

export function PersonFace({ person, size }: { person: Comment["author"]; size: number }) {
  if (person.kind === "agent") {
    return (
      <span className="grid shrink-0 place-items-center rounded-full bg-violet" style={{ width: size, height: size }}>
        <SparkIcon size={Math.round(size * 0.45)} />
      </span>
    );
  }
  return <Avatar name={person.name} src={portraitFor(person.email)} size={size} />;
}

function CommentRow({ comment, members, threadId }: { comment: Comment; members: Member[]; threadId: string }) {
  const collab = useCollab();
  const toast = useToast();
  const edit = useMutation(api.comments.edit);
  const remove = useMutation(api.comments.remove);
  const [editing, setEditing] = useState(false);
  const fail = (error: unknown) => toast(errorMessage(error), { tone: "error" });
  return (
    <div className="group flex gap-2.5">
      <PersonFace person={comment.author} size={24} />
      <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <div className="flex items-baseline gap-1.5">
          <span className="truncate text-[13px] leading-4 font-semibold text-text">{comment.author.name}</span>
          {comment.author.guest && <Tag>Guest</Tag>}
          <span className="shrink-0 text-xs leading-4 text-text-fade">
            {shortAgo(comment.createdAt)}
            {comment.editedAt ? " · edited" : ""}
          </span>
          {(comment.mine || comment.canDelete) && !editing && (
            <Menu.Root>
              <Menu.Trigger
                aria-label="Comment actions"
                className="ml-auto flex size-5 shrink-0 items-center justify-center rounded-[5px] text-text-2 opacity-0 group-hover:opacity-100 hover:bg-hover focus-visible:opacity-100 data-[popup-open]:opacity-100"
              >
                <DotsIcon size={12} />
              </Menu.Trigger>
              <MenuPopup>
                {comment.mine && <MenuItem onClick={() => setEditing(true)}>Edit</MenuItem>}
                {comment.mine && <MenuSeparator />}
                <MenuItem
                  danger
                  onClick={() => {
                    void remove({ commentId: comment._id })
                      .then(({ threadDeleted }) => {
                        if (threadDeleted && collab.view.thread === threadId) collab.set({ thread: null });
                      })
                      .catch(fail);
                  }}
                >
                  Delete
                </MenuItem>
              </MenuPopup>
            </Menu.Root>
          )}
        </div>
        {editing ? (
          <div className="pt-1">
            <MentionInput
              autoFocus
              initial={comment.body}
              initialMentions={comment.mentions}
              placeholder="Edit comment"
              submitLabel="Save"
              onCancel={() => setEditing(false)}
              onSubmit={(body, mentions) =>
                edit({ commentId: comment._id, body, mentions })
                  .then(() => setEditing(false))
                  .catch((error: unknown) => {
                    fail(error);
                    throw error;
                  })
              }
            />
          </div>
        ) : (
          <p className={cn("text-[13px] leading-[19px] tracking-[-0.01em] break-words whitespace-pre-wrap text-body")}>
            <CommentBody body={comment.body} mentions={comment.mentions} members={members} />
          </p>
        )}
      </div>
    </div>
  );
}
