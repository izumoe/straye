import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Db } from "../db/types.ts";
import { assertValidBlobKey } from "./disk.ts";
import type { BlobStore, PutOptions, StoredBlob } from "./types.ts";

export interface S3Config {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

type BlobRow = {
  key: string;
  size: number;
  content_type: string | null;
  meta_json: string;
};

async function streamToBytes(body: unknown): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body;
  const withTransform = body as { transformToByteArray?: () => Promise<Uint8Array> };
  if (typeof withTransform.transformToByteArray === "function") {
    return await withTransform.transformToByteArray();
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
    chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk));
  }
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function createS3BlobStore(db: Db, config: S3Config): BlobStore {
  const client = new S3Client({
    region: config.region,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    forcePathStyle: config.forcePathStyle ?? Boolean(config.endpoint),
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });

  return {
    async put(key: string, body: Uint8Array, options: PutOptions = {}): Promise<void> {
      assertValidBlobKey(key);
      const existing = db.get<{ key: string }>("SELECT key FROM blobs WHERE key = ?", [key]);
      if (existing) return;
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: options.contentType ?? "application/octet-stream",
          ...(options.disposition ? { ContentDisposition: options.disposition } : {}),
          ...(options.cacheControl ? { CacheControl: options.cacheControl } : {}),
        }),
      );
      db.run(
        "INSERT OR IGNORE INTO blobs (key, backend, size, content_type, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [
          key,
          "s3",
          body.byteLength,
          options.contentType ?? "application/octet-stream",
          JSON.stringify(options.meta ?? {}),
          Date.now(),
        ],
      );
    },

    async get(key: string): Promise<StoredBlob | null> {
      assertValidBlobKey(key);
      const row = db.get<BlobRow>("SELECT key, size, content_type, meta_json FROM blobs WHERE key = ?", [key]);
      if (!row) return null;
      let meta: Record<string, string> = {};
      try {
        meta = JSON.parse(row.meta_json) as Record<string, string>;
      } catch {
        meta = {};
      }
      return {
        size: row.size,
        contentType: row.content_type,
        meta,
        async bytes(): Promise<Uint8Array> {
          const res = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
          return streamToBytes(res.Body);
        },
        async range(offset: number, length: number): Promise<Uint8Array> {
          if (offset < 0 || length <= 0 || offset >= row.size) return new Uint8Array(0);
          const end = Math.min(row.size - 1, offset + length - 1);
          const res = await client.send(
            new GetObjectCommand({ Bucket: config.bucket, Key: key, Range: `bytes=${offset}-${end}` }),
          );
          return streamToBytes(res.Body);
        },
      };
    },

    async exists(key: string): Promise<boolean> {
      assertValidBlobKey(key);
      return Boolean(db.get<{ key: string }>("SELECT key FROM blobs WHERE key = ?", [key]));
    },

    async delete(key: string): Promise<void> {
      assertValidBlobKey(key);
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
      db.run("DELETE FROM blobs WHERE key = ?", [key]);
    },

    async deletePrefix(prefix: string): Promise<number> {
      const clean = prefix.replace(/\/+$/, "");
      assertValidBlobKey(clean);
      const likePattern = `${clean}/%`;
      const rows = db.all<{ key: string }>("SELECT key FROM blobs WHERE key = ? OR key LIKE ?", [clean, likePattern]);
      for (const row of rows) {
        await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: row.key }));
      }
      const res = db.run("DELETE FROM blobs WHERE key = ? OR key LIKE ?", [clean, likePattern]);
      return Number(res.changes);
    },

    async url(key: string, options: { expiresIn?: number } = {}): Promise<string | null> {
      assertValidBlobKey(key);
      const exists = db.get<{ key: string }>("SELECT key FROM blobs WHERE key = ?", [key]);
      if (!exists) return null;
      return getSignedUrl(client, new GetObjectCommand({ Bucket: config.bucket, Key: key }), {
        expiresIn: options.expiresIn ?? 900,
      });
    },
  };
}
