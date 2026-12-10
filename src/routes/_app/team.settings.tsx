import { Button, ConfirmDialog, Input, Select, useToast } from "@straye/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { isAdmin, useMe } from "~/components/signed-in";
import { api } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useMutation, useQuery } from "~/lib/live";
import { prefetchLive } from "~/lib/prefetch";
import { adoptLiveSession, forgetSession } from "~/lib/session";

export const Route = createFileRoute("/_app/team/settings")({
  head: () => ({ meta: [{ title: "Settings | Nollie" }] }),
  loader: ({ context }) => prefetchLive(context.queryClient, api.teams.get, {}),
  component: Settings,
});

const ACCESS_OPTIONS = [
  { value: "link", label: "Anyone with the link can access", short: "Anyone with the link" },
  { value: "team", label: "Only team members can access", short: "Only team members" },
] as const;

function Row({
  label,
  help,
  children,
  last = false,
}: {
  label: string;
  help: string;
  children: ReactNode;
  last?: boolean;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-[22px]"
      style={{ boxShadow: last ? undefined : "inset 0 -1px 0 var(--color-border)" }}
    >
      <div className="flex min-w-0 flex-col gap-[3px]">
        <p className="text-sm leading-[18px] font-semibold">{label}</p>
        <p className="text-[13px] leading-4 text-text-2">{help}</p>
      </div>
      {children}
    </div>
  );
}

function Settings() {
  const me = useMe();
  const admin = isAdmin(me);
  const team = useQuery(api.teams.get, {});
  const update = useMutation(api.teams.update);
  const remove = useMutation(api.teams.remove);
  const notify = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (team) setName(team.name);
  }, [team]);

  async function saveName() {
    if (!team || name.trim() === team.name) return;
    try {
      await update({ name });
      await adoptLiveSession(queryClient);
      notify("Team name saved");
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
      setName(team.name);
    }
  }

  async function deleteTeam() {
    setBusy(true);
    try {
      await remove({ confirmName });
      forgetSession(queryClient);
      await navigate({ to: "/" });
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col pt-3">
      <Row label="Team name" help="Shown in the sidebar and on invites.">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void saveName();
          }}
          className="w-[280px] max-sm:w-full"
        >
          <Input
            aria-label="Team name"
            value={name}
            maxLength={60}
            readOnly={!admin}
            onChange={(event) => setName(event.target.value)}
            onBlur={saveName}
          />
        </form>
      </Row>
      <Row label="File access" help="The default access level for files in your team.">
        <Select
          label="File access"
          value={team?.defaultFileAccess ?? "team"}
          disabled={!admin || !team}
          options={ACCESS_OPTIONS}
          className="w-[280px] max-sm:w-full"
          onChange={(defaultFileAccess) =>
            void update({ defaultFileAccess }).then(
              () => notify("File access saved"),
              (failure) => notify(errorMessage(failure), { tone: "error" }),
            )
          }
        />
      </Row>
      {admin && team?.kind !== "client" && (
        <Row label="Delete team" help="Removes every file, folder and invite. This can't be undone." last>
          <Button variant="quietDanger" onClick={() => setDeleting(true)}>
            Delete team
          </Button>
        </Row>
      )}
      {team?.kind === "client" && (
        <Row
          label={`Managed by ${team.managedBy ?? "another team"}`}
          help={`${team.managedBy ?? "another team"} set this workspace up and looks after it. Ask them to pause or delete it, or to change who looks after it.`}
          last
        >
          <span />
        </Row>
      )}
      {!admin && <p className="pt-2 text-[13px] leading-4 text-text-2">Only admins can change team settings.</p>}

      <ConfirmDialog
        open={deleting}
        onOpenChange={(open) => {
          setDeleting(open);
          if (!open) setConfirmName("");
        }}
        title={`Delete ${team?.name ?? "the team"}?`}
        body="Every file, folder, invite and access key goes with it, for everyone. Type the team name to confirm."
        confirmLabel="Delete team"
        busy={busy || confirmName.trim() !== team?.name}
        onConfirm={deleteTeam}
      >
        <Input
          aria-label="Team name"
          autoFocus
          placeholder={team?.name}
          value={confirmName}
          onChange={(event) => setConfirmName(event.target.value)}
        />
      </ConfirmDialog>
    </div>
  );
}
