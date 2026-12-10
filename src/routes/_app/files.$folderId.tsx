import { createFileRoute } from "@tanstack/react-router";
import { FileBrowser } from "~/components/files/file-browser";
import { api, type Id } from "~/lib/api";
import { prefetchLive, readsTeamFiles } from "~/lib/prefetch";

export const Route = createFileRoute("/_app/files/$folderId")({
  // Hovering a folder or a project loads what it holds, not just the page's code.
  loader: ({ context, params }) => {
    if (!readsTeamFiles(context.me)) return;
    prefetchLive(context.queryClient, api.folders.all, {});
    prefetchLive(context.queryClient, api.files.inFolder, { folderId: params.folderId as Id<"folders"> });
  },
  component: Folder,
});

function Folder() {
  const { folderId } = Route.useParams();
  return <FileBrowser key={folderId} folderId={folderId as Id<"folders">} />;
}
