import { CanvasDoc, startingFrame } from "@straye/doc";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import type * as Y from "yjs";
import { Collab, CollabContext } from "~/editor/collab";
import { Player } from "~/editor/prototype/player/player";
import { type Room, useRoom } from "~/editor/room";
import { api, type Id } from "~/lib/api";
import { useAction, useQuery } from "~/lib/live";

// A shared prototype: the file's share link (the same slug as /f/<slug>) opening straight into present mode.
// Signed out, it plays read only when the file is shared with anyone who has the link; team members play it on
// their own room pass and can comment on what they see. ?page= and ?frame= pick where it starts. It plays one page's
// doc on the file's shell (room.paged): the shell's page meta says which page has a flow, and only
// the page that plays is loaded.

type Search = { page?: string; frame?: string };

export const Route = createFileRoute("/proto/$slug")({
  head: () => ({ meta: [{ title: "Prototype | Nollie" }] }),
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...(typeof search.page === "string" ? { page: search.page } : {}),
    ...(typeof search.frame === "string" ? { frame: search.frame } : {}),
  }),
  component: () => <SharedPrototype />,
});

function SharedPrototype() {
  const { slug } = Route.useParams();
  const navigate = useNavigate();
  const me = useQuery(api.auth.me, {});
  const authLoading = me === undefined;
  const isAuthenticated = Boolean(me);
  const search = Route.useSearch();
  const found = useQuery(api.sharing.resolve, authLoading ? "skip" : { slug });

  const query = new URLSearchParams(search).toString();
  const href = `/proto/${slug}${query ? `?${query}` : ""}`;
  useEffect(() => {
    if (found?.kind !== "private" || authLoading || isAuthenticated) return;
    const settle = setTimeout(() => void navigate({ to: "/sign-in", search: { redirect: href }, replace: true }), 1500);
    return () => clearTimeout(settle);
  }, [found, authLoading, isAuthenticated, navigate, href]);

  if (!found || (found.kind === "private" && !isAuthenticated)) return <Message title="Opening prototype…" />;
  if (found.kind === "missing")
    return (
      <Message title="This link doesn't open anything" body="The file was deleted or archived, or the link is wrong." />
    );
  if (found.kind === "private")
    return (
      <Message
        title="This prototype is private"
        body="Only its team can open it. Ask someone on the team to share the file with anyone who has the link."
      />
    );
  if (found.kind === "member") return <MemberPrototype fileId={found.fileId as Id<"files">} slug={slug} />;
  return <PublicPrototype fileId={found.fileId} slug={slug} name={found.name} />;
}

function MemberPrototype({ fileId, slug }: { fileId: Id<"files">; slug: string }) {
  const room = useRoom(fileId);
  const file = useQuery(api.files.get, { fileId });
  return <Playing room={room} fileId={fileId} slug={slug} name={file?.name ?? ""} member />;
}

function PublicPrototype({ fileId, slug, name }: { fileId: Id<"files">; slug: string; name: string }) {
  const mint = useAction(api.sharing.publicToken);
  const publicPass = useCallback(() => mint({ slug }), [mint, slug]);
  const room = useRoom(fileId, publicPass);
  return <Playing room={room} fileId={fileId} slug={slug} name={name} member={false} />;
}

function Playing({
  room,
  fileId,
  slug,
  name,
  member,
}: {
  room: Room;
  fileId: Id<"files">;
  slug: string;
  name: string;
  member: boolean;
}) {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const collab = useMemo(() => new Collab(fileId, room.pass, member), [fileId, room.pass, member]);
  const [start, setStart] = useState<{ pageId: string; frameId: string; ydoc: Y.Doc } | null>(null);
  // The page loaded with no frame to start on.
  const [empty, setEmpty] = useState(false);

  // Until a page plays (the player then shows its page SEO, player.tsx), the tab names the file.
  useEffect(() => {
    if (name && !start) document.title = `${name} prototype | Nollie`;
  }, [name, start]);

  // Where to start, once the doc is here: the asked for page and frame, else the first page with a flow.
  useEffect(() => {
    if (!room.ready || start) return;
    const paged = room.paged;
    if (!paged) return;
    const pages = paged.shell.pages();
    const page =
      pages.find((candidate) => candidate.id === search.page) ??
      pages.find((candidate) => paged.shell.pageMeta(candidate.id)?.frames.some((f) => f.flags.includes("flow"))) ??
      pages[0];
    if (!page) return;
    let live = true;
    void paged.load(page.id).then((ydoc) => {
      if (!live) return;
      const doc = new CanvasDoc(ydoc, { shell: paged.shell, pageId: page.id });
      const frame = search.frame && doc.isArtboard(search.frame) ? search.frame : startingFrame(doc, page.id);
      doc.dispose();
      if (frame) setStart({ pageId: page.id, frameId: frame, ydoc });
      else setEmpty(true);
    });
    return () => {
      live = false;
    };
  }, [room.ready, room.paged, search.page, search.frame, start]);

  if (!room.ready || !start) {
    if (room.refused) return <Message title="This prototype isn't shared any more" body={room.refused} />;
    if (room.ready && empty) return <Message title="Nothing to present" body="This file has no frames yet." />;
    return <Message title="Opening prototype…" />;
  }
  return (
    <CollabContext.Provider value={collab}>
      <Player
        ydoc={start.ydoc}
        shell={room.paged?.shell.ydoc ?? null}
        {...(room.paged
          ? {
              loadPage: (id: string) =>
                room.paged?.load(id) ?? Promise.reject(new Error("This page can't be loaded here.")),
            }
          : {})}
        pageId={start.pageId}
        startFrameId={start.frameId}
        preview="light"
        teamFonts={{ shareSlug: member ? undefined : slug }}
        closeLabel={member ? "Open file" : "Close"}
        onClose={member ? () => void navigate({ to: "/file/$fileId", params: { fileId } }) : undefined}
      />
    </CollabContext.Provider>
  );
}

function Message({ title, body }: { title: string; body?: string }) {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-[#1D1D1D] px-4 text-center text-[#EDEDEF]">
      <p className="text-[15px] leading-5 font-semibold">{title}</p>
      {body && <p className="max-w-xs text-sm leading-[1.45] text-[#A1A1A8]">{body}</p>}
      {body && (
        <Link to="/" className="text-sm font-semibold hover:underline">
          Go to Nollie
        </Link>
      )}
    </div>
  );
}
