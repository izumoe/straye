import { Button, Field, Input, Modal } from "@straye/ui";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useAction, useMutation } from "~/lib/live";
import { projectIdentity } from "~/lib/project-identity";
import { prepareProjectImage } from "~/lib/project-image";
import type { FolderView } from "./file-actions";
import * as optimistic from "./optimistic";
import { ProjectIcon } from "./project-icon";

export function ProjectDialog({
  project,
  parentId,
  onClose,
  onCreated,
}: {
  project?: FolderView;
  parentId?: Id<"folders">;
  onClose: () => void;
  onCreated: (id: Id<"folders">) => void;
}) {
  const create = useMutation(api.folders.createProject);
  const updateNow = useMutation(api.folders.updateProject);
  const update = useMemo(() => updateNow.withOptimisticUpdate(optimistic.updateProject), [updateNow]);
  const uploadImage = useAction(api.projectImages.upload);
  const removeImage = useMutation(api.projectImages.remove);
  const imageInput = useRef<HTMLInputElement>(null);
  const savedId = useRef(project?._id);
  const [imageBytes, setImageBytes] = useState<ArrayBuffer | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [imageRemoved, setImageRemoved] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [name, setName] = useState(project?.name ?? "");
  const [domain, setDomain] = useState(project?.domain ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!imageBytes) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(new Blob([imageBytes], { type: "image/png" }));
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [imageBytes]);
  async function chooseImage(file: File) {
    setPreparing(true);
    setError(null);
    try {
      setImageBytes(await prepareProjectImage(file));
      setImageRemoved(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : errorMessage(failure));
    } finally {
      setPreparing(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || preparing) return;
    setBusy(true);
    setError(null);
    try {
      if (savedId.current) {
        const details = project ? { name, domain } : projectIdentity(name);
        await update({ folderId: savedId.current, name: details.name, domain: details.domain ?? "" });
      } else savedId.current = await create({ identity: name, parentId });
      if (imageBytes) {
        const bytes = new Uint8Array(imageBytes);
        let binary = "";
        for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i] ?? 0);
        await uploadImage({ folderId: savedId.current, bytes: btoa(binary) });
      } else if (imageRemoved) await removeImage({ folderId: savedId.current });
      if (!project) onCreated(savedId.current);
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={project ? "Edit project" : "Add project"}
      width={400}
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" disabled={busy || preparing || !name.trim()}>
          {busy ? "Saving…" : project ? "Save" : "Add project"}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <ProjectIcon
            name={name || "Project"}
            domain={project?.domain}
            imageUrl={preview ?? (imageRemoved ? null : project?.imageUrl)}
            size={48}
          />
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy || preparing}
                onClick={() => imageInput.current?.click()}
              >
                {preparing ? "Preparing…" : "Upload image"}
              </Button>
              {(preview || (!imageRemoved && project?.imageUrl)) && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy || preparing}
                  onClick={() => {
                    setImageBytes(null);
                    setImageRemoved(true);
                  }}
                >
                  Remove image
                </Button>
              )}
            </div>
            <span className="text-xs text-text-3">Your image takes priority over the website icon.</span>
          </div>
          <input
            ref={imageInput}
            type="file"
            accept="image/*"
            aria-label="Project image"
            className="sr-only"
            disabled={busy || preparing}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void chooseImage(file);
              event.target.value = "";
            }}
          />
        </div>
        <Field label={project ? "Project name" : "Domain or name"} htmlFor="project-name" error={error}>
          <Input
            id="project-name"
            autoFocus
            value={name}
            maxLength={project ? 120 : 2048}
            placeholder="acme.com or Acme Studio"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        {project && (
          <Field label="Domain (optional)" htmlFor="project-domain">
            <Input
              id="project-domain"
              value={domain}
              placeholder="acme.com"
              maxLength={2048}
              onChange={(event) => setDomain(event.target.value)}
            />
          </Field>
        )}
        <p className="text-[13px] leading-5 text-text-2">
          Organize files by client or project. A domain adds its website icon, refreshed automatically.
        </p>
      </div>
    </Modal>
  );
}
