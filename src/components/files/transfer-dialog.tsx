import { Button, Field, Modal, Select, useToast } from "@straye/ui";
import { useState } from "react";
import { api, type FileView, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useMutation, useQuery } from "~/lib/live";
import { useMe } from "../signed-in";
import { useSwitchWorkspace } from "../workspace-switcher";

// Move to organisation and Copy to organisation, for controller admins. A move hands the files to the other workspace
// with their comments, history, images and site; a copy leaves the originals and makes new files there, design
// and images included, without comments or history.

export type TransferMode = "move" | "copy";

export function TransferDialog({
  files,
  mode,
  onClose,
}: {
  files: FileView[];
  mode: TransferMode;
  onClose: () => void;
}) {
  const me = useMe();
  const destinations = useQuery(api.transfers.destinations, {});
  const move = useMutation(api.transfers.move);
  const copy = useMutation(api.transfers.copy);
  const switchTo = useSwitchWorkspace();
  const notify = useToast();
  const options = (destinations ?? [])
    .filter((workspace) => workspace.teamId !== me.team.id)
    .map((workspace) => ({ value: workspace.teamId, label: workspace.name }));
  const [picked, setPicked] = useState<Id<"teams"> | null>(null);
  const target = picked ?? options[0]?.value ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const one = files.length === 1;
  const what = one ? (files[0]?.name ?? "this file") : `${files.length} files`;

  async function submit() {
    if (!target) return;
    setBusy(true);
    setError(null);
    const fileIds = files.map((file) => file._id);
    try {
      if (mode === "move") {
        const done = await move({ fileIds, teamId: target });
        notify(
          `Moved ${one ? what : `${done.moved} files`} to ${done.teamName}`,
          done.member
            ? { action: { label: `Open ${done.teamName}`, onClick: () => void switchTo(target) } }
            : undefined,
        );
      } else {
        // Each copy's design is copied from its original in Convex (convex/docClone.ts), scheduled by the mutation.
        const done = await copy({ fileIds, teamId: target });
        notify(`Copied ${one ? what : `${done.copies.length} files`} to ${done.teamName}`, {
          action: { label: `Open ${done.teamName}`, onClick: () => void switchTo(target) },
        });
      }
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const verb = mode === "move" ? "Move" : "Copy";
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${verb} ${what} to another organisation`}
      description={
        mode === "move"
          ? `It leaves ${me.team.name} with its comments, version history, images and site, and lands at the top of the other organisation's Files.`
          : `The ${one ? "original stays" : "originals stay"} here. The ${one ? "copy gets" : "copies get"} the design and images, but not comments or history.`
      }
      width={460}
      onSubmit={() => void submit()}
      actions={
        <Button type="submit" variant="primary" disabled={busy || !target}>
          {busy ? (mode === "move" ? "Moving" : "Copying") : verb}
        </Button>
      }
    >
      {destinations !== undefined && options.length === 0 ? (
        <p className="text-[13px] leading-[18px] text-text-2">
          There's no other organisation yet. Make one from Settings, Organisations.
        </p>
      ) : (
        <Field
          label="Organisation"
          hint={
            mode === "move"
              ? `Fonts uploaded to ${me.team.name} don't come along, and people who aren't in the other organisation lose access.`
              : `Fonts uploaded to ${me.team.name} don't come along. You join the other organisation as staff if you aren't in it yet.`
          }
          error={error}
        >
          <Select
            label="Organisation"
            value={target ?? ""}
            options={options.length ? options : [{ value: "", label: "Loading" }]}
            onChange={(value) => setPicked(value as Id<"teams">)}
            className="w-full"
          />
        </Field>
      )}
    </Modal>
  );
}
