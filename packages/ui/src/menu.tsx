import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";

// The file context menu: a 14 px card with a 5 px inset, 30 px rows, no icons, shortcuts in the fade colour,
// and the destructive item in danger text. Shared by dropdown menus and right-click menus.

export const menuPopupClass =
  "min-w-[232px] rounded-[14px] bg-card p-[5px] shadow-popup outline-none origin-[var(--transform-origin)] transition-[opacity,scale] duration-150 ease-[var(--ease-out)] data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0";

const itemClass =
  "flex h-[30px] cursor-default items-center justify-between gap-3 rounded-[8px] px-2.5 text-[13px] leading-4 tracking-normal text-text outline-none select-none data-[disabled]:opacity-40 data-[highlighted]:bg-tray data-[popup-open]:bg-tray";

export const Menu = BaseMenu.Root;
export const MenuTrigger = BaseMenu.Trigger;
export const ContextMenu = BaseContextMenu.Root;
export const ContextMenuTrigger = BaseContextMenu.Trigger;
export const Submenu = BaseMenu.SubmenuRoot;

type Placement = {
  side?: ComponentProps<typeof BaseMenu.Positioner>["side"];
  align?: ComponentProps<typeof BaseMenu.Positioner>["align"];
  sideOffset?: number;
};

export function MenuPopup({
  children,
  side = "bottom",
  align = "end",
  sideOffset = 6,
  className,
}: Placement & { children: ReactNode; className?: string }) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner side={side} align={align} sideOffset={sideOffset} className="z-50 outline-none">
        <BaseMenu.Popup className={cn(menuPopupClass, className)}>{children}</BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export function ContextMenuPopup({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <BaseContextMenu.Portal>
      <BaseContextMenu.Positioner className="z-50 outline-none">
        <BaseContextMenu.Popup className={cn(menuPopupClass, className)}>{children}</BaseContextMenu.Popup>
      </BaseContextMenu.Positioner>
    </BaseContextMenu.Portal>
  );
}

export function MenuItem({
  children,
  shortcut,
  danger = false,
  className,
  ...rest
}: {
  children: ReactNode;
  shortcut?: string;
  danger?: boolean;
  className?: string;
} & Omit<ComponentProps<typeof BaseMenu.Item>, "className" | "children">) {
  return (
    <BaseMenu.Item
      className={cn(itemClass, danger && "text-danger-text data-[highlighted]:bg-danger-bg", className)}
      {...rest}
    >
      <span className="min-w-0 truncate">{children}</span>
      {shortcut && <span className="shrink-0 font-mono text-[11px] leading-4 text-text-fade">{shortcut}</span>}
    </BaseMenu.Item>
  );
}

export function SubmenuTrigger({ children }: { children: ReactNode }) {
  return (
    <BaseMenu.SubmenuTrigger className={itemClass}>
      <span className="min-w-0 truncate">{children}</span>
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden className="shrink-0 text-text-2">
        <path d="m9 6 6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </BaseMenu.SubmenuTrigger>
  );
}

export function SubmenuPopup({ children }: { children: ReactNode }) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner side="right" align="start" sideOffset={4} alignOffset={-5} className="z-50 outline-none">
        <BaseMenu.Popup className={cn(menuPopupClass, "max-h-[320px] min-w-[200px] overflow-y-auto")}>
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export function MenuSeparator() {
  return <hr className="mx-2.5 my-1 h-px border-0 bg-border" />;
}

/** A quiet, unclickable line at the top of a menu, like the signed-in address. */
export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pt-1.5 pb-2 text-[12.5px] leading-4 text-text-2">{children}</div>;
}
