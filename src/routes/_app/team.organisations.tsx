import {
  Avatar,
  Button,
  ConfirmDialog,
  cn,
  Field,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Modal,
  Segmented,
  Select,
  TextButton,
  useToast,
} from "@straye/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useRef, useState } from "react";
import { EmptyState, Skeleton } from "~/components/empty-state";
import { DotsIcon, PlusIcon } from "~/components/icons";
import { useMe } from "~/components/signed-in";
import { Tag } from "~/components/tag";
import { InviteDialog, ROLE_LABEL, ROLE_OPTIONS, type Role } from "~/components/team/invite-dialog";
import { api, type Id } from "~/lib/api";
import { errorMessage, expiresIn, inSentence, lastSeen, plural, relativeTime, shortDate } from "~/lib/format";
import { useAction, useMutation, useQuery } from "~/lib/live";
import { portraitFor } from "~/lib/people";
import { adoptLiveSession } from "~/lib/session";

export const Route = createFileRoute("/_app/team/organisations")({
  head: () => ({ meta: [{ title: "Organisations | Nollie" }] }),
  component: Organisations,
});

// biome-ignore lint/suspicious/noExplicitAny: client org summary view from server RPC
type Organisation = any;
// biome-ignore lint/suspicious/noExplicitAny: activity event view from server RPC
type Event = any;

/**
 * Client organisations (Straye only): every client workspace, what is in it and who runs it, with the controls to
 * open it as Straye, manage its people, pause it and delete it. Below, what Straye and the clients' admins did lately.
 */
function Organisations() {
  const me = useMe();
  const allowed = me.controller && me.team.kind === "controller";
  // Skipped for everyone else: the query refuses them, and this page explains why instead.
  const orgs = useQuery(api.organisations.list, allowed ? {} : "skip");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<Id<"teams"> | null>(null);
  // Organisations being made right now (CreateDialog), each shown until the list has a new row by its name.
  const [starting, setStarting] = useState<{ key: number; name: string; known: Set<string> }[]>([]);
  const nextKey = useRef(0);
  const onStarted = (name: string) => {
    const key = nextKey.current++;
    setStarting((list) => [...list, { key, name, known: new Set(orgs?.map((org) => org._id)) }]);
    return () => setStarting((list) => list.filter((row) => row.key !== key));
  };
  const arriving = starting.filter(
    (row) => !orgs?.some((org) => !row.known.has(org._id) && org.name.toLowerCase() === row.name.toLowerCase()),
  );

  if (!allowed) {
    return (
      <EmptyState
        title="Only admins of the managing team manage organisations"
        body="Organisations are run from the managing team's own workspace by its admins."
      />
    );
  }

  return (
    <div className="flex flex-col gap-5 pt-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm leading-[18px] font-semibold">{orgs ? plural(orgs.length, "organisation") : " "}</p>
        <Button variant="primary" onClick={() => setCreating(true)} className="shrink-0 pr-3.5 pl-3">
          <PlusIcon />
          New organisation
        </Button>
      </div>

      {orgs === undefined ? (
        <Skeleton className="h-[120px] w-full rounded-[16px]" />
      ) : orgs.length === 0 && arriving.length === 0 ? (
        <div className="rounded-[16px] bg-card shadow-inner">
          <EmptyState
            title="No organisations yet"
            body="A client organisation is a workspace of its own: its files, its people, its settings. Your team stays in charge of it."
            action={
              <Button variant="secondary" onClick={() => setCreating(true)}>
                New organisation
              </Button>
            }
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-[16px] bg-card shadow-inner">
          <div className="flex h-10 items-center bg-inset px-4 text-[13px] leading-4 tracking-normal text-text-2 shadow-[inset_0_-1px_0_var(--color-border)]">
            <span className="min-w-0 flex-1">Organisation</span>
            <span className="w-[90px] shrink-0 max-sm:hidden">People</span>
            <span className="w-[90px] shrink-0 max-sm:hidden">Files</span>
            <span className="w-[130px] shrink-0 max-md:hidden">Last active</span>
            <span className="w-8 shrink-0" />
          </div>
          {orgs.map((org, index) => (
            <OrgRow
              key={org._id}
              org={org}
              last={index === orgs.length - 1 && arriving.length === 0}
              onManage={() => setOpen(org._id)}
            />
          ))}
          {arriving.map((row, index) => (
            <div
              key={row.key}
              aria-busy
              className="flex min-h-[60px] items-center gap-1.5 px-4 py-2"
              style={{ boxShadow: index === arriving.length - 1 ? undefined : "inset 0 -1px 0 var(--color-border)" }}
            >
              <span className="truncate text-sm leading-[18px] font-semibold">{row.name}</span>
              <Tag>Setting up</Tag>
            </div>
          ))}
        </div>
      )}

      <Activity />

      <CreateDialog open={creating} onOpenChange={setCreating} onStarted={onStarted} />
      {open && <ManageDialog teamId={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function statusTag(org: Organisation) {
  if (org.status === "deleting" && org.deleteAt) return <Tag tone="danger">Deleting {relativeTime(org.deleteAt)}</Tag>;
  if (org.status === "paused") return <Tag tone="danger">Paused</Tag>;
  return null;
}

function OrgRow({ org, last, onManage }: { org: Organisation; last: boolean; onManage: () => void }) {
  const notify = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const enter = useMutation(api.organisations.enter);
  const pause = useMutation(api.organisations.pause);
  const resume = useMutation(api.organisations.resume);
  const cancelDelete = useMutation(api.organisations.cancelDelete);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [configuring, setConfiguring] = useState(false);

  const run = (label: string, work: () => Promise<unknown>) =>
    work().then(
      () => notify(label),
      (failure) => notify(errorMessage(failure), { tone: "error" }),
    );

  async function openAsStaff() {
    try {
      await enter({ teamId: org._id });
      await adoptLiveSession(queryClient);
      await navigate({ to: "/" });
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
    }
  }

  const summary = [
    org.admins.length ? `Run by ${org.admins.join(", ")}` : "No admin yet",
    org.guests ? plural(org.guests, "guest") : null,
    org.pendingInvites ? plural(org.pendingInvites, "pending invite") : null,
    org.calls ? `${org.calls} agent calls this week` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      className="flex min-h-[60px] items-center px-4 py-2"
      style={{ boxShadow: last ? undefined : "inset 0 -1px 0 var(--color-border)" }}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="flex min-w-0 items-center gap-1.5 text-sm leading-[18px] font-semibold">
          <button
            type="button"
            onClick={onManage}
            className="cursor-pointer truncate rounded-[4px] text-left outline-none hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {org.name}
          </button>
          {statusTag(org)}
          {org.myRole && <Tag tone="accent">You're in</Tag>}
        </span>
        <span className="truncate text-[13px] leading-4 text-text-2">{summary}</span>
      </span>
      <span className="w-[90px] shrink-0 text-sm leading-[18px] max-sm:hidden">{org.members}</span>
      <span className="w-[90px] shrink-0 text-sm leading-[18px] max-sm:hidden">{org.files}</span>
      <span className="w-[130px] shrink-0 text-sm leading-[18px] text-text-2 max-md:hidden">
        {org.lastActiveAt ? lastSeen(org.lastActiveAt) : "Never"}
      </span>
      <span className="flex w-8 shrink-0 justify-center">
        <Menu>
          <MenuTrigger
            aria-label={`More for ${org.name}`}
            className="grid size-7 cursor-pointer place-items-center rounded-[8px] text-text-2 outline-none hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-accent data-[popup-open]:bg-hover"
          >
            <DotsIcon />
          </MenuTrigger>
          <MenuPopup className="min-w-[220px]">
            <MenuItem onClick={() => void openAsStaff()}>Open as staff</MenuItem>
            <MenuItem onClick={onManage}>Manage people</MenuItem>
            <MenuItem onClick={() => setConfiguring(true)}>Settings and sharing</MenuItem>
            <MenuItem onClick={() => setRenaming(true)}>Rename</MenuItem>
            <MenuSeparator />
            {org.status === "paused" ? (
              <MenuItem onClick={() => void run(`${org.name} is back`, () => resume({ teamId: org._id }))}>
                Resume
              </MenuItem>
            ) : org.status === "active" ? (
              <MenuItem onClick={() => void run(`${org.name} is paused`, () => pause({ teamId: org._id }))}>
                Pause
              </MenuItem>
            ) : null}
            {org.status === "deleting" ? (
              <MenuItem onClick={() => void run(`${org.name} will stay`, () => cancelDelete({ teamId: org._id }))}>
                Cancel deletion
              </MenuItem>
            ) : (
              <MenuItem danger onClick={() => setDeleting(true)}>
                Delete organisation
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
      </span>
      <RenameDialog org={renaming ? org : null} onClose={() => setRenaming(false)} />
      <DeleteDialog org={deleting ? org : null} onClose={() => setDeleting(false)} />
      {configuring && <SettingsDialog teamId={org._id} onClose={() => setConfiguring(false)} />}
    </div>
  );
}

/**
 * New organisation. Creating one is an action (the invite token must be truly random, and the invite email goes out
 * from it), so it can't be shown optimistically the way a mutation can, and waiting for it meant waiting for the
 * email to send. Instead the dialog closes at once and the list shows the organisation as on its way
 * (`onStarted`); the real row replaces it as soon as the organisation exists, which is before the email goes. A
 * refusal opens the dialog again with what was typed and why.
 */
function CreateDialog({
  open,
  onOpenChange,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted: (name: string) => () => void;
}) {
  const create = useAction(api.organisations.create);
  const notify = useToast();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setName("");
    setEmail("");
    setError(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const label = name.trim();
    if (!label) return setError("Give the organisation a name.");
    const typed = { name, email };
    reset();
    onOpenChange(false);
    const settled = onStarted(label);
    try {
      await create({
        name: typed.name,
        ...(typed.email.trim() ? { adminEmail: typed.email.trim() } : {}),
      });
      notify(`${label} is ready`);
    } catch (failure) {
      setName(typed.name);
      setEmail(typed.email);
      setError(errorMessage(failure));
      onOpenChange(true);
    } finally {
      settled();
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      title="New organisation"
      description="A workspace of its own for a client. Invite its first admin now, or add people later."
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" disabled={!name.trim()}>
          Create organisation
        </Button>
      }
    >
      <div className="flex flex-col gap-3.5">
        <Field label="Name" htmlFor="org-name">
          <Input
            id="org-name"
            value={name}
            autoFocus
            maxLength={60}
            placeholder="Acme"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field
          label="First admin"
          htmlFor="org-admin"
          hint="They get an invite to join as an Admin and can then invite their own team."
          error={error}
        >
          <Input
            id="org-admin"
            type="email"
            value={email}
            placeholder="name@client.com (optional)"
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
      </div>
    </Modal>
  );
}

function RenameDialog({ org, onClose }: { org: Organisation | null; onClose: () => void }) {
  const rename = useMutation(api.organisations.rename);
  const notify = useToast();
  const [name, setName] = useState("");
  const [shownFor, setShownFor] = useState<Id<"teams"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (org && shownFor !== org._id) {
    setShownFor(org._id);
    setName(org.name);
    setError(null);
  }
  async function save() {
    if (!org) return;
    try {
      await rename({ teamId: org._id, name });
      notify("Renamed");
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }
  return (
    <Modal
      open={org !== null}
      onOpenChange={(open) => {
        if (!open) {
          setShownFor(null);
          onClose();
        }
      }}
      title="Rename organisation"
      width={380}
      onSubmit={save}
      actions={
        <Button type="submit" variant="primary" disabled={!name.trim() || name.trim() === org?.name}>
          Save
        </Button>
      }
    >
      <Field label="Name" error={error}>
        <Input value={name} autoFocus maxLength={60} onChange={(event) => setName(event.target.value)} />
      </Field>
    </Modal>
  );
}

function DeleteDialog({ org, onClose }: { org: Organisation | null; onClose: () => void }) {
  const scheduleDelete = useMutation(api.organisations.scheduleDelete);
  const notify = useToast();
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmDialog
      open={org !== null}
      onOpenChange={(open) => {
        if (!open) {
          setConfirmName("");
          onClose();
        }
      }}
      title={`Delete ${org?.name ?? "this organisation"}?`}
      body="Its people are locked out now. Everything stays for 30 days, in case you change your mind, then every file, site, font and invite is removed for good. Type the organisation's name to confirm."
      confirmLabel="Delete in 30 days"
      busy={busy || confirmName.trim() !== org?.name}
      onConfirm={async () => {
        if (!org) return;
        setBusy(true);
        try {
          const at = await scheduleDelete({ teamId: org._id, confirmName });
          notify(`${org.name} will be deleted on ${shortDate(at)}`);
          setConfirmName("");
          onClose();
        } catch (failure) {
          notify(errorMessage(failure), { tone: "error" });
        } finally {
          setBusy(false);
        }
      }}
    >
      <Input
        aria-label="Organisation name"
        autoFocus
        placeholder={org?.name}
        value={confirmName}
        onChange={(event) => setConfirmName(event.target.value)}
      />
    </ConfirmDialog>
  );
}

// ---- Managing a client's people from here ----

// biome-ignore lint/suspicious/noExplicitAny: member row from server RPC
type OrgMember = any;

function ManageDialog({ teamId, onClose }: { teamId: Id<"teams">; onClose: () => void }) {
  const org = useQuery(api.organisations.get, { teamId });
  const members = useQuery(api.organisations.members, { teamId });
  const invites = useQuery(api.invites.list, { teamId });
  const changeRole = useMutation(api.members.changeRole);
  const remove = useMutation(api.members.remove);
  const revoke = useMutation(api.invites.revoke);
  const resend = useAction(api.invites.resend);
  const copyLink = useAction(api.invites.copyLink);
  const notify = useToast();
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<OrgMember | null>(null);

  const fail = (failure: unknown) => notify(errorMessage(failure), { tone: "error" });

  async function onResend(inviteId: Id<"invites">) {
    try {
      const outcome = await resend({ inviteId, teamId });
      if (outcome.link) {
        await navigator.clipboard.writeText(outcome.link).catch(() => {});
        notify("New invite link copied.");
      }
    } catch (failure) {
      fail(failure);
    }
  }

  async function onCopyLink(inviteId: Id<"invites">) {
    try {
      const link = await copyLink({ inviteId, teamId });
      await navigator.clipboard.writeText(link);
      notify("Invite link copied. Earlier links no longer work.");
    } catch (failure) {
      fail(failure);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={org ? `People at ${org.name}` : "People"}
      description="Who is on this workspace, and who is invited. Changes here are the same as a client admin's."
      width={560}
      cancelLabel="Done"
      actions={
        <Button variant="primary" onClick={() => setInviting(true)}>
          Invite people
        </Button>
      }
    >
      <div className="flex max-h-[50vh] flex-col gap-3 overflow-y-auto">
        {members === undefined ? (
          <Skeleton className="h-10 w-full" />
        ) : members.length === 0 ? (
          <p className="text-[13px] leading-4 text-text-2">Nobody has joined yet.</p>
        ) : (
          <div className="flex flex-col">
            {members.map((member, index) => (
              <div
                key={member._id}
                className="flex h-[52px] items-center gap-3"
                style={{ boxShadow: index < members.length - 1 ? "inset 0 -1px 0 var(--color-border)" : undefined }}
              >
                <Avatar name={member.name} src={portraitFor(member.email)} size={30} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-1.5 text-sm leading-[18px] font-semibold">
                    <span className="truncate">
                      {member.name}
                      {member.isMe && <span className="font-normal text-text-2"> (you)</span>}
                    </span>
                    {member.pinned && <Tag>Staff</Tag>}
                  </span>
                  <span className="truncate text-[12.5px] leading-4 text-text-2">
                    {member.email} · {member.isMe ? "Now" : lastSeen(member.lastSeenAt ?? 0)}
                  </span>
                </span>
                <Select
                  label={`Role for ${member.name}`}
                  value={member.role}
                  options={ROLE_OPTIONS}
                  disabled={member.isMe}
                  className="w-[118px]"
                  onChange={(role: Role) =>
                    void changeRole({ teamId, memberId: member._id, role }).then(
                      () => notify(`${member.name} is now ${ROLE_LABEL[role]}`),
                      fail,
                    )
                  }
                />
                <TextButton onClick={() => setRemoving(member)} className={cn(member.isMe && "invisible")}>
                  Remove
                </TextButton>
              </div>
            ))}
          </div>
        )}

        {invites && invites.length > 0 && (
          <div className="flex flex-col gap-2 pt-1">
            <p className="text-[12.5px] leading-4 font-semibold text-text-2">Pending invites</p>
            {invites.map((invite) => (
              <div
                key={invite._id}
                className="flex min-h-[40px] flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] bg-inset px-3 py-1.5 shadow-ring"
              >
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                  <span className="truncate text-[13px] leading-4">{invite.email}</span>
                  <span className="text-[12px] leading-4 text-text-2">
                    {ROLE_LABEL[invite.role]} · {expiresIn(invite.expiresAt)}
                  </span>
                </span>
                <span className="flex gap-3">
                  <TextButton onClick={() => void onCopyLink(invite._id)}>Copy link</TextButton>
                  <TextButton strong onClick={() => void onResend(invite._id)}>
                    Resend
                  </TextButton>
                  <TextButton
                    onClick={() =>
                      void revoke({ teamId, inviteId: invite._id }).then(() => notify("Invite revoked"), fail)
                    }
                  >
                    Revoke
                  </TextButton>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <InviteDialog open={inviting} onOpenChange={setInviting} teamId={teamId} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name ?? "member"}?`}
        body={`They lose access to every file at ${org?.name ?? "this organisation"}.`}
        confirmLabel="Remove"
        onConfirm={async () => {
          if (!removing) return;
          try {
            await remove({ teamId, memberId: removing._id });
            notify(`Removed ${removing.name}`);
          } catch (failure) {
            fail(failure);
          }
          setRemoving(null);
        }}
      />
    </Modal>
  );
}

// ---- Activity ----

const EVENT_TEXT: Record<Event["kind"], (event: Event) => string> = {
  "org.created": (e) => `created ${e.teamName}`,
  "org.renamed": (e) => `renamed ${e.detail ?? "the organisation"} to ${e.subject ?? e.teamName}`,
  "org.paused": (e) => `paused ${e.teamName}`,
  "org.resumed": (e) => `resumed ${e.teamName}`,
  "org.delete_scheduled": (e) =>
    `scheduled ${e.teamName} for deletion${e.detail ? ` on ${shortDate(Date.parse(e.detail))}` : ""}`,
  "org.delete_cancelled": (e) => `cancelled deleting ${e.teamName}`,
  "org.deleted": (e) => `deleted ${e.subject ?? "an organisation"}`,
  "org.entered": (e) => `joined ${e.teamName} as staff`,
  "org.left": (e) => `left ${e.teamName}`,
  "member.joined": (e) => `joined ${e.teamName}${e.detail ? ` as ${ROLE_LABEL[e.detail as Role] ?? e.detail}` : ""}`,
  "member.role_changed": (e) =>
    `made ${e.subject ?? "someone"} ${ROLE_LABEL[e.detail as Role] ?? e.detail ?? "a member"} at ${e.teamName}`,
  "member.removed": (e) => `removed ${e.subject ?? "someone"} from ${e.teamName}`,
  "invite.sent": (e) => `invited ${e.subject ?? "someone"} to ${e.teamName}`,
  "invite.revoked": (e) => `revoked the invite for ${e.subject ?? "someone"} at ${e.teamName}`,
  "guest.shared": (e) => `shared ${e.detail ?? "a file"} with ${e.subject ?? "a guest"} at ${e.teamName}`,
  "file.moved": (e) => `moved ${e.subject ?? "a file"} from ${e.detail ?? "another organisation"} to ${e.teamName}`,
  "file.copied": (e) => `copied ${e.subject ?? "a file"} from ${e.detail ?? "another organisation"} to ${e.teamName}`,
  "guest.unshared": (e) => `stopped sharing ${e.detail ?? "a file"} with ${e.subject ?? "a guest"} at ${e.teamName}`,
};

function Activity() {
  const events = useQuery(api.organisations.activity, {});
  if (!events || events.length === 0) return null;
  return (
    <section className="flex flex-col gap-2.5 pt-2">
      <h2 className="text-sm leading-[18px] font-semibold">Activity</h2>
      <div className="flex flex-col rounded-[16px] bg-card px-4 shadow-inner">
        {events.map((event, index) => (
          <div
            key={event._id}
            className="flex min-h-[44px] flex-wrap items-center gap-x-3 gap-y-0.5 py-2.5 text-[13px] leading-4"
            style={{ boxShadow: index < events.length - 1 ? "inset 0 -1px 0 var(--color-border)" : undefined }}
          >
            <span className="min-w-0 flex-1">
              <span className="font-semibold">{event.actorName}</span>{" "}
              <span className="text-text-2">{EVENT_TEXT[event.kind]?.(event) ?? event.kind}</span>
            </span>
            <span className="shrink-0 text-text-fade" title={new Date(event.at).toLocaleString()}>
              {inSentence(event.at)}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

// ---- What a client workspace may do ----

const ON_OFF = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const;

const FEATURES = [
  { key: "agents", label: "Agents", help: "They connect Claude Code and other MCP clients to their files." },
  { key: "fontUploads", label: "Font uploads", help: "Their editors upload fonts of their own." },
] as const;

function SettingsDialog({ teamId, onClose }: { teamId: Id<"teams">; onClose: () => void }) {
  const org = useQuery(api.organisations.get, { teamId });
  const settings = useQuery(api.organisations.settings, { teamId });
  const setFeatures = useMutation(api.organisations.setFeatures);
  const setShare = useMutation(api.organisations.setShare);
  const notify = useToast();
  const [seats, setSeats] = useState<string | null>(null);
  const fail = (failure: unknown) => notify(errorMessage(failure), { tone: "error" });
  const seatText = seats ?? (settings?.seatLimit ? String(settings.seatLimit) : "");

  function saveSeats() {
    const trimmed = seatText.trim();
    const next = trimmed === "" ? null : Number(trimmed);
    if (next === (settings?.seatLimit ?? null)) return;
    void setFeatures({ teamId, seatLimit: next }).then(
      () => {
        setSeats(null);
        notify(next === null ? "No seat limit" : `Seat limit set to ${next}`);
      },
      (failure) => {
        setSeats(null);
        fail(failure);
      },
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={org ? `${org.name} settings` : "Settings"}
      description="What this workspace may do. Changes apply at once, for everyone in it."
      width={560}
      cancelLabel="Done"
      actions={null}
    >
      {!settings ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <div className="flex max-h-[60vh] flex-col overflow-y-auto">
          {FEATURES.map((feature) => (
            <div
              key={feature.key}
              className="flex items-center justify-between gap-4 py-3 shadow-[inset_0_-1px_0_var(--color-border)]"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm leading-[18px] font-semibold">{feature.label}</span>
                <span className="text-[12.5px] leading-4 text-text-2">{feature.help}</span>
              </span>
              <Segmented
                label={feature.label}
                options={ON_OFF}
                value={settings[feature.key] ? "on" : "off"}
                onChange={(value) =>
                  void setFeatures({ teamId, [feature.key]: value === "on" }).then(
                    () => notify(`${feature.label} ${value === "on" ? "on" : "off"}`),
                    fail,
                  )
                }
                className="shrink-0"
              />
            </div>
          ))}
          <div className="flex items-center justify-between gap-4 py-3 shadow-[inset_0_-1px_0_var(--color-border)]">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm leading-[18px] font-semibold">Seats</span>
              <span className="text-[12.5px] leading-4 text-text-2">
                {settings.seatsTaken} taken by members and pending invites. Guests and staff from the managing team
                don't count.
              </span>
            </span>
            {/* Input is full width by design, so the column sets its width. */}
            <div className="w-[110px] shrink-0">
              <Input
                aria-label="Seat limit"
                inputMode="numeric"
                placeholder="No limit"
                value={seatText}
                onChange={(event) => setSeats(event.target.value.replace(/[^\d]/g, ""))}
                onBlur={saveSeats}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    saveSeats();
                  }
                }}
              />
            </div>
          </div>

          <SharedList
            title="Your libraries"
            empty="Your team hasn't published a library yet."
            help="Shared libraries show up in their Libraries panel, read only. They get updates as your team publishes."
            items={settings.libraries.map((library) => ({
              key: library.fileId,
              label: library.name,
              shared: library.shared,
              toggle: (shared: boolean) =>
                setShare({ teamId, libraryFileId: library.fileId, shared }).then(
                  () => notify(shared ? `Shared ${library.name}` : `Stopped sharing ${library.name}`),
                  fail,
                ),
            }))}
          />
          <SharedList
            title="Your fonts"
            empty="Your team hasn't uploaded a font yet."
            help="Shared families show up in their font picker. They can't remove or change them."
            items={settings.fontFamilies.map((font) => ({
              key: font.family,
              label: font.family,
              shared: font.shared,
              toggle: (shared: boolean) =>
                setShare({ teamId, fontFamily: font.family, shared }).then(
                  () => notify(shared ? `Shared ${font.family}` : `Stopped sharing ${font.family}`),
                  fail,
                ),
            }))}
          />
        </div>
      )}
    </Modal>
  );
}

function SharedList({
  title,
  help,
  empty,
  items,
}: {
  title: string;
  help: string;
  empty: string;
  items: { key: string; label: string; shared: boolean; toggle: (shared: boolean) => Promise<unknown> }[];
}) {
  return (
    <div className="flex flex-col gap-2 pt-4">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm leading-[18px] font-semibold">{title}</span>
        <span className="text-[12.5px] leading-4 text-text-2">{help}</span>
      </div>
      {items.length === 0 ? (
        <p className="text-[12.5px] leading-4 text-text-fade">{empty}</p>
      ) : (
        <div className="flex flex-col">
          {items.map((item) => (
            <label key={item.key} className="flex h-9 cursor-pointer items-center gap-2.5 text-[13px] leading-4">
              <input
                type="checkbox"
                checked={item.shared}
                onChange={(event) => void item.toggle(event.target.checked)}
                className="size-4 accent-[var(--color-accent)]"
              />
              <span className="truncate">{item.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
