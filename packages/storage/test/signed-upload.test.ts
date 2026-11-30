import { describe, expect, it } from 'vitest';

import { LocalStorageAdapter } from '../src/local';
import { S3StorageAdapter } from '../src/s3';

describe('LocalStorageAdapter.getSignedUploadUrl', () => {
  it('points at the /local-upload proxy derived from the public origin', async () => {
    const adapter = new LocalStorageAdapter({
      baseDir: '/tmp/vm',
      publicBaseUrl: 'http://localhost:4000/storage',
    });

    const upload = await adapter.getSignedUploadUrl({
      key: 'projects/p1/versions/v1/original.glb',
      contentType: 'model/gltf-binary',
    });

    expect(upload.method).toBe('PUT');
    expect(upload.url).toBe(
      'http://localhost:4000/local-upload/projects/p1/versions/v1/original.glb',
    );
    expect(upload.headers).toEqual({ 'content-type': 'model/gltf-binary' });
  });

  it('honours an explicit uploadBaseUrl, strips trailing slash, omits header when no content-type', async () => {
    const adapter = new LocalStorageAdapter({
      baseDir: '/tmp/vm',
      publicBaseUrl: 'http://example.test/storage',
      uploadBaseUrl: 'http://upload.example.test/up/',
    });

    const upload = await adapter.getSignedUploadUrl({ key: '/a/b.glb' });

    expect(upload.url).toBe('http://upload.example.test/up/a/b.glb');
    expect(upload.headers).toBeUndefined();
  });

  it('percent-encodes each path segment so unusual keys survive the round-trip', async () => {
    const adapter = new LocalStorageAdapter({
      baseDir: '/tmp/vm',
      publicBaseUrl: 'http://localhost:4000/storage',
    });

    const upload = await adapter.getSignedUploadUrl({ key: 'projects/p 1/orig inal.glb' });

    expect(upload.url).toBe('http://localhost:4000/local-upload/projects/p%201/orig%20inal.glb');
  });
});

describe('S3StorageAdapter.getSignedUploadUrl', () => {
  it('returns a presigned PUT url carrying the key, signature, and expiry', async () => {
    const adapter = new S3StorageAdapter({
      region: 'us-east-1',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
      bucket: 'bkt',
      endpoint: 'http://localhost:9000',
      forcePathStyle: true,
    });

    const upload = await adapter.getSignedUploadUrl({
      key: 'projects/p1/versions/v1/original.glb',
      contentType: 'application/octet-stream',
      expiresInSeconds: 600,
    });

    expect(upload.method).toBe('PUT');
    // Path-style addressing puts the bucket in the path.
    expect(upload.url).toContain('/bkt/projects/p1/versions/v1/original.glb');
    expect(upload.url).toContain('X-Amz-Signature=');
    expect(upload.url).toContain('X-Amz-Expires=600');
    expect(upload.headers).toEqual({ 'content-type': 'application/octet-stream' });
  });

  it('uses a browser-reachable endpoint for presigned uploads when configured', async () => {
    const adapter = new S3StorageAdapter({
      region: 'us-east-1',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
      bucket: 'bkt',
      endpoint: 'http://minio:9000',
      uploadEndpoint: 'http://localhost:9000',
      forcePathStyle: true,
    });

    const upload = await adapter.getSignedUploadUrl({ key: 'projects/p1/original.max' });

    expect(upload.url).toMatch(/^http:\/\/localhost:9000\/bkt\/projects\/p1\/original\.max\?/);
    expect(upload.url).not.toContain('minio:9000');
  });
});
