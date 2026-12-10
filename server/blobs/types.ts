export interface StoredBlob {
  size: number;
  meta: Record<string, string>;
  contentType: string | null;
  bytes(): Promise<Uint8Array>;
  range(offset: number, length: number): Promise<Uint8Array>;
}

export interface PutOptions {
  contentType?: string;
  meta?: Record<string, string>;
  disposition?: string;
  cacheControl?: string;
}

export interface BlobStore {
  put(key: string, body: Uint8Array, options?: PutOptions): Promise<void>;
  get(key: string): Promise<StoredBlob | null>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<number>;
  url(key: string, options?: { expiresIn?: number }): Promise<string | null>;
}
