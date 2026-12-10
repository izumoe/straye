import { randomBytes } from "node:crypto";
import { requireFolder, requireRole } from "../context.ts";
import { refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

function toBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return new Uint8Array(raw.map(Number));
  if (typeof raw === "string") return new Uint8Array(Buffer.from(raw, "base64"));
  refuse("Choose a valid image.");
}

export function validateProjectImage(data: Uint8Array): void {
  if (data.byteLength < 24 || data.byteLength > 512 * 1024) refuse("Choose a smaller image.");
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (
    !signature.every((byte, index) => data[index] === byte) ||
    new TextDecoder().decode(data.subarray(12, 16)) !== "IHDR"
  ) {
    refuse("Choose a valid image.");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!width || !height || width > 512 || height > 512) {
    refuse("Project images must be at most 512 pixels wide and tall.");
  }
}

export const projectImagesModule: Record<string, RpcHandler> = {
  async upload(ctx, args) {
    const access = requireRole(ctx, "editor");
    const folder = requireFolder(ctx, access, String(args.folderId ?? ""));
    const bytes = toBytes(args.bytes);
    validateProjectImage(bytes);

    const key = `assets/project-${folder.id}/${randomBytes(12).toString("hex")}.png`;
    await ctx.blobs.put(key, bytes, {
      contentType: "image/png",
      meta: { folderId: folder.id, uploadedBy: access.userId },
    });

    if (folder.image_key) await ctx.blobs.delete(folder.image_key);
    ctx.db.run("UPDATE folders SET image_key = ? WHERE id = ?", [key, folder.id]);
    ctx.events.emit(access.team.id, "folders");
    return null;
  },

  async remove(ctx, args) {
    const access = requireRole(ctx, "editor");
    const folder = requireFolder(ctx, access, String(args.folderId ?? ""));
    if (folder.image_key) await ctx.blobs.delete(folder.image_key);
    ctx.db.run("UPDATE folders SET image_key = NULL WHERE id = ?", [folder.id]);
    ctx.events.emit(access.team.id, "folders");
    return null;
  },
};
