import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createStorageFromEnv, type StorageAdapter } from '@viewmark/storage';

export const STORAGE = Symbol('STORAGE');

@Global()
@Module({
  providers: [
    {
      provide: STORAGE,
      inject: [ConfigService],
      useFactory: (config: ConfigService): StorageAdapter =>
        createStorageFromEnv({
          STORAGE_PROVIDER: config.get<string>('STORAGE_PROVIDER'),
          LOCAL_STORAGE_DIR: config.get<string>('LOCAL_STORAGE_DIR'),
          LOCAL_STORAGE_PUBLIC_URL: config.get<string>('LOCAL_STORAGE_PUBLIC_URL'),
          LOCAL_STORAGE_UPLOAD_URL: config.get<string>('LOCAL_STORAGE_UPLOAD_URL'),
          S3_ENDPOINT: config.get<string>('S3_ENDPOINT'),
          S3_REGION: config.get<string>('S3_REGION'),
          S3_ACCESS_KEY_ID: config.get<string>('S3_ACCESS_KEY_ID'),
          S3_SECRET_ACCESS_KEY: config.get<string>('S3_SECRET_ACCESS_KEY'),
          S3_BUCKET: config.get<string>('S3_BUCKET'),
          S3_FORCE_PATH_STYLE: config.get<string>('S3_FORCE_PATH_STYLE'),
          S3_PUBLIC_BASE_URL: config.get<string>('S3_PUBLIC_BASE_URL'),
          S3_UPLOAD_PUBLIC_ENDPOINT: config.get<string>('S3_UPLOAD_PUBLIC_ENDPOINT'),
        }),
    },
  ],
  exports: [STORAGE],
})
export class StorageModule {}
