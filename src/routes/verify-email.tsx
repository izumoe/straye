import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/verify-email")({
  beforeLoad: () => {
    throw redirect({ to: "/sign-in" });
  },
  head: () => ({ meta: [{ title: "Sign in | Nollie" }] }),
  component: () => null,
});
