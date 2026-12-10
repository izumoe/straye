import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/setup")({
  beforeLoad: () => {
    throw redirect({ to: "/sign-in" });
  },
  head: () => ({ meta: [{ title: "Sign in | Nollie" }] }),
  component: () => null,
});
