import { Dialog } from "@base-ui/react/dialog";
import { Button, Select, useToast } from "@straye/ui";
import { useCallback, useEffect } from "react";
import { GuestSharing } from "~/components/guests/guest-sharing";
import { api, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useAction, useMutation, useQuery } from "~/lib/live";
import { useCollab, useCollabView } from "../collab";
import { CloseIcon, LinkIcon } from "../icons";
import { SharePrototypeRow } from "../prototype/share";

// The share dialog (03 Editor, 6AG-0): who can open the file by its link, and the link itself. Ctrl L is left to the
// browser's address bar (shortcuts.ts isBrowserKey); the link is copied from here.

const OPTIONS = [
  { value: "team", label: "Only team members can access" },
  { value: "link", label: "Anyone with the link can access" },
] as const;

export function shareUrl(slug: string): string {
  return `${window.location.origin}/f/${slug}`;
}

/** Copies the file's share link, making it first if it has never been shared. */
export function useCopyLink() {
  const collab = useCollab();
  const toast = useToast();
  const link = useAction(api.sharing.link);
  return useCallback(async () => {
    try {
      const slug = await link({ fileId: collab.fileId as Id<"files"> });
      await navigator.clipboard.writeText(shareUrl(slug));
      toast("Link copied.");
    } catch (error) {
      toast(error instanceof Error && !("data" in error) ? error.message : errorMessage(error), { tone: "error" });
    }
  }, [collab, link, toast]);
}

export function ShareDialog() {
  const collab = useCollab();
  const toast = useToast();
  const open = useCollabView((view) => view.sharing);
  const fileId = collab.fileId as Id<"files">;
  const file = useQuery(api.files.get, collab.member ? { fileId } : "skip");
  const sharing = useQuery(api.sharing.get, collab.member ? { fileId } : "skip");
  const setAccess = useMutation(api.sharing.setAccess);
  const link = useAction(api.sharing.link);
  const copy = useCopyLink();

  // The link exists as soon as the dialog opens, so it can be read before it is copied.
  useEffect(() => {
    if (open && sharing && !sharing.slug) void link({ fileId }).catch(() => {});
  }, [open, sharing, link, fileId]);

  const access = sharing?.access ?? "team";
  const shown = sharing?.slug ? shareUrl(sharing.slug).replace(/^https?:\/\//, "") : "Making the link…";

  return (
    <Dialog.Root open={open} onOpenChange={(next) => collab.set({ sharing: next })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[rgb(14_18_27/0.28)] transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex w-[480px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[24px] bg-tray p-1.5 shadow-dialog outline-none transition-[opacity,scale] duration-200 data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0">
          <div className="flex flex-col gap-[18px] rounded-[18px] bg-card p-5 shadow-inner">
            <div className="flex items-center justify-between gap-3">
              <Dialog.Title className="min-w-0 truncate text-[17px] leading-[22px] font-semibold tracking-title text-text">
                Share {file?.name ?? "this file"}
              </Dialog.Title>
              <Dialog.Close
                aria-label="Close"
                className="flex size-6 shrink-0 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text"
              >
                <CloseIcon size={14} stroke={1.8} />
              </Dialog.Close>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] leading-4 font-semibold tracking-ui text-text">Who can open this file</span>
              <Select
                label="Who can open this file"
                value={access}
                options={OPTIONS}
                disabled={!sharing?.canChange}
                onChange={(next) =>
                  void setAccess({ fileId, access: next }).then(
                    () =>
                      toast(
                        next === "link" ? "Anyone with the link can view this file." : "Only the team can open it now.",
                      ),
                    (error: unknown) => toast(errorMessage(error), { tone: "error" }),
                  )
                }
              />
              <Dialog.Description className="text-[12.5px] leading-[18px] tracking-[-0.01em] text-text-2">
                {access === "link"
                  ? `People outside ${sharing?.teamName ?? "the team"} can view it without an account. Only the team can edit and comment.`
                  : `Only people in ${sharing?.teamName ?? "the team"} can open it.`}
                {sharing && !sharing.canChange && " Only editors can change who can open it."}
              </Dialog.Description>
            </div>
            {file && !file.isScratchpad && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] leading-4 font-semibold tracking-ui text-text">Guests</span>
                <GuestSharing target={{ fileId }} canShare={!!sharing?.canChange} compact />
              </div>
            )}
          </div>
          <div className="flex h-[52px] shrink-0 items-center justify-between gap-3 pr-2 pl-3.5">
            <span className="min-w-0 truncate text-[13px] leading-4 tracking-ui text-text-2">{shown}</span>
            <Button variant="primary" onClick={() => void copy()} className="h-[34px] px-3 text-[13.5px]">
              <LinkIcon size={13} />
              Copy link
            </Button>
          </div>
          <SharePrototypeRow access={access} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
