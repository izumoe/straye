import { Button, MenuItem, MenuSeparator, SearchField, Submenu, SubmenuPopup, SubmenuTrigger } from "@straye/ui";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { EmptyState, Skeleton } from "~/components/empty-state";
import { useFileActions } from "~/components/files/file-actions";
import { FolderMoveItems } from "~/components/files/file-menu";
import { FolderTile } from "~/components/files/file-views";
import { Page, PageHeader } from "~/components/files/page-bits";
import { canEdit, useMe } from "~/components/signed-in";
import { api } from "~/lib/api";
import { usePaginatedQuery } from "~/lib/live";

export const Route = createFileRoute("/_app/projects")({
  validateSearch: (search: Record<string, unknown>): { q: string } => ({
    q: typeof search.q === "string" ? search.q.slice(0, 120) : "",
  }),
  head: () => ({ meta: [{ title: "Projects | Nollie" }] }),
  component: Projects,
});

function Projects() {
  const { q } = Route.useSearch();
  const navigate = useNavigate();
  const actions = useFileActions();
  const editable = canEdit(useMe());
  const { results, status, loadMore } = usePaginatedQuery(api.folders.projects, { search: q }, { initialNumItems: 30 });
  return (
    <Page gap={24}>
      <PageHeader title="Projects" subtitle="Your clients and projects, all in one place.">
        {editable && (
          <Button variant="primary" onClick={() => actions.newProject()}>
            Add project
          </Button>
        )}
      </PageHeader>
      <div className="flex items-center gap-3">
        <SearchField
          value={q}
          onChange={(value) => void navigate({ to: "/projects", search: { q: value }, replace: true })}
          placeholder="Search projects"
          className="h-9 w-full max-w-[400px]"
        />
        {editable && (
          <Button className="md:hidden" variant="primary" onClick={() => actions.newProject()}>
            Add project
          </Button>
        )}
      </div>
      {status === "LoadingFirstPage" ? (
        <Skeleton className="h-32 w-full" />
      ) : results.length === 0 ? (
        <EmptyState
          title={q ? "No matching projects" : "No projects yet"}
          body={q ? "Try another name or domain." : "Add a client or project, then drag files into it."}
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 [&>a]:w-auto [&>div>a]:w-auto">
          {results.map((project) => (
            <FolderTile
              key={project._id}
              folder={project}
              menu={
                editable ? (
                  <>
                    <MenuItem onClick={() => actions.editProject(project)}>Edit project</MenuItem>
                    <MenuItem onClick={() => actions.newProject(project._id)}>Add project inside</MenuItem>
                    <Submenu>
                      <SubmenuTrigger>Move to…</SubmenuTrigger>
                      <SubmenuPopup>
                        <FolderMoveItems folder={project} />
                      </SubmenuPopup>
                    </Submenu>
                    <MenuSeparator />
                    <MenuItem danger onClick={() => actions.removeFolder(project)}>
                      Delete empty project
                    </MenuItem>
                  </>
                ) : undefined
              }
            />
          ))}
        </div>
      )}
      {status !== "Exhausted" && status !== "LoadingFirstPage" && (
        <Button variant="secondary" disabled={status === "LoadingMore"} onClick={() => loadMore(30)}>
          {status === "LoadingMore" ? "Loading…" : "Load more projects"}
        </Button>
      )}
    </Page>
  );
}
