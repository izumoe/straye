import { join } from "node:path";
import type { Db } from "../db/types.ts";
import { createDiskBlobStore } from "./disk.ts";
import { createS3BlobStore } from "./s3.ts";
import type { BlobStore } from "./types.ts";

export { assertValidBlobKey, createDiskBlobStore } from "./disk.ts";
export { createS3BlobStore, type S3Config } from "./s3.ts";
export type { BlobStore, PutOptions, StoredBlob } from "./types.ts";

/** Creates an S3/R2 blob store when bucket + credentials are configured, else local disk under DATA_DIR/blobs. */
export function createBlobStore(db: Db, env: Record<string, string | undefined> = process.env): BlobStore {
  const bucket = env.S3_BUCKET?.trim() || env.R2_BUCKET?.trim();
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim() || env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim() || env.R2_SECRET_ACCESS_KEY?.trim();
  if (bucket && accessKeyId && secretAccessKey) {
    return createS3BlobStore(db, {
      bucket,
      region: env.S3_REGION?.trim() || "auto",
      endpoint: env.S3_ENDPOINT?.trim() || env.R2_ENDPOINT?.trim() || undefined,
      accessKeyId,
      secretAccessKey,
    });
  }
  const dataDir = env.DATA_DIR?.trim() || "./data";
  return createDiskBlobStore(db, join(dataDir, "blobs"));
}
