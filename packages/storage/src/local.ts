import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';

import type {
  PutObjectInput,
  SignedUpload,
  SignedUploadInput,
  StorageAdapter,
  StorageObject,
} from './types';

export class UploadSizeLimitError extends Error {}

export type LocalStorageOptions = {
  /** Absolute path where files are stored. */
  baseDir: string;
  /** Base URL the web app can use to fetch files (must serve baseDir). */
  publicBaseUrl: string;
  /**
   * Base URL of the API's `PUT /local-upload` proxy route. The browser PUTs
   * bytes to `${uploadBaseUrl}/<key>` and the API streams them into baseDir.
   * Defaults to `<origin of publicBaseUrl>/local-upload`.
   */
  uploadBaseUrl?: string;
};

/**
 * Filesystem-backed storage adapter. Intended for local dev only.
 * For prod use the S3 adapter.
 */
export class LocalStorageAdapter implements StorageAdapter {
  private readonly baseDir: string;
  private readonly publicBaseUrl: string;
  private readonly uploadBaseUrl: string;

  constructor(opts: LocalStorageOptions) {
    this.baseDir = resolve(opts.baseDir);
    this.publicBaseUrl = opts.publicBaseUrl.replace(/\/$/, '');
    this.uploadBaseUrl = (
      opts.uploadBaseUrl ?? `${originOf(this.publicBaseUrl)}/local-upload`
    ).replace(/\/$/, '');
  }

  private resolvePath(key: string): string {
    const safe = key.replace(/^\/+/, '').replace(/\.\.+/g, '');
    return join(this.baseDir, safe);
  }

  async put(input: PutObjectInput): Promise<StorageObject> {
    const fullPath = this.resolvePath(input.key);
    await mkdir(dirname(fullPath), { recursive: true });

    const body = Buffer.isBuffer(input.body) ? Readable.from(input.body) : input.body;
    await pipeline(body, createWriteStream(fullPath));

    const s = await stat(fullPath);
    return { key: input.key, size: s.size };
  }

  async putBounded(key: string, body: Readable, maxBytes: number): Promise<StorageObject> {
    const fullPath = this.resolvePath(key);
    const temporaryPath = fullPath + '.' + randomUUID() + '.upload';
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > maxBytes) {
          callback(new UploadSizeLimitError('Upload exceeds its reserved size'));
          return;
        }
        callback(null, chunk);
      },
    });

    await mkdir(dirname(fullPath), { recursive: true });
    try {
      await pipeline(body, counter, createWriteStream(temporaryPath, { flags: 'wx' }));
      await rename(temporaryPath, fullPath);
      return { key, size };
    } catch (error) {
      await rm(temporaryPath, { force: true });
      throw error;
    }
  }

  async get(key: string): Promise<{ body: Readable; size: number; contentType?: string }> {
    const fullPath = this.resolvePath(key);
    const s = await stat(fullPath);
    return { body: createReadStream(fullPath), size: s.size };
  }

  async getRange(key: string, start: number, length: number): Promise<Buffer> {
    const fullPath = this.resolvePath(key);
    const chunks: Buffer[] = [];
    const stream = createReadStream(fullPath, { start, end: start + length - 1 });
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolvePath(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.resolvePath(key));
      return true;
    } catch {
      return false;
    }
  }

  async getSize(key: string): Promise<number | null> {
    try {
      const entry = await stat(this.resolvePath(key));
      return entry.isFile() ? entry.size : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async getPublicUrl(key: string): Promise<string> {
    return `${this.publicBaseUrl}/${key.replace(/^\/+/, '')}`;
  }

  async getSignedUploadUrl(input: SignedUploadInput): Promise<SignedUpload> {
    // Local dev has no real presigning: point the browser at the API's
    // `/local-upload/<key>` proxy. Each path segment is encoded so keys with
    // unusual characters survive the round-trip; the proxy re-decodes them.
    const encodedKey = input.key
      .replace(/^\/+/, '')
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return {
      url: `${this.uploadBaseUrl}/${encodedKey}`,
      method: 'PUT',
      credentials: 'include',
      headers: input.contentType ? { 'content-type': input.contentType } : undefined,
    };
  }
}

/** Best-effort origin extraction; falls back to the input on parse failure. */
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}
