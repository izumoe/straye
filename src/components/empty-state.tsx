import type { ReactNode } from "react";

/** Empty states: a hatched field with drafting crop marks, one line of what goes here, one action. No mascots. */
export function EmptyState({
  title,
  body,
  action,
  tag = "0 × 0",
}: {
  title: string;
  body: string;
  action?: ReactNode;
  tag?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 px-6 py-14 text-center">
      <div className="relative p-2">
        <span aria-hidden className="pointer-events-none absolute top-0 left-2 h-1.5 w-px bg-line" />
        <span aria-hidden className="pointer-events-none absolute top-2 left-0 h-px w-1.5 bg-line" />
        <span aria-hidden className="pointer-events-none absolute top-0 right-2 h-1.5 w-px bg-line" />
        <span aria-hidden className="pointer-events-none absolute top-2 right-0 h-px w-1.5 bg-line" />
        <span aria-hidden className="pointer-events-none absolute bottom-0 left-2 h-1.5 w-px bg-line" />
        <span aria-hidden className="pointer-events-none absolute bottom-2 left-0 h-px w-1.5 bg-line" />
        <span aria-hidden className="pointer-events-none absolute right-2 bottom-0 h-1.5 w-px bg-line" />
        <span aria-hidden className="pointer-events-none absolute right-0 bottom-2 h-px w-1.5 bg-line" />
        <div className="hatch flex h-16 w-24 items-center justify-center rounded-[12px] shadow-[0_0_0_1px_var(--color-border)]">
          <span className="font-mono text-[10px] leading-none tracking-[0.06em] text-text-3 select-none">{tag}</span>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-[15px] leading-5 font-semibold">{title}</p>
        <p className="max-w-sm text-sm leading-[1.45] tracking-normal text-text-2">{body}</p>
      </div>
      {action}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`block animate-pulse rounded-md bg-tray motion-reduce:animate-none ${className ?? ""}`}
    />
  );
}
