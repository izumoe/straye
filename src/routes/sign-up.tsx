import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/sign-up")({
  beforeLoad: () => {
    throw redirect({ to: "/sign-in" });
  },
  head: () => ({ meta: [{ title: "Sign in | Nollie" }] }),
  component: () => null,
});
