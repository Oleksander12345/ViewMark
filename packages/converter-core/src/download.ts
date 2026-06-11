import { createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

import type { StorageAdapter } from '@viewmark/storage';

/**
 * Stream a stored object to disk. Converters must never hold a multi-GB
 * source in a Buffer next to a conversion process that's already close to
 * its memory ceiling — the source goes straight to the temp dir.
 *
 * Returns the on-disk byte size (callers record it in the attempt context).
 * Throws when the downloaded file is empty — an empty source means a broken
 * upload, and starting a converter on it would only produce a confusing
 * toolchain error.
 */
export async function downloadOriginalToFile(
  storage: StorageAdapter,
  key: string,
  destPath: string,
): Promise<number> {
  const obj = await storage.get(key);
  await pipeline(obj.body, createWriteStream(destPath));
  const { size } = await stat(destPath);
  if (size === 0) {
    throw new Error(`Downloaded source is empty: ${key}`);
  }
  return size;
}
