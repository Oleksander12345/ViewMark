import { BadRequestException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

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

  it('rejects .zip when ENABLE_MAX_ARCHIVE_UPLOAD is unset', () => {
    const svc = makeService();
    expect(() =>
      svc.validateModelUpload({ originalName: 'scene.zip', size: 1024 }),
    ).toThrow(BadRequestException);
    expect(() =>
      svc.validateModelUpload({ originalName: 'scene.zip', size: 1024 }),
    ).toThrow(/not enabled/);
  });

  it('accepts .zip when ENABLE_MAX_ARCHIVE_UPLOAD=true', () => {
    process.env.ENABLE_MAX_ARCHIVE_UPLOAD = 'true';
    const svc = makeService();
    const r = svc.validateModelUpload({ originalName: 'scene.zip', size: 1024 });
    expect(r).toEqual({ sourceFormat: 'MAX_ARCHIVE', extension: '.zip' });
  });

  it('rejects .rar with a "re-pack as .zip" message even when archive uploads are on', () => {
    process.env.ENABLE_MAX_ARCHIVE_UPLOAD = 'true';
    const svc = makeService();
    expect(() =>
      svc.validateModelUpload({ originalName: 'scene.rar', size: 1024 }),
    ).toThrow(/Re-pack as \.zip/);
  });

  it('rejects .7z the same way', () => {
    process.env.ENABLE_MAX_ARCHIVE_UPLOAD = 'true';
    const svc = makeService();
    expect(() =>
      svc.validateModelUpload({ originalName: 'scene.7z', size: 1024 }),
    ).toThrow(/Re-pack as \.zip/);
  });

  it('enforces the single-file cap (1 GB) for .max', () => {
    const svc = makeService();
    const tooBig = 2 * 1024 ** 3;
    expect(() =>
      svc.validateModelUpload({ originalName: 'huge.max', size: tooBig }),
    ).toThrow(/too large/i);
  });

  it('raises the single-file cap when MAX_MODEL_UPLOAD_BYTES is set (2-5 GB north-star)', () => {
    process.env.MAX_MODEL_UPLOAD_BYTES = String(3 * 1024 ** 3); // 3 GB
    const svc = makeService();
    const twoGb = 2 * 1024 ** 3;
    const r = svc.validateModelUpload({ originalName: 'big.max', size: twoGb });
    expect(r).toEqual({ sourceFormat: 'MAX', extension: '.max' });
  });

  it('clamps MAX_MODEL_UPLOAD_BYTES to the 50 GB ceiling', () => {
    process.env.MAX_MODEL_UPLOAD_BYTES = String(999 * 1024 ** 3); // absurd
    const svc = makeService();
    const overCeiling = 60 * 1024 ** 3; // 60 GB > 50 GB ceiling
    expect(() =>
      svc.validateModelUpload({ originalName: 'absurd.max', size: overCeiling }),
    ).toThrow(/too large/i);
  });

  it('falls back to the 1 GB default when MAX_MODEL_UPLOAD_BYTES is garbage', () => {
    process.env.MAX_MODEL_UPLOAD_BYTES = 'not-a-number';
    const svc = makeService();
    const twoGb = 2 * 1024 ** 3;
    expect(() =>
      svc.validateModelUpload({ originalName: 'huge.max', size: twoGb }),
    ).toThrow(/too large/i);
  });

  it('enforces the archive cap independently of the single-file cap', () => {
    // Single-file path: a 2 GB .max is rejected.
    // Archive path with default 5 GB cap: a 2 GB .zip is accepted.
    process.env.ENABLE_MAX_ARCHIVE_UPLOAD = 'true';
    const svc = makeService();
    const twoGb = 2 * 1024 ** 3;
    const r = svc.validateModelUpload({ originalName: 'big.zip', size: twoGb });
    expect(r.sourceFormat).toBe('MAX_ARCHIVE');
  });

  it('rejects .fbx as "coming soon"', () => {
    const svc = makeService();
    expect(() =>
      svc.validateModelUpload({ originalName: 'scene.fbx', size: 1024 }),
    ).toThrow(/coming soon/);
  });

  it('rejects an unknown extension', () => {
    const svc = makeService();
    expect(() =>
      svc.validateModelUpload({ originalName: 'scene.txt', size: 1024 }),
    ).toThrow(/Unsupported/);
  });
});
