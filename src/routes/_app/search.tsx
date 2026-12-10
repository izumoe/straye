import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { EmptyState, Skeleton } from "~/components/empty-state";
import { useFileActions } from "~/components/files/file-actions";
import { useFileSelection } from "~/components/files/file-selection";
import { type Column, createdByColumn, FileRow, ListHeader } from "~/components/files/file-views";
import { BatchBar, Page, PageHeader } from "~/components/files/page-bits";
import { SidebarSearch } from "~/components/sidebar";
import { canEdit, useMe } from "~/components/signed-in";
import { api } from "~/lib/api";
import { relativeTime } from "~/lib/format";
import { useQuery } from "~/lib/live";

export const Route = createFileRoute("/_app/search")({
  validateSearch: (search: Record<string, unknown>): { q: string } => ({
    q: typeof search.q === "string" ? search.q.slice(0, 100) : "",
  }),
  head: () => ({ meta: [{ title: "Search | Nollie" }] }),
  component: Search,
});

const columns: Column[] = [
  {
    label: "Last edited",
    width: 180,
    // Archived files are searchable too; they say so here instead of an edit time.
    value: (file) => (file.archivedAt ? "Archived" : relativeTime(file.lastEditedAt)),
  },
  createdByColumn,
];

/**
 * A query's latest answer: while the next search loads, the results for the previous one stay up rather than
 * flashing to the skeleton on every word typed. Only the very first search (or one after the field was cleared)
 * shows the skeleton.
 */
function useLatest<T>(value: T | undefined, key: string): T | undefined {
  const [kept, setKept] = useState<T | undefined>(value);
  if (value !== undefined && value !== kept) setKept(value);
  if (!key && kept !== undefined) setKept(undefined);
  return value ?? (key ? kept : undefined);
}

function Search() {
  const { q } = Route.useSearch();
  const trimmed = q.trim();
  const files = useLatest(useQuery(api.files.search, trimmed ? { q: trimmed } : "skip"), trimmed);
  const actions = useFileActions();
  const editable = canEdit(useMe());
  const { selected, picked, pick, toggle, clear } = useFileSelection(files, editable, actions.open);

  return (
    <Page gap={24}>
      {/* On a phone there is no sidebar, so the field lives on the page. */}
      <SidebarSearch className="h-10 md:hidden" />
      <PageHeader title={trimmed ? `Results for “${trimmed}”` : "Search"} />
      {!trimmed ? (
        <EmptyState title="Search files by name" body="Type in the search field. Archived files show up too." />
      ) : files === undefined ? (
        <Skeleton className="h-[112px] w-full" />
      ) : files.length === 0 ? (
        <EmptyState title="No files match" body={`Nothing on the team is called anything like “${trimmed}”.`} />
      ) : (
        <div className="flex flex-col">
          <ListHeader columns={columns} selectable={editable} />
          {files.map((file) => (
            <FileRow
              key={file._id}
              file={file}
              columns={columns}
              onPick={pick}
              onOpen={actions.open}
              selected={selected.has(file._id)}
              selection={picked}
              selectable={editable}
              onToggle={editable && !file.isScratchpad && file.archivedAt === null ? toggle : undefined}
            />
          ))}
        </div>
      )}
      <BatchBar
        files={picked}
        canEdit={editable}
        onClear={clear}
        onDuplicate={() => {
          actions.duplicate(picked);
          clear();
        }}
        onArchive={() => {
          actions.archive(picked);
          clear();
        }}
        onDelete={() => {
          actions.remove(picked);
          clear();
        }}
      />
    </Page>
  );
}
