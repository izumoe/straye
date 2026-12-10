import { useToast } from "@straye/ui";
import { type DragEvent, type MouseEvent, useMemo, useRef, useState } from "react";
import { api, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useMutation } from "~/lib/live";
import { canEdit, useMe } from "../signed-in";
import type { FileView } from "./file-actions";
import * as optimistic from "./optimistic";

export const ITEM_TYPE = "application/x-straye-items";
type DragItem = { fileIds: Id<"files">[] } | { folderId: Id<"folders"> };

function dragPreview(event: DragEvent, label: string) {
  if (typeof event.dataTransfer.setDragImage !== "function") return;
  const preview = document.createElement("div");
  preview.textContent = label;
  preview.style.cssText =
    "position:fixed;top:-100px;left:0;padding:12px 18px;border-radius:12px;background:#2563eb;color:white;font:600 14px system-ui;box-shadow:0 6px 24px #0004;pointer-events:none";
  document.body.appendChild(preview);
  event.dataTransfer.setDragImage(preview, 20, 20);
  window.setTimeout(() => preview.remove(), 0);
}

export function readDragItem(value: string): DragItem | null {
  try {
    const item = JSON.parse(value);
    if (!item || typeof item !== "object") return null;
    if (typeof item.folderId === "string" && item.folderId.length > 0) return { folderId: item.folderId };
    if (
      Array.isArray(item.fileIds) &&
      item.fileIds.length > 0 &&
      item.fileIds.length <= 100 &&
      item.fileIds.every((id: unknown) => typeof id === "string" && id.length > 0)
    )
      return { fileIds: item.fileIds };
  } catch {
    /* External drags are not studio items. */
  }
  return null;
}

export function useFileDrag(file: FileView, selection?: FileView[]) {
  const editable = canEdit(useMe());
  const notify = useToast();
  const dragging = useRef(false);
  return {
    draggable: editable && !file.isScratchpad && file.archivedAt === null,
    onClickCapture: (event: MouseEvent) => {
      if (dragging.current) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    onDragEnd: () => {
      window.setTimeout(() => {
        dragging.current = false;
      }, 0);
    },
    onDragStart: (event: DragEvent) => {
      if (!editable || file.isScratchpad || file.archivedAt !== null) {
        event.preventDefault();
        return;
      }
      const files = selection?.some((item) => item._id === file._id) ? selection : [file];
      const fileIds = files.filter((item) => !item.isScratchpad && item.archivedAt === null).map((item) => item._id);
      if (fileIds.length > 100) {
        event.preventDefault();
        notify("Pick up to 100 files at a time.", { tone: "error" });
        return;
      }
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(ITEM_TYPE, JSON.stringify({ fileIds }));
      event.stopPropagation();
      dragging.current = true;
      dragPreview(event, fileIds.length > 1 ? `${fileIds.length} files` : file.name);
    },
  };
}

export function useProjectDrop(folderId: Id<"folders"> | undefined, name: string) {
  const editable = canEdit(useMe());
  const notify = useToast();
  // Dropped items show in their new place at once (optimistic.ts).
  const moveFilesNow = useMutation(api.files.move);
  const moveFolderNow = useMutation(api.folders.move);
  const moveFiles = useMemo(() => moveFilesNow.withOptimisticUpdate(optimistic.moveFiles), [moveFilesNow]);
  const moveFolder = useMemo(() => moveFolderNow.withOptimisticUpdate(optimistic.moveFolder), [moveFolderNow]);
  const [over, setOver] = useState(false);
  return {
    over,
    dropProps: {
      onDragOver: (event: DragEvent) => {
        if (!editable || !event.dataTransfer.types.includes(ITEM_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        setOver(true);
      },
      onDragLeave: (event: DragEvent) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setOver(false);
      },
      onDragEnd: () => setOver(false),
      onDrop: (event: DragEvent) => {
        setOver(false);
        if (!editable || !event.dataTransfer.types.includes(ITEM_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();
        const item = readDragItem(event.dataTransfer.getData(ITEM_TYPE));
        if (!item || ("folderId" in item && item.folderId === folderId)) return;
        const result =
          "fileIds" in item
            ? moveFiles({ fileIds: item.fileIds, folderId })
            : moveFolder({ folderId: item.folderId, parentId: folderId });
        void result.then(
          () => notify(`Moved to ${name}`),
          (error) => notify(errorMessage(error), { tone: "error" }),
        );
      },
    },
  };
}

export function useFolderDrag(folderId: Id<"folders">) {
  const editable = canEdit(useMe());
  return {
    draggable: editable,
    onDragStart: (event: DragEvent) => {
      if (!editable) {
        event.preventDefault();
        return;
      }
      event.stopPropagation();
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(ITEM_TYPE, JSON.stringify({ folderId }));
    },
  };
}
