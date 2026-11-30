import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'node:stream';

import type {
  PutObjectInput,
  SignedUpload,
  SignedUploadInput,
  StorageAdapter,
  StorageObject,
} from './types';

export type S3StorageOptions = {
  endpoint?: string;
  /** Public endpoint embedded in browser-facing presigned upload URLs. */
  uploadEndpoint?: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Use path-style addressing (required for MinIO). */
  forcePathStyle?: boolean;
  /**
   * Public base URL used to serve objects. When provided, getPublicUrl returns
   * an unsigned URL. Useful if the bucket is publicly readable (e.g. MinIO
   * with anonymous download).
   */
  publicBaseUrl?: string;
};

/**
 * S3-compatible storage adapter (AWS S3, MinIO, Cloudflare R2, etc).
 */
export class S3StorageAdapter implements StorageAdapter {
  private readonly client: S3Client;
  private readonly uploadClient: S3Client;
  private readonly bucket: string;
  private readonly publicBaseUrl?: string;

  constructor(opts: S3StorageOptions) {
    const createClient = (endpoint: string | undefined) =>
      new S3Client({
        region: opts.region,
        endpoint,
        forcePathStyle: opts.forcePathStyle,
        credentials: {
          accessKeyId: opts.accessKeyId,
          secretAccessKey: opts.secretAccessKey,
        },
      });
    this.client = createClient(opts.endpoint);
    // Docker services use an internal hostname, while a browser needs a host
    // reachable from the machine running it. A distinct signer preserves both.
    this.uploadClient = opts.uploadEndpoint ? createClient(opts.uploadEndpoint) : this.client;
    this.bucket = opts.bucket;
    this.publicBaseUrl = opts.publicBaseUrl?.replace(/\/$/, '');
  }

  async put(input: PutObjectInput): Promise<StorageObject> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: input.key,
        Body: input.body as Buffer | Readable,
        ContentType: input.contentType,
        ContentLength: input.size,
      }),
    );
    return { key: input.key, size: input.size ?? 0 };
  }

  async get(key: string): Promise<{ body: Readable; size: number; contentType?: string }> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return {
      body: res.Body as Readable,
      size: Number(res.ContentLength ?? 0),
      contentType: res.ContentType,
    };
  }

  async getRange(key: string, start: number, length: number): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Range: `bytes=${start}-${start + length - 1}`,
      }),
    );
    const chunks: Buffer[] = [];
    for await (const chunk of res.Body as Readable) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }

  async getSize(key: string): Promise<number | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      if (result.ContentLength === undefined)
        throw new Error('Storage did not report object size.');
      return result.ContentLength;
    } catch (error) {
      if (
        (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 404
      ) {
        return null;
      }
      throw error;
    }
  }

  async getPublicUrl(key: string, opts?: { expiresInSeconds?: number }): Promise<string> {
    if (this.publicBaseUrl) {
      return `${this.publicBaseUrl}/${key.replace(/^\/+/, '')}`;
    }
    const expiresIn = opts?.expiresInSeconds ?? 60 * 60; // 1h default
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn,
    });
  }

  async getSignedUploadUrl(input: SignedUploadInput): Promise<SignedUpload> {
    const expiresIn = input.expiresInSeconds ?? 60 * 30; // 30 min default
    // ContentType is bound into the signature: the browser MUST send the same
    // header on its PUT, so we echo it back via `headers`.
    const url = await getSignedUrl(
      this.uploadClient,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: input.key,
        ContentType: input.contentType,
      }),
      { expiresIn },
    );
    return {
      url,
      method: 'PUT',
      headers: input.contentType ? { 'content-type': input.contentType } : undefined,
    };
  }
}
