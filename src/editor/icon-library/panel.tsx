import { Popover } from "@base-ui/react/popover";
import { ICON_SETS, type IconSetId, iconSvg, isIconSet } from "@straye/doc";
import { cn, Tooltip } from "@straye/ui";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { api } from "~/lib/api";
import { useMutation, useQuery } from "~/lib/live";
import type { IconHit } from "../../lib/icons/search";
import { useCollab } from "../collab";
import { focusOnMount } from "../panels/controls";
import { type EditorStore, useEditor, useTokens, useView } from "../store";
import { iconsNamed, searchIconSet } from "./client";
import { dropIcon, ICON_DRAG, type IconStyle, insertIcon } from "./insert";

// The Icons panel (12 Inspect and media, "Icons panel"): Lucide and Hugeicons, searchable, with the size, stroke
// and colour (a colour token or the text colour) an icon is inserted with. Click to insert by the selection, drag
// onto the canvas to place one. Recent and favourite icons follow the person (convex/icons.ts). The icon data and
// its search live in a worker (worker.ts), loaded the first time the panel opens.

/** Fired by the shortcut that opens the panel. */
export const OPEN_ICONS = "straye:open-icons";

type Filter = "all" | "recent" | "favorites";
type Settings = IconStyle & { set: IconSetId };

const SETTINGS_KEY = "straye.icon-settings";
const DEFAULTS: Settings = { set: "lucide", size: 24, strokeWidth: 2, color: "currentColor" };
const PAGE = 160;

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const saved = raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Settings>) } : DEFAULTS;
    return isIconSet(saved.set) ? saved : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

function saveSettings(settings: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Private mode: the settings last for this visit.
  }
}

const keyOf = (hit: Pick<IconHit, "set" | "name">) => `${hit.set}:${hit.name}`;

export function IconsButton() {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const member = useCollab().member;
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  useEffect(() => setSettings(loadSettings()), []);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_ICONS, show);
    return () => window.removeEventListener(OPEN_ICONS, show);
  }, []);
  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);
  useIconDrop(store, readOnly);
  if (readOnly || !member) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label="Icons" side="right">
        <Popover.Trigger
          aria-label="Icons"
          className="flex size-8 items-center justify-center rounded-[9px] text-text-2 hover:bg-hover hover:text-text data-[popup-open]:bg-accent data-[popup-open]:text-white"
        >
          <IconsGlyph />
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner side="right" align="start" sideOffset={10} collisionPadding={12} className="z-50">
          <Popover.Popup
            data-icons-panel=""
            className="flex max-h-[min(640px,calc(100vh-24px))] w-[396px] flex-col gap-2.5 rounded-[14px] bg-card p-2 shadow-popup outline-none"
          >
            <IconsPanel store={store} settings={settings} update={update} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Icons dragged from the panel land where they are dropped. */
function useIconDrop(store: EditorStore, readOnly: boolean) {
  useEffect(() => {
    if (readOnly) return;
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(ICON_DRAG)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    };
    const drop = (event: DragEvent) => {
      const raw = event.dataTransfer?.getData(ICON_DRAG);
      if (!raw || !(event.target as Element | null)?.closest?.("[data-canvas]")) return;
      event.preventDefault();
      const { hit, style } = JSON.parse(raw) as { hit: IconHit; style: IconStyle };
      dropIcon(store, hit, style, event.clientX, event.clientY);
      window.dispatchEvent(new CustomEvent(ICON_USED, { detail: keyOf(hit) }));
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [store, readOnly]);
}

/** Tells the open panel an icon was inserted (by a drop), for Recent. */
const ICON_USED = "straye:icon-used";

function IconsPanel({
  store,
  settings,
  update,
}: {
  store: EditorStore;
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(PAGE);
  const [result, setResult] = useState<{ hits: IconHit[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prefs = useQuery(api.icons.preferences, {});
  const recordUse = useMutation(api.icons.recordUse);
  const toggleFavorite = useMutation(api.icons.toggleFavorite);
  const favorites = useMemo(() => new Set(prefs?.favorites ?? []), [prefs?.favorites]);

  // A new query or set starts again from the top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these reset the page size.
  useEffect(() => setLimit(PAGE), [deferred, settings.set, filter]);

  useEffect(() => {
    let live = true;
    const keys =
      filter === "recent" ? (prefs?.recents ?? []) : filter === "favorites" ? (prefs?.favorites ?? []) : null;
    const work = keys
      ? iconsNamed(
          settings.set,
          keys.filter((key) => key.startsWith(`${settings.set}:`)).map((key) => key.slice(settings.set.length + 1)),
        ).then((found) => {
          const q = deferred.trim().toLowerCase();
          const hits = q
            ? found.hits.filter((hit) => hit.name.includes(q) || hit.tags.some((t) => t.startsWith(q)))
            : found.hits;
          return { hits, total: hits.length };
        })
      : searchIconSet(settings.set, deferred, limit);
    work.then(
      (next) => {
        if (!live) return;
        setResult(next);
        setError(null);
      },
      (failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)),
    );
    return () => {
      live = false;
    };
  }, [settings.set, deferred, limit, filter, prefs?.recents, prefs?.favorites]);

  const used = useRef<string[]>([]);
  const flush = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remember = useCallback(
    (key: string) => {
      used.current = [key, ...used.current.filter((item) => item !== key)];
      if (flush.current) clearTimeout(flush.current);
      flush.current = setTimeout(() => {
        const icons = used.current.reverse();
        used.current = [];
        void recordUse({ icons }).catch(() => {});
      }, 600);
    },
    [recordUse],
  );
  useEffect(() => {
    const onUsed = (event: Event) => remember((event as CustomEvent<string>).detail);
    window.addEventListener(ICON_USED, onUsed);
    return () => window.removeEventListener(ICON_USED, onUsed);
  }, [remember]);

  const style: IconStyle = { size: settings.size, strokeWidth: settings.strokeWidth, color: settings.color };
  const hits = result?.hits ?? [];
  const meta = ICON_SETS[settings.set];
  return (
    <>
      <div className="flex shrink-0 items-center gap-2">
        <label className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[8px] bg-tray px-2.5 dark:bg-[#222226]">
          <input
            ref={focusOnMount}
            aria-label="Search icons"
            placeholder="Search icons"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-xs leading-4 text-text outline-none placeholder:text-text-fade"
          />
          <span className="shrink-0 font-mono text-[11px] text-text-fade">{result ? result.total : ""}</span>
        </label>
        <div
          role="radiogroup"
          aria-label="Icon set"
          className="flex h-7 shrink-0 gap-0.5 rounded-[8px] bg-tray p-0.5 dark:bg-[#222226]"
        >
          {(Object.keys(ICON_SETS) as IconSetId[]).map((set) => (
            <button
              key={set}
              type="button"
              role="radio"
              aria-checked={settings.set === set}
              onClick={() => update({ set, strokeWidth: ICON_SETS[set].strokeWidth })}
              className={cn(
                "flex h-6 items-center rounded-[6px] px-2 text-xs leading-4",
                settings.set === set
                  ? "bg-card font-semibold text-text shadow-[0_0_0_1px_var(--color-line-soft)] dark:bg-[#26262a]"
                  : "text-text-2 hover:text-text",
              )}
            >
              {ICON_SETS[set].label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {(
          [
            ["all", "All"],
            ["recent", "Recent"],
            ["favorites", "Favourites"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
            className={cn(
              "flex h-6 items-center rounded-[6px] px-2 text-xs leading-4",
              filter === value ? "bg-hover font-semibold text-text" : "text-text-2 hover:text-text",
            )}
          >
            {label}
          </button>
        ))}
        <span className="ml-auto pr-1 text-xs leading-4 text-text-fade">{meta.license} licence</span>
      </div>
      <div className="min-h-[120px] flex-1 overflow-y-auto overscroll-contain">
        {error ? (
          <p className="px-1 py-2 text-xs leading-4 text-text-fade">The icons didn't load: {error}</p>
        ) : !result ? (
          <p className="px-1 py-2 text-xs leading-4 text-text-fade">Loading {meta.label}…</p>
        ) : hits.length === 0 ? (
          <p className="px-1 py-2 text-xs leading-4 text-text-fade">
            {filter === "recent"
              ? "Icons you insert show up here."
              : filter === "favorites"
                ? "Star an icon to keep it here."
                : "No icon by that name."}
          </p>
        ) : (
          <div className="grid grid-cols-8 gap-1" data-icon-grid="">
            {hits.map((hit) => (
              <IconTile
                key={keyOf(hit)}
                hit={hit}
                style={style}
                favorite={favorites.has(keyOf(hit))}
                onInsert={() => {
                  insertIcon(store, hit, style);
                  remember(keyOf(hit));
                }}
                onFavorite={() => void toggleFavorite({ icon: keyOf(hit) }).catch(() => {})}
              />
            ))}
          </div>
        )}
        {filter === "all" && result && result.total > hits.length && (
          <button
            type="button"
            onClick={() => setLimit((current) => current + PAGE)}
            className="mt-1 flex h-7 w-full items-center justify-center rounded-[8px] text-xs leading-4 text-text-2 hover:bg-hover hover:text-text"
          >
            Show more ({result.total - hits.length})
          </button>
        )}
      </div>
      <Footer settings={settings} update={update} />
    </>
  );
}

const IconTile = memo(function IconTile({
  hit,
  style,
  favorite,
  onInsert,
  onFavorite,
}: {
  hit: IconHit;
  style: IconStyle;
  favorite: boolean;
  onInsert: () => void;
  onFavorite: () => void;
}) {
  const markup = useMemo(
    () => iconSvg(hit.body, { size: 20, strokeWidth: style.strokeWidth, filled: ICON_SETS[hit.set].filled }),
    [hit.body, hit.set, style.strokeWidth],
  );
  return (
    <div className="group relative" title={hit.name}>
      <button
        type="button"
        aria-label={`Insert ${hit.name}`}
        data-icon={hit.name}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "copy";
          event.dataTransfer.setData(ICON_DRAG, JSON.stringify({ hit, style }));
        }}
        onClick={onInsert}
        className="flex size-11 items-center justify-center rounded-[8px] text-text outline-none hover:bg-hover hover:shadow-[inset_0_0_0_1px_var(--color-line)] focus-visible:shadow-[0_0_0_1.5px_var(--color-accent)]"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: icon markup from the bundled icon set data.
        dangerouslySetInnerHTML={{ __html: markup }}
      />
      <button
        type="button"
        aria-label={favorite ? `Unstar ${hit.name}` : `Star ${hit.name}`}
        aria-pressed={favorite}
        onClick={onFavorite}
        className={cn(
          "absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-[4px]",
          favorite ? "text-[#F5B83D]" : "invisible text-text-fade group-hover:visible hover:text-[#F5B83D]",
        )}
      >
        <StarGlyph filled={favorite} />
      </button>
    </div>
  );
});

function Footer({ settings, update }: { settings: Settings; update: (patch: Partial<Settings>) => void }) {
  const tokens = useTokens();
  const colours = tokens.filter((token) => token.type === "color");
  const preview = useView((view) => view.preview);
  const swatch = (value: string) => {
    const token = /var\(--([\w-]+)\)/.exec(value)?.[1];
    const found = token ? colours.find((item) => item.name === token) : null;
    return found ? (preview === "dark" ? found.dark : found.light) : value === "currentColor" ? "#0E121B" : value;
  };
  return (
    <div className="flex shrink-0 flex-col gap-2 pt-2 shadow-[inset_0_1px_0_var(--color-border)]">
      <div className="flex items-center gap-1.5">
        <NumberBox
          label="Size"
          value={settings.size}
          min={8}
          max={512}
          onChange={(size) => update({ size })}
          width="w-[84px]"
        />
        {/* A filled set (Reicon) has its stroke drawn into the shapes: there is no width to set. */}
        {!ICON_SETS[settings.set].filled && (
          <NumberBox
            label="Stroke"
            value={settings.strokeWidth}
            min={0.25}
            max={4}
            step={0.25}
            onChange={(strokeWidth) => update({ strokeWidth })}
            width="w-[96px]"
          />
        )}
        <label
          className={cn(
            "flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-[8px] px-2",
            settings.color === "currentColor"
              ? "bg-tray dark:bg-[#222226]"
              : "bg-accent-tint shadow-[inset_0_0_0_1px_var(--color-accent-line)]",
          )}
        >
          <span
            className="size-4 shrink-0 rounded-[4px] shadow-[inset_0_0_0_1px_var(--color-line)]"
            style={{ background: swatch(settings.color) }}
          />
          <select
            aria-label="Icon colour"
            value={settings.color}
            onChange={(event) => update({ color: event.target.value })}
            className={cn(
              "min-w-0 flex-1 bg-transparent text-xs leading-4 outline-none",
              settings.color === "currentColor" ? "text-text" : "text-accent-text",
            )}
          >
            <option value="currentColor">Text colour</option>
            {colours.map((token) => (
              <option key={token.name} value={`var(--${token.name})`}>
                {token.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-xs leading-4 text-text-fade">Click to insert, drag onto the canvas.</p>
    </div>
  );
}

function NumberBox({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  width,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  width: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    setDraft(null);
    const number = Number.parseFloat(text);
    if (Number.isFinite(number)) onChange(Math.min(max, Math.max(min, Math.round(number / step) * step)));
  };
  return (
    <label className={cn("flex h-7 shrink-0 items-center gap-1.5 rounded-[8px] bg-tray px-2 dark:bg-[#222226]", width)}>
      <span className="text-xs leading-4 text-text-fade">{label}</span>
      <input
        aria-label={`Icon ${label.toLowerCase()}`}
        inputMode="decimal"
        value={draft ?? String(value)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit(event.currentTarget.value);
        }}
        className="w-full min-w-0 bg-transparent font-mono text-xs leading-4 text-text outline-none"
      />
    </label>
  );
}

function IconsGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <circle cx="7" cy="7" r="3.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <path d="M7 13.5l3.5 6.5h-7z" strokeLinejoin="round" />
      <path d="M17 13.5v7M13.5 17h7" strokeLinecap="round" />
    </svg>
  );
}

function StarGlyph({ filled }: { filled: boolean }) {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden
    >
      <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z" strokeLinejoin="round" />
    </svg>
  );
}
