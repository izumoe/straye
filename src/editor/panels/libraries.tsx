import { Dialog } from "@base-ui/react/dialog";
import {
  applyLibrary,
  buildLibrary,
  droppedLibraryRefs,
  type LibraryCopy,
  libraries as libraryCopies,
  libraryUsage,
  listComponents,
  removedComponents,
  removeLibrary,
} from "@straye/doc";
import { Button, ConfirmDialog, cn } from "@straye/ui";
import { useEffect, useMemo, useState } from "react";
import { api } from "~/lib/api";
import { inSentence, plural } from "~/lib/format";
import { useQuery } from "~/lib/live";
import { useCollab } from "../collab";
import { CloseIcon } from "../icons";
import { detachAcrossPages } from "../pages";
import { type EditorStore, useEditor, useView } from "../store";
import { ComponentGlyph, LibraryGlyph } from "./component-icons";

// Team libraries in the editor (08 Components, "Library dialogs"): the Libraries dialog (add, update and remove the
// team's libraries in this file), Publish library (this file's components and tokens as a new version), and the
// banner that offers a library's newer version. Files hold their own copy of each library (LibraryCopy in the doc),
// so nothing changes here until someone accepts; overrides survive the update because they are keyed by the
// library's node ids, which stay the same between versions.

type TeamLibrary = {
  fileId: string;
  name: string;
  version: number;
  publishedAt: number;
  publishedBy: string;
  componentCount: number;
  tokenCount: number;
  note: string | null;
  /** A Straye library shared into a client workspace, by the controller's name. */
  sharedFrom: string | null;
};

/** The team's libraries, or none for a signed-out visitor (who can't use them). */
function useTeamLibraries(): TeamLibrary[] | undefined {
  const collab = useCollab();
  return useQuery(api.libraries.list, collab.member ? {} : "skip") as TeamLibrary[] | undefined;
}

type Room = NonNullable<EditorStore["room"]>;

/** This file's library calls to Convex, with its room pass (set by the editor), or an error to show. */
function libraryRoom(store: EditorStore): Required<Pick<Room, "latestLibrary" | "publishLibrary">> {
  const { latestLibrary, publishLibrary } = store.room ?? {};
  if (!latestLibrary || !publishLibrary) throw new Error("This file isn't connected. Reload and try again.");
  return { latestLibrary, publishLibrary };
}

/** Detaches a library's instances on a paged file's pages this browser hasn't loaded, on the server. */
function detacher(store: EditorStore) {
  return async (pageIds: string[], refs: string[]) => {
    const detach = store.room?.detach;
    if (!detach) throw new Error("This file isn't connected. Reload and try again.");
    await detach(pageIds, refs).catch(() => {
      throw new Error("Detaching the library's instances on other pages didn't work.");
    });
  };
}

/** A library's latest published version, read with this file's room pass (this file's own with `own`). */
async function fetchLatestLibrary(store: EditorStore, fileId: string, own = false): Promise<LibraryCopy> {
  return libraryRoom(store).latestLibrary(own ? null : fileId);
}

/**
 * Downloads a library's latest version and puts it in this file (enable, or accept an update), as one undo step.
 * `detached` counts instances of components the version dropped, which became plain layers.
 */
export async function applyLatestLibrary(
  store: EditorStore,
  fileId: string,
): Promise<{ copy: LibraryCopy; detached: number }> {
  const copy = await fetchLatestLibrary(store, fileId);
  // A paged file's other pages detach instances of components this version dropped first (pages.ts).
  await detachAcrossPages(store, droppedLibraryRefs(store.doc.librariesMap.get(fileId), copy), detacher(store));
  store.checkpoint();
  const result = store.edit((doc) => applyLibrary(doc, copy));
  store.checkpoint();
  return { copy, detached: result?.detached ?? 0 };
}

/** The toast after accepting an update, saying what happened to instances of components the library removed. */
function updatedMessage(name: string, version: number, detached: number): string {
  const base = `${name} updated to version ${version}. Overrides were kept.`;
  if (!detached) return base;
  return detached === 1
    ? `${base} 1 instance of a removed component is now plain layers.`
    : `${base} ${plural(detached, "instance")} of removed components are now plain layers.`;
}

export function LibrariesButton() {
  const store = useEditor();
  const collab = useCollab();
  if (!collab.member) return null;
  return (
    <button
      type="button"
      onClick={() => store.set({ librariesDialog: true })}
      className="flex h-7 w-full items-center justify-center gap-1.5 rounded-[8px] bg-tray text-[12.5px] leading-4 font-medium text-text shadow-[0_0_0_1px_var(--color-line-soft)] hover:bg-hover dark:bg-[#222226]"
    >
      <span className="text-text-2">
        <LibraryGlyph />
      </span>
      Libraries
    </button>
  );
}

const shell =
  "fixed top-1/2 left-1/2 z-50 max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-[24px] bg-tray p-1.5 shadow-dialog outline-none";
const backdrop = "fixed inset-0 z-50 bg-[rgb(14_18_27/0.28)]";

function DialogFrame({
  open,
  onClose,
  title,
  description,
  width,
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  width: number;
  footer: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className={backdrop} />
        <Dialog.Popup className={shell} style={{ width }}>
          <div className="flex flex-col gap-3.5 rounded-[18px] bg-card p-5 shadow-inner">
            <div className="flex items-center justify-between">
              <Dialog.Title className="text-[17px] leading-[22px] font-semibold tracking-[-0.03em] text-text">
                {title}
              </Dialog.Title>
              <Dialog.Close aria-label="Close" className="text-text-2 hover:text-text">
                <CloseIcon />
              </Dialog.Close>
            </div>
            <Dialog.Description className="text-[12.5px] leading-[18px] tracking-[-0.01em] text-text-2">
              {description}
            </Dialog.Description>
            {children}
          </div>
          <div className="flex h-[52px] items-center justify-between gap-2 pr-2 pl-3.5">{footer}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function LibrariesDialog() {
  const store = useEditor();
  const open = useView((view) => view.librariesDialog);
  const readOnly = useView((view) => view.readOnly);
  // Doc changes only matter while the dialog is open: closed, it reads nothing (a drag no longer scans the file).
  const tick = useView((view) => (view.librariesDialog ? view.docTick : -1));
  const team = useTeamLibraries();
  const fileId = store.room?.fileId ?? "";
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<LibraryCopy | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick follows doc changes.
  const { used, usage } = useMemo(
    () =>
      open
        ? {
            used: new Map(libraryCopies(store.doc).map((copy) => [copy.fileId, copy])),
            usage: libraryUsage(store.doc),
          }
        : { used: new Map<string, LibraryCopy>(), usage: new Map<string, number>() },
    [store, tick, open],
  );
  const mine = team?.find((library) => library.fileId === fileId);
  const others = (team ?? []).filter((library) => library.fileId !== fileId);
  // Libraries this file uses that the team no longer publishes still show, so they can be removed.
  const orphans = Array.from(used.values()).filter((copy) => !others.some((library) => library.fileId === copy.fileId));
  const close = () => store.set({ librariesDialog: false });

  const run = async (id: string, work: () => Promise<void>) => {
    setBusy(id);
    try {
      await work();
    } catch (error) {
      store.onError?.(error);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <DialogFrame
        open={open}
        onClose={close}
        title="Libraries"
        description="Published by your team. Add one to use its components and tokens in this file."
        width={460}
        footer={
          <>
            <span className="text-[13px] leading-4 tracking-ui text-text-2">
              {mine ? `This file is published, version ${mine.version}` : "This file is not published"}
            </span>
            {!readOnly && (
              <Button
                size="sm"
                variant="quiet"
                onClick={() => store.set({ librariesDialog: false, publishDialog: true })}
              >
                {mine ? "Publish update" : "Publish this file"}
              </Button>
            )}
          </>
        }
      >
        <div className="flex max-h-[360px] flex-col overflow-y-auto rounded-[10px] shadow-[0_0_0_1px_var(--color-line)]">
          {team === undefined ? (
            <p className="p-3 text-[12.5px] text-text-fade">Loading…</p>
          ) : others.length + orphans.length === 0 ? (
            <p className="p-3 text-[12.5px] leading-[18px] text-text-fade">
              Nobody on the team has published a library yet. Open a file with components and choose Publish library in
              its file menu.
            </p>
          ) : null}
          {others.map((library) => {
            const copy = used.get(library.fileId);
            const outdated = copy && copy.version < library.version;
            return (
              <LibraryRow
                key={library.fileId}
                name={library.sharedFrom ? `${library.name} · from ${library.sharedFrom}` : library.name}
                active={!!copy}
                detail={
                  copy
                    ? outdated
                      ? `Version ${copy.version} in this file, ${library.version} published ${inSentence(library.publishedAt)}`
                      : `Version ${copy.version}, ${plural(usage.get(library.fileId) ?? 0, "instance")} here`
                    : `Version ${library.version}, ${plural(library.componentCount, "component")}, by ${library.publishedBy}`
                }
                action={
                  readOnly ? null : outdated ? (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(library.fileId, async () => {
                          const { detached } = await applyLatestLibrary(store, library.fileId);
                          store.notify?.(updatedMessage(library.name, library.version, detached));
                        })
                      }
                    >
                      {busy === library.fileId ? "Updating…" : "Update"}
                    </Button>
                  ) : copy ? (
                    <Button size="sm" variant="ghost" className="text-danger-text" onClick={() => setRemoving(copy)}>
                      Remove
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(library.fileId, async () => {
                          await applyLatestLibrary(store, library.fileId);
                          store.notify?.(`Added ${library.name}. Its components are in the Assets tab.`);
                          store.set({ leftTab: "assets" });
                        })
                      }
                    >
                      {busy === library.fileId ? "Adding…" : "Add"}
                    </Button>
                  )
                }
              />
            );
          })}
          {orphans.map((copy) => (
            <LibraryRow
              key={copy.fileId}
              name={copy.name}
              active
              detail={`Version ${copy.version}, no longer published`}
              action={
                readOnly ? null : (
                  <Button size="sm" variant="ghost" className="text-danger-text" onClick={() => setRemoving(copy)}>
                    Remove
                  </Button>
                )
              }
            />
          ))}
        </div>
      </DialogFrame>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(next) => !next && setRemoving(null)}
        title={`Remove ${removing?.name ?? "library"}?`}
        body={
          removing && usage.get(removing.fileId)
            ? `Its ${plural(usage.get(removing.fileId) ?? 0, "instance")} in this file become plain layers, so nothing on the canvas changes.`
            : "Its components leave the Assets tab. Nothing on the canvas changes."
        }
        confirmLabel="Remove"
        onConfirm={() => {
          const copy = removing;
          setRemoving(null);
          if (!copy) return;
          // A paged file's other pages detach the library's instances first (pages.ts); then it goes here.
          void detachAcrossPages(store, droppedLibraryRefs(copy, null), detacher(store))
            .then(() => {
              store.checkpoint();
              store.edit((doc) => removeLibrary(doc, copy.fileId));
              store.checkpoint();
            })
            .catch((error: unknown) => store.onError?.(error));
        }}
      />
    </>
  );
}

function LibraryRow({
  name,
  detail,
  active,
  action,
}: {
  name: string;
  detail: string;
  active: boolean;
  action: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 p-3 shadow-[inset_0_-1px_0_var(--color-line-soft)] last:shadow-none">
      <span
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-[9px]",
          active ? "bg-accent-tint text-accent" : "bg-tray text-text-2 dark:bg-[#222226]",
        )}
      >
        <ComponentGlyph size={14} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13.5px] leading-[18px] font-semibold tracking-ui text-text">{name}</span>
        <span className="truncate text-xs leading-4 text-text-fade">{detail}</span>
      </span>
      {action}
    </div>
  );
}

export function PublishDialog() {
  const store = useEditor();
  const open = useView((view) => view.publishDialog);
  // Listing the file's components walks every layer: only while the dialog is open, not on every edit.
  const tick = useView((view) => (view.publishDialog ? view.docTick : -1));
  const team = useTeamLibraries();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const fileId = store.room?.fileId ?? "";
  const mine = team?.find((library) => library.fileId === fileId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick follows doc changes.
  const contents = useMemo(() => {
    if (!open) return { rows: [], tokens: 0 };
    const components = listComponents(store.doc, { libraries: false });
    const rows = new Map<string, { name: string; detail: string; count: number }>();
    for (const info of components) {
      const key = info.setId ?? info.id;
      const row = rows.get(key);
      if (row) {
        row.count++;
        row.detail = `${row.count} variants`;
      } else
        rows.set(key, { name: info.setName ?? info.name, detail: info.setId ? "1 variant" : "Component", count: 1 });
    }
    return { rows: Array.from(rows.values()), tokens: store.doc.tokens().length };
  }, [store, tick, open]);
  // The version published last, to say which components this one removes: files using them get plain layers.
  const [previous, setPrevious] = useState<LibraryCopy | null>(null);
  const publishedVersion = mine?.version;
  useEffect(() => {
    setPrevious(null);
    if (!open || !publishedVersion || !fileId) return;
    let live = true;
    fetchLatestLibrary(store, fileId, true)
      .then((copy) => live && setPrevious(copy))
      .catch(() => {
        // Without the last version there is nothing to compare; publishing still works.
      });
    return () => {
      live = false;
    };
  }, [open, publishedVersion, fileId, store]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick follows doc changes.
  const removed = useMemo(
    () =>
      previous
        ? removedComponents(previous, buildLibrary(store.doc, { fileId, name: "", version: 0, publishedAt: 0 }))
        : [],
    [previous, store, fileId, tick],
  );
  const close = () => {
    store.set({ publishDialog: false });
    setNote("");
  };

  const publish = async () => {
    setBusy(true);
    try {
      const copy = buildLibrary(store.doc, { fileId, name: "", version: 0, publishedAt: 0 });
      const { version } = await libraryRoom(store).publishLibrary({ nodes: copy.nodes, tokens: copy.tokens }, note);
      store.notify?.(`Published version ${version}. The team can use it from Libraries.`);
      close();
    } catch (error) {
      store.onError?.(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogFrame
      open={open}
      onClose={close}
      title="Publish library"
      description="Everyone on the team can use this file's components and tokens in their files. Files keep the version they have until they accept an update."
      width={420}
      footer={
        <>
          <span className="text-[13px] leading-4 tracking-ui text-text-2">Version {(mine?.version ?? 0) + 1}</span>
          <Button size="sm" variant="primary" disabled={busy || !contents.rows.length} onClick={() => void publish()}>
            {busy ? "Publishing…" : mine ? "Publish update" : "Publish first version"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] leading-4 font-semibold tracking-ui text-text">In this version</span>
        <div className="flex max-h-[240px] flex-col overflow-y-auto rounded-[10px] shadow-[0_0_0_1px_var(--color-line)]">
          {contents.rows.length === 0 && (
            <p className="p-3 text-[12.5px] leading-[18px] text-text-fade">
              No components yet. Select a frame and press Ctrl Alt K to make one.
            </p>
          )}
          {contents.rows.map((row) => (
            <div
              key={row.name + row.detail}
              className="flex h-9 shrink-0 items-center gap-2.5 px-3 shadow-[inset_0_-1px_0_var(--color-line-soft)]"
            >
              <span className="text-violet">
                <ComponentGlyph />
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] leading-4 text-text">{row.name}</span>
              <span className="text-xs leading-4 text-text-fade">{row.detail}</span>
            </div>
          ))}
          <div className="flex h-9 shrink-0 items-center gap-2.5 px-3">
            <span className="size-3 rounded-[4px] bg-accent" />
            <span className="min-w-0 flex-1 text-[13px] leading-4 text-text">Tokens</span>
            <span className="text-xs leading-4 text-text-fade">{contents.tokens}</span>
          </div>
        </div>
        {removed.length > 0 && (
          <p
            role="note"
            className="rounded-[10px] bg-danger-bg px-3 py-2.5 text-[12.5px] leading-[18px] text-danger-text"
          >
            Removed since version {publishedVersion}: {removed.join(", ")}. Files using{" "}
            {removed.length === 1 ? "it" : "them"} keep {removed.length === 1 ? "its" : "their"} layers as plain frames
            when they update.
          </p>
        )}
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-[13px] leading-4 font-semibold tracking-ui text-text">What changed</span>
        <textarea
          value={note}
          onChange={(event) => setNote(event.currentTarget.value)}
          onKeyDown={(event) => event.stopPropagation()}
          maxLength={500}
          rows={3}
          placeholder="Optional, shown to files with the update"
          className="resize-none rounded-[10px] bg-card px-3 py-2.5 text-[13px] leading-[18px] text-text shadow-[0_0_0_1px_var(--color-line)] outline-none placeholder:text-text-3 focus:shadow-focus"
        />
      </label>
    </DialogFrame>
  );
}

/** "Straye UI has an update": one library at a time, until accepted or put off for this session. */
export function LibraryUpdateBanner() {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const tick = useView((view) => view.docTick);
  const team = useTeamLibraries();
  const [later, setLater] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick follows doc changes.
  const pending = useMemo(() => {
    if (!team || readOnly) return null;
    for (const copy of libraryCopies(store.doc)) {
      const latest = team.find((library) => library.fileId === copy.fileId);
      if (latest && latest.version > copy.version && !later.has(`${copy.fileId}:${latest.version}`)) return latest;
    }
    return null;
  }, [team, store, tick, later, readOnly]);
  if (!pending) return null;
  return (
    <div
      role="status"
      className="pointer-events-auto flex items-center gap-3 rounded-[12px] bg-card py-1.5 pr-1.5 pl-3 shadow-popup"
    >
      <span className="text-accent">
        <svg width={13} height={13} viewBox="0 0 24 24" fill="none" aria-hidden>
          <path
            d="M12 4v10m0 0 4-4m-4 4-4-4M5 19h14"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className="text-[12.5px] leading-4 text-text" title={pending.note ?? undefined}>
        {pending.name} has an update, version {pending.version}
      </span>
      <button
        type="button"
        onClick={() => setLater((current) => new Set(current).add(`${pending.fileId}:${pending.version}`))}
        className="h-[26px] rounded-[8px] px-2.5 text-[12.5px] leading-4 text-text-2 hover:bg-hover hover:text-text"
      >
        Later
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const { detached } = await applyLatestLibrary(store, pending.fileId);
            store.notify?.(updatedMessage(pending.name, pending.version, detached));
          } catch (error) {
            store.onError?.(error);
          } finally {
            setBusy(false);
          }
        }}
        className="h-[26px] rounded-[8px] bg-accent px-2.5 text-[12.5px] leading-4 font-semibold text-white hover:bg-accent-hover disabled:opacity-60"
      >
        {busy ? "Updating…" : "Update"}
      </button>
    </div>
  );
}
