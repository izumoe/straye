import { Button } from "@straye/ui";
import { createFileRoute } from "@tanstack/react-router";
import { AuthFrame } from "~/components/auth-frame";

export const Route = createFileRoute("/oauth/consent")({
  head: () => ({ meta: [{ title: "Connect an agent | Nollie" }] }),
  component: Consent,
});

function Consent() {
  return (
    <AuthFrame
      title="Agent OAuth is disabled"
      subtitle="Self-hosted deployments connect MCP agents using access keys from the Agents page."
      narrow
      footer="Create keys under Team → Agents."
    >
      <a href="/" className="w-full">
        <Button variant="primary" size="lg" className="w-full">
          Back to Nollie
        </Button>
      </a>
    </AuthFrame>
  );
}
