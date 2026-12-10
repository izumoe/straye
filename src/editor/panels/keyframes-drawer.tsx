import { Popover } from "@base-ui/react/popover";
import { keyframesNameProblem, sanitizeKeyframes } from "@straye/doc";
import { cn } from "@straye/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useEditor, useKeyframes, useView } from "../store";
import { SelectField, TextField } from "./controls";
import type { KeyframesCode } from "./keyframes-code";

// The Edit CSS drawer: the file's shared keyframes (@straye/doc keyframes.ts) as CSS, to create, edit, rename and
// delete. What is typed is checked by the sanitizer as it is typed, and its reasons show under the field; Save stays
// off until there are none, and the doc refuses anything unsafe whatever the field let through. The code field is
// CodeMirror, loaded when the drawer first opens (keyframes-code.ts); a plain field stands in if it can't load.

const NEW = "\u0000new";

/** What is wrong with a draft: the name's problem, then the sanitizer's reasons. Empty when it can be saved. */
export function keyframesDraftErrors(name: string, css: string, taken: boolean): string[] {
  const errors: string[] = [];
  const nameProblem = keyframesNameProblem(name.trim());
  if (nameProblem) errors.push(nameProblem);
  else if (taken) errors.push(`There are already keyframes named "${name.trim()}".`);
  const sanitized = sanitizeKeyframes(css);
  errors.push(...sanitized.errors);
  if (!sanitized.errors.length && !sanitized.steps.length)
    errors.push("Add at least one step, like from { opacity: 0; }.");
  return errors;
}

/** A free name for new keyframes: "keyframes", then "keyframes-2" and on. */
function freeName(taken: Set<string>): string {
  if (!taken.has("keyframes")) return "keyframes";
  for (let n = 2; ; n++) if (!taken.has(`keyframes-${n}`)) return `keyframes-${n}`;
}

export function KeyframesDrawer({
  open,
  initial,
  onOpenChange,
  onUse,
}: {
  open: boolean;
  /** The keyframes to show when it opens; null shows the first, or a new one when there are none. */
  initial: string | null;
  onOpenChange: (open: boolean) => void;
  /** Adds an animation playing the keyframes to the selected layers. */
  onUse?: (name: string) => void;
}) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const keyframes = useKeyframes();
  const names = useMemo(() => new Set(keyframes.map((entry) => entry.name)), [keyframes]);
  const anchor = useRef<HTMLSpanElement | null>(null);
  const [selected, setSelected] = useState<string>(NEW);
  const [name, setName] = useState("");
  const [draft, setDraft] = useState("");

  const select = (next: string) => {
    setSelected(next);
    const entry = keyframes.find((candidate) => candidate.name === next);
    setName(entry ? entry.name : freeName(names));
    setDraft(entry ? entry.css : "from { opacity: 0; }\nto { opacity: 1; }");
  };

  // Opening shows what it was opened for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only opening (or a new target) resets the draft.
  useEffect(() => {
    if (!open) return;
    select(initial && names.has(initial) ? initial : (keyframes[0]?.name ?? NEW));
  }, [open, initial]);

  const creating = selected === NEW;
  const renamed = !creating && name.trim() !== selected;
  const taken = (creating || renamed) && names.has(name.trim());
  const errors = keyframesDraftErrors(name, draft, taken);
  const saved = keyframes.find((entry) => entry.name === selected);
  const dirty = creating || renamed || saved?.css !== sanitizeKeyframes(draft).css;

  const save = () => {
    if (errors.length) return;
    const target = name.trim();
    const done = store.edit((doc) => {
      if (renamed) doc.setKeyframes(selected, null, { rename: target });
      doc.setKeyframes(target, draft);
      return true;
    });
    if (!done) return;
    setSelected(target);
    setDraft(sanitizeKeyframes(draft).css);
  };

  const remove = () => {
    if (creating) return;
    store.edit((doc) => doc.setKeyframes(selected, null));
    const rest = keyframes.filter((entry) => entry.name !== selected);
    const first = rest[0];
    if (first) {
      setSelected(first.name);
      setName(first.name);
      setDraft(first.css);
    } else select(NEW);
  };

  const options = [
    ...keyframes.map((entry) => ({ value: entry.name, label: entry.name })),
    { value: NEW, label: "New keyframes" },
  ];

  return (
    <Popover.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <span ref={anchor} aria-hidden className="block size-0" />
      <Popover.Portal>
        <Popover.Positioner
          // Beside the inspector, as the colour and font pickers open: the section it is opened from, not the link at
          // the header's far end, so the drawer never covers the animation it edits.
          anchor={() => anchor.current?.closest("section") ?? anchor.current}
          side="left"
          align="start"
          sideOffset={14}
          collisionPadding={12}
          className="z-50"
        >
          <Popover.Popup
            aria-label="Keyframes CSS"
            className="flex max-h-[min(640px,calc(100vh-24px))] w-[min(360px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto overscroll-contain rounded-[14px] bg-card p-2.5 shadow-popup outline-none"
          >
            <header className="flex h-5 items-center justify-between">
              <h3 className="text-[12.5px] leading-4 font-semibold tracking-[-0.01em] text-text">Keyframes</h3>
              <button
                type="button"
                className="text-xs leading-4 text-text-2 hover:text-text"
                onClick={() => onOpenChange(false)}
              >
                Done
              </button>
            </header>
            <SelectField label="Keyframes" value={selected} options={options} onChange={select} />
            <TextField
              label="Name"
              value={name}
              disabled={readOnly}
              onCommit={(text) => setName(text.trim())}
              placeholder="keyframes-name"
            />
            <CodeField value={draft} onChange={setDraft} readOnly={readOnly} key={selected} />
            {errors.length > 0 ? (
              <ul aria-live="polite" className="flex flex-col gap-0.5">
                {errors.slice(0, 4).map((error) => (
                  <li key={error} className="text-[11px] leading-[14px] text-danger-text">
                    {error}
                  </li>
                ))}
                {errors.length > 4 && (
                  <li className="text-[11px] leading-[14px] text-danger-text">And {errors.length - 4} more.</li>
                )}
              </ul>
            ) : (
              <p aria-live="polite" className="text-[11px] leading-[14px] text-text-fade">
                {dirty ? "Ready to save." : "Saved. Layers playing it follow every change."}
              </p>
            )}
            {!readOnly && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!!errors.length || !dirty}
                  onClick={save}
                  className="flex h-7 min-w-0 flex-1 items-center justify-center rounded-[8px] bg-accent px-3 text-xs leading-4 font-semibold text-white disabled:opacity-50"
                >
                  {creating ? "Create" : "Save"}
                </button>
                {!creating && onUse && (
                  <button
                    type="button"
                    onClick={() => onUse(selected)}
                    className="flex h-7 shrink-0 items-center rounded-[8px] bg-control px-2.5 text-xs leading-4 text-text shadow-secondary hover:shadow-secondary-hover"
                  >
                    Play on layer
                  </button>
                )}
                {!creating && (
                  <button
                    type="button"
                    onClick={remove}
                    className="flex h-7 shrink-0 items-center rounded-[8px] px-2.5 text-xs leading-4 text-danger-text hover:bg-hover"
                  >
                    Delete
                  </button>
                )}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** CodeMirror once it has loaded; a monospace text field until then, or for good if it can't load. */
function CodeField({
  value,
  onChange,
  readOnly,
}: {
  value: string;
  onChange: (text: string) => void;
  readOnly: boolean;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const code = useRef<KeyframesCode | null>(null);
  const latest = useRef(onChange);
  latest.current = onChange;
  const [mode, setMode] = useState<"loading" | "code" | "plain">("loading");

  // biome-ignore lint/correctness/useExhaustiveDependencies: mounted once per field; value follows below.
  useEffect(() => {
    let cancelled = false;
    import("./keyframes-code")
      .then(({ mountKeyframesCode }) => {
        if (cancelled || !host.current) return;
        code.current = mountKeyframesCode(host.current, value, (text) => latest.current(text), { readOnly });
        setMode("code");
      })
      .catch(() => {
        if (!cancelled) setMode("plain");
      });
    return () => {
      cancelled = true;
      code.current?.destroy();
      code.current = null;
    };
  }, []);

  useEffect(() => {
    code.current?.setValue(value);
  }, [value]);

  return (
    <>
      <div ref={host} className={cn("max-h-[320px] min-h-[120px] overflow-auto", mode !== "code" && "hidden")} />
      {mode !== "code" && (
        <textarea
          aria-label="Keyframes CSS"
          spellCheck={false}
          value={value}
          readOnly={readOnly}
          onChange={(event) => onChange(event.target.value)}
          className="min-h-[120px] resize-y rounded-[8px] bg-field p-2 font-mono text-xs leading-[18px] text-text outline-none focus:shadow-[0_0_0_1px_var(--color-accent),0_0_0_3px_var(--color-accent-tint)]"
        />
      )}
    </>
  );
}
