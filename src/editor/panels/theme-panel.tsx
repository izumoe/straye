import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import { cleanTokenName, TOKEN_TYPES, type Token, type TokenType } from "@straye/doc";
import { cn } from "@straye/ui";
import { useState } from "react";
import { ChevronDown, ChevronRight, MoonIcon, PlusIcon, SearchIcon, SunIcon } from "../icons";
import { useEditor, useTokens, useView } from "../store";
import { themeClipboard } from "../theme-clipboard";
import { ColorField } from "./color-picker";
import { fieldClass, focusOnMount, Seg, SelectField, TextField } from "./controls";

// The Theme tab (03 Editor, 5PK-0): the file's tokens by type, each with a light and a dark value, and the switch
// that previews the canvas in either theme.

const TYPE_LABELS: Record<TokenType, string> = {
  color: "Color",
  radius: "Radius",
  spacing: "Spacing",
  container: "Container",
  breakpoint: "Breakpoint",
  fontFamily: "Font family",
  fontWeight: "Font weight",
  fontSize: "Font size",
  lineHeight: "Line height",
  letterSpacing: "Letter spacing",
  opacity: "Opacity",
};

/** Tailwind v4 namespaces, the naming agents are asked to use, so tokens map to utilities. */
const PREFIX: Record<TokenType, string> = {
  color: "color-",
  radius: "radius-",
  spacing: "spacing-",
  container: "container-",
  breakpoint: "breakpoint-",
  fontFamily: "font-",
  fontWeight: "font-weight-",
  fontSize: "text-",
  lineHeight: "leading-",
  letterSpacing: "tracking-",
  opacity: "opacity-",
};

const STARTER: { name: string; type: TokenType; light: string; dark: string }[] = [
  { name: "color-page", type: "color", light: "#FFFFFF", dark: "#0B0B0C" },
  { name: "color-surface", type: "color", light: "#F5F5F5", dark: "#151517" },
  { name: "color-border", type: "color", light: "#ECECEC", dark: "#26262A" },
  { name: "color-text", type: "color", light: "#1D1D1D", dark: "#EDEDEF" },
  { name: "color-text-2", type: "color", light: "#6B6B6B", dark: "#A1A1A8" },
  { name: "color-accent", type: "color", light: "#296FF0", dark: "#2F74F2" },
  { name: "radius-sm", type: "radius", light: "8px", dark: "8px" },
  { name: "radius-md", type: "radius", light: "12px", dark: "12px" },
  { name: "spacing-4", type: "spacing", light: "16px", dark: "16px" },
  { name: "font-sans", type: "fontFamily", light: "Inter", dark: "Inter" },
];

export function ThemePanel() {
  const store = useEditor();
  const tokens = useTokens();
  const preview = useView((view) => view.preview);
  const readOnly = useView((view) => view.readOnly);
  const [query, setQuery] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<TokenType>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const q = query?.trim().toLowerCase() ?? "";
  const shown = tokens.filter((token) => !q || token.name.includes(q));
  const groups = TOKEN_TYPES.map((type) => ({ type, tokens: shown.filter((token) => token.type === type) })).filter(
    (group) => group.tokens.length > 0,
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2.5 pt-3.5 pr-3.5 pb-2.5 pl-4">
        <div className="flex items-center gap-2.5">
          <span className="flex-1 text-[12.5px] leading-4 font-semibold">
            {tokens.length} {tokens.length === 1 ? "token" : "tokens"}
          </span>
          <button
            type="button"
            aria-label="Search tokens"
            title="Search tokens"
            className="text-text-2 hover:text-text"
            onClick={() => setQuery(query === null ? "" : null)}
          >
            <SearchIcon />
          </button>
          {!readOnly && (
            <Popover.Root open={adding} onOpenChange={setAdding}>
              <Popover.Trigger aria-label="Create token" title="Create token" className="text-text-2 hover:text-text">
                <PlusIcon />
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Positioner side="right" align="start" sideOffset={12} collisionPadding={12} className="z-50">
                  <Popover.Popup className="w-[252px] rounded-[14px] bg-card p-3 shadow-popup outline-none">
                    {/* Done means done: opening the new token's editor would put the caret in its name, where
                        the next shortcut typed renames it. */}
                    <CreateToken onDone={() => setAdding(false)} />
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          )}
        </div>
        {query !== null && (
          <label className={fieldClass}>
            <span className="text-text-2">
              <SearchIcon size={13} />
            </span>
            <input
              ref={focusOnMount}
              value={query}
              placeholder="Search tokens"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => event.key === "Escape" && setQuery(null)}
              className="w-full bg-transparent text-[12.5px] leading-4 outline-none placeholder:text-text-fade"
            />
          </label>
        )}
        <Seg
          label="Canvas theme"
          value={preview}
          options={[
            {
              value: "light",
              label: "Light",
              icon: (
                <span className="flex items-center gap-1.5">
                  <SunIcon /> Light
                </span>
              ),
            },
            {
              value: "dark",
              label: "Dark",
              icon: (
                <span className="flex items-center gap-1.5">
                  <MoonIcon /> Dark
                </span>
              ),
            },
          ]}
          onChange={(value) => store.set({ preview: value })}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-4">
        {tokens.length === 0 && (
          <div className="flex flex-col items-start gap-2 px-2 py-2">
            <p className="text-xs leading-4 text-text-2">
              Create tokens to get started. Each one holds a light and a dark value.
            </p>
            {!readOnly && (
              <button
                type="button"
                className="flex h-7 items-center rounded-[8px] bg-field px-2.5 text-xs leading-4 text-text hover:bg-hover"
                onClick={() => store.edit((doc) => doc.createTokens(STARTER))}
              >
                Use starter theme
              </button>
            )}
          </div>
        )}
        {groups.map((group, i) => {
          const open = !collapsed.has(group.type);
          return (
            <div key={group.type} className={cn("flex flex-col gap-px", i > 0 && "pt-1.5")}>
              <button
                type="button"
                className="flex h-7 items-center gap-1 pr-2 pl-1 text-left text-[12.5px] leading-4 font-semibold text-text"
                onClick={() =>
                  setCollapsed((previous) => {
                    const next = new Set(previous);
                    if (next.has(group.type)) next.delete(group.type);
                    else next.add(group.type);
                    return next;
                  })
                }
              >
                <span className="flex w-3.5 justify-center text-text-2">
                  {open ? <ChevronDown /> : <ChevronRight />}
                </span>
                {TYPE_LABELS[group.type]}
              </button>
              {open &&
                group.tokens.map((token) => (
                  <TokenRow
                    key={token.name}
                    token={token}
                    selected={selected === token.name}
                    onSelect={(open) => setSelected(open ? token.name : null)}
                  />
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TokenGlyph({ token }: { token: Token }) {
  if (token.type === "color") {
    return (
      <span
        className="size-3.5 shrink-0 rounded-[4px] shadow-[inset_0_0_0_1px_var(--color-line)]"
        style={{ background: `linear-gradient(135deg, ${token.light} 50%, ${token.dark} 50%)` }}
        title={`Light ${token.light}, dark ${token.dark}`}
      />
    );
  }
  if (token.type === "radius") {
    return (
      <span
        className="size-3.5 shrink-0 border-t-[1.5px] border-l-[1.5px] border-text-2"
        style={{ borderTopLeftRadius: Math.min(10, Number.parseFloat(token.light) || 0) }}
      />
    );
  }
  if (token.type === "fontFamily")
    return (
      <span className="flex size-3.5 shrink-0 items-center justify-center text-xs font-semibold text-text-2">F</span>
    );
  return <span className="size-3.5 shrink-0 rounded-[3px] shadow-[inset_0_0_0_1.5px_var(--color-text-3)]" />;
}

function TokenRow({
  token,
  selected,
  onSelect,
}: {
  token: Token;
  selected: boolean;
  onSelect: (open: boolean) => void;
}) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const value = token.light === token.dark ? token.light : `${token.light} / ${token.dark}`;
  const update = (patch: {
    rename?: string;
    light?: string;
    dark?: string;
    description?: string;
    delete?: boolean;
  }) => {
    try {
      store.edit((doc) => doc.setTokens([{ name: token.name, ...patch }]));
    } catch (error) {
      store.onError?.(error);
    }
  };
  return (
    <Popover.Root open={selected} onOpenChange={onSelect}>
      {menuAt && (
        <TokenMenu
          token={token}
          at={menuAt}
          readOnly={readOnly}
          onClose={() => setMenuAt(null)}
          onDelete={() => update({ delete: true })}
        />
      )}
      <Popover.Trigger
        onContextMenu={(event) => {
          event.preventDefault();
          setMenuAt({ x: event.clientX, y: event.clientY });
        }}
        className={cn(
          "flex h-7 w-full items-center gap-2.5 rounded-[8px] pr-2 pl-5 text-left text-[12.5px] leading-4",
          selected ? "bg-accent-tint font-semibold text-accent-text" : "text-text hover:bg-hover",
        )}
      >
        <TokenGlyph token={token} />
        <span className="min-w-0 flex-1 truncate">{token.name}</span>
        {token.type !== "color" && (
          <span className="max-w-[45%] shrink-0 truncate font-mono text-xs text-text-2">{value}</span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="right" align="start" sideOffset={12} collisionPadding={12} className="z-50">
          <Popover.Popup className="flex w-[268px] flex-col gap-2 rounded-[14px] bg-card p-3 shadow-popup outline-none">
            <p className="text-[12.5px] leading-4 font-semibold">{readOnly ? token.name : "Edit token"}</p>
            <TextField
              label="Name"
              value={token.name}
              disabled={readOnly}
              onCommit={(name) => name.trim() && update({ rename: cleanTokenName(name) })}
            />
            {token.type === "color" ? (
              <>
                <LabelledRow label="Light">
                  <ColorField value={token.light} disabled={readOnly} onChange={(light) => update({ light })} />
                </LabelledRow>
                <LabelledRow label="Dark">
                  <ColorField value={token.dark} disabled={readOnly} onChange={(dark) => update({ dark })} />
                </LabelledRow>
              </>
            ) : (
              <>
                <TextField
                  label="Light"
                  value={token.light}
                  disabled={readOnly}
                  onCommit={(light) => light.trim() && update({ light })}
                />
                <TextField
                  label="Dark"
                  value={token.dark}
                  disabled={readOnly}
                  onCommit={(dark) => dark.trim() && update({ dark })}
                />
              </>
            )}
            <TextField
              label="Note"
              mono={false}
              value={token.description}
              placeholder="Description (optional)"
              disabled={readOnly}
              onCommit={(description) => update({ description })}
            />
            <p className="font-mono text-[11px] leading-4 text-text-fade">var(--{token.name})</p>
            {!readOnly && (
              <button
                type="button"
                className="flex h-7 items-center justify-center rounded-[8px] text-xs leading-4 text-danger-text hover:bg-danger-bg"
                onClick={() => {
                  onSelect(false);
                  update({ delete: true });
                }}
              >
                Delete token
              </button>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Right-click on a token: Copy puts it on the clipboard as a theme of one (CSS, and exact for pasting into
 * another file's theme), Duplicate adds a copy named -copy, Delete removes it.
 */
function TokenMenu({
  token,
  at,
  readOnly,
  onClose,
  onDelete,
}: {
  token: Token;
  at: { x: number; y: number };
  readOnly: boolean;
  onClose: () => void;
  onDelete: () => void;
}) {
  const store = useEditor();
  const anchor = { getBoundingClientRect: () => DOMRect.fromRect({ x: at.x, y: at.y, width: 0, height: 0 }) };
  const run = (work: () => void) => {
    onClose();
    work();
  };
  return (
    <Menu.Root open onOpenChange={(open) => !open && onClose()}>
      <Menu.Portal>
        <Menu.Positioner anchor={anchor} side="bottom" align="start" sideOffset={2} className="z-50 outline-none">
          <Menu.Popup className="min-w-[180px] rounded-[12px] bg-card p-[5px] shadow-popup outline-none">
            <MenuRow
              onClick={() =>
                run(() => {
                  const payload = themeClipboard([token]);
                  void navigator.clipboard
                    .write([
                      new ClipboardItem({
                        "text/html": new Blob([payload.html], { type: "text/html" }),
                        "text/plain": new Blob([payload.text], { type: "text/plain" }),
                      }),
                    ])
                    .then(
                      () => store.notify?.(`Copied ${token.name}`),
                      () => store.onError?.(new Error("The browser didn't allow copying.")),
                    );
                })
              }
            >
              Copy
            </MenuRow>
            {!readOnly && (
              <>
                <MenuRow
                  onClick={() =>
                    run(() => {
                      const taken = new Set(store.tokens().map((t) => t.name));
                      let name = `${token.name}-copy`;
                      for (let n = 2; taken.has(name); n++) name = `${token.name}-copy-${n}`;
                      store.edit((doc) =>
                        doc.createTokens([
                          {
                            name,
                            type: token.type,
                            light: token.light,
                            dark: token.dark,
                            description: token.description,
                          },
                        ]),
                      );
                    })
                  }
                >
                  Duplicate
                </MenuRow>
                <MenuRow danger onClick={() => run(onDelete)}>
                  Delete
                </MenuRow>
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function MenuRow({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <Menu.Item
      onClick={onClick}
      className={cn(
        "flex h-7 cursor-default items-center rounded-[8px] px-2.5 text-[12.5px] leading-4 outline-none select-none",
        danger ? "text-danger-text data-[highlighted]:bg-danger-bg" : "text-text data-[highlighted]:bg-tray",
      )}
    >
      {children}
    </Menu.Item>
  );
}

function LabelledRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-9 shrink-0 text-xs leading-4 text-text-fade">{label}</span>
      {children}
    </div>
  );
}

function CreateToken({ onDone }: { onDone: () => void }) {
  const store = useEditor();
  const [type, setType] = useState<TokenType>("color");
  const [name, setName] = useState("");
  const [light, setLight] = useState("#296FF0");
  const [dark, setDark] = useState("#2F74F2");
  const [error, setError] = useState<string | null>(null);
  const fullName = cleanTokenName(name.startsWith(PREFIX[type]) ? name : `${PREFIX[type]}${name}`);

  const create = () => {
    if (!name.trim()) return setError("Name the token.");
    if (store.doc.token(fullName)) return setError(`${fullName} already exists.`);
    store.edit((doc) => doc.createTokens([{ name: fullName, type, light, dark: dark || light }]));
    onDone();
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        create();
      }}
    >
      <p className="text-[12.5px] leading-4 font-semibold">Create token</p>
      <SelectField
        label="Token type"
        value={type}
        options={TOKEN_TYPES.map((value) => ({ value, label: TYPE_LABELS[value] }))}
        onChange={(value) => {
          setType(value);
          if (value !== "color") {
            setLight("");
            setDark("");
          }
        }}
      />
      <label className={fieldClass}>
        <span className="shrink-0 font-mono text-xs text-text-fade">--{PREFIX[type]}</span>
        <input
          ref={focusOnMount}
          value={name.startsWith(PREFIX[type]) ? name.slice(PREFIX[type].length) : name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          placeholder="name"
          className="w-full min-w-0 bg-transparent font-mono text-xs leading-4 outline-none placeholder:text-text-fade"
        />
      </label>
      {type === "color" ? (
        <>
          <LabelledRow label="Light">
            <ColorField value={light} onChange={setLight} />
          </LabelledRow>
          <LabelledRow label="Dark">
            <ColorField value={dark} onChange={setDark} />
          </LabelledRow>
        </>
      ) : (
        <>
          <TextField label="Light" value={light} placeholder="16px" onCommit={setLight} />
          <TextField label="Dark" value={dark} placeholder="Same as light" onCommit={setDark} />
        </>
      )}
      {error && <p className="text-xs leading-4 text-danger-text">{error}</p>}
      <button
        type="submit"
        className="flex h-[30px] items-center justify-center rounded-[9px] bg-primary text-[12.5px] leading-4 font-semibold text-white shadow-primary"
      >
        Create token
      </button>
    </form>
  );
}
