import { Button } from "@straye/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { EmptyState, Skeleton } from "~/components/empty-state";
import { type FileView, useFileActions } from "~/components/files/file-actions";
import { type Column, FileRow, ListHeader } from "~/components/files/file-views";
import { BatchBar, Page, PageHeader } from "~/components/files/page-bits";
import { canEdit, useMe } from "~/components/signed-in";
import { api } from "~/lib/api";
import { relativeTime } from "~/lib/format";
import { useQuery } from "~/lib/live";
import { hasMod } from "~/lib/platform";
import { prefetchLive, readsTeamFiles } from "~/lib/prefetch";

export const Route = createFileRoute("/_app/archive")({
  head: () => ({ meta: [{ title: "Archive | Nollie" }] }),
  loader: ({ context }) => {
    if (readsTeamFiles(context.me)) prefetchLive(context.queryClient, api.files.archived, {});
  },
  component: Archive,
});

const columns: Column[] = [
  { label: "Archived", width: 180, value: (file) => (file.archivedAt ? relativeTime(file.archivedAt) : "") },
  { label: "By", width: 160, value: (file) => file.archivedByName ?? "" },
];

function Archive() {
  const me = useMe();
  const files = useQuery(api.files.archived, {});
  const actions = useFileActions();
  const editable = canEdit(me);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const picked = (files ?? []).filter((file) => selected.has(file._id));
  const toggle = (file: FileView) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(file._id)) next.delete(file._id);
      else next.add(file._id);
      return next;
    });

  return (
    <Page gap={24}>
      <PageHeader
        title="Archive"
        subtitle="Archived files stay searchable but leave Recents and Files. Anyone on the team can bring them back."
      />
      {files === undefined ? (
        <Skeleton className="h-[112px] w-full" />
      ) : files.length === 0 ? (
        <EmptyState
          title="Nothing archived"
          body="Archive a file from its menu to clear it out of Recents and Files."
        />
      ) : (
        <div className="flex flex-col">
          <ListHeader columns={columns} selectable={editable} trailingWidth={120} />
          {files.map((file) => (
            <FileRow
              key={file._id}
              file={file}
              columns={columns}
              selected={selected.has(file._id)}
              onToggle={editable ? toggle : undefined}
              selection={picked}
              onPick={(picked, event) =>
                editable && (selected.size > 0 || hasMod(event) || event.shiftKey)
                  ? toggle(picked)
                  : actions.open(picked)
              }
              trailing={
                <span className="flex w-[120px] justify-end">
                  {editable && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => actions.unarchive([file])}
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
                    >
                      Unarchive
                    </Button>
                  )}
                </span>
              }
            />
          ))}
        </div>
      )}
      <BatchBar
        files={picked}
        canEdit={editable}
        onClear={() => setSelected(new Set())}
        onUnarchive={() => {
          actions.unarchive(picked);
          setSelected(new Set());
        }}
        onDelete={() => {
          actions.remove(picked);
          setSelected(new Set());
        }}
      />
    </Page>
  );
}
