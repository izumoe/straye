import { createFileRoute } from "@tanstack/react-router";
import { FileBrowser } from "~/components/files/file-browser";
import { api } from "~/lib/api";
import { prefetchLive, readsTeamFiles } from "~/lib/prefetch";

export const Route = createFileRoute("/_app/files/")({
  // Hovering Files loads its folders and files too, not just the page's code.
  loader: ({ context }) => {
    if (!readsTeamFiles(context.me)) return;
    prefetchLive(context.queryClient, api.folders.all, {});
    prefetchLive(context.queryClient, api.files.inFolder, {});
  },
  component: () => <FileBrowser />,
});
