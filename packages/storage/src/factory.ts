import { LocalStorageAdapter } from './local';
import { S3StorageAdapter } from './s3';
import type { StorageAdapter, StorageProvider } from './types';

export type StorageEnv = {
  STORAGE_PROVIDER?: string;

  // local
  LOCAL_STORAGE_DIR?: string;
  LOCAL_STORAGE_PUBLIC_URL?: string;
  LOCAL_STORAGE_UPLOAD_URL?: string;

  // s3
  S3_ENDPOINT?: string;
  S3_REGION?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  S3_BUCKET?: string;
  S3_FORCE_PATH_STYLE?: string;
  S3_PUBLIC_BASE_URL?: string;
  S3_UPLOAD_PUBLIC_ENDPOINT?: string;
};

export function createStorageFromEnv(env: StorageEnv): StorageAdapter {
  const provider = (env.STORAGE_PROVIDER ?? 'local') as StorageProvider;

  if (provider === 's3') {
    const missing = ['S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_BUCKET'].filter(
      (k) => !env[k as keyof StorageEnv],
    );
    if (missing.length) {
      throw new Error(`Missing S3 env vars: ${missing.join(', ')}`);
    }
    return new S3StorageAdapter({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION!,
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
      bucket: env.S3_BUCKET!,
      forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
      publicBaseUrl: env.S3_PUBLIC_BASE_URL,
      uploadEndpoint: env.S3_UPLOAD_PUBLIC_ENDPOINT,
    });
  }

  return new LocalStorageAdapter({
    baseDir: env.LOCAL_STORAGE_DIR ?? './.storage',
    publicBaseUrl: env.LOCAL_STORAGE_PUBLIC_URL ?? 'http://localhost:4000/storage',
    uploadBaseUrl: env.LOCAL_STORAGE_UPLOAD_URL,
  });
}
