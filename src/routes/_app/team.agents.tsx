import { Button, ConfirmDialog, cn, Field, Input, Modal, TextButton, useToast } from "@straye/ui";
import { createFileRoute } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { CopyIcon } from "~/components/icons";
import { isAdmin, useMe } from "~/components/signed-in";
import { api, type Id } from "~/lib/api";
import { errorMessage, inSentence } from "~/lib/format";
import { useAction, useMutation, useQuery } from "~/lib/live";
import { HARNESS_LABEL, HARNESSES, type Harness, harnessConnect } from "~/lib/mcp-connect";
import { prefetchLive } from "~/lib/prefetch";

export const Route = createFileRoute("/_app/team/agents")({
  head: () => ({ meta: [{ title: "Agents | Nollie" }] }),
  loader: ({ context }) => {
    prefetchLive(context.queryClient, api.agentGrants.list, {});
    prefetchLive(context.queryClient, api.accessKeys.list, {});
    prefetchLive(context.queryClient, api.accessKeys.weeklyToolCalls, {});
  },
  component: Agents,
});

/** The MCP server's address: an HTTP action on the deployment's Convex site, so each deployment shows its own. */
function useMcpUrl(): string {
  return typeof window === "undefined" ? "/mcp" : `${window.location.origin}/mcp`;
}

/**
 * A dark command chip with a Copy button. A config file's contents show whole, on their own lines, under a header
 * with the file's name and the button, so a narrow screen never puts the button over the text.
 */
function CommandBlock({
  command,
  label = "Copy",
  multiline = false,
  file,
}: {
  command: string;
  label?: string;
  multiline?: boolean;
  file?: string;
}) {
  const notify = useToast();
  const copy = (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(command).then(
          () => notify("Copied"),
          () => notify("Couldn't copy. Select the text instead.", { tone: "error" }),
        )
      }
      className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] bg-white/10 px-2.5 text-[12.5px] leading-4 font-semibold tracking-normal text-white hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white/60"
    >
      <CopyIcon />
      {label}
    </button>
  );
  if (multiline)
    return (
      <div className="flex flex-col rounded-[12px] bg-toast">
        <div className="flex h-11 items-center justify-between gap-2.5 pr-1.5 pl-3.5 shadow-[inset_0_-1px_0_rgb(255_255_255/0.08)]">
          <span className="min-w-0 truncate font-mono text-xs leading-4 text-white/55">{file ?? "Config"}</span>
          {copy}
        </div>
        <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[12.5px] leading-[18px] text-toast-text">
          {command}
        </pre>
      </div>
    );
  return (
    <div className="flex h-11 items-center gap-2.5 rounded-[12px] bg-toast pr-1.5 pl-3.5">
      <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] leading-4 text-toast-text">{command}</code>
      {copy}
    </div>
  );
}

/**
 * Connect an agent: a tab per harness (Claude Code, Codex, Cursor, VS Code, any other MCP client), each with the
 * exact command or config to paste and, where the harness has one, a link that adds the server in one click. With
 * `secret`, everything carries that access key; without it, the harness signs in.
 */
function HarnessConnectSteps({ url, secret }: { url: string; secret?: string }) {
  const [harness, setHarness] = useState<Harness>("claude");
  const connect = harnessConnect(harness, url, secret);
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Agent" className="flex flex-wrap gap-0.5 self-start rounded-[10px] bg-tray p-0.5">
        {HARNESSES.map((each) => (
          <button
            key={each}
            type="button"
            role="tab"
            aria-selected={harness === each}
            onClick={() => setHarness(each)}
            className={cn(
              "h-7 cursor-pointer rounded-[8px] px-2.5 text-[12.5px] leading-4",
              harness === each
                ? "bg-card font-semibold text-text shadow-[0_0_0_1px_var(--color-line-soft)]"
                : "text-text-2 hover:text-text",
            )}
          >
            {HARNESS_LABEL[each]}
          </button>
        ))}
      </div>
      <p className="text-[13px] leading-[18px] text-text-2">{connect.hint}</p>
      {connect.install && (
        <a
          href={connect.install.href}
          className="flex h-8 items-center self-start rounded-[8px] bg-primary px-3 text-[12.5px] leading-4 font-semibold text-white hover:opacity-90"
        >
          {connect.install.label}
        </a>
      )}
      {connect.steps.map((step) => (
        <CommandBlock
          key={step.text}
          command={step.text}
          label={step.kind === "config" ? "Copy config" : "Copy"}
          multiline={step.kind === "config"}
          file={step.file}
        />
      ))}
    </div>
  );
}

function Agents() {
  const me = useMe();
  const admin = isAdmin(me);
  const calls = useQuery(api.accessKeys.weeklyToolCalls, {});
  const url = useMcpUrl();
  const [creating, setCreating] = useState(false);

  return (
    <div className="flex flex-col gap-7 pt-7">
      <section className="flex flex-col rounded-[20px] bg-tray p-1.5 shadow-ring">
        <div className="flex flex-col gap-3.5 rounded-[15px] bg-card p-5 shadow-inner">
          <div className="flex flex-col gap-1">
            <h2 className="text-[17px] leading-[22px] font-semibold tracking-title">Connect an agent</h2>
            <p className="text-sm leading-5 text-text-2">
              Pick where your agent runs, add Nollie once, and sign in with your Nollie account. It gets 61 tools for
              editing nodes, pages and tokens, components, prototyping, breakpoints, the icon library, SEO, 3D,
              animation and Rive and Spline embeds, and you see it work on the canvas as it goes.
            </p>
          </div>
          <HarnessConnectSteps url={url} />
        </div>
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3.5 py-2 text-[13px] leading-4">
          <span className="min-w-0 text-text-2">
            Agents that can't sign in, like CI, connect to <span className="font-mono text-text">{url}</span> with an
            access key instead.
          </span>
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="cursor-pointer font-semibold text-text hover:underline"
          >
            Create a key
          </button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <ConnectedAgents admin={admin} />
      </section>

      <section className="flex flex-col gap-3">
        <AccessKeys admin={admin} url={url} creating={creating} setCreating={setCreating} />
      </section>

      <div className="flex items-center justify-between gap-4 py-4 shadow-[inset_0_1px_0_var(--color-border)]">
        <div className="flex flex-col gap-[3px]">
          <p className="text-sm leading-[18px] font-semibold">Tool calls this week</p>
          <p className="text-[13px] leading-4 text-text-2">Every agent and key on the team, since Monday. No limit.</p>
        </div>
        <p className="text-2xl leading-[30px] font-semibold tracking-title tabular-nums">
          {calls === undefined ? " " : calls.toLocaleString("en-GB")}
        </p>
      </div>
    </div>
  );
}

const ROLE_LABEL = { admin: "Admin", editor: "Editor", viewer: "Viewer, read only", guest: "Guest" } as const;

function usage(key: { lastUsedAt: number | null; callCount: number }) {
  if (!key.lastUsedAt) return "Never used";
  const calls = `${key.callCount.toLocaleString("en-GB")} ${key.callCount === 1 ? "call" : "calls"}`;
  return `Used ${inSentence(key.lastUsedAt)}, ${calls}`;
}

/** Agents people connected by signing in with their Straye account (OAuth), with a way to disconnect them. */
function ConnectedAgents({ admin }: { admin: boolean }) {
  const agents = useQuery(api.agentGrants.list, {});
  const revoke = useMutation(api.agentGrants.revoke);
  const notify = useToast();
  const [revoking, setRevoking] = useState<{ _id: Id<"agentGrants">; name: string } | null>(null);

  return (
    <>
      <div className="flex flex-col gap-[3px]">
        <h2 className="text-sm leading-[18px] font-semibold">Connected agents</h2>
        <p className="text-[13px] leading-4 text-text-2">
          Agents signed in with a Nollie account act as that person, with their role as it is now.{" "}
          {admin ? "You see every one on the team." : "You see your own."}
        </p>
      </div>
      {agents && agents.length > 0 ? (
        <div className="rounded-[16px] bg-card shadow-inner">
          {agents.map((agent, index) => (
            <div
              key={agent._id}
              className="flex min-h-[52px] items-center gap-4 px-4 py-2"
              style={{ boxShadow: index < agents.length - 1 ? "inset 0 -1px 0 var(--color-border)" : undefined }}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-px">
                <span className="truncate text-sm leading-[18px] font-semibold">{agent.name}</span>
                <span className="truncate text-xs leading-4 tracking-[-0.01em] text-text-2">
                  Signed in as {agent.mine ? "you" : agent.personName} · {ROLE_LABEL[agent.role]}
                </span>
              </span>
              <span className="w-[200px] shrink-0 text-[13px] leading-4 text-text-2 max-sm:hidden">{usage(agent)}</span>
              {(agent.mine || admin) && <TextButton onClick={() => setRevoking(agent)}>Disconnect</TextButton>}
            </div>
          ))}
        </div>
      ) : (
        agents && <p className="text-[13px] leading-4 text-text-3">No agents connected yet.</p>
      )}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Disconnect ${revoking?.name ?? "this agent"}?`}
        body="It stops working straight away. To use it again, sign in from it and approve it again."
        confirmLabel="Disconnect"
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await revoke({ grantId: revoking._id });
            notify("Agent disconnected");
          } catch (failure) {
            notify(errorMessage(failure), { tone: "error" });
          }
          setRevoking(null);
        }}
      />
    </>
  );
}

function AccessKeys({
  admin,
  url,
  creating,
  setCreating,
}: {
  admin: boolean;
  url: string;
  creating: boolean;
  setCreating: (open: boolean) => void;
}) {
  const keys = useQuery(api.accessKeys.list, {});
  const revoke = useMutation(api.accessKeys.revoke);
  const notify = useToast();
  const [revoking, setRevoking] = useState<{ _id: Id<"accessKeys">; name: string } | null>(null);

  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-[3px]">
          <h2 className="text-sm leading-[18px] font-semibold">Access keys</h2>
          <p className="text-[13px] leading-4 text-text-2">
            A key acts as you, with your role. {admin ? "You see every key on the team." : "You see your own keys."}
          </p>
        </div>
        <Button variant="secondary" onClick={() => setCreating(true)}>
          New key
        </Button>
      </div>
      {keys && keys.length > 0 ? (
        <div className="rounded-[16px] bg-card shadow-inner">
          {keys.map((key, index) => (
            <div
              key={key._id}
              className="flex min-h-[52px] items-center gap-4 px-4 py-2"
              style={{ boxShadow: index < keys.length - 1 ? "inset 0 -1px 0 var(--color-border)" : undefined }}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-px">
                <span className="truncate text-sm leading-[18px] font-semibold">{key.name}</span>
                <span className="truncate font-mono text-xs leading-4 tracking-normal text-text-2">
                  {key.prefix}••••{key.last4}
                  <span className="font-sans tracking-[-0.01em]">
                    {" "}
                    · {ROLE_LABEL[key.role]}
                    {key.mine ? "" : ` · ${key.createdByName}`}
                  </span>
                </span>
              </span>
              <span className="w-[200px] shrink-0 text-[13px] leading-4 text-text-2 max-sm:hidden">{usage(key)}</span>
              {(key.mine || admin) && <TextButton onClick={() => setRevoking(key)}>Revoke</TextButton>}
            </div>
          ))}
        </div>
      ) : (
        keys && <p className="text-[13px] leading-4 text-text-3">No keys yet.</p>
      )}

      <NewKeyDialog open={creating} onOpenChange={setCreating} url={url} />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke ${revoking?.name ?? "this key"}?`}
        body="Anything using it stops working straight away. This can't be undone."
        confirmLabel="Revoke key"
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await revoke({ keyId: revoking._id });
            notify("Key revoked");
          } catch (failure) {
            notify(errorMessage(failure), { tone: "error" });
          }
          setRevoking(null);
        }}
      />
    </>
  );
}

/** Names a key, creates it, and shows the secret once, ready to paste into the agent's harness. */
function NewKeyDialog({
  open,
  onOpenChange,
  url,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  url: string;
}) {
  const create = useAction(api.accessKeys.create);
  const [name, setName] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close(next: boolean) {
    if (!next) {
      setName("");
      setSecret(null);
      setError(null);
    }
    onOpenChange(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (secret) return close(false);
    setBusy(true);
    setError(null);
    try {
      const result = await create({ name });
      setSecret(result.secret);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={close}
      title={secret ? "Copy your key" : "New access key"}
      description={
        secret
          ? "This is the only time it's shown. Connect your agent with it below, or store the key where your agent runs."
          : "Name it after where it will run. It acts as you, with your role."
      }
      onSubmit={submit}
      cancelLabel={secret ? "Close" : "Cancel"}
      actions={
        <Button type="submit" variant="primary" disabled={busy || (!secret && !name.trim())}>
          {secret ? "Done" : "Create key"}
        </Button>
      }
    >
      {secret ? (
        <div className="flex flex-col gap-2.5">
          <HarnessConnectSteps url={url} secret={secret} />
          <CommandBlock command={secret} label="Copy key" />
        </div>
      ) : (
        <Field label="Name" htmlFor="key-name" error={error}>
          <Input
            id="key-name"
            autoFocus
            maxLength={60}
            placeholder="Tamsin laptop"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
      )}
    </Modal>
  );
}
