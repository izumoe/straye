import {
  cn,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SearchField,
  Submenu,
  SubmenuPopup,
  SubmenuTrigger,
} from "@straye/ui";
import { Link, useLocation } from "@tanstack/react-router";
import { useDeferredValue, useRef, useState } from "react";
import { api } from "~/lib/api";
import { useQuery } from "~/lib/live";
import { DotsIcon, PlusIcon } from "../icons";
import { canEdit, useMe } from "../signed-in";
import { type FolderView, useFileActions } from "./file-actions";
import { useFolderDrag, useProjectDrop } from "./file-drag";
import { FolderMoveItems } from "./file-menu";
import { ProjectIcon } from "./project-icon";

export function SidebarProjects() {
  const { pathname } = useLocation();
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search);
  const latest = useQuery(api.folders.projectShortlist, {
    search: query,
    activeId: pathname.startsWith("/files/") ? pathname.split("/")[2] : undefined,
  });
  // New arguments (another folder open, another letter typed) start a new subscription with no answer yet. Keep the
  // last list on screen until it lands, so the sidebar never blanks and its icons never remount.
  const kept = useRef(latest);
  if (latest !== undefined) kept.current = latest;
  const result = latest ?? kept.current;
  const editable = canEdit(useMe());
  const actions = useFileActions();
  return (
    <div className="flex flex-col gap-0.5 pt-3.5">
      <div className="flex h-7 items-center justify-between pl-2.5 text-[12.5px] text-text-fade">
        <Link to="/projects" search={{ q: "" }} className="hover:text-text">
          Projects
        </Link>
        {editable && (
          <button
            type="button"
            aria-label="Add project"
            onClick={() => actions.newProject()}
            className="grid size-7 cursor-pointer place-items-center rounded-control hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-accent"
          >
            <PlusIcon size={14} />
          </button>
        )}
      </div>
      <SearchField value={search} onChange={setSearch} placeholder="Find a project" className="mb-1 h-8" />
      {result && result.projects.length === 0 && (
        <p className="px-2.5 py-1 text-[12.5px] leading-4 text-text-3">
          {search ? "No matching projects." : "Group files by client or project."}
        </p>
      )}
      {result?.projects.map((folder) => (
        <ProjectLink key={folder._id} project={folder} />
      ))}
      <Link
        to="/projects"
        search={{ q: search }}
        className="rounded-control px-2.5 py-2 text-[12.5px] text-text-2 hover:bg-hover hover:text-text"
      >
        {result?.hasMore ? "View all projects" : "Browse projects"}
      </Link>
    </div>
  );
}

function ProjectLink({ project }: { project: FolderView }) {
  const { pathname } = useLocation();
  const actions = useFileActions();
  const editable = canEdit(useMe());
  const drag = useFolderDrag(project._id);
  const { over, dropProps } = useProjectDrop(project._id, project.name);
  const active = pathname === `/files/${project._id}`;
  return (
    <div
      {...dropProps}
      className={cn(
        "group flex min-w-0 items-center rounded-control",
        over && "bg-selected outline-2 outline-accent",
        active && "bg-plate shadow-plate",
      )}
    >
      <Link
        {...drag}
        to="/files/$folderId"
        params={{ folderId: project._id }}
        aria-current={active ? "page" : undefined}
        className="flex h-[34px] min-w-0 flex-1 items-center gap-2.5 rounded-control px-2.5 text-sm text-text-2 hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-accent"
      >
        <ProjectIcon name={project.name} domain={project.domain} imageUrl={project.imageUrl} size={18} />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
      </Link>
      {editable && (
        <Menu>
          <MenuTrigger
            aria-label={`More for ${project.name}`}
            className="mr-1 grid size-7 shrink-0 cursor-pointer place-items-center rounded-control text-text-2 opacity-0 hover:bg-hover focus-visible:opacity-100 group-hover:opacity-100 data-[popup-open]:opacity-100"
          >
            <DotsIcon size={14} />
          </MenuTrigger>
          <MenuPopup>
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
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}
