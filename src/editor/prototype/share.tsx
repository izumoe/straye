import { useToast } from "@straye/ui";
import { useCallback } from "react";
import { api, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useAction } from "~/lib/live";
import { useCollab } from "../collab";
import { useEditor } from "../store";
import { PlayIcon } from "./icons";

// Share prototype: the file's share link (one slug for both), opening present mode at /proto/<slug>. Signed out it
// plays only while the file is shared with anyone who has the link, like the file view.

export function prototypeUrl(slug: string, pageId?: string, frameId?: string): string {
  const params = new URLSearchParams();
  if (pageId) params.set("page", pageId);
  if (frameId) params.set("frame", frameId);
  const query = params.toString();
  return `${window.location.origin}/proto/${slug}${query ? `?${query}` : ""}`;
}

/** Copies the prototype link for the page being looked at, making the share link first if it has never been. */
export function useCopyPrototypeLink() {
  const collab = useCollab();
  const store = useEditor();
  const toast = useToast();
  const link = useAction(api.sharing.link);
  return useCallback(
    async (frameId?: string) => {
      try {
        const slug = await link({ fileId: collab.fileId as Id<"files"> });
        await navigator.clipboard.writeText(prototypeUrl(slug, store.view.pageId, frameId));
        toast("Prototype link copied.");
      } catch (error) {
        toast(error instanceof Error && !("data" in error) ? error.message : errorMessage(error), { tone: "error" });
      }
    },
    [collab, store, link, toast],
  );
}

/** The share dialog's second row: the prototype link for this page. */
export function SharePrototypeRow({ access }: { access: "team" | "link" }) {
  const copy = useCopyPrototypeLink();
  return (
    <div className="flex h-[52px] shrink-0 items-center justify-between gap-3 pr-2 pl-3.5 shadow-[inset_0_1px_0_var(--color-border)]">
      <span className="min-w-0 truncate text-[13px] leading-4 tracking-ui text-text-2">
        {access === "link" ? "Plays for anyone with the link" : "Plays for the team"}
      </span>
      <button
        type="button"
        onClick={() => void copy()}
        className="flex h-[34px] shrink-0 items-center gap-1.5 rounded-[10px] bg-card px-3 text-[13.5px] leading-4 font-semibold text-text shadow-[0_0_0_1px_var(--color-line-soft),0_1px_2px_rgb(14_18_27/0.06)] hover:bg-hover"
      >
        <PlayIcon size={12} filled />
        Share prototype
      </button>
    </div>
  );
}
