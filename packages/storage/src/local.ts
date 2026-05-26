import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

import type { PutObjectInput, StorageAdapter, StorageObject } from './types';

export type LocalStorageOptions = {
  /** Absolute path where files are stored. */
  baseDir: string;
  /** Base URL the web app can use to fetch files (must serve baseDir). */
  publicBaseUrl: string;
};

/**
 * Filesystem-backed storage adapter. Intended for local dev only.
 * For prod use the S3 adapter.
 */
export class LocalStorageAdapter implements StorageAdapter {
  private readonly baseDir: string;
  private readonly publicBaseUrl: string;

  constructor(opts: LocalStorageOptions) {
    this.baseDir = resolve(opts.baseDir);
    this.publicBaseUrl = opts.publicBaseUrl.replace(/\/$/, '');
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

  async get(
    key: string,
  ): Promise<{ body: Readable; size: number; contentType?: string }> {
    const fullPath = this.resolvePath(key);
    const s = await stat(fullPath);
    return { body: createReadStream(fullPath), size: s.size };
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

  async getPublicUrl(key: string): Promise<string> {
    return `${this.publicBaseUrl}/${key.replace(/^\/+/, '')}`;
  }
}
