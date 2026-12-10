import { cn } from "@straye/ui";
import type { ReactNode } from "react";
import { LockIcon, Mark } from "~/components/icons";

/**
 * The auth screens (01 Auth): a double-bezel card on a faint dot ground, the founders and "Straye" above it,
 * a one-line note on the tray below it.
 */
export function AuthFrame({
  title,
  subtitle,
  footer,
  narrow = false,
  tight = false,
  children,
}: {
  title: string;
  subtitle: ReactNode;
  footer: ReactNode;
  /** Caps the subtitle at 300 px, for the longer sentences. */
  narrow?: boolean;
  /** 16 px between blocks instead of 24, for the short passkey screen. */
  tight?: boolean;
  children?: ReactNode;
}) {
  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-inset px-4 py-24 text-[12px] leading-4">
      <div
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-1/2 h-[660px] w-[1040px] -translate-x-1/2 -translate-y-1/2 bg-[radial-gradient(circle,var(--dot)_1.1px,transparent_1.2px)] [--dot:#d9d9de] [background-size:24px_24px] [background-position:0_0] [mask-image:radial-gradient(closest-side,#000_35%,transparent_100%)] dark:[--dot:var(--color-canvas-dot)]"
      />
      <header className="absolute inset-x-0 top-10 flex items-center justify-center gap-2.5">
        <span className="text-[13px] leading-4 tracking-normal text-text-2">Nollie</span>
      </header>

      <div className="relative w-[400px] max-w-full rounded-[26px] bg-well p-1.5 shadow-[0_0_0_1px_var(--color-well-line)]">
        <div
          className={cn(
            "flex flex-col items-center rounded-[20px] bg-card px-8 pt-9 pb-8 shadow-auth-card max-sm:px-5",
            tight ? "gap-4" : "gap-6",
          )}
        >
          <span className="grid size-12 place-items-center rounded-[14px] bg-card text-text shadow-logo-tile">
            <Mark size={26} />
          </span>
          <div className="flex flex-col items-center gap-2 text-center">
            <h1 className="text-2xl leading-none font-semibold tracking-page text-text">{title}</h1>
            <p className={cn("text-sm leading-[1.45] tracking-normal text-text-2", narrow && "max-w-[300px]")}>
              {subtitle}
            </p>
          </div>
          {children}
        </div>
        <p className="flex min-h-11 items-center justify-center gap-2 px-3 py-2 text-center text-[13.5px] leading-[18px] tracking-normal text-text-2">
          <LockIcon />
          <span>{footer}</span>
        </p>
      </div>

      <footer className="absolute inset-x-0 bottom-8 flex justify-center gap-5 text-[13px] leading-4 tracking-normal text-text-2">
        <a href="https://straye.dev" className="hover:text-text">
          straye.dev
        </a>
        <a href="https://straye.dev/privacy" className="hover:text-text">
          Privacy
        </a>
      </footer>
    </main>
  );
}

export function OrDivider() {
  return (
    <div className="flex w-full items-center gap-3">
      <span className="h-px flex-1 bg-border" />
      <span className="text-[13px] leading-4 tracking-[-0.01em] text-text-fade">or</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

export function FormError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="w-full text-left text-[13px] leading-[18px] tracking-ui text-danger-text">
      {children}
    </p>
  );
}
