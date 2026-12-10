import { useToast } from "@straye/ui";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Skeleton } from "~/components/empty-state";
import * as optimistic from "~/components/files/optimistic";
import { canEdit, isGuest, type Me, SignedIn, useMe } from "~/components/signed-in";
import { type EditorComponent, LazyEditor, loadEditor, loadedEditor } from "~/editor/load-editor";
import { FileHeader } from "~/editor/panels/file-header";
import { isOpen, type Room, useRoom } from "~/editor/room";
import { primeRoomPass } from "~/editor/room-pass";
import { thumbnailStale } from "~/editor/thumbnail-stale";
import { api, type FileView, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useLiveReady, useMutation, useQuery } from "~/lib/live";
import { portraitFor } from "~/lib/people";
import { hasMod } from "~/lib/platform";
import { prefetchLive } from "~/lib/prefetch";
import { callRpc } from "~/lib/rpc";
import { adoptLiveSession, requireSession } from "~/lib/session";

export const Route = createFileRoute("/file/$fileId")({
  beforeLoad: async ({ context, location }) => {
    const me = await requireSession(context.queryClient, location.href);
    if (!me.team) throw redirect({ to: "/" });
    return { me: me as Me };
  },
  loader: ({ context, params }) => {
    const fileId = params.fileId as Id<"files">;
    if (context.me.team.paused) return;
    void loadEditor();
    primeRoomPass(fileId, () => callRpc(api.rooms.token, { fileId }));
    prefetchLive(context.queryClient, api.files.get, { fileId });
  },
  head: () => ({ meta: [{ title: "Nollie" }] }),
  pendingComponent: () => <Loading />,
  component: EditorRoute,
});

function EditorRoute() {
  const { me } = Route.useRouteContext();
  const { fileId } = Route.useParams();
  return (
    <SignedIn me={me} fallback={<Loading />}>
      <WorkspaceOfFile fileId={fileId as Id<"files">} />
    </SignedIn>
  );
}

/**
 * A file's link works from any of the person's workspaces: opening it switches them to the file's workspace
 * (workspaces.switchToFile) while the editor starts. Nothing waits on the switch when the file is already in the
 * current workspace, which is nearly always. When it isn't, the file reads as missing until the switch lands and
 * the live session follows; the editor is keyed on the workspace so its room asks for a pass again then.
 */
function WorkspaceOfFile({ fileId }: { fileId: Id<"files"> }) {
  const me = useMe();
  const switchToFile = useMutation(api.workspaces.switchToFile);
  const queryClient = useQueryClient();
  const ready = useLiveReady();
  const [switching, setSwitching] = useState(true);
  const openedIn = useRef(me.team.id);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setSwitching(true);
    switchToFile({ fileId })
      .then((teamId) => {
        if (teamId && teamId !== openedIn.current) return adoptLiveSession(queryClient);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSwitching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ready, fileId, switchToFile, queryClient]);
  // A paused workspace's files stay shut to its members; the dashboard explains and offers their other workspaces.
  if (me.team.paused && !switching) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-canvas text-center text-text">
        <p className="text-[15px] leading-5 font-semibold">{me.team.name} is paused</p>
        <p className="max-w-xs text-sm leading-[1.45] tracking-normal text-text-2">
          The team that manages this workspace has paused it. Its files are safe and nothing has been changed.
        </p>
        <Link to="/" className="text-sm font-semibold text-text hover:underline">
          Back to Nollie
        </Link>
      </div>
    );
  }
  return <FileEditor key={me.team.id} fileId={fileId} switching={switching} />;
}

/** Where "Back to files" goes: the file's folder in Files, or Recents when it sits in no folder. */
function backTarget(file: FileView | null | undefined) {
  return file?.folderId
    ? ({ to: "/files/$folderId", params: { folderId: file.folderId } } as const)
    : ({ to: "/" } as const);
}

/**
 * The file as a list the dashboard showed it in has it (kept from the last visit, lib/query-persist.ts), for the
 * editor to open with before its own lookup has answered over the socket. The lookup replaces it as soon as it does.
 */
function listedFile(queryClient: QueryClient, fileId: Id<"files">): FileView | undefined {
  for (const fn of ["recents", "inFolder", "search", "archived"] as const) {
    for (const [, files] of queryClient.getQueriesData<FileView[]>({ queryKey: ["rpc", "files", fn] })) {
      const file = files?.find((row) => row._id === fileId);
      if (file) return file;
    }
  }
  return undefined;
}

function FileEditor({ fileId, switching }: { fileId: Id<"files">; switching: boolean }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const looked = useQuery(api.files.get, { fileId });
  const file = looked === undefined ? listedFile(queryClient, fileId) : looked;
  // The room starts with the file lookup, not after it: the local copy in IndexedDB, the room pass and the socket
  // all load while the file is found, so a file opened before paints as soon as its name is known. A file that
  // isn't there gets its pass refused ("no longer exists"), which stops the room trying.
  // The room knows admins, editors and viewers; a guest reads it as a viewer.
  const room = useRoom(fileId, undefined, me.team.role === "guest" ? "viewer" : me.team.role);
  const navigate = useNavigate();

  useEffect(() => {
    if (file) document.title = `${file.name} | Nollie`;
  }, [file]);

  const back = (flush?: () => Promise<void>) => {
    const go = () => void navigate(backTarget(file));
    if (!flush) return go();
    // Save a pending thumbnail first, but never hold the person up for long.
    void Promise.race([flush(), new Promise((resolve) => setTimeout(resolve, 2500))]).finally(go);
  };

  // Ctrl Shift D (Cmd Shift D on a Mac) goes back to the dashboard, like the button.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `back` reads the latest file on each press.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (hasMod(event) && event.shiftKey && event.key.toLowerCase() === "d") {
        event.preventDefault();
        back();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [file, navigate]);

  // A file from another of the person's workspaces reads as missing until the switch to that workspace lands.
  if (file === null && switching) return <Loading />;

  if (file === null) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-canvas text-center text-text">
        <p className="text-[15px] leading-5 font-semibold">This file isn't here</p>
        <p className="max-w-xs text-sm leading-[1.45] tracking-normal text-text-2">
          It was deleted, or it belongs to someone else's Scratchpad.
        </p>
        <Link to="/" className="text-sm font-semibold text-text hover:underline">
          Back to Recents
        </Link>
      </div>
    );
  }

  if (!file) {
    const header = (
      <FileHeader name={<Skeleton className="h-4 w-28" />} onBack={() => back()} onTogglePanel={() => {}} panelOpen />
    );
    return <Loading header={header} />;
  }
  // "Opened" waits for the file to be found, so a deleted file's link records nothing.
  return <LiveFile file={file} room={room} onBack={back} />;
}

function LiveFile({
  file,
  room,
  onBack,
}: {
  file: FileView;
  room: Room;
  onBack: (flush?: () => Promise<void>) => void;
}) {
  const me = useMe();
  const fileId = file._id;
  const open = useMutation(api.files.open);
  const ready = useLiveReady();

  // Opening counts for Recents; the file's room records edits.
  useEffect(() => {
    if (ready) void open({ fileId }).catch(() => {});
  }, [ready, open, fileId]);

  const [renaming, setRenaming] = useState(false);
  // A Scratchpad keeps its name, and viewers can't rename.
  const renamable = !file.isScratchpad && canEdit(me);
  const name = renaming ? (
    <RenameFile file={file} onDone={() => setRenaming(false)} />
  ) : (
    <span className="min-w-0 flex-1 truncate text-[13px] leading-4 font-semibold">{file.name}</span>
  );

  // Chosen once, when the editor first shows: switching from the lazy one to the loaded one would remount it.
  const editorView = useRef<EditorComponent | typeof LazyEditor | null>(null);
  const loading = (
    <Loading
      header={<FileHeader name={name} onBack={() => onBack()} onTogglePanel={() => {}} panelOpen />}
      refused={room.refused}
    />
  );
  if (!isOpen(room)) return loading;
  editorView.current ??= loadedEditor() ?? LazyEditor;
  const EditorView = editorView.current;

  return (
    <Suspense fallback={loading}>
      <EditorView
        room={room}
        fileId={fileId}
        fileName={name}
        renamingFile={renaming}
        onRenameFile={renamable ? () => setRenaming(true) : undefined}
        staleThumbnail={thumbnailStale(file)}
        thumbnailUrl={file.thumbnailUrl}
        readOnly={!canEdit(me)}
        me={{ id: me.userId, name: me.name, avatarUrl: portraitFor(me.email), guest: isGuest(me) }}
        onBack={(flush) => onBack(flush)}
      />
    </Suspense>
  );
}

/** The file's name as a field in the editor's header: Enter or leaving it saves, Escape keeps the old name. */
function RenameFile({ file, onDone }: { file: FileView; onDone: () => void }) {
  const renameNow = useMutation(api.files.rename);
  // The header, the dashboard's lists and favorites show the new name at once.
  const rename = useMemo(() => renameNow.withOptimisticUpdate(optimistic.renameFile), [renameNow]);
  const toast = useToast();
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone();
    const next = value?.trim();
    if (!next || next === file.name) return;
    rename({ fileId: file._id, name: next }).catch((error: unknown) => toast(errorMessage(error), { tone: "error" }));
  };
  return (
    <input
      aria-label="File name"
      defaultValue={file.name}
      maxLength={120}
      ref={(element) => {
        if (element && document.activeElement !== element) {
          element.focus();
          element.select();
        }
      }}
      className="-my-1 min-w-0 flex-1 rounded-[6px] bg-card px-1.5 py-1 text-[13px] leading-4 font-semibold text-text shadow-[0_0_0_1px_var(--color-accent)] outline-none"
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish(null);
      }}
    />
  );
}

function Loading({ header, refused }: { header?: React.ReactNode; refused?: string | null }) {
  return (
    <div className="flex h-dvh bg-canvas text-text">
      <aside className="flex h-full w-[240px] shrink-0 flex-col gap-3 bg-card shadow-[inset_-1px_0_0_var(--color-border)] max-sm:hidden">
        {header ?? (
          <div className="flex h-12 items-center px-2.5">
            <Skeleton className="h-4 w-28" />
          </div>
        )}
        <div className="flex flex-col gap-2 px-4">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-3 w-24" />
        </div>
      </aside>
      <div className="flex flex-1 items-center justify-center">
        {refused ? (
          <p className="max-w-xs text-center text-sm leading-[1.45] tracking-normal text-text-2">
            This file couldn't open: {refused}
          </p>
        ) : (
          <span className="text-sm text-text-2">Opening file…</span>
        )}
      </div>
      <aside className="h-full w-[272px] shrink-0 bg-card shadow-[inset_1px_0_0_var(--color-border)] max-md:hidden" />
    </div>
  );
}
