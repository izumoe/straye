import { cn, SearchField } from "@straye/ui";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "~/lib/api";
import { useQuery } from "~/lib/live";
import { hasMod, useModKey } from "~/lib/platform";
import { AccountMenu } from "./account-menu";
import { useProjectDrop } from "./files/file-drag";
import { SidebarProjects } from "./files/sidebar-projects";
import { ArchiveIcon, ChevronRightIcon, ClockIcon, FolderIcon, PenIcon, SlidersIcon } from "./icons";
import { useMe } from "./signed-in";
import { WorkspaceSwitcher } from "./workspace-switcher";

const itemBase =
  "group flex h-[34px] shrink-0 items-center gap-2.5 rounded-control px-2.5 text-sm leading-[18px] tracking-ui outline-none transition-[background,box-shadow,color] duration-150 focus-visible:outline-2 focus-visible:outline-accent";
const itemIdle = "text-text-2 hover:bg-hover hover:text-text";
const itemActive = "bg-plate font-semibold text-text shadow-plate";

function NavItem({
  to,
  active,
  icon,
  children,
}: {
  to: string;
  active: boolean;
  icon: ReactNode;
  children: ReactNode;
}) {
  const { over, dropProps } = useProjectDrop(undefined, "Files");
  return (
    <Link
      to={to}
      {...(to === "/files" ? dropProps : {})}
      aria-current={active ? "page" : undefined}
      className={cn(
        itemBase,
        active ? itemActive : itemIdle,
        to === "/files" && over && "bg-selected outline-2 outline-accent",
      )}
    >
      <span className={active ? "text-accent" : "text-text-2"}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </Link>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-7 shrink-0 items-center px-2.5 text-[12.5px] leading-4 tracking-[-0.01em] text-text-fade">
      {children}
    </div>
  );
}

/** Which nav item a path belongs to. The editor and search light nothing up. */
export function useSection() {
  const { pathname } = useLocation();
  if (pathname === "/") return "recents";
  if (pathname.startsWith("/files")) return "files";
  if (pathname.startsWith("/archive")) return "archive";
  if (pathname.startsWith("/team")) return "settings";
  if (pathname.startsWith("/search")) return "search";
  return null;
}

/** How long typing rests before the search in the address bar (and the query behind it) catches up. */
const SEARCH_DEBOUNCE_MS = 200;

/**
 * The sidebar search: typing goes to /search, and Ctrl F (Cmd F on a Mac) jumps here from anywhere.
 *
 * The field keeps its own text, so every keystroke shows at once. The first one opens /search straight away; after
 * that the address bar follows once typing rests, instead of a navigation (and a new query) per keystroke.
 */
export function SidebarSearch({ className }: { className?: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const mod = useModKey();
  const input = useRef<HTMLInputElement>(null);
  const onSearch = location.pathname === "/search";
  const q = onSearch ? (new URLSearchParams(location.searchStr).get("q") ?? "") : "";
  const [text, setText] = useState(q);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The search last sent to the address bar. A different one arriving from the URL came from elsewhere (going back,
  // leaving the page, the other field on a phone), so the field takes it; our own coming back changes nothing.
  const sent = useRef(q);
  if (q !== sent.current) {
    sent.current = q;
    setText(q);
  }

  // Set once the first keystroke has gone to /search: until that navigation lands the page still reads as
  // elsewhere, and every keystroke in between would add its own entry to the history.
  const pushed = useRef(false);
  const send = (value: string) => {
    sent.current = value;
    void navigate({ to: "/search", search: { q: value }, replace: onSearch || pushed.current });
    pushed.current = true;
  };

  const change = (value: string) => {
    setText(value);
    clearTimeout(timer.current);
    if (!onSearch) send(value);
    else timer.current = setTimeout(() => send(value), SEARCH_DEBOUNCE_MS);
  };

  // A search still waiting when the person clicks away must not pull them back to /search.
  useEffect(() => {
    if (!onSearch) clearTimeout(timer.current);
    if (!onSearch) pushed.current = false;
  }, [onSearch]);
  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (hasMod(event) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <SearchField
      ref={input}
      value={text}
      onChange={change}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          clearTimeout(timer.current);
          event.currentTarget.blur();
          if (onSearch) void navigate({ to: "/" });
        }
      }}
      placeholder="Search"
      shortcut={`${mod} F`}
      className={cn("h-[34px] shadow-ring", className)}
    />
  );
}

export function Sidebar() {
  const me = useMe();
  const section = useSection();
  const scratchpad = useQuery(api.files.scratchpad, {});
  const favorites = useQuery(api.favorites.list, {});
  const [favoriteQuery, setFavoriteQuery] = useState("");
  const q = favoriteQuery.trim().toLowerCase();
  const shownFavorites = favorites?.filter((favorite) => !q || favorite.name.toLowerCase().includes(q));
  const { pathname } = useLocation();

  return (
    <aside className="sticky top-0 flex h-dvh w-[248px] shrink-0 flex-col gap-1.5 bg-inset px-3 pt-3 pb-4 shadow-[inset_-1px_0_0_var(--color-border)] max-md:hidden">
      <AccountMenu />
      <SidebarSearch />

      <nav aria-label="Dashboard" className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-col gap-0.5 pt-2">
          <NavItem to="/" active={section === "recents"} icon={<ClockIcon />}>
            Recents
          </NavItem>
          <NavItem
            to={scratchpad ? `/file/${scratchpad._id}` : "/"}
            active={!!scratchpad && pathname === `/file/${scratchpad._id}`}
            icon={<PenIcon />}
          >
            Scratchpad
          </NavItem>
        </div>

        <div className="flex flex-col gap-0.5 pt-3.5">
          <WorkspaceSwitcher />
          <NavItem to="/files" active={section === "files"} icon={<FolderIcon />}>
            Files
          </NavItem>
          <NavItem to="/archive" active={section === "archive"} icon={<ArchiveIcon />}>
            Archive
          </NavItem>
          <NavItem to="/team/members" active={section === "settings"} icon={<SlidersIcon />}>
            Settings
          </NavItem>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
          <SidebarProjects />
          <div className="pt-3.5" />
          <GroupLabel>Favorites</GroupLabel>
          {favorites?.length === 0 && (
            <p className="px-2.5 py-1 text-[12.5px] leading-4 tracking-normal text-text-3">
              Files you favorite show up here.
            </p>
          )}
          {(favorites?.length ?? 0) > 6 && (
            <input
              aria-label="Search favorites"
              placeholder="Search favorites"
              value={favoriteQuery}
              onChange={(event) => setFavoriteQuery(event.target.value)}
              onKeyDown={(event) => event.key === "Escape" && setFavoriteQuery("")}
              className="mx-1 mb-1 h-8 shrink-0 rounded-[8px] bg-tray px-2.5 text-[13px] leading-4 text-text outline-none placeholder:text-text-3 focus-visible:shadow-[0_0_0_1px_var(--color-accent)]"
            />
          )}
          {shownFavorites?.map((favorite) => (
            <Link
              key={favorite.fileId}
              to="/file/$fileId"
              params={{ fileId: favorite.fileId }}
              className={cn(itemBase, "h-8", itemIdle)}
            >
              <span className="h-3 w-4 shrink-0 rounded-[3px] bg-tray shadow-[0_0_0_1px_var(--color-line)]" />
              <span className="min-w-0 flex-1 truncate">{favorite.name}</span>
            </Link>
          ))}
        </div>
      </nav>

      {me.team.can.agents && <ConnectClaudeCard />}
    </aside>
  );
}

function ConnectClaudeCard() {
  return (
    <div className="flex shrink-0 flex-col rounded-[16px] bg-tray p-1 shadow-ring">
      <div className="flex flex-col gap-1.5 rounded-[12px] bg-card px-3 pt-3 pb-3.5 shadow-inner">
        <p className="text-[13.5px] leading-[18px] font-semibold">Connect Claude</p>
        <p className="text-[13px] leading-[18px] text-text-2">
          Run one command, sign in with your Nollie account, and Claude Code can design in your files.
        </p>
      </div>
      <Link
        to="/team/agents"
        className="flex h-9 items-center justify-center gap-1.5 rounded-[12px] text-[13.5px] leading-[18px] font-semibold text-text outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
      >
        Get the link
        <span className="text-text-2">
          <ChevronRightIcon />
        </span>
      </Link>
    </div>
  );
}
