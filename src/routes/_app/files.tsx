import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/files")({
  head: () => ({ meta: [{ title: "Files | Nollie" }] }),
  component: Outlet,
});
