import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";
import { SearchIcon } from "../icons";
import { HOTKEYS } from "../shortcuts";
import { useEditor, useView } from "../store";
import { fieldClass, focusOnMount } from "./controls";

/** The keyboard shortcuts sheet (Ctrl Shift ?), searchable ("Search hotkeys"). */
export function HotkeysSheet() {
  const store = useEditor();
  const open = useView((view) => view.hotkeys);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const groups = HOTKEYS.map((group) => ({
    ...group,
    keys: group.keys.filter(([label, keys]) => !q || label.toLowerCase().includes(q) || keys.toLowerCase().includes(q)),
  })).filter((group) => group.keys.length > 0);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => store.set({ hotkeys: next })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-backdrop transition-opacity data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[min(640px,calc(100dvh-32px))] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[18px] bg-card p-5 shadow-dialog outline-none">
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-[17px] leading-[22px] font-semibold tracking-title">
              Keyboard shortcuts
            </Dialog.Title>
            <Dialog.Close className="text-xs text-text-2 hover:text-text">Close</Dialog.Close>
          </div>
          <label className={fieldClass}>
            <span className="text-text-2">
              <SearchIcon size={13} />
            </span>
            <input
              ref={focusOnMount}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search hotkeys"
              className="w-full bg-transparent text-[12.5px] leading-4 outline-none placeholder:text-text-fade"
            />
          </label>
          <div className="grid min-h-0 grid-cols-1 gap-x-6 gap-y-4 overflow-y-auto sm:grid-cols-2">
            {groups.map((group) => (
              <section key={group.title} className="flex flex-col gap-1">
                <h3 className="text-xs leading-4 font-semibold text-text-2">{group.title}</h3>
                {group.keys.map(([label, keys]) => (
                  <div
                    key={label + keys}
                    className="flex h-6 items-center justify-between gap-3 text-[12.5px] leading-4"
                  >
                    <span className="truncate">{label}</span>
                    <kbd className="shrink-0 rounded-[5px] bg-field px-1.5 py-0.5 font-mono text-[10.5px] leading-4 text-text-2">
                      {keys}
                    </kbd>
                  </div>
                ))}
              </section>
            ))}
            {groups.length === 0 && <p className="text-xs text-text-fade">No shortcut matches.</p>}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
