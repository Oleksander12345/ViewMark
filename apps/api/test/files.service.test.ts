import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FilesService } from '../src/modules/files/files.service';

/**
 * FilesService.validateModelUpload is the API's first line of defence
 * for upload extension + size + env-gate. Each branch is tested so a
 * future refactor can't silently re-open `.zip` for anonymous uploads
 * or drop the size cap.
 */
function makeService(): FilesService {
  // FilesService only uses `storage` for `storeOriginal` / `getSignedUploadUrl`,
  // which validation doesn't call.
  return new FilesService(undefined as never);
}

describe('FilesService.getUploadedSize', () => {
  it('distinguishes a missing upload from unavailable storage', async () => {
    const getSize = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('storage unavailable'));
    const service = new FilesService({ getSize } as never);

    await expect(service.getUploadedSize('upload')).resolves.toBeNull();
    await expect(service.getUploadedSize('upload')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

describe('FilesService.validateModelUpload', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    delete process.env.ENABLE_MAX_ARCHIVE_UPLOAD;
    delete process.env.MAX_ARCHIVE_UPLOAD_BYTES;
    delete process.env.MAX_MODEL_UPLOAD_BYTES;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('accepts a .glb under the single-file cap', () => {
    const svc = makeService();
    const r = svc.validateModelUpload({ originalName: 'cube.glb', size: 1024 });
    expect(r).toEqual({ sourceFormat: 'GLB', extension: '.glb' });
  });

  it('accepts a .max under the single-file cap', () => {
    const svc = makeService();
    const r = svc.validateModelUpload({ originalName: 'room.max', size: 1024 });
    expect(r).toEqual({ sourceFormat: 'MAX', extension: '.max' });
  });

  it('accepts .zip by default as an archive upload candidate', () => {
    const svc = makeService();
    const r = svc.validateModelUpload({ originalName: 'scene.zip', size: 1024 });
    expect(r).toEqual({ sourceFormat: 'MAX_ARCHIVE', extension: '.zip' });
  });

  it('rejects .rar and .7z with a "re-pack as .zip" message', () => {
    process.env.ENABLE_MAX_ARCHIVE_UPLOAD = 'true';
    const svc = makeService();
    expect(() => svc.validateModelUpload({ originalName: 'scene.rar', size: 1024 })).toThrow(
      /Re-pack as \.zip/,
    );
    expect(() => svc.validateModelUpload({ originalName: 'scene.7z', size: 1024 })).toThrow(
      /Re-pack as \.zip/,
    );
  });

  it('accepts a 2-5 GB .max under the 5 GB default single-file cap', () => {
    const svc = makeService();
    const fourGb = 4 * 1024 ** 3;
    const r = svc.validateModelUpload({ originalName: 'big.max', size: fourGb });
    expect(r).toEqual({ sourceFormat: 'MAX', extension: '.max' });
  });

  it('enforces the 5 GB default single-file cap for .max', () => {
    const svc = makeService();
    const tooBig = 6 * 1024 ** 3; // 6 GB > 5 GB default
    expect(() => svc.validateModelUpload({ originalName: 'huge.max', size: tooBig })).toThrow(
      /too large/i,
    );
  });

  it('MAX_MODEL_UPLOAD_BYTES overrides the default both ways', () => {
    const svc = makeService();
    // Lower than the 5 GB default: a 4 GB .max now rejected.
    process.env.MAX_MODEL_UPLOAD_BYTES = String(2 * 1024 ** 3);
    expect(() => svc.validateModelUpload({ originalName: 'big.max', size: 4 * 1024 ** 3 })).toThrow(
      /too large/i,
    );
    // Higher than the default: an 8 GB .max accepted (for a future multipart path).
    process.env.MAX_MODEL_UPLOAD_BYTES = String(10 * 1024 ** 3);
    const r = svc.validateModelUpload({ originalName: 'huge.max', size: 8 * 1024 ** 3 });
    expect(r.sourceFormat).toBe('MAX');
  });

  it('clamps MAX_MODEL_UPLOAD_BYTES to the 50 GB ceiling', () => {
    process.env.MAX_MODEL_UPLOAD_BYTES = String(999 * 1024 ** 3); // absurd
    const svc = makeService();
    const overCeiling = 60 * 1024 ** 3; // 60 GB > 50 GB ceiling
    expect(() =>
      svc.validateModelUpload({ originalName: 'absurd.max', size: overCeiling }),
    ).toThrow(/too large/i);
  });

  it('falls back to the 5 GB default when MAX_MODEL_UPLOAD_BYTES is garbage', () => {
    process.env.MAX_MODEL_UPLOAD_BYTES = 'not-a-number';
    const svc = makeService();
    const tooBig = 6 * 1024 ** 3; // 6 GB > 5 GB default
    expect(() => svc.validateModelUpload({ originalName: 'huge.max', size: tooBig })).toThrow(
      /too large/i,
    );
  });

  it('enforces the archive cap independently of the single-file cap', () => {
    // Single-file path: a 7 GB .max is rejected (5 GB default).
    // Archive path with the cap raised to 10 GB: a 7 GB .zip is accepted.
    process.env.ENABLE_MAX_ARCHIVE_UPLOAD = 'true';
    process.env.MAX_ARCHIVE_UPLOAD_BYTES = String(10 * 1024 ** 3);
    const svc = makeService();
    const sevenGb = 7 * 1024 ** 3;
    expect(() => svc.validateModelUpload({ originalName: 'big.max', size: sevenGb })).toThrow(
      /too large/i,
    );
    const r = svc.validateModelUpload({ originalName: 'big.zip', size: sevenGb });
    expect(r.sourceFormat).toBe('MAX_ARCHIVE');
  });

  it('rejects .fbx as "coming soon"', () => {
    const svc = makeService();
    expect(() => svc.validateModelUpload({ originalName: 'scene.fbx', size: 1024 })).toThrow(
      /coming soon/,
    );
  });

  it('rejects an unknown extension', () => {
    const svc = makeService();
    expect(() => svc.validateModelUpload({ originalName: 'scene.txt', size: 1024 })).toThrow(
      /Unsupported/,
    );
  });
});
