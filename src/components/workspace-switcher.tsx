import { cn, Menu, MenuItem, MenuLabel, MenuPopup, MenuSeparator, MenuTrigger, useToast } from "@straye/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useSyncExternalStore } from "react";
import { api, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useMutation, useQuery } from "~/lib/live";
import { adoptLiveSession } from "~/lib/session";
import { CheckIcon, ChevronDownIcon } from "./icons";
import { useMe } from "./signed-in";
import { Tag } from "./tag";

// Whether a switch is on its way to the server. The name in the sidebar moves at once, but the pages under it still
// show the old workspace until the server answers, so the shell dims them meanwhile rather than show one
// workspace's files under another's name.
let switching = 0;
const switchingListeners = new Set<() => void>();
function setSwitching(delta: number) {
  switching += delta;
  for (const listener of switchingListeners) listener();
}

export function useWorkspaceSwitching(): boolean {
  return useSyncExternalStore(
    (listener) => {
      switchingListeners.add(listener);
      return () => switchingListeners.delete(listener);
    },
    () => switching > 0,
    () => false,
  );
}

/**
 * Switches workspace and lands on Recents there. The page stays up the whole time: the session the routes check is
 * taken from the live socket, not fetched again from the server, so the navigation doesn't wait, and the live
 * queries answer for the new workspace in the same update that confirms the switch.
 */
export function useSwitchWorkspace() {
  const switchTo = useMutation(api.workspaces.switchTo);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const notify = useToast();
  return useCallback(
    async (teamId: Id<"teams">) => {
      setSwitching(1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        setSwitching(-1);
      };
      const giveUp = setTimeout(release, 6000);
      try {
        await switchTo({ teamId });
        await adoptLiveSession(queryClient);
        await navigate({ to: "/" });
      } catch (failure) {
        notify(errorMessage(failure), { tone: "error" });
      } finally {
        clearTimeout(giveUp);
        release();
      }
    },
    [switchTo, queryClient, navigate, notify],
  );
}

/** Joins a workspace from a pending invite and switches to it. */
export function useAcceptInvite() {
  const accept = useMutation(api.onboarding.acceptPending);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const notify = useToast();
  return useCallback(
    async (inviteId: Id<"invites">, teamName: string) => {
      try {
        await accept({ inviteId });
        await adoptLiveSession(queryClient);
        notify(`Welcome to ${teamName}`);
        await navigate({ to: "/" });
      } catch (failure) {
        notify(errorMessage(failure), { tone: "error" });
      }
    },
    [accept, queryClient, navigate, notify],
  );
}

/**
 * The rows of the switcher menu, shared by the sidebar's menu and the mobile account menu: every workspace, the
 * invites waiting, and Organisations for controllers.
 */
export function WorkspaceMenuItems({ onNavigate }: { onNavigate: (to: string) => void }) {
  const me = useMe();
  const mine = useQuery(api.workspaces.mine, {});
  const switchTo = useSwitchWorkspace();
  const accept = useAcceptInvite();
  if (!mine) return null;
  const controllerHome = mine.workspaces.find((w) => w.kind === "controller");
  return (
    <>
      <MenuLabel>Workspaces</MenuLabel>
      {mine.workspaces.map((workspace) => (
        <MenuItem
          key={workspace.teamId}
          onClick={() => {
            if (workspace.teamId !== me.team.id) void switchTo(workspace.teamId);
          }}
          className="h-[34px]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn("w-3 shrink-0 text-text", workspace.current ? "" : "invisible")}>
              <CheckIcon size={11} />
            </span>
            <span className={cn("min-w-0 truncate", workspace.current && "font-semibold")}>{workspace.name}</span>
            {workspace.kind === "controller" && <Tag>Staff</Tag>}
            {workspace.paused && <Tag tone="danger">Paused</Tag>}
          </span>
        </MenuItem>
      ))}
      {mine.invites.length > 0 && (
        <>
          <MenuSeparator />
          <MenuLabel>Invited to</MenuLabel>
          {mine.invites.map((invite) => (
            <MenuItem key={invite.inviteId} onClick={() => void accept(invite.inviteId, invite.teamName)}>
              <span className="flex min-w-0 items-center gap-2">
                <span className="w-3 shrink-0" />
                <span className="min-w-0 truncate">Join {invite.teamName}</span>
              </span>
            </MenuItem>
          ))}
        </>
      )}
      {mine.controller && controllerHome && (
        <>
          <MenuSeparator />
          <MenuItem
            onClick={() => {
              if (me.team.id === controllerHome.teamId) onNavigate("/team/organisations");
              else void switchTo(controllerHome.teamId).then(() => onNavigate("/team/organisations"));
            }}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="w-3 shrink-0" />
              Organisations
            </span>
          </MenuItem>
        </>
      )}
    </>
  );
}

/**
 * The sidebar's workspace row: the current workspace's name where "Straye team" used to sit. It opens the switcher
 * when there is anything to switch to or join, or Organisations to reach; otherwise it is a plain label.
 */
export function WorkspaceSwitcher() {
  const me = useMe();
  const mine = useQuery(api.workspaces.mine, {});
  const navigate = useNavigate();
  const interactive = !!mine && (mine.workspaces.length > 1 || mine.invites.length > 0 || mine.controller);
  const label = (
    <>
      <span className="min-w-0 truncate">{me.team.name}</span>
      {me.team.kind === "client" && me.team.pinned && <Tag>Staff</Tag>}
    </>
  );
  if (!interactive) {
    return (
      <div className="flex h-7 shrink-0 items-center gap-1.5 px-2.5 text-[12.5px] leading-4 tracking-[-0.01em] text-text-fade">
        {label}
      </div>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        aria-label={`Workspace: ${me.team.name}. Switch workspace`}
        className="flex h-7 w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-left text-[12.5px] leading-4 tracking-[-0.01em] text-text-fade outline-none hover:bg-hover hover:text-text-2 focus-visible:outline-2 focus-visible:outline-accent data-[popup-open]:bg-hover data-[popup-open]:text-text-2"
      >
        {label}
        {mine.invites.length > 0 && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />}
        <span className="ml-auto shrink-0">
          <ChevronDownIcon size={12} />
        </span>
      </MenuTrigger>
      <MenuPopup side="bottom" align="start" className="w-[232px]">
        <WorkspaceMenuItems onNavigate={(to) => void navigate({ to })} />
      </MenuPopup>
    </Menu>
  );
}
