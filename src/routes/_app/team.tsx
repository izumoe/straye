import { cn } from "@straye/ui";
import { createFileRoute, Link, Outlet, useLocation } from "@tanstack/react-router";
import { useMe } from "~/components/signed-in";
import { api } from "~/lib/api";
import { useQuery } from "~/lib/live";
import { prefetchLive } from "~/lib/prefetch";

export const Route = createFileRoute("/_app/team")({
  head: () => ({ meta: [{ title: "Team settings | Nollie" }] }),
  loader: ({ context }) => prefetchLive(context.queryClient, api.teams.get, {}),
  component: TeamLayout,
});

const tabs = [
  { to: "/team/members", label: "Members" },
  { to: "/team/settings", label: "Settings" },
  { to: "/team/agents", label: "Agents" },
] as const;

/** Only the controller's own admins, in the controller's own workspace, see the client organisations. */
const organisationsTab = { to: "/team/organisations", label: "Organisations" } as const;

/** Team settings (04 Team settings): a header band with the title and underline tabs, the body in a 780 px column. */
function TeamLayout() {
  const me = useMe();
  // Live, so a rename on the Settings tab shows here at once.
  const team = useQuery(api.teams.get, {});
  const { pathname } = useLocation();
  // Agents hide where Straye turned them off for this workspace.
  const base = me.team.can.agents ? tabs : tabs.filter((tab) => tab.to !== "/team/agents");
  const shown =
    me.controller && me.team.kind === "controller" && me.team.can.clientWorkspaces ? [...base, organisationsTab] : base;
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="shadow-[inset_0_-1px_0_var(--color-border)]">
        <div className="mx-auto flex w-[780px] max-w-full flex-col gap-[18px] pt-9 max-md:px-4 max-md:pt-0">
          <h1 className="text-[26px] leading-8 font-semibold tracking-page">{team?.name ?? me.team.name} settings</h1>
          <nav aria-label="Team settings" className="flex gap-6 overflow-x-auto [scrollbar-width:none]">
            {shown.map((tab) => {
              const active = pathname.startsWith(tab.to);
              return (
                <Link
                  key={tab.to}
                  to={tab.to}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex shrink-0 flex-col gap-2.5 rounded-t-[4px] text-sm leading-[18px] outline-none focus-visible:outline-2 focus-visible:outline-accent",
                    active ? "font-semibold text-text" : "text-text-2 hover:text-text",
                  )}
                >
                  {tab.label}
                  <span className={cn("h-0.5 rounded-[2px]", active ? "bg-text" : "bg-transparent")} />
                </Link>
              );
            })}
          </nav>
        </div>
      </div>
      <div className="mx-auto w-[780px] max-w-full pb-16 max-md:px-4">
        <Outlet />
      </div>
    </main>
  );
}
