import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { cn, focusRing } from "./cn";

// Product controls from the design system: 36 px with a 10 px radius, 30 px for rows, 44 px with a 12 px
// radius on the auth screens. Every face carries a ring, so controls keep their edge on white and on dark.

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost" | "quiet" | "quietDanger";
export type ButtonSize = "lg" | "md" | "sm";

const variants: Record<ButtonVariant, string> = {
  primary: "text-white bg-primary shadow-primary",
  secondary: "text-text bg-control shadow-secondary hover:shadow-secondary-hover active:bg-tray active:bg-none",
  danger: "text-white bg-danger-face shadow-danger",
  ghost: "text-text-2 font-normal hover:bg-hover hover:text-text",
  // A plain card with a line, for quieter secondary actions like "Delete team".
  quiet: "text-text bg-card shadow-field hover:bg-inset",
  quietDanger: "text-danger-text bg-card shadow-field hover:bg-danger-bg",
};

const sizes: Record<ButtonSize, string> = {
  lg: "h-11 rounded-[12px] px-5 text-[15px] leading-[18px]",
  md: "h-9 rounded-control px-3.5 text-sm leading-[18px]",
  sm: "h-[30px] rounded-[9px] px-3 text-[13px] leading-4",
};

export function buttonClass({
  variant = "secondary",
  size = "md",
  className,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
}) {
  return cn(
    "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 font-semibold tracking-ui whitespace-nowrap select-none",
    "transition-[background,box-shadow,color,transform,--btn-top,--btn-bottom] duration-150 ease-[var(--ease-out)] active:translate-y-px active:scale-[0.985] active:duration-75 motion-reduce:active:translate-y-0 motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50",
    sizes[size],
    variants[variant],
    focusRing,
    className,
  );
}

type Shared = { variant?: ButtonVariant; size?: ButtonSize; className?: string; children: ReactNode };

export function Button({
  variant,
  size,
  className,
  children,
  type = "button",
  ref,
  ...rest
}: Shared & ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type={type} className={buttonClass({ variant, size, className })} {...rest}>
      {children}
    </button>
  );
}

export function ButtonAnchor({
  variant,
  size,
  className,
  children,
  ref,
  ...rest
}: Shared & AnchorHTMLAttributes<HTMLAnchorElement> & { ref?: Ref<HTMLAnchorElement> }) {
  return (
    <a ref={ref} className={buttonClass({ variant, size, className })} {...rest}>
      {children}
    </a>
  );
}

/**
 * Square icon-only control. Ghost by default (the editor's back button, row menus); `plate` gives it the white
 * face and ring for use on grey trays.
 */
export function IconButton({
  label,
  size = 28,
  plate = false,
  className,
  children,
  type = "button",
  ref,
  ...rest
}: {
  label: string;
  size?: number;
  plate?: boolean;
  className?: string;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      style={{ width: size, height: size }}
      className={cn(
        "grid shrink-0 cursor-pointer place-items-center rounded-[8px] text-text-2 transition-[background,box-shadow,color,transform] duration-150 ease-[var(--ease-out)] hover:text-text active:scale-[0.95] active:duration-75 motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-40",
        plate ? "bg-card shadow-plate hover:bg-inset" : "hover:bg-hover data-[popup-open]:bg-hover",
        focusRing,
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** Text-only action inside a row, like Resend and Revoke. */
export function TextButton({
  strong = false,
  className,
  children,
  type = "button",
  ...rest
}: { strong?: boolean; className?: string; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className={cn(
        "cursor-pointer rounded-[6px] text-[13.5px] leading-[18px] tracking-ui transition-colors duration-150 hover:text-text disabled:pointer-events-none disabled:opacity-50",
        strong ? "font-semibold text-text" : "text-text-2",
        focusRing,
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
