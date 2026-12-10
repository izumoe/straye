import { Avatar, Button, cn, Select, TextButton, useToast } from "@straye/ui";
import { type ClipboardEvent, type KeyboardEvent, useState } from "react";
import { api, type Id } from "~/lib/api";
import { errorMessage, expiresIn } from "~/lib/format";
import { useAction, useMutation, useQuery } from "~/lib/live";
import { portraitFor } from "~/lib/people";
import { Tag } from "../tag";

// Sharing a project or a file with guests: people outside the workspace who get an account that sees only what
// was shared with them. Used inside the editor's share dialog (a file) and the folder page's share dialog (a
// project). Addresses become chips as you type; access can end after 30 or 90 days, or when someone removes it.

const looksLikeEmail = (value: string) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value);

const DURATIONS = [
  { value: "never", label: "Until removed" },
  { value: "30", label: "For 30 days" },
  { value: "90", label: "For 90 days" },
] as const;
type Duration = (typeof DURATIONS)[number]["value"];

export type ShareTarget = { folderId: Id<"folders"> } | { fileId: Id<"files"> };

export function GuestSharing({
  target,
  canShare,
  compact = false,
}: {
  target: ShareTarget;
  /** Editors and admins share; viewers only see who has access. */
  canShare: boolean;
  /** Tighter spacing, for the editor's share dialog. */
  compact?: boolean;
}) {
  const access = useQuery(api.guests.withAccess, target);
  const share = useAction(api.guests.share);
  const unshare = useMutation(api.guests.unshare);
  const revoke = useMutation(api.invites.revoke);
  const notify = useToast();
  const [emails, setEmails] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [duration, setDuration] = useState<Duration>("never");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function add(text: string) {
    const parts = text
      .split(/[\s,;]+/)
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) return;
    setEmails((current) => [...new Set([...current, ...parts])]);
    setDraft("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      // Enter shares what is typed; it never submits a dialog this sits in.
      event.preventDefault();
      if (draft.trim() || emails.length > 0) void submit();
    } else if ([",", " ", ";"].includes(event.key) && draft.trim()) {
      event.preventDefault();
      add(draft);
    } else if (event.key === "Backspace" && !draft && emails.length > 0) {
      setEmails((current) => current.slice(0, -1));
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text");
    if (/[\s,;]/.test(text)) {
      event.preventDefault();
      add(text);
    }
  }

  async function submit() {
    const all = [...new Set([...emails, ...draft.split(/[\s,;]+/).map((part) => part.trim().toLowerCase())])].filter(
      Boolean,
    );
    const bad = all.filter((email) => !looksLikeEmail(email));
    if (all.length === 0) return setError("Add an email address.");
    if (bad.length > 0) return setError(`Check ${bad.join(", ")}. That doesn't look like an email address.`);
    setBusy(true);
    setError(null);
    try {
      const outcomes = await share({
        emails: all,
        ...target,
        ...(duration === "never" ? {} : { expiresInDays: Number(duration) }),
      });
      const members = outcomes.filter((o) => o.kind === "already_member").map((o) => o.email);
      const invitedLinks = outcomes.filter((o) => o.kind === "invited" && o.link);
      const shared = outcomes.filter((o) => o.kind === "shared").length;
      if (invitedLinks.length > 0) {
        await navigator.clipboard.writeText(invitedLinks.map((o) => o.link).join("\n")).catch(() => {});
        notify(invitedLinks.length === 1 ? "Invite link copied." : `${invitedLinks.length} invite links copied.`);
      } else if (shared > 0) notify(shared === 1 ? "Shared" : `Shared with ${shared} people`);
      if (members.length > 0 && shared + invitedLinks.length === 0) {
        setError(`${members.join(", ")} ${members.length === 1 ? "is" : "are"} already on the team and can see this.`);
        return;
      }
      setEmails([]);
      setDraft("");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const count = emails.length + (draft.trim() ? 1 : 0);
  const people = access?.guests ?? [];
  const invited = access?.invited ?? [];

  return (
    <div className={cn("flex flex-col", compact ? "gap-2.5" : "gap-3.5")}>
      {canShare && (
        // Not a <form>: this sits inside dialogs that are forms themselves. Enter is handled on the field.
        <div className="flex flex-col gap-2">
          <div className="flex gap-2 max-sm:flex-col">
            <label
              className={cn(
                "flex min-h-9 flex-1 cursor-text flex-wrap items-center gap-1.5 rounded-control bg-card px-2 py-1 shadow-field transition-shadow duration-150 focus-within:shadow-focus",
                error && "shadow-error",
              )}
            >
              {emails.map((email) => (
                <span
                  key={email}
                  className={cn(
                    "flex h-6 items-center gap-1 rounded-[7px] bg-tray pr-1 pl-2 text-[12.5px] leading-4 tracking-normal",
                    !looksLikeEmail(email) && "text-danger-text",
                  )}
                >
                  {email}
                  <button
                    type="button"
                    aria-label={`Remove ${email}`}
                    onClick={() => setEmails((current) => current.filter((item) => item !== email))}
                    className="grid size-4 cursor-pointer place-items-center rounded-[4px] text-text-2 hover:text-text"
                  >
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" aria-hidden>
                      <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
                    </svg>
                  </button>
                </span>
              ))}
              <input
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                onBlur={() => draft.trim() && add(draft)}
                aria-label="Guest email addresses"
                placeholder={emails.length === 0 ? "reviewer@client.com" : ""}
                className="h-6 min-w-[120px] flex-1 bg-transparent px-1 text-[13px] leading-4 outline-none placeholder:text-text-fade"
              />
            </label>
            <Select
              label="How long"
              value={duration}
              options={DURATIONS}
              onChange={setDuration}
              className="w-[136px] shrink-0 max-sm:w-full"
            />
            <Button
              type="button"
              variant="primary"
              disabled={busy || count === 0}
              onClick={() => void submit()}
              className="shrink-0 max-sm:w-full"
            >
              Share
            </Button>
          </div>
          {error ? (
            <p className="text-[12.5px] leading-4 text-danger-text">{error}</p>
          ) : (
            <p className="text-[12.5px] leading-4 text-text-2">
              Guests get an account that sees only what you share with them. They can comment and export, not edit.
            </p>
          )}
        </div>
      )}

      {(people.length > 0 || invited.length > 0) && (
        <div className="flex flex-col">
          {people.map((guest, index) => (
            <div
              key={guest.userId}
              className="flex h-11 items-center gap-2.5"
              style={{
                boxShadow:
                  index < people.length - 1 || invited.length > 0 ? "inset 0 -1px 0 var(--color-border)" : undefined,
              }}
            >
              <Avatar name={guest.name} src={portraitFor(guest.email)} size={26} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-1.5 text-[13px] leading-4 font-semibold">
                  <span className="truncate">{guest.name}</span>
                  <Tag>Guest</Tag>
                </span>
                <span className="truncate text-[12px] leading-4 text-text-2">
                  {guest.via
                    ? `Through ${guest.via}`
                    : guest.expiresAt
                      ? `Access ends ${expiresIn(guest.expiresAt).replace(/^expires /, "")}`
                      : guest.email}
                </span>
              </span>
              {canShare && guest.grantId && (
                <TextButton
                  onClick={() => {
                    const grantId = guest.grantId;
                    if (!grantId) return;
                    void unshare({ grantId }).then(
                      () => notify(`${guest.name} no longer sees this`),
                      (failure) => notify(errorMessage(failure), { tone: "error" }),
                    );
                  }}
                >
                  Remove
                </TextButton>
              )}
            </div>
          ))}
          {invited.map((invite, index) => (
            <div
              key={invite.inviteId}
              className="flex h-11 items-center gap-2.5"
              style={{ boxShadow: index < invited.length - 1 ? "inset 0 -1px 0 var(--color-border)" : undefined }}
            >
              <Avatar name={invite.email} src={null} size={26} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] leading-4 font-semibold">{invite.email}</span>
                <span className="truncate text-[12px] leading-4 text-text-2">
                  Invited · {invite.expiresAt === null ? "no expiry" : expiresIn(invite.expiresAt)}
                </span>
              </span>
              {canShare && (
                <TextButton
                  onClick={() =>
                    void revoke({ inviteId: invite.inviteId }).then(
                      () => notify("Invite revoked"),
                      (failure) => notify(errorMessage(failure), { tone: "error" }),
                    )
                  }
                >
                  Revoke
                </TextButton>
              )}
            </div>
          ))}
        </div>
      )}
      {access && people.length === 0 && invited.length === 0 && !canShare && (
        <p className="text-[12.5px] leading-4 text-text-2">No guests have access.</p>
      )}
    </div>
  );
}
