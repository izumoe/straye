import { cn, Tooltip } from "@straye/ui";
import { prototypeState } from "../prototype/state";
import { type EditorStore, useEditor, useView } from "../store";

// The right panel's three tabs under the top bar: Design (the inspector), Prototype (interactions, flows and
// presenting) and Inspect (read only developer handoff, where viewers land).

export type RightTab = "design" | "prototype" | "inspect";

const TABS: { value: RightTab; label: string; shortcut: string }[] = [
  { value: "design", label: "Design", shortcut: "Alt 8" },
  { value: "prototype", label: "Prototype", shortcut: "Alt 9" },
  { value: "inspect", label: "Inspect", shortcut: "Alt 0" },
];

/** Shows a right panel tab, closing the interaction editor a Prototype tab may have left open. */
export function showRightTab(store: EditorStore, tab: RightTab) {
  store.set({ rightTab: tab });
  if (tab !== "prototype") prototypeState(store).set({ editing: null });
}

export function RightTabs() {
  const store = useEditor();
  const tab = useView((view) => view.rightTab);
  return (
    <div className="shrink-0 px-3.5 py-2.5 shadow-[inset_0_-1px_0_var(--color-border)]">
      <div
        role="tablist"
        aria-label="Right panel"
        className="flex gap-0.5 rounded-[9px] bg-tray p-[3px] shadow-[inset_0_0_0_1px_var(--color-line-soft)] dark:bg-[#151517]"
      >
        {TABS.map(({ value, label, shortcut }) => (
          <Tooltip key={value} label={label} shortcut={shortcut}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === value}
              onClick={() => showRightTab(store, value)}
              className={cn(
                "flex h-[26px] flex-1 items-center justify-center rounded-[7px] text-[12.5px] leading-4 tracking-[-0.01em] transition-colors",
                tab === value ? "bg-plate font-semibold text-text shadow-plate" : "text-text-2 hover:text-text",
              )}
            >
              {label}
            </button>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}
