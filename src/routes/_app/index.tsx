import { createFileRoute, Link } from "@tanstack/react-router";
import { EmptyState, Skeleton } from "~/components/empty-state";
import { useFileActions } from "~/components/files/file-actions";
import { useFileSelection } from "~/components/files/file-selection";
import {
  FileCard,
  FileGrid,
  FileMenuArea,
  FileRow,
  ListHeader,
  lastEditedColumn,
  useFilesPaintedMark,
} from "~/components/files/file-views";
import { BatchBar, NewFileButton, Page, PageHeader, useView, ViewToggle } from "~/components/files/page-bits";
import { canEdit, useMe } from "~/components/signed-in";
import { api } from "~/lib/api";
import { useQuery } from "~/lib/live";
import { prefetchLive, readsTeamFiles } from "~/lib/prefetch";

export const Route = createFileRoute("/_app/")({
  head: () => ({ meta: [{ title: "Recents | Nollie" }] }),
  // Hovering Recents (from the editor's way back, or the sidebar) loads its files too, not just the page's code.
  loader: ({ context }) => {
    if (!readsTeamFiles(context.me)) return;
    prefetchLive(context.queryClient, api.files.recents, {});
    prefetchLive(context.queryClient, api.folders.catalog, {});
  },
  component: Recents,
});

const SKELETONS = ["a", "b", "c", "d", "e", "f", "g", "h"];

function Recents() {
  const me = useMe();
  const files = useQuery(api.files.recents, {});
  const folders = useQuery(api.folders.catalog, {});
  const actions = useFileActions();
  const [view, setView] = useView("recents", "grid");
  useFilesPaintedMark(files?.length);

  const editable = canEdit(me);
  const { selected, picked, pick, toggle, clear } = useFileSelection(files, editable, actions.open);
  const locations = new Map<string, string>(folders?.map((folder) => [folder._id, folder.name]));
  const location = (folderId: string | null) => (folderId ? (locations.get(folderId) ?? "Project") : "Files");
  const columns = [
    lastEditedColumn,
    {
      label: "Location",
      width: 180,
      value: (file: NonNullable<typeof files>[number]) => (file.isScratchpad ? "Personal" : location(file.folderId)),
    },
  ];

  return (
    <Page>
      <PageHeader title="Recents">
        <ViewToggle view={view} onChange={setView} />
        {canEdit(me) && <NewFileButton onClick={() => actions.create()} />}
      </PageHeader>

      {files === undefined ? (
        <FileGrid>
          {SKELETONS.map((key) => (
            <Skeleton key={key} className="h-[218px] rounded-[18px]" />
          ))}
        </FileGrid>
      ) : view === "grid" ? (
        <FileMenuArea>
          <FileGrid>
            {files.map((file) => (
              <FileCard
                key={file._id}
                file={file}
                onPick={pick}
                onOpen={actions.open}
                selected={selected.has(file._id)}
                selection={picked}
                location={location(file.folderId)}
              />
            ))}
          </FileGrid>
        </FileMenuArea>
      ) : (
        <FileMenuArea>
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
                onToggle={editable && !file.isScratchpad ? toggle : undefined}
              />
            ))}
          </div>
        </FileMenuArea>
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
      {files?.every((file) => file.isScratchpad) && (
        // Recents are yours: someone new has opened nothing yet, so point them at the team's files.
        <EmptyState
          title="Nothing opened yet"
          body="Files you open or make show up here, the latest first. The team's files are all in Files."
          action={
            <Link
              to="/files"
              className="flex h-[34px] items-center rounded-[10px] px-3.5 text-[13.5px] font-semibold text-text shadow-ring hover:bg-hover"
            >
              Browse Files
            </Link>
          }
        />
      )}
    </Page>
  );
}
