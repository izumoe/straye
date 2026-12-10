import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement } from "react";

/**
 * A dark label with an optional shortcut, for icon-only controls. `children` must be a single focusable element.
 * Labels are usually one line; a longer one, such as an error reason, wraps rather than running off the chip.
 */
export function Tooltip({
  label,
  shortcut,
  side = "bottom",
  children,
}: {
  label: string;
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactElement;
}) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6} className="z-[70]">
          <BaseTooltip.Popup className="flex min-h-[26px] max-w-[320px] items-center gap-2 rounded-[7px] bg-toast px-2 py-1 text-xs leading-4 font-semibold tracking-normal text-white shadow-chip transition-[opacity,scale] duration-100 ease-[var(--ease-out)] data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 motion-reduce:transition-opacity">
            {label}
            {shortcut && (
              <kbd className="font-mono text-[10.5px] leading-[14px] font-normal text-white/65">{shortcut}</kbd>
            )}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
