import { isSnapshot, restoreSnapshot, type Snapshot, type VersionManifest } from "@straye/doc";
import {
  Button,
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  cn,
  Input,
  MenuItem,
  Modal,
  useToast,
} from "@straye/ui";
import { useEffect, useRef, useState } from "react";
import { api, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useMutation, useQuery } from "~/lib/live";
import { type Collab, useCollab, useCollabView } from "../collab";
import { CloseIcon } from "../icons";
import { usePresence, usePresenceValue } from "../presence";
import { type EditorStore, useView } from "../store";

type PersonRef = { userId: string; name: string; email: string | null; kind: "person" | "agent"; guest: boolean };
type Version = {
  _id: string;
  key: string;
  createdAt: number;
  name: string | null;
  namedBy: PersonRef | null;
  createdBy: PersonRef[];
  edits: number;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Today, 14:02", "Yesterday, 18:44", "Sep 27, 09:12". */
export function versionTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const startOfToday = new Date(now).setHours(0, 0, 0, 0);
  if (at >= startOfToday) return `Today, ${time}`;
  if (at >= startOfToday - 86_400_000) return `Yesterday, ${time}`;
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${time}`;
}

export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function firstName(name: string) {
  return name.split(" ")[0] ?? name;
}

/**
 * First names, unless two of the people in view share one ("QA Admin" and "QA Editor"): then their full names.
 * Built from everyone the panel mentions, so a name reads the same in every row.
 */
export function nameShortener(names: string[]): (name: string) => string {
  const unique = Array.from(new Set(names));
  const count = new Map<string, number>();
  for (const name of unique) count.set(firstName(name), (count.get(firstName(name)) ?? 0) + 1);
  return (name) => ((count.get(firstName(name)) ?? 0) > 1 ? name : firstName(name));
}

type Short = (name: string) => string;

function versionTitle(version: Version) {
  return version.name ?? "Autosave";
}

function versionDetail(version: Version, short: Short) {
  const when = versionTime(version.createdAt);
  if (version.name) return `${when} · named by ${version.namedBy ? short(version.namedBy.name) : "someone"}`;
  // An agent goes by its access key's name, which is no person's first and last name, so it stays whole.
  const by = listNames(
    version.createdBy.slice(0, 2).map((person) => (person.kind === "agent" ? person.name : short(person.name))),
  );
  const edits = `${version.edits} ${version.edits === 1 ? "edit" : "edits"}`;
  return by ? `${when} · ${edits} by ${by}` : `${when} · ${edits}`;
}

export function HistoryPanel({ store }: { store: EditorStore }) {
  const collab = useCollab();
  const toast = useToast();
  const readOnly = useView((view) => view.readOnly);
  const preview = useCollabView((view) => view.preview);
  const versions = useQuery(api.versions.list, { fileId: collab.fileId as Id<"files"> });
  const presence = usePresence();
  const participants = usePresenceValue((value) => value.participants, []);
  const [loading, setLoading] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const hereNames = [presence?.me.name ?? "", ...participants.map((participant) => participant.user.name)].filter(
    Boolean,
  );
  const short = nameShortener([
    ...hereNames,
    ...(versions ?? []).flatMap((version) => [
      ...version.createdBy.map((person) => person.name),
      ...(version.namedBy ? [version.namedBy.name] : []),
    ]),
  ]);
  const here = Array.from(new Set(hereNames)).map(short);

  const open = async (version: Version) => {
    if (preview?.versionId === version._id) return;
    setLoading(version._id);
    try {
      const snapshot = await collab.loadVersion(version.key);
      collab.set({
        preview: {
          versionId: version._id,
          key: version.key,
          title: versionTitle(version),
          when: versionTime(version.createdAt),
          snapshot,
        },
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : "That version couldn't be opened.", { tone: "error" });
    } finally {
      setLoading(null);
    }
  };

  const restore = async (version: Version) => {
    try {
      const said = await restoreChosen(store, collab, {
        key: version.key,
        title: versionTitle(version),
        when: versionTime(version.createdAt),
        snapshot: preview?.versionId === version._id ? preview.snapshot : null,
      });
      collab.set({ preview: null });
      toast(said);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Restoring didn't work.", { tone: "error" });
    }
  };

  return (
    <aside
      aria-label="Version history"
      className="flex h-full w-[300px] shrink-0 flex-col bg-card shadow-[inset_1px_0_0_var(--color-border)] max-md:hidden"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 pr-3 pl-4 shadow-[inset_0_-1px_0_var(--color-border)]">
        <h2 className="flex-1 text-[13px] leading-4 font-semibold text-text">Version history</h2>
        <button
          type="button"
          aria-label="Close version history"
          onClick={() => collab.set({ panel: "inspector", preview: null })}
          className="flex size-6 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text"
        >
          <CloseIcon size={13} stroke={1.8} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <button
          type="button"
          onClick={() => collab.set({ preview: null })}
          className={cn(
            "flex w-full flex-col gap-0.5 px-4 py-3.5 text-left shadow-[inset_0_-1px_0_var(--color-border)]",
            !preview && "bg-selected shadow-[inset_2px_0_0_var(--color-accent),inset_0_-1px_0_var(--color-border)]",
          )}
        >
          <span className="text-[12.5px] leading-4 font-semibold text-text">Current version</span>
          <span className="text-xs leading-4 text-text-2">{listNames(here)} · editing now</span>
        </button>
        {versions === undefined ? (
          <div className="flex flex-col gap-2 px-4 py-4">
            <span className="h-3 w-32 rounded bg-skeleton-soft" />
            <span className="h-3 w-44 rounded bg-skeleton-soft" />
          </div>
        ) : versions.length === 0 ? (
          <p className="px-4 py-5 text-[12.5px] leading-[18px] text-text-2">
            No versions yet. Straye saves one every 10 minutes while the file changes, and when everyone leaves.
          </p>
        ) : (
          versions.map((version) => (
            <VersionRow
              key={version._id}
              version={version}
              active={preview?.versionId === version._id}
              loading={loading === version._id}
              renaming={renaming === version._id}
              readOnly={readOnly}
              short={short}
              onOpen={() => void open(version)}
              onRestore={() => void restore(version)}
              onRename={() => setRenaming(version._id)}
              onRenamed={() => setRenaming(null)}
            />
          ))
        )}
      </div>
      {!readOnly && (
        <div className="flex gap-2 px-4 pt-3 pb-4 shadow-[inset_0_1px_0_var(--color-border)]">
          <Button className="flex-1" onClick={() => collab.set({ naming: true })}>
            Name this version
          </Button>
        </div>
      )}
    </aside>
  );
}

function VersionRow({
  version,
  active,
  loading,
  renaming,
  readOnly,
  short,
  onOpen,
  onRestore,
  onRename,
  onRenamed,
}: {
  version: Version;
  active: boolean;
  loading: boolean;
  renaming: boolean;
  readOnly: boolean;
  short: Short;
  onOpen: () => void;
  onRestore: () => void;
  onRename: () => void;
  onRenamed: () => void;
}) {
  const rename = useMutation(api.versions.rename);
  const toast = useToast();
  const [draft, setDraft] = useState(version.name ?? "");
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (renaming) {
      setDraft(version.name ?? "");
      requestAnimationFrame(() => input.current?.select());
    }
  }, [renaming, version.name]);

  const commit = () => {
    onRenamed();
    if (draft.trim() === (version.name ?? "")) return;
    void rename({ versionId: version._id, name: draft }).catch((error: unknown) =>
      toast(errorMessage(error), { tone: "error" }),
    );
  };

  const row = (
    <div
      className={cn(
        "group flex w-full items-start gap-3 px-4 py-3.5 text-left shadow-[inset_0_-1px_0_var(--color-border)]",
        active && "bg-selected shadow-[inset_2px_0_0_var(--color-accent),inset_0_-1px_0_var(--color-border)]",
      )}
    >
      {renaming ? (
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Input
            ref={input}
            value={draft}
            aria-label="Version name"
            placeholder="Name this version"
            maxLength={80}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") commit();
              if (event.key === "Escape") onRenamed();
            }}
            className="h-7 text-[12.5px]"
          />
          <span className="truncate text-xs leading-4 text-text-2">{versionDetail(version, short)}</span>
        </div>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          onDoubleClick={() => !readOnly && onRename()}
          className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
          aria-current={active}
        >
          <span className={cn("truncate text-[12.5px] leading-4 text-text", version.name && "font-semibold")}>
            {versionTitle(version)}
          </span>
          <span className="truncate text-xs leading-4 text-text-2">
            {loading ? "Opening…" : versionDetail(version, short)}
          </span>
        </button>
      )}
      {active && !readOnly && (
        <Button size="sm" variant="primary" onClick={onRestore} className="h-7 px-2.5 text-xs">
          Restore
        </Button>
      )}
    </div>
  );

  if (readOnly) return row;
  return (
    <ContextMenu>
      <ContextMenuTrigger render={row} />
      <ContextMenuPopup>
        <MenuItem onClick={onOpen}>Preview</MenuItem>
        <MenuItem onClick={onRestore}>Restore this version</MenuItem>
        <MenuItem onClick={onRename}>{version.name ? "Rename" : "Name this version"}</MenuItem>
      </ContextMenuPopup>
    </ContextMenu>
  );
}

/**
 * Restores a version and says what happened. A whole-file doc is made to match it here, as one change this person
 * can undo. A file stored per page holds one page here, so its rooms restore it on the server, page by page, after
 * saving the file as it is now as "Before restore", which is the way back.
 */
export async function restoreChosen(
  store: EditorStore,
  collab: Pick<Collab, "loadVersion" | "restoreOnServer">,
  version: { key: string; title: string; when: string; snapshot: Snapshot | VersionManifest | null },
): Promise<string> {
  if (store.view.readOnly) throw new Error("Viewers can't restore versions.");
  if (store.shell) {
    const { missing } = await collab.restoreOnServer(version.key);
    const gone = !missing.length
      ? ""
      : missing.length === 1
        ? " One page of it couldn't be read and stayed as it was."
        : ` ${missing.length} pages of it couldn't be read and stayed as they were.`;
    return `Restored "${version.title}" from ${version.when}. The file as it was is in version history as "Before restore".${gone}`;
  }
  const snapshot = version.snapshot ?? (await collab.loadVersion(version.key));
  if (!isSnapshot(snapshot)) throw new Error("That version couldn't be read.");
  restoreVersion(store, snapshot);
  return `Restored "${version.title}" from ${version.when}. Ctrl Z undoes it.`;
}

/** Makes the live file match a version, as one change this person can undo. */
export function restoreVersion(store: EditorStore, snapshot: Parameters<typeof restoreSnapshot>[1]) {
  if (store.view.readOnly) throw new Error("Viewers can't restore versions.");
  store.checkpoint();
  store.edit((doc) => restoreSnapshot(doc, snapshot));
  store.checkpoint();
}

/** "Name this version" from the file menu or the panel: saves the file as it is now under a name. */
export function NameVersionDialog() {
  const collab = useCollab();
  const toast = useToast();
  const open = useCollabView((view) => view.naming);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setName("");
  }, [open]);
  return (
    <Modal
      open={open}
      onOpenChange={(next) => collab.set({ naming: next })}
      title="Name this version"
      description="Saves the file as it is now, so anyone on the team can come back to it."
      onSubmit={() => {
        if (!name.trim() || busy) return;
        setBusy(true);
        collab
          .nameVersion(name.trim())
          .then(() => {
            collab.set({ naming: false });
            toast(`Saved "${name.trim()}" to version history.`);
          })
          .catch((error: unknown) =>
            toast(error instanceof Error ? error.message : "Saving the version didn't go through.", { tone: "error" }),
          )
          .finally(() => setBusy(false));
      }}
      actions={
        <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
          {busy ? "Saving…" : "Save version"}
        </Button>
      }
    >
      <Input
        autoFocus
        value={name}
        maxLength={80}
        aria-label="Version name"
        placeholder="Before the dark palette pass"
        onChange={(event) => setName(event.target.value)}
      />
    </Modal>
  );
}
