import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import type { ReactNode } from "react";
import { cn } from "./cn";

/**
 * Single-choice segmented control: grey track, the active option on a raised plate. Options carry a label, an
 * icon, or both; icon-only options keep their label for screen readers and the tooltip.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
}: {
  options: ReadonlyArray<{ value: T; label: string; icon?: ReactNode }>;
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      onValueChange={(next) => {
        const picked = next[0] as T | undefined;
        if (picked) onChange(picked);
      }}
      className={cn("inline-flex shrink-0 gap-0.5 rounded-control bg-tray p-[3px] shadow-ring", className)}
    >
      {options.map((o) => (
        <Toggle
          key={o.value}
          value={o.value}
          aria-label={o.icon ? o.label : undefined}
          title={o.icon ? o.label : undefined}
          className={cn(
            "flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] text-[13.5px] leading-[18px] text-text-2 transition-[background,box-shadow,color,transform] duration-150 ease-[var(--ease-out)] hover:text-text active:scale-[0.97] active:duration-75 motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-accent",
            "data-[pressed]:bg-plate data-[pressed]:text-text data-[pressed]:shadow-plate",
            o.icon ? "w-[30px]" : "px-3 data-[pressed]:font-semibold",
          )}
        >
          {o.icon ?? o.label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
