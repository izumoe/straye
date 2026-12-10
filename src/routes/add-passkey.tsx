import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/add-passkey")({
  beforeLoad: () => {
    throw redirect({ to: "/" });
  },
  head: () => ({ meta: [{ title: "Nollie" }] }),
  component: () => null,
});
