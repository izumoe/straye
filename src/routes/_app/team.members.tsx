import {
  Avatar,
  Button,
  ConfirmDialog,
  cn,
  Field,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Modal,
  SearchField,
  Select,
  TextButton,
  Tooltip,
  useToast,
} from "@straye/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Skeleton } from "~/components/empty-state";
import { DotsIcon, UserPlusIcon } from "~/components/icons";
import { isAdmin, useMe } from "~/components/signed-in";
import { Tag } from "~/components/tag";
import { InviteDialog, ROLE_HELP, ROLE_LABEL, ROLE_OPTIONS, type Role } from "~/components/team/invite-dialog";
import { api, type Id } from "~/lib/api";
import { errorMessage, expiresIn, inSentence, lastSeen, plural } from "~/lib/format";
import { useAction, useMutation, useQuery } from "~/lib/live";
import { portraitFor } from "~/lib/people";
import { prefetchLive } from "~/lib/prefetch";

export const Route = createFileRoute("/_app/team/members")({
  head: () => ({ meta: [{ title: "Members | Nollie" }] }),
  loader: ({ context }) => {
    prefetchLive(context.queryClient, api.members.list, {});
    prefetchLive(context.queryClient, api.invites.list, {});
    prefetchLive(context.queryClient, api.guests.list, {});
  },
  component: Members,
});

type Member = {
  _id: Id<"members">;
  name: string;
  email: string;
  role: Role;
  lastSeenAt: number | null;
  isMe: boolean;
  pinned: boolean;
};

function Members() {
  const me = useMe();
  const admin = isAdmin(me);
  const members = useQuery(api.members.list, {});
  const [search, setSearch] = useState("");
  const [inviting, setInviting] = useState(false);
  const [changing, setChanging] = useState<Member | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);

  const needle = search.trim().toLowerCase();
  const shown = (members ?? []).filter(
    (member) => !needle || member.name.toLowerCase().includes(needle) || member.email.includes(needle),
  );

  return (
    <div className="flex flex-col gap-5 pt-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm leading-[18px] font-semibold">{members ? plural(members.length, "member") : " "}</p>
        <div className="flex items-center gap-2.5 max-sm:w-full">
          <SearchField
            value={search}
            onChange={setSearch}
            placeholder="Search members"
            className="w-[220px] max-sm:flex-1"
          />
          {admin && (
            <Button variant="primary" onClick={() => setInviting(true)} className="shrink-0 pr-3.5 pl-3">
              <UserPlusIcon />
              Invite members
            </Button>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-[16px] bg-card shadow-inner">
        <div className="flex h-10 items-center bg-inset px-4 text-[13px] leading-4 tracking-normal text-text-2 shadow-[inset_0_-1px_0_var(--color-border)]">
          <span className="min-w-0 flex-1">Member</span>
          <span className="w-[140px] shrink-0">Role</span>
          <span className="w-[140px] shrink-0 max-sm:hidden">Last seen</span>
          <span className="w-8 shrink-0" />
        </div>
        {members === undefined ? (
          <div className="p-4">
            <Skeleton className="h-8 w-full" />
          </div>
        ) : (
          shown.map((member, index) => (
            <div
              key={member._id}
              className="flex h-[60px] items-center px-4"
              style={{ boxShadow: index < shown.length - 1 ? "inset 0 -1px 0 var(--color-border)" : undefined }}
            >
              <span className="flex min-w-0 flex-1 items-center gap-3">
                <Avatar name={member.name} src={portraitFor(member.email)} size={34} />
                <span className="flex min-w-0 flex-col gap-px">
                  <span className="flex min-w-0 items-center gap-1.5 text-sm leading-[18px] font-semibold">
                    <span className="truncate">
                      {member.name}
                      {member.isMe && <span className="font-normal text-text-2"> (you)</span>}
                    </span>
                    {member.pinned && (
                      <Tooltip label="Managing team staff." side="top">
                        <Tag>Staff</Tag>
                      </Tooltip>
                    )}
                  </span>
                  <span className="truncate text-[13px] leading-4 text-text-2">{member.email}</span>
                </span>
              </span>
              <span className="w-[140px] shrink-0 text-sm leading-[18px]">{ROLE_LABEL[member.role]}</span>
              <span className="w-[140px] shrink-0 text-sm leading-[18px] text-text-2 max-sm:hidden">
                {member.isMe ? "Now" : lastSeen(member.lastSeenAt ?? 0)}
              </span>
              <span className="flex w-8 shrink-0 justify-center">
                {admin && (!member.pinned || me.controller) && (
                  <Menu>
                    <MenuTrigger
                      aria-label={`More for ${member.name}`}
                      className="grid size-7 cursor-pointer place-items-center rounded-[8px] text-text-2 outline-none hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-accent data-[popup-open]:bg-hover"
                    >
                      <DotsIcon />
                    </MenuTrigger>
                    <MenuPopup className="min-w-[200px]">
                      <MenuItem onClick={() => setChanging(member)}>Change role</MenuItem>
                      <MenuSeparator />
                      <MenuItem danger onClick={() => setRemoving(member)}>
                        Remove from team
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                )}
              </span>
            </div>
          ))
        )}
      </div>

      {admin && <PendingInvites />}
      {admin && <Guests onPromote={(guest) => setChanging({ ...guest, role: "guest" })} />}

      <InviteDialog open={inviting} onOpenChange={setInviting} />
      <ChangeRole member={changing} onClose={() => setChanging(null)} />
      <RemoveMember member={removing} onClose={() => setRemoving(null)} />
    </div>
  );
}

function ChangeRole({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const changeRole = useMutation(api.members.changeRole);
  const notify = useToast();
  const [role, setRole] = useState<Role>("editor");
  const [shownFor, setShownFor] = useState<Id<"members"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (member && shownFor !== member._id) {
    setShownFor(member._id);
    // A guest being made a member starts on Viewer, the closest to what they had.
    setRole(member.role === "guest" ? "viewer" : member.role);
    setError(null);
  }

  async function save() {
    if (!member) return;
    setBusy(true);
    setError(null);
    try {
      await changeRole({ memberId: member._id, role });
      const label = ROLE_LABEL[role];
      notify(`${member.name} is now ${/^[AEIOU]/.test(label) ? "an" : "a"} ${label}`);
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={member !== null}
      onOpenChange={(open) => {
        if (!open) {
          setShownFor(null);
          onClose();
        }
      }}
      title={member?.role === "guest" ? "Make a member" : "Change role"}
      description={
        member?.role === "guest" ? "Grants access to all team files." : "Choose a role for this team member."
      }
      width={380}
      onSubmit={save}
      actions={
        <Button type="submit" variant="primary" disabled={busy || role === member?.role}>
          {member?.role === "guest" ? "Make member" : "Save role"}
        </Button>
      }
    >
      <Field label={member?.name ?? "Role"} hint={ROLE_HELP[role]} error={error}>
        <Select label="Role" value={role} onChange={setRole} options={ROLE_OPTIONS} className="w-full" />
      </Field>
    </Modal>
  );
}

function RemoveMember({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const remove = useMutation(api.members.remove);
  const notify = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmDialog
      open={member !== null}
      onOpenChange={(open) => !open && onClose()}
      title={`Remove ${member?.name ?? "member"}?`}
      body="Removes access to all team files."
      confirmLabel="Remove from team"
      busy={busy}
      onConfirm={async () => {
        if (!member) return;
        setBusy(true);
        try {
          await remove({ memberId: member._id });
          notify(`Removed ${member.name}`);
          onClose();
        } catch (failure) {
          notify(errorMessage(failure), { tone: "error" });
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}

type Delivery = {
  status: "sent" | "failed" | "manual" | "copied" | "not_configured";
  at: number;
  reason?: string;
  messageId?: string;
};

/** The row's account of the current link: emailed, failed with a reason, or handed over by hand. */
function DeliveryNote({ delivery }: { delivery: Delivery | null }) {
  if (!delivery) return null;
  const when = inSentence(delivery.at);
  // Each note is one phrase that wraps as a whole, never mid phrase.
  switch (delivery.status) {
    case "sent":
      return (
        <span className="whitespace-nowrap" title={delivery.messageId && `Message ID ${delivery.messageId}`}>
          · email sent {when}
        </span>
      );
    case "copied":
      return <span className="whitespace-nowrap">· link copied {when}</span>;
    case "failed":
    case "not_configured":
      return (
        <span className="whitespace-nowrap">
          ·{" "}
          <Tooltip label={delivery.reason ?? "No reason was given."} side="top">
            <button
              type="button"
              className={cn(
                "cursor-default rounded-[4px] underline decoration-dotted underline-offset-2 outline-none focus-visible:outline-2 focus-visible:outline-accent",
                delivery.status === "failed" && "text-danger-text",
              )}
            >
              {delivery.status === "failed" ? "email failed" : "email not set up"}
            </button>
          </Tooltip>
        </span>
      );
  }
}

function PendingInvites() {
  const invites = useQuery(api.invites.list, {});
  const resend = useAction(api.invites.resend);
  const copyLink = useAction(api.invites.copyLink);
  const revoke = useMutation(api.invites.revoke);
  const notify = useToast();
  const [revoking, setRevoking] = useState<{ _id: Id<"invites">; email: string } | null>(null);

  if (!invites || invites.length === 0) return null;

  async function onResend(inviteId: Id<"invites">) {
    try {
      const outcome = await resend({ inviteId });
      if (outcome.link) {
        await navigator.clipboard.writeText(outcome.link).catch(() => {});
        notify("New invite link copied.");
      }
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
    }
  }

  async function onCopyLink(inviteId: Id<"invites">) {
    try {
      const link = await copyLink({ inviteId });
      const copy = () => navigator.clipboard.writeText(link);
      try {
        await copy();
        notify("Invite link copied. Previous links invalidated.");
      } catch {
        notify("New invite link is ready", {
          action: { label: "Copy", onClick: () => copy().then(() => notify("Invite link copied")) },
        });
      }
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
    }
  }

  return (
    <section className="flex flex-col gap-2.5 pt-2">
      <h2 className="text-sm leading-[18px] font-semibold">Pending invites</h2>
      {invites.map((invite) => (
        <div
          key={invite._id}
          className="flex min-h-[52px] flex-wrap items-center gap-x-4 gap-y-1 rounded-[14px] bg-inset px-4 py-2 shadow-ring"
        >
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
            <span className="truncate text-sm leading-[18px]">{invite.email}</span>
            <span className="flex flex-wrap gap-x-1 text-[13px] leading-4 text-text-2">
              <span className="whitespace-nowrap">
                {ROLE_LABEL[invite.role]} · {invite.expiresAt === null ? "No expiry" : expiresIn(invite.expiresAt)}
                {invite.reusable ? " · Reusable" : ""}
              </span>
              <DeliveryNote delivery={invite.delivery} />
            </span>
          </span>
          {/* Three actions crowd the address on a phone, so there they take their own line. */}
          <span className="flex gap-4 max-sm:w-full">
            <TextButton
              onClick={() => onCopyLink(invite._id)}
              title="Generate a new invite link and invalidate previous ones."
            >
              Copy link
            </TextButton>
            <TextButton
              strong
              onClick={() => onResend(invite._id)}
              title="Send a new invite email (expires in 7 days)."
            >
              Resend
            </TextButton>
            <TextButton onClick={() => setRevoking(invite)}>Revoke</TextButton>
          </span>
        </div>
      ))}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke the invite for ${revoking?.email ?? ""}?`}
        body="Invalidates the pending invite link."
        confirmLabel="Revoke invite"
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await revoke({ inviteId: revoking._id });
            notify("Invite revoked");
          } catch (failure) {
            notify(errorMessage(failure), { tone: "error" });
          }
          setRevoking(null);
        }}
      />
    </section>
  );
}

type GuestRow = {
  memberId: Id<"members">;
  userId: string;
  name: string;
  email: string;
  lastSeenAt: number | null;
  access: { grantId: Id<"grants">; kind: "folder" | "file"; name: string; expiresAt: number | null }[];
};

/**
 * People from outside the team who see only what was shared with them: what each can see, until when, and the
 * ways to change that. Sharing itself happens from a project's or a file's Share button.
 */
function Guests({ onPromote }: { onPromote: (guest: Member) => void }) {
  const guests = useQuery(api.guests.list, {});
  const unshare = useMutation(api.guests.unshare);
  const setExpiry = useMutation(api.guests.setExpiry);
  const magicLink = useAction(api.guests.magicLink);
  const remove = useMutation(api.members.remove);
  const notify = useToast();
  const [removing, setRemoving] = useState<GuestRow | null>(null);
  const fail = (failure: unknown) => notify(errorMessage(failure), { tone: "error" });

  async function onCopyGuestLink(guest: GuestRow, expiresInDays: 30 | null) {
    try {
      const res = await magicLink({ memberId: guest.memberId, expiresInDays });
      await navigator.clipboard.writeText(res.link).catch(() => {});
      notify(expiresInDays === null ? "Non-expiring magic link copied." : "30-day magic link copied.");
    } catch (failure) {
      fail(failure);
    }
  }

  if (!guests || guests.length === 0) return null;

  return (
    <section className="flex flex-col gap-2.5 pt-2">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm leading-[18px] font-semibold">Guests</h2>
        <p className="text-[13px] leading-4 text-text-2">
          External collaborators with access only to shared files and projects.
        </p>
      </div>
      <div className="overflow-hidden rounded-[16px] bg-card shadow-inner">
        {guests.map((guest, index) => (
          <div
            key={guest.memberId}
            className="flex flex-col gap-2 px-4 py-3"
            style={{ boxShadow: index < guests.length - 1 ? "inset 0 -1px 0 var(--color-border)" : undefined }}
          >
            <div className="flex items-center gap-3">
              <Avatar name={guest.name} src={portraitFor(guest.email)} size={34} />
              <span className="flex min-w-0 flex-1 flex-col gap-px">
                <span className="flex min-w-0 items-center gap-1.5 text-sm leading-[18px] font-semibold">
                  <span className="truncate">{guest.name}</span>
                  <Tag>Guest</Tag>
                </span>
                <span className="truncate text-[13px] leading-4 text-text-2">
                  {guest.email} · {lastSeen(guest.lastSeenAt ?? 0)}
                </span>
              </span>
              <Menu>
                <MenuTrigger
                  aria-label={`More for ${guest.name}`}
                  className="grid size-7 cursor-pointer place-items-center rounded-[8px] text-text-2 outline-none hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-accent data-[popup-open]:bg-hover"
                >
                  <DotsIcon />
                </MenuTrigger>
                <MenuPopup className="min-w-[200px]">
                  <MenuItem onClick={() => void onCopyGuestLink(guest, 30)}>Copy magic link (30 days)</MenuItem>
                  <MenuItem onClick={() => void onCopyGuestLink(guest, null)}>Copy magic link (no expiry)</MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    onClick={() =>
                      onPromote({
                        _id: guest.memberId,
                        name: guest.name,
                        email: guest.email,
                        role: "guest",
                        lastSeenAt: guest.lastSeenAt,
                        isMe: false,
                        pinned: false,
                      })
                    }
                  >
                    Make a member
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem danger onClick={() => setRemoving(guest)}>
                    Remove guest
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </div>
            {guest.access.length === 0 ? (
              <p className="pl-[46px] text-[13px] leading-4 text-text-fade">No active shares.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5 pl-[46px]">
                {guest.access.map((share) => (
                  <Menu key={share.grantId}>
                    <MenuTrigger className="flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] bg-inset px-2.5 text-[12.5px] leading-4 shadow-ring outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent data-[popup-open]:bg-hover">
                      <span className="max-w-[220px] truncate">{share.name}</span>
                      <span className="text-text-fade">
                        {share.kind === "folder" ? "project" : "file"}
                        {share.expiresAt ? ` · ${expiresIn(share.expiresAt)}` : ""}
                      </span>
                    </MenuTrigger>
                    <MenuPopup className="min-w-[200px]" align="start">
                      <MenuItem
                        onClick={() =>
                          void setExpiry({ grantId: share.grantId, expiresInDays: 30 }).then(
                            () => notify("Access expires in 30 days"),
                            fail,
                          )
                        }
                      >
                        End in 30 days
                      </MenuItem>
                      <MenuItem
                        onClick={() =>
                          void setExpiry({ grantId: share.grantId, expiresInDays: 90 }).then(
                            () => notify("Access expires in 90 days"),
                            fail,
                          )
                        }
                      >
                        End in 90 days
                      </MenuItem>
                      <MenuItem
                        onClick={() =>
                          void setExpiry({ grantId: share.grantId, expiresInDays: null }).then(
                            () => notify("Expiration removed"),
                            fail,
                          )
                        }
                      >
                        Keep until removed
                      </MenuItem>
                      <MenuSeparator />
                      <MenuItem
                        danger
                        onClick={() =>
                          void unshare({ grantId: share.grantId }).then(
                            () => notify(`${guest.name} no longer sees ${share.name}`),
                            fail,
                          )
                        }
                      >
                        Stop sharing
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name ?? "guest"}?`}
        body="Revokes access to all shared files. Existing comments remain."
        confirmLabel="Remove guest"
        onConfirm={async () => {
          if (!removing) return;
          try {
            await remove({ memberId: removing.memberId });
            notify(`Removed ${removing.name}`);
          } catch (failure) {
            fail(failure);
          }
          setRemoving(null);
        }}
      />
    </section>
  );
}
