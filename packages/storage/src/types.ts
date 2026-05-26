import type { Readable } from 'node:stream';

export type PutObjectInput = {
  key: string;
  body: Buffer | Readable;
  contentType?: string;
  size?: number;
};

export type StorageObject = {
  key: string;
  size: number;
};

/**
 * Abstraction over the object store. Implementations: local filesystem
 * (dev) and S3-compatible (MinIO/S3/R2/etc).
 */
export interface StorageAdapter {
  put(input: PutObjectInput): Promise<StorageObject>;
  get(key: string): Promise<{ body: Readable; size: number; contentType?: string }>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Returns a URL the browser can fetch. May be signed; may be public. */
  getPublicUrl(key: string, opts?: { expiresInSeconds?: number }): Promise<string>;
}

export type StorageProvider = 'local' | 's3';
