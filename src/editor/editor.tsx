import { docFromSnapshot, isManifest, type LibraryCopy } from "@straye/doc";
import { useToast } from "@straye/ui";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { api, type Id } from "~/lib/api";
import { useConvex, useMutation } from "~/lib/live";
import { THUMBNAIL_FORMAT } from "~/lib/page-thumbnail";
import { colorFor } from "~/lib/sync/presence-wire";
import { zoomToFit } from "./actions";
import { Canvas } from "./canvas/canvas";
import { Interactions } from "./canvas/interactions";
import { Collab, CollabContext } from "./collab";
import { CommentsPanel } from "./comments/panel";
import { ThreadPopover } from "./comments/thread";
import { ensureFonts, primaryFamily } from "./fonts";
import "./keyframe-assets";
import { PhoneHeader, PhoneSheet, useIsPhone, useTouchGestures } from "./mobile";
import { CommandPalette } from "./panels/command-palette";
import { FileMenu } from "./panels/file-menu";
import { HistoryPanel, NameVersionDialog } from "./panels/history";
import { HotkeysSheet } from "./panels/hotkeys";
import { Inspector } from "./panels/inspector";
import { LayerContextMenu } from "./panels/layer-menu";
import { FileHeader, LeftPanel } from "./panels/left-panel";
import { LibrariesDialog, LibraryUpdateBanner, PublishDialog } from "./panels/libraries";
import { NudgeSettingsDialog } from "./panels/nudge-settings";
import { OfflineBanner } from "./panels/offline";
import { FollowFrame } from "./panels/people";
import { PreviewBar } from "./panels/preview-bar";
import { ShareDialog } from "./panels/share-dialog";
import { ToolRail } from "./panels/tool-rail";
import { ViewOnlyBanner } from "./panels/view-only";
import { Presence, PresenceContext } from "./presence";
import { PresentHost } from "./prototype/present-host";
import type { OpenRoom } from "./room";
import { SeoDialog } from "./seo/seo-dialog";
import { useShortcuts } from "./shortcuts";
import { type Camera, EditorContext, EditorStore, useEditor as useEditorStore, useTokens, useView } from "./store";
import { TeamFonts } from "./team-fonts";
import { useThumbnails } from "./thumbnails";
import { readable, uploadAsset } from "./uploads";
import { VersionPages } from "./version-pages";

// The editor: left panel, tool rail, canvas and inspector around one EditorStore bound to the file's live doc.

export function Editor({
  room,
  fileId,
  fileName,
  readOnly,
  me,
  member = true,
  shareSlug,
  renamingFile = false,
  onRenameFile,
  staleThumbnail = false,
  thumbnailUrl = null,
  onBack,
}: {
  room: OpenRoom;
  fileId: string;
  fileName: React.ReactNode;
  readOnly: boolean;
  /** Who is editing, as the others in the file see them. */
  me: { id: string; name: string; avatarUrl: string | null; guest?: boolean };
  /** False for someone viewing a shared link signed out: no comments, sharing or version history. */
  member?: boolean;
  /** The share link a signed-out visitor came in by, which is how they get the team's fonts. */
  shareSlug?: string;
  /** The file's name is being edited in the header (fileName is the field then). */
  renamingFile?: boolean;
  /** Offers "Rename file" in the file menu. */
  onRenameFile?: () => void;
  /** The dashboard card is missing or older than the last edit: draw it soon after opening (thumbnails.ts). */
  staleThumbnail?: boolean;
  /** The dashboard card's current picture, redrawn when it no longer loads. */
  thumbnailUrl?: string | null;
  onBack: (flush: () => Promise<void>) => void;
}) {
  const toast = useToast();
  const convex = useConvex();
  const phone = useIsPhone();
  const locked = readOnly || phone;
  // The store swaps the open page's doc in as the page changes (paged-room.ts).
  // biome-ignore lint/correctness/useExhaustiveDependencies: one store per file's rooms; `locked` is kept current below.
  const store = useMemo(() => new EditorStore(null, { readOnly: locked, source: room.paged }), [room.paged]);
  // A role that changes while the file is open (an admin made them a viewer, or an editor again) flips the store in
  // place, so the camera, page and selection stay where they were.
  useEffect(() => {
    if (store.view.readOnly === locked) return;
    store.set({ readOnly: locked, ...(locked ? { tool: "move", editingText: null, pen: null, pathEdit: null } : {}) });
  }, [store, locked]);
  const guest = me.guest === true;
  const collab = useMemo(() => new Collab(fileId, room.pass, member, guest), [fileId, room.pass, member, guest]);
  const view = useSyncExternalStore(
    collab.subscribe,
    () => collab.view,
    () => collab.view,
  );

  // Previewing a version swaps a read-only store over the snapshot in for the live one, for everything but presence.
  // A paged file's version is a manifest: the preview opens the page being looked at, and loads each other page from
  // the version only when it is opened (version-pages.ts).
  const previewStore = useMemo(() => {
    const shown = view.preview;
    if (!shown) return null;
    const content = shown.snapshot;
    const preview = isManifest(content)
      ? new EditorStore(null, {
          readOnly: true,
          source: new VersionPages(
            content,
            (pageId) => collab.loadVersionPage(shown.key, pageId),
            store.view.pageId,
            (error) => toast(error instanceof Error ? error.message : String(error), { tone: "error" }),
          ),
        })
      : new EditorStore(docFromSnapshot(content), { readOnly: true });
    const pageId =
      isManifest(content) && !content.pages.some((page) => page.id === store.view.pageId)
        ? (content.pages[0]?.id ?? store.view.pageId)
        : store.view.pageId;
    preview.set({
      camera: store.view.camera,
      pageId,
      settings: store.view.settings,
      hideUi: store.view.hideUi,
      leftPanel: store.view.leftPanel,
      rightTab: store.view.rightTab,
    });
    return preview;
  }, [view.preview, store, collab, toast]);
  useEffect(() => {
    if (!previewStore) return;
    previewStore.attach();
    return () => previewStore.detach();
  }, [previewStore]);
  const active = previewStore ?? store;
  // Ctrl . and Shift . (shortcuts.ts): the whole interface, or just the left panel.
  const hideUi = useSyncExternalStore(
    active.subscribe,
    () => active.view.hideUi,
    () => false,
  );
  const panel = useSyncExternalStore(
    active.subscribe,
    () => active.view.leftPanel,
    () => true,
  );
  const interactions = useMemo(() => new Interactions(active), [active]);
  const presence = useMemo(
    () =>
      room.awareness
        ? new Presence(store, room.awareness, {
            id: me.id,
            name: me.name,
            color: colorFor(me.id),
            kind: "person",
            ...(me.avatarUrl ? { avatarUrl: me.avatarUrl } : {}),
            ...(me.guest ? { guest: true } : {}),
          })
        : null,
    [store, room.awareness, me.id, me.name, me.avatarUrl, me.guest],
  );
  useEffect(() => {
    // Dev only, like __editor: lets browser QA read and feed presence.
    if (import.meta.env.DEV) (window as unknown as { __presence?: Presence | null }).__presence = presence;
    presence?.attach();
    return () => presence?.detach();
  }, [presence]);

  useEffect(() => {
    // Dev only: lets browser QA read the editor's state.
    if (import.meta.env.DEV) (window as unknown as { __editor?: EditorStore }).__editor = store;
    store.attach();
    return () => store.detach();
  }, [store]);

  // Uploads (images, thumbnails) go straight to storage with the room pass the sync uses (uploads.ts).
  useEffect(() => {
    store.upload = (file: Blob) => uploadAsset(fileId, file);
    store.onError = (error) =>
      toast(error instanceof Error ? error.message : "Something went wrong.", { tone: "error" });
    store.notify = (message) => toast(message);
    const token = async () => (await room.pass()).token;
    store.room = {
      fileId,
      token,
      detach: async (pageIds, refs) => {
        await convex.action(api.docOps.detach, { fileId, pageIds, refs });
      },
      publishLibrary: async (library, note) => {
        try {
          return await convex.action(api.libraries.publish, {
            fileId,
            library: JSON.stringify(library),
            ...(note ? { note } : {}),
          });
        } catch (error) {
          throw readable(error, "Publishing didn't go through. Try again.");
        }
      },
      keepSplineScene: async (url) => {
        try {
          return await convex.action(api.uploadsNode.fetchSplineScene, { fileId, url });
        } catch (error) {
          throw readable(error, "The Spline scene didn't load. Try again.");
        }
      },
      latestLibrary: async (libraryFileId) => {
        try {
          const copy = await convex.action(api.libraries.latest, {
            fileId,
            ...(libraryFileId ? { libraryFileId } : {}),
          });
          return JSON.parse(copy) as LibraryCopy;
        } catch (error) {
          throw readable(error, "The library didn't load. Try again.");
        }
      },
    };
    return () => {
      store.upload = null;
      store.onError = null;
      store.room = null;
    };
  }, [store, room, fileId, toast, convex]);

  // The room refused a change and the page went back to the file as it is: say why.
  useEffect(() => {
    if (room.rolledBack) toast(room.rolledBack.reason, { tone: "error" });
  }, [room.rolledBack, toast]);

  const uploadThumbnail = useCallback(
    async (blob: Blob) => {
      await uploadAsset(fileId, blob, "thumbnail", THUMBNAIL_FORMAT);
    },
    [fileId],
  );
  const requestServerThumbnail = useCallback(async () => {
    await convex.mutation(api.thumbnailWork.request, { fileId });
  }, [fileId, convex]);
  const flushThumbnail = useThumbnails(store, uploadThumbnail, staleThumbnail, thumbnailUrl, requestServerThumbnail);

  useShortcuts(active, interactions, collab);
  useTouchGestures(active, phone);

  const header = (
    <FileHeader
      name={member && !renamingFile ? <FileMenu onRename={onRenameFile}>{fileName}</FileMenu> : fileName}
      onBack={() => onBack(flushThumbnail)}
      panelOpen={panel}
      onTogglePanel={() => active.set({ leftPanel: !active.view.leftPanel })}
    />
  );

  return (
    <EditorContext.Provider value={active}>
      <CollabContext.Provider value={collab}>
        <PresenceContext.Provider value={presence}>
          <FontLoader />
          <TeamFonts shareSlug={member ? undefined : shareSlug} />
          <CameraKeeper />
          <AgentMotion />
          {member && !guest && (
            // The live file's page and selection, even while a version preview swaps the store the rest reads.
            // Guests can't connect agents, so there is nothing to tell.
            <EditorContext.Provider value={store}>
              <FocusReporter fileId={fileId} />
            </EditorContext.Provider>
          )}
          <div className="flex h-dvh overflow-hidden bg-canvas text-text max-sm:flex-col">
            {phone ? (
              <PhoneHeader name={fileName} onBack={() => onBack(flushThumbnail)} />
            ) : (
              !hideUi && panel && <LeftPanel header={header} />
            )}
            <main className="relative flex min-h-0 min-w-0 flex-1">
              <Canvas interactions={interactions} />
              <FollowFrame />
              <ThreadPopover />
              {!phone && !hideUi && <ToolRail />}
              {!panel && !phone && !hideUi && (
                <div className="absolute top-2 left-2 w-[240px] max-w-[calc(100%-16px)] rounded-[12px] bg-card shadow-popup">
                  {header}
                </div>
              )}
              <div className="pointer-events-none absolute top-3 right-0 left-0 z-20 flex flex-col items-center gap-2">
                <OfflineBanner status={room.status} refused={room.refused} />
                <PageLoading />
                {view.preview && <PreviewBar store={store} />}
                {collab.teamMember && !view.preview && !phone && <LibraryUpdateBanner />}
                {readOnly && !phone && !view.preview && <ViewOnlyBanner member={member} guest={guest} />}
              </div>
            </main>
            {hideUi && !phone ? null : view.panel === "history" ? (
              <HistoryPanel store={store} />
            ) : view.panel === "comments" && collab.member ? (
              <CommentsPanel />
            ) : phone ? (
              <PhoneSheet />
            ) : (
              <Inspector />
            )}
          </div>
          <LayerContextMenu />
          <CommandPalette />
          <HotkeysSheet />
          <PresentHost />
          <NudgeSettingsDialog />
          <NameVersionDialog />
          {collab.teamMember && <ShareDialog />}
          <SeoDialog />
          {collab.teamMember && (
            <>
              <LibrariesDialog />
              <PublishDialog />
            </>
          )}
        </PresenceContext.Provider>
      </CollabContext.Provider>
    </EditorContext.Provider>
  );
}

/** A paged file's page on its way from its room: said over the canvas, which stays empty until it lands. */
function PageLoading() {
  const loading = useView((view) => view.pageLoading);
  if (!loading) return null;
  return (
    <div role="status" className="rounded-[10px] bg-card px-3 py-1.5 text-[12.5px] leading-4 text-text-2 shadow-popup">
      Loading page…
    </div>
  );
}

/** Loads the Google Fonts the current page uses. */
function FontLoader() {
  const pageId = useView((view) => view.pageId);
  const editor = useEditorStore();
  const pageFonts = useSyncExternalStore(
    editor.subscribe,
    () => editor.fontFamilies(pageId),
    () => editor.fontFamilies(pageId),
  );
  const tokens = useTokens();
  useEffect(() => {
    const families = new Set<string>(["Inter", ...pageFonts]);
    for (const token of tokens) {
      if (token.type !== "fontFamily") continue;
      for (const value of [token.light, token.dark]) {
        const family = primaryFamily(value);
        if (family) families.add(family);
      }
    }
    ensureFonts(families);
  }, [pageFonts, tokens]);
  return null;
}

/**
 * Tells Convex which file, page and selection this person is looking at, so MCP tools called without a fileId act
 * on "the file the user is looking at" and get_selection sees what they picked. Debounced; re-sent on window focus.
 */
function FocusReporter({ fileId }: { fileId: string }) {
  const report = useMutation(api.mcp.focus);
  const pageId = useView((view) => view.pageId);
  const selection = useView((view) => view.selection);
  const latest = useRef({ pageId, selection });
  latest.current = { pageId, selection };
  const send = useCallback(() => {
    const { pageId: page, selection: ids } = latest.current;
    void report({ fileId: fileId as Id<"files">, ...(page ? { pageId: page } : {}), selection: ids }).catch(() => {});
  }, [report, fileId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: page and selection changes trigger a report.
  useEffect(() => {
    const timer = setTimeout(send, 400);
    return () => clearTimeout(timer);
  }, [send, pageId, selection]);
  useEffect(() => {
    window.addEventListener("focus", send);
    return () => window.removeEventListener("focus", send);
  }, [send]);
  return null;
}

/** Fits the page on first open, and remembers where each page was looked at while the file is open. */
/**
 * The Reduce agent animations setting, as an attribute on the document: agents' working outlines and robots are
 * drawn in several places (the canvas, the pages list), and app.css stills them all from there.
 */
function AgentMotion() {
  const calm = useView((view) => view.settings.reduceAgentMotion);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-calm-agents", calm);
    return () => document.documentElement.removeAttribute("data-calm-agents");
  }, [calm]);
  return null;
}

function CameraKeeper() {
  const editor = useEditorStore();
  const pageId = useView((view) => view.pageId);
  // A paged file's page may still be loading when it opens: it is fitted once it is here.
  const loading = useView((view) => view.pageLoading);
  const cameras = useRef(new Map<string, Camera>());
  const previous = useRef<string | null>(null);
  const unfitted = useRef<string | null>(null);
  useEffect(() => {
    if (!pageId) return;
    if (previous.current !== pageId) {
      if (previous.current) cameras.current.set(previous.current, editor.view.camera);
      previous.current = pageId;
      const saved = cameras.current.get(pageId);
      unfitted.current = null;
      if (saved) editor.set({ camera: saved });
      else if (loading) unfitted.current = pageId;
      else requestAnimationFrame(() => zoomToFit(editor));
    } else if (!loading && unfitted.current === pageId) {
      unfitted.current = null;
      requestAnimationFrame(() => zoomToFit(editor));
    }
  }, [pageId, editor, loading]);
  return null;
}
