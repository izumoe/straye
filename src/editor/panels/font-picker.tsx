import { Popover } from "@base-ui/react/popover";
import { cn, useToast } from "@straye/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { canEdit, useMe } from "~/components/signed-in";
import {
  catalogFonts,
  ensureFonts,
  type FontCategory,
  loadCatalog,
  previewFamily,
  primaryFamily,
  searchFonts,
} from "../fonts";
import { ChevronDown, MinusIcon, PlusIcon, SearchIcon } from "../icons";
import { useEditor, useTokens, useView } from "../store";
import { useTeamFontActions, useTeamFontList } from "../team-fonts";
import { fieldClass, focusOnMount } from "./controls";

// The font family picker: team uploads, the file's font tokens, the families this file already uses, then all of
// Google Fonts (about 1,700 families) in one searchable list. Only the rows in view are rendered, and each shows
// its name in its own face through a tiny preview font that can't leak onto the canvas.

const ROW = 32;
const HEADER = 28;
const OVERSCAN = 6;

type Row =
  | { kind: "header"; label: string; upload?: boolean }
  | { kind: "font"; key: string; label: string; value: string; face: string | null; google: boolean; team?: string };

const CATEGORIES: { value: FontCategory | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "sans", label: "Sans" },
  { value: "serif", label: "Serif" },
  { value: "display", label: "Display" },
  { value: "handwriting", label: "Script" },
  { value: "mono", label: "Mono" },
];

export function FontPicker({
  value,
  onChange,
  disabled,
}: {
  value: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = value ? (primaryFamily(value) ?? value) : null;
  return (
    <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
      <Popover.Trigger
        disabled={disabled}
        className={cn(fieldClass, "cursor-default justify-between text-left disabled:opacity-60")}
      >
        <span className="truncate text-[12.5px] leading-4">
          {value === null ? (
            <span className="text-text-fade">Mixed</span>
          ) : value.startsWith("var(") ? (
            value.slice(6, -1)
          ) : (
            current
          )}
        </span>
        <span className="text-text-2">
          <ChevronDown size={11} stroke={2} />
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="left" align="start" sideOffset={16} collisionPadding={12} className="z-50">
          <Popover.Popup className="flex h-[min(460px,var(--available-height))] w-[268px] flex-col gap-1.5 rounded-[14px] bg-card p-2 shadow-popup outline-none">
            {open && (
              <PickerBody
                value={value}
                onPick={(next) => {
                  onChange(next);
                }}
              />
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function PickerBody({ value, onPick }: { value: string | null; onPick: (value: string) => void }) {
  const store = useEditor();
  const me = useMe();
  const toast = useToast();
  const allTokens = useTokens();
  const tokens = useMemo(() => allTokens.filter((token) => token.type === "fontFamily"), [allTokens]);
  const team = useTeamFontList();
  const { upload, remove } = useTeamFontActions();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<FontCategory | "all">("all");
  const [catalogReady, setCatalogReady] = useState(catalogFonts().length > 0);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const editable = canEdit(me) && !store.view.readOnly;
  // Uploading follows the workspace's settings; families Straye shared in are used here but removed only by the controller.
  const uploadable = editable && me.team.can.fontUploads;
  const sharedFamilies = useMemo(
    () => new Set((team ?? []).filter((font) => font.shared).map((font) => font.family)),
    [team],
  );
  const removable = (family: string | undefined) => !!family && uploadable && !sharedFamilies.has(family);
  // The families the file uses, from the store's index (kept as layers change) rather than a walk over every layer.
  const docTick = useView((view) => view.docTick);

  useEffect(() => {
    if (!catalogReady) void loadCatalog().then(() => setCatalogReady(true));
  }, [catalogReady]);

  const current = value ? (primaryFamily(value) ?? value) : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: docTick follows the fonts the file uses.
  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase();
    const out: Row[] = [];
    const families = Array.from(new Set((team ?? []).map((font) => font.family)));
    const teamMatches = families.filter((family) => !q || family.toLowerCase().includes(q));
    if (category === "all" && (teamMatches.length || (!q && editable))) {
      out.push({ kind: "header", label: "Team fonts", upload: uploadable });
      for (const family of teamMatches) {
        out.push({
          kind: "font",
          key: `team:${family}`,
          label: family,
          value: family,
          face: family,
          google: false,
          team: family,
        });
      }
    }
    if (category === "all" && !q && tokens.length) {
      out.push({ kind: "header", label: "From this file's theme" });
      for (const token of tokens) {
        out.push({
          kind: "font",
          key: `token:${token.name}`,
          label: token.name,
          value: `var(--${token.name})`,
          face: primaryFamily(token.light),
          google: false,
        });
      }
    }
    if (category === "all" && !q) {
      const used = new Set<string>();
      for (const page of store.pages())
        for (const family of store.fontFamilies(page.id)) if (!families.includes(family)) used.add(family);
      // A paged file holds only the open page: the others say which fonts they use in their meta.
      const shell = store.shell;
      if (shell)
        for (const page of shell.pages()) {
          if (page.id === store.view.pageId) continue;
          for (const family of shell.pageMeta(page.id)?.fonts ?? []) if (!families.includes(family)) used.add(family);
        }
      if (used.size) {
        out.push({ kind: "header", label: "In this file" });
        for (const family of Array.from(used).sort()) {
          out.push({ kind: "font", key: `used:${family}`, label: family, value: family, face: family, google: false });
        }
      }
    }
    const google = searchFonts(catalogFonts(), q, category === "all" ? null : category);
    if (google.length) {
      out.push({ kind: "header", label: catalogReady ? `Google Fonts · ${google.length}` : "Google Fonts" });
      for (const font of google) {
        out.push({ kind: "font", key: `g:${font.name}`, label: font.name, value: font.name, face: null, google: true });
      }
    } else if (q && !teamMatches.length) {
      out.push({
        kind: "font",
        key: "custom",
        label: `Use "${query.trim()}"`,
        value: query.trim(),
        face: null,
        google: false,
      });
    }
    return out;
  }, [query, category, team, tokens, store, editable, uploadable, catalogReady, docTick]);

  // Virtualised list: rows have fixed heights, so the visible slice follows from the scroll position.
  const offsets = useMemo(() => {
    const out: number[] = [];
    let y = 0;
    for (const row of rows) {
      out.push(y);
      y += row.kind === "header" ? HEADER : ROW;
    }
    out.push(y);
    return out;
  }, [rows]);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(380);
  const list = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search or category starts at the top.
  useEffect(() => {
    list.current?.scrollTo({ top: 0 });
    setScroll(0);
  }, [query, category]);

  let first = 0;
  while (first < rows.length && (offsets[first + 1] ?? 0) < scroll) first++;
  let last = first;
  while (last < rows.length && (offsets[last] ?? 0) < scroll + height) last++;
  const start = Math.max(0, first - OVERSCAN);
  const end = Math.min(rows.length, last + OVERSCAN);
  const visible = rows.slice(start, end);

  // Previews for the Google rows in view.
  const [faces, setFaces] = useState<Record<string, string>>({});
  const visibleGoogle = visible
    .filter((row) => row.kind === "font" && row.google)
    .map((row) => (row as { value: string }).value);
  const visibleKey = visibleGoogle.join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the names in view.
  useEffect(() => {
    let alive = true;
    for (const name of visibleGoogle) {
      if (faces[name]) continue;
      void previewFamily(name).then((alias) => {
        if (alive && alias) setFaces((previous) => ({ ...previous, [name]: alias }));
      });
    }
    return () => {
      alive = false;
    };
  }, [visibleKey]);
  // Families from the file and tokens load for real (they are on the canvas anyway).
  useEffect(() => {
    ensureFonts(
      rows
        .filter((row) => row.kind === "font" && !row.google && !row.team && row.face)
        .map((row) => (row as { face: string }).face),
    );
  }, [rows]);

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    try {
      toast(await work());
    } catch (error) {
      toast(error instanceof Error ? error.message : "That didn't work.", { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <label className={cn(fieldClass, "shrink-0")}>
        <span className="text-text-2">
          <SearchIcon size={13} />
        </span>
        <input
          ref={focusOnMount}
          placeholder="Search fonts"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              const firstFont = rows.find((row) => row.kind === "font");
              if (firstFont?.kind === "font") onPick(firstFont.value);
            }
          }}
          className="w-full bg-transparent text-[12.5px] leading-4 outline-none placeholder:text-text-fade"
        />
      </label>
      <div className="flex shrink-0 gap-0.5" role="radiogroup" aria-label="Font category">
        {CATEGORIES.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={category === option.value}
            onClick={() => setCategory(option.value)}
            className={cn(
              "h-6 min-w-0 flex-1 rounded-[6px] px-0.5 text-xs leading-4",
              category === option.value ? "bg-field font-semibold text-text" : "text-text-2 hover:text-text",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div
        ref={list}
        className="-mx-0.5 min-h-0 flex-1 overflow-y-auto px-0.5"
        onScroll={(event) => setScroll(event.currentTarget.scrollTop)}
        role="listbox"
        aria-label="Fonts"
      >
        <div className="relative" style={{ height: offsets[rows.length] ?? 0 }}>
          {visible.map((row, i) => {
            const top = offsets[start + i] ?? 0;
            if (row.kind === "header") {
              return (
                <div
                  key={`h:${row.label}`}
                  className="absolute right-0 left-0 flex items-center justify-between px-2 text-xs leading-4 text-text-fade"
                  style={{ top, height: HEADER }}
                >
                  <span className="truncate">{row.label}</span>
                  {row.upload && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => fileInput.current?.click()}
                      className="flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-text-2 hover:bg-hover hover:text-text disabled:opacity-50"
                    >
                      <PlusIcon size={12} />
                      {busy ? "Uploading" : "Upload"}
                    </button>
                  )}
                </div>
              );
            }
            const active = row.value === value || (!row.value.startsWith("var(") && row.value === current);
            const face = row.google ? faces[row.value] : row.face;
            return (
              <div key={row.key} className="group absolute right-0 left-0" style={{ top, height: ROW }}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => onPick(row.value)}
                  className={cn(
                    "flex h-8 w-full items-center rounded-[8px] px-2 text-left text-[14px] leading-5",
                    active ? "bg-accent-tint text-accent-text" : "text-text hover:bg-tray",
                    removable(row.team) && "pr-8",
                  )}
                  style={{ fontFamily: face ? `"${face}", ui-sans-serif` : undefined }}
                >
                  <span className="truncate">{row.label}</span>
                </button>
                {removable(row.team) && (
                  <button
                    type="button"
                    aria-label={confirming === row.team ? `Remove ${row.team} from the team` : `Remove ${row.team}`}
                    title={confirming === row.team ? "Click again to remove it for everyone" : "Remove from team fonts"}
                    disabled={busy}
                    onClick={() => {
                      const family = row.team as string;
                      if (confirming !== family) {
                        setConfirming(family);
                        return;
                      }
                      setConfirming(null);
                      void run(async () => {
                        await remove(family);
                        return `Removed ${family}`;
                      });
                    }}
                    className={cn(
                      "absolute top-1 right-1 flex h-6 items-center justify-center rounded-[6px] px-1.5 text-xs",
                      confirming === row.team
                        ? "bg-danger-bg text-danger-text"
                        : "invisible text-text-2 group-hover:visible hover:bg-hover hover:text-text",
                    )}
                  >
                    {confirming === row.team ? "Remove" : <MinusIcon size={12} />}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <input
        ref={fileInput}
        type="file"
        multiple
        accept=".woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf"
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (!files.length) return;
          void run(async () => {
            const done = await upload(files);
            const names = Array.from(new Set(done.map((meta) => meta.family)));
            return done.length === 1 ? `Uploaded ${names[0]}` : `Uploaded ${done.length} fonts to ${names.join(", ")}`;
          });
        }}
      />
    </>
  );
}
