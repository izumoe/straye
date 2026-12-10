import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { type FormEvent, type ReactNode, useRef } from "react";
import { Button } from "./button";

// Dialogs use a double bezel: a grey tray (24 px radius, 6 px inset) holding a white card (18 px radius),
// with the actions on the tray below the card.

const backdrop =
  "fixed inset-0 z-50 bg-backdrop transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0";
const shell =
  "fixed top-1/2 left-1/2 z-50 max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-[24px] bg-tray p-1.5 shadow-dialog outline-none transition-[opacity,scale] duration-200 data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0";
const card = "flex flex-col rounded-[18px] bg-card p-5 shadow-inner";
const titleClass = "text-[17px] leading-[22px] font-semibold tracking-[-0.03em] text-text";
const footer = "flex h-14 items-center justify-end gap-2 px-2";

/** A form in a dialog. Submitting the form (Enter) runs `onSubmit`; Cancel and Escape close it. */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  actions,
  onSubmit,
  width = 420,
  cancelLabel = "Cancel",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  actions: ReactNode;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  width?: number;
  cancelLabel?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={backdrop} />
        <Dialog.Popup style={{ width }} className={shell}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              onSubmit?.(event);
            }}
          >
            <div className={`${card} gap-4`}>
              <div className="flex flex-col gap-1">
                <Dialog.Title className={titleClass}>{title}</Dialog.Title>
                {description && (
                  <Dialog.Description className="text-[13.5px] leading-[18px] tracking-ui text-text-2">
                    {description}
                  </Dialog.Description>
                )}
              </div>
              {children}
            </div>
            <div className={footer}>
              <Dialog.Close render={<Button variant="ghost">{cancelLabel}</Button>} />
              {actions}
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Confirmation for destructive actions. `secondary` replaces Cancel with a gentler way out, like "Archive instead".
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  onConfirm,
  busy,
  secondary,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  busy?: boolean;
  secondary?: { label: string; onClick: () => void };
  children?: ReactNode;
}) {
  // Focus lands on Cancel, never on the first button, so Enter on open can't archive or delete anything.
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={backdrop} />
        <AlertDialog.Popup className={`${shell} w-[380px]`} initialFocus={cancelRef}>
          <div className={`${card} gap-1.5`}>
            <AlertDialog.Title className={titleClass}>{title}</AlertDialog.Title>
            <AlertDialog.Description className="text-[13.5px] leading-5 tracking-ui text-text-2">
              {body}
            </AlertDialog.Description>
            {children && <div className="pt-3">{children}</div>}
          </div>
          <div className={footer}>
            {/* The alternative sits apart on the left, so Cancel always stays as the way out beside the danger action. */}
            {secondary && (
              <Button variant="ghost" className="mr-auto" onClick={secondary.onClick} disabled={busy}>
                {secondary.label}
              </Button>
            )}
            <AlertDialog.Close
              render={
                <Button ref={cancelRef} variant="ghost">
                  Cancel
                </Button>
              }
            />
            <Button variant="danger" onClick={onConfirm} disabled={busy}>
              {confirmLabel}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
