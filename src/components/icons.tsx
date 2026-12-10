import { Key01Icon, Logout03Icon, PanelLeftIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";

// Outline glyphs drawn to match the design boards exactly (1.8 stroke on a 24 grid). Colour follows currentColor.
// Glyphs the boards don't draw come from Hugeicons, like the marketing site (see the bottom of this file).

function Glyph({ size = 16, stroke = 1.8, children }: { size?: number; stroke?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

type P = { size?: number };

export const ClockIcon = ({ size }: P) => (
  <Glyph size={size}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Glyph>
);
export const PenIcon = ({ size }: P) => (
  <Glyph size={size}>
    <path d="M12 20h9" />
    <path d="M16.4 3.6a2 2 0 0 1 2.9 2.9L7 18.8 3 20l1.2-4Z" />
  </Glyph>
);
export const FolderIcon = ({ size }: P) => (
  <Glyph size={size}>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z" />
  </Glyph>
);
/** The filled folder on folder tiles. */
export const FolderTileIcon = ({ size = 20 }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
    <path
      d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"
      fill="var(--color-tray)"
      stroke="var(--color-text-2)"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
  </svg>
);
export const ArchiveIcon = ({ size }: P) => (
  <Glyph size={size}>
    <rect x="3" y="4" width="18" height="4.5" rx="1.2" />
    <path d="M5 8.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5" />
    <path d="M10 12.5h4" />
  </Glyph>
);
export const SlidersIcon = ({ size }: P) => (
  <Glyph size={size}>
    <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="10" cy="17" r="2" />
  </Glyph>
);
export const ChevronDownIcon = ({ size = 14 }: P) => (
  <Glyph size={size} stroke={2}>
    <path d="m6 9 6 6 6-6" />
  </Glyph>
);
export const ChevronRightIcon = ({ size = 14 }: P) => (
  <Glyph size={size} stroke={2}>
    <path d="m9 6 6 6-6 6" />
  </Glyph>
);
export const ChevronLeftIcon = ({ size = 16 }: P) => (
  <Glyph size={size} stroke={2}>
    <path d="m15 6-6 6 6 6" />
  </Glyph>
);
export const GridIcon = ({ size = 15 }: P) => (
  <Glyph size={size}>
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  </Glyph>
);
export const ListIcon = ({ size = 15 }: P) => (
  <Glyph size={size}>
    <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
  </Glyph>
);
export const PlusIcon = ({ size = 15 }: P) => (
  <Glyph size={size} stroke={2}>
    <path d="M12 5v14M5 12h14" />
  </Glyph>
);
export const MinusIcon = ({ size = 15 }: P) => (
  <Glyph size={size} stroke={2}>
    <path d="M5 12h14" />
  </Glyph>
);
export const DotsIcon = ({ size = 16 }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0" fill="currentColor">
    <circle cx="5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="19" cy="12" r="1.6" />
  </svg>
);
export const CloseIcon = ({ size = 14 }: P) => (
  <Glyph size={size} stroke={2}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Glyph>
);
export const CheckIcon = ({ size = 10 }: P) => (
  <Glyph size={size} stroke={3.4}>
    <path d="m5 12 5 5 9-10" />
  </Glyph>
);
export const CopyIcon = ({ size = 13 }: P) => (
  <Glyph size={size}>
    <rect x="8" y="8" width="12" height="12" rx="2.5" />
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
  </Glyph>
);
export const UserPlusIcon = ({ size = 15 }: P) => (
  <Glyph size={size} stroke={2}>
    <circle cx="10" cy="8" r="4" />
    <path d="M3 20c.8-3.5 3.6-5.5 7-5.5 1.4 0 2.7.3 3.8 1M18 14v6M15 17h6" />
  </Glyph>
);
export const LockIcon = ({ size = 15 }: P) => (
  <Glyph size={size} stroke={1.5}>
    <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
    <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
  </Glyph>
);
export const PasskeyIcon = ({ size = 18 }: P) => (
  <Glyph size={size} stroke={1.5}>
    <circle cx="8" cy="9" r="4" />
    <path d="M2.5 20c.6-3.3 2.8-5 5.5-5 1.3 0 2.5.4 3.4 1.1" />
    <path d="M17.5 12.5a3 3 0 1 0 0 .01" />
    <path d="M17.5 15.5V21l1.5-1.2" />
    <path d="M17.5 18.5h1.5" />
  </Glyph>
);
// ---- Hugeicons, for glyphs the boards don't draw ----

function huge(icon: typeof Logout03Icon, fallbackSize: number) {
  // biome-ignore lint/correctness/noComponentHookFactories: module-level icon factory
  return function Icon({ size = fallbackSize }: P) {
    return <HugeiconsIcon icon={icon} size={size} strokeWidth={1.8} aria-hidden className="shrink-0" />;
  };
}

export const SignOutIcon = huge(Logout03Icon, 15);
/** Shows and hides the editor's side panels. */
export const PanelIcon = huge(PanelLeftIcon, 16);
export const KeyIcon = huge(Key01Icon, 15);

/** The Nollie mark: tilted skateboard deck in currentColor with accent-light wheels. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="shrink-0">
      <g transform="rotate(-24 16 16)">
        <path
          d="M 5.5 13.4 C 7.2 15.3 8.6 15.8 10.6 15.8 L 21.4 15.8 C 23.4 15.8 24.8 15.3 26.5 13.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="3.8"
          strokeLinecap="round"
        />
        <circle cx="11.2" cy="20.7" r="2.3" fill="var(--color-accent-light, #5E9BEB)" />
        <circle cx="20.8" cy="20.7" r="2.3" fill="var(--color-accent-light, #5E9BEB)" />
      </g>
    </svg>
  );
}
