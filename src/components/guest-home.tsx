import { Avatar, cn, focusRing, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger, ThemeSwitch } from "@straye/ui";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { api, type FileView } from "~/lib/api";
import { edited, expiresIn } from "~/lib/format";
import { useMutation, useQuery } from "~/lib/live";
import { portraitFor } from "~/lib/people";
import { EmptyState, Skeleton } from "./empty-state";
import { FileGrid, FileThumb } from "./files/file-views";
import { ProjectIcon } from "./files/project-icon";
import { Mark } from "./icons";
import { useMe, useSignOut } from "./signed-in";
import { Tag } from "./tag";
import { WorkspaceMenuItems } from "./workspace-switcher";

// A guest's dashboard: only what was shared with them, by project and then single files. No sidebar, Recents,
// Scratchpad, Archive or team pages: none of those are theirs. Opening a file goes to the editor, read only.

export function GuestHome() {
  const me = useMe();
  const shared = useQuery(api.guests.shared, {});
  const touch = useMutation(api.members.touch);
  const signOut = useSignOut();

  useEffect(() => {
    void touch({}).catch(() => {});
  }, [touch]);

  const empty = shared && shared.projects.length === 0 && shared.files.length === 0;

  return (
    <div className="flex min-h-dvh flex-col bg-page text-text">
      <header className="flex items-center justify-between px-8 pt-5 pb-2 max-md:px-4">
        <span className="flex items-center gap-2.5">
          <Mark size={22} />
          <span className="text-[15px] leading-5 font-semibold tracking-page">{me.team.name}</span>
          <Tag>Guest</Tag>
        </span>
        <Menu>
          <MenuTrigger
            aria-label="Account"
            className="flex cursor-pointer items-center gap-2 rounded-control px-1.5 py-1 outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent data-[popup-open]:bg-hover"
          >
            <Avatar name={me.name} src={portraitFor(me.email)} size={26} ring />
          </MenuTrigger>
          <MenuPopup side="bottom" align="end" className="w-[248px]">
            <div className="px-2.5 pt-1.5 pb-2 text-[12.5px] leading-4 text-text-2">
              <span className="block truncate font-semibold text-text">{me.name}</span>
              <span className="block truncate">{me.email}</span>
            </div>
            <WorkspaceMenuItems onNavigate={() => {}} />
            <MenuSeparator />
            <div className="flex h-10 items-center justify-between pr-1 pl-2.5">
              <span className="text-[13px] leading-4 tracking-normal text-text">Theme</span>
              <ThemeSwitch />
            </div>
            <MenuSeparator />
            <MenuItem onClick={() => void signOut()}>Sign out</MenuItem>
          </MenuPopup>
        </Menu>
      </header>

      <main className="mx-auto flex w-full max-w-[1120px] flex-1 flex-col gap-9 px-8 pt-6 pb-16 max-md:px-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-[26px] leading-8 font-semibold tracking-page">Shared with you</h1>
          <p className="text-sm leading-5 text-text-2">
            Open a file to look around and leave comments. {me.team.name} sees your comments as they come in.
          </p>
        </div>

        {shared === undefined ? (
          <FileGrid>
            {["a", "b", "c", "d"].map((key) => (
              <Skeleton key={key} className="h-[218px] rounded-[18px]" />
            ))}
          </FileGrid>
        ) : empty ? (
          <EmptyState
            title="Nothing shared yet"
            body={`When someone at ${me.team.name} shares a project or a file with you, it shows up here.`}
          />
        ) : (
          <>
            {shared.projects.map((project) => (
              <section key={project._id} className="flex flex-col gap-4">
                <div className="flex items-center gap-3">
                  <ProjectIcon name={project.name} domain={project.domain} imageUrl={project.imageUrl} />
                  <div className="flex min-w-0 flex-col">
                    <h2 className="truncate text-[17px] leading-[22px] font-semibold tracking-title">{project.name}</h2>
                    <span className="text-[12.5px] leading-4 text-text-2">
                      {project.files.length === 1 ? "1 file" : `${project.files.length} files`}
                      {project.expiresAt
                        ? ` · your access ends ${expiresIn(project.expiresAt).replace(/^expires /, "")}`
                        : ""}
                    </span>
                  </div>
                </div>
                {project.files.length === 0 ? (
                  <p className="text-sm leading-5 text-text-2">No files in this project yet.</p>
                ) : (
                  <FileGrid>
                    {project.files.map((file) => (
                      <GuestCard key={file._id} file={file} />
                    ))}
                  </FileGrid>
                )}
              </section>
            ))}
            {shared.files.length > 0 && (
              <section className="flex flex-col gap-4">
                <h2 className="text-[17px] leading-[22px] font-semibold tracking-title">Files</h2>
                <FileGrid>
                  {shared.files.map(({ file }) => (
                    <GuestCard key={file._id} file={file} />
                  ))}
                </FileGrid>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

/** A file card without the team's menus, drag or selection: a guest only opens files. */
function GuestCard({ file }: { file: FileView }) {
  return (
    <Link
      to="/file/$fileId"
      params={{ fileId: file._id }}
      className={cn(
        "group flex w-full flex-col rounded-[18px] bg-tray p-[5px] text-left shadow-ring transition-shadow duration-150 hover:shadow-[0_0_0_1px_var(--color-line)]",
        focusRing,
      )}
    >
      <span className="flex flex-col gap-0.5 px-2.5 pt-2 pb-[11px]">
        <span className="truncate text-sm leading-[18px] font-semibold">{file.name}</span>
        <span className="truncate text-[13px] leading-4 text-text-2">{edited(file.lastEditedAt)}</span>
      </span>
      <FileThumb file={file} />
    </Link>
  );
}
