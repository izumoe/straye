import { cn } from "@straye/ui";
import { type FormEvent, useState } from "react";
import { CloseIcon } from "../icons";
import { useEditor, useView } from "../store";
import { scaleNodeTree } from "./scale";

const PRESETS = [0.5, 0.75, 1.5, 2] as const;

export function ScaleHud() {
  const store = useEditor();
  const tool = useView((view) => view.tool);
  const readOnly = useView((view) => view.readOnly);
  const selection = useView((view) => view.selection);
  const toolbarPosition = useView((view) => view.settings.toolbarPosition);
  const [input, setInput] = useState("1.5");

  if (tool !== "scale" || readOnly) return null;

  const editable = selection.filter((id) => !store.isLocked(id));
  const apply = (factor: number) => {
    if (!editable.length) return;
    if (scaleNodeTree(store, editable, factor)) {
      store.notify?.(`Scaled ${editable.length} ${editable.length === 1 ? "layer" : "layers"} by ${factor}×`);
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const factor = Number.parseFloat(input);
    if (!Number.isFinite(factor) || factor <= 0) return;
    apply(factor);
  };

  return (
    <div
      data-scale-hud
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        "pointer-events-auto absolute left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-[12px] bg-card px-2 py-1.5 shadow-popup",
        toolbarPosition === "bottom" ? "bottom-16" : "bottom-4",
      )}
    >
      <span className="px-1.5 text-[12px] font-medium text-text-2 select-none">
        {editable.length ? `${editable.length} selected` : "Select layers to scale"}
      </span>
      <span className="h-4 w-px bg-border" />
      <div className="flex items-center gap-1">
        {PRESETS.map((factor) => (
          <button
            key={factor}
            type="button"
            disabled={!editable.length}
            onClick={() => {
              setInput(String(factor));
              apply(factor);
            }}
            className="h-6 rounded-[7px] bg-inset px-2 text-[12px] font-medium text-text tabular-nums hover:bg-hover disabled:pointer-events-none disabled:opacity-40"
          >
            {factor}×
          </button>
        ))}
      </div>
      <form onSubmit={submit} className="flex items-center gap-1">
        <input
          type="number"
          step="any"
          min="0.01"
          aria-label="Scale factor"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => event.stopPropagation()}
          className="h-6 w-14 rounded-[7px] bg-inset px-1.5 text-center text-[12px] text-text tabular-nums shadow-field outline-none focus:shadow-focus"
        />
        <button
          type="submit"
          disabled={!editable.length}
          className="h-6 rounded-[7px] bg-accent px-2 text-[12px] font-medium text-white hover:opacity-90 disabled:pointer-events-none disabled:opacity-40"
        >
          Apply
        </button>
      </form>
      <button
        type="button"
        aria-label="Close scale tool (Esc)"
        title="Done (Esc)"
        onClick={() => store.set({ tool: "move" })}
        className="grid size-6 place-items-center rounded-[7px] text-text-2 hover:bg-hover hover:text-text"
      >
        <CloseIcon size={11} />
      </button>
    </div>
  );
}
