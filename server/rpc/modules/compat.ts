import { MAX_SPLINE_BYTES, SPLINE_TYPE, splineLink, splineLinkProblem } from "@straye/doc";
import { fetchCapped } from "../../../src/lib/server/fetch-capped.ts";
import { mayLoad, publicFetch } from "../../../src/lib/server/render/network.ts";
import { assetUrl, newAssetKey } from "../../lib/assets.ts";
import { requireFile, requireRole } from "../context.ts";
import { refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";
import { docOpsModule } from "./docOps.ts";

export const agentGrantsModule: Record<string, RpcHandler> = {
  list() {
    return [];
  },
  revoke() {
    return null;
  },
  consentInfo() {
    return null;
  },
};

export const thumbnailWorkModule: Record<string, RpcHandler> = {
  request() {
    return { queued: false };
  },
};

export const docOpsDataModule: Record<string, RpcHandler> = {
  search(ctx, args) {
    const handler = docOpsModule.search;
    return handler ? handler(ctx, args) : [];
  },
};

export const roomsModule: Record<string, RpcHandler> = {
  token(ctx, args) {
    const access = requireRole(ctx, "guest");
    requireFile(ctx, access, String(args.fileId ?? ""));
    return {
      token: ctx.sessionToken ?? "",
      role: access.member.role === "guest" ? ("editor" as const) : access.member.role,
      expiresAt: Date.now() + 3_600_000,
    };
  },
};

export const uploadsNodeModule: Record<string, RpcHandler> = {
  async fetchSplineScene(ctx, args) {
    const access = requireRole(ctx, "editor");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const link = splineLink(String(args.url ?? ""));
    if (!link) refuse("That isn't a Spline link. Copy the code export URL that ends in scene.splinecode.");
    const problem = splineLinkProblem(link);
    if (problem) refuse(problem);
    const bytes = await fetchCapped(link.url, {
      mayFetch: (url) => mayLoad(url, new Set()),
      fetcher: publicFetch,
      maxBytes: MAX_SPLINE_BYTES,
      tooLarge: "Spline scenes can be up to 25 MB. Make its textures smaller in Spline, then export it again.",
      refused: (status) =>
        status === 403 || status === 404
          ? "Spline has no published scene at that link. In Spline, choose Export, then Code, select Update, and copy the URL again."
          : `Spline didn't send the scene (error ${status}). Try pasting it again in a minute.`,
      fail: (message) => refuse(message),
    });
    const key = newAssetKey("assets", file.id, "splinecode");
    await ctx.blobs.put(key, bytes, {
      contentType: SPLINE_TYPE,
      meta: { fileId: file.id, uploadedBy: access.userId },
    });
    return { url: assetUrl(key), sourceUrl: link.url, bytes: bytes.byteLength };
  },
};
