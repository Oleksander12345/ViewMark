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
 * A short-lived instruction the browser uses to upload a file directly to
 * the object store, bypassing the API process.
 *
 *  - S3/MinIO: `url` is a presigned PUT URL pointing at the bucket.
 *  - Local dev: `url` points at the API's `/local-upload/<key>` route, which
 *    streams the body into the filesystem adapter.
 *
 * The browser must PUT the raw file bytes to `url` and echo every header in
 * `headers` (notably `content-type`, which is part of the S3 signature).
 */
export type SignedUpload = {
  url: string;
  method: 'PUT';
  headers?: Record<string, string>;
  /** Only the local API proxy needs the browser session cookie. */
  credentials?: 'include';
};

export type SignedUploadInput = {
  key: string;
  contentType?: string;
  expiresInSeconds?: number;
};

/**
 * Abstraction over the object store. Implementations: local filesystem
 * (dev) and S3-compatible (MinIO/S3/R2/etc).
 */
export interface StorageAdapter {
  put(input: PutObjectInput): Promise<StorageObject>;
  get(key: string): Promise<{ body: Readable; size: number; contentType?: string }>;
  /**
   * Read `length` bytes starting at `start` without fetching the whole
   * object (S3 Range GET / local file slice). Used to inspect a ZIP's
   * central directory for upload classification — keep ranges small.
   */
  getRange(key: string, start: number, length: number): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Returns the stored byte count, or null if the object does not exist. */
  getSize(key: string): Promise<number | null>;
  /** Returns a URL the browser can fetch. May be signed; may be public. */
  getPublicUrl(key: string, opts?: { expiresInSeconds?: number }): Promise<string>;
  /**
   * Returns an instruction the browser uses to upload bytes directly to the
   * store (presigned PUT for S3/MinIO, or an API-proxied PUT for local dev).
   */
  getSignedUploadUrl(input: SignedUploadInput): Promise<SignedUpload>;
}

export type StorageProvider = 'local' | 's3';
