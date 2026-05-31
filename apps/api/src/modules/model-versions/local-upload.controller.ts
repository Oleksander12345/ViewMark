import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Inject,
  NotFoundException,
  Put,
  Req,
} from '@nestjs/common';
import { LocalStorageAdapter, type StorageAdapter } from '@viewmark/storage';
import type { Request } from 'express';

import { PrismaService } from '../prisma/prisma.service';
import { STORAGE } from '../storage/storage.module';

const ROUTE_PREFIX = '/local-upload/';

/**
 * Dev-only streaming proxy that backs the local storage adapter's
 * presigned-upload URLs. In S3/MinIO mode the browser PUTs straight to the
 * bucket and never hits this route; in local mode the adapter points the
 * browser here so bytes still bypass the multipart/in-memory path.
 *
 * Security: writes are only accepted for a key that matches a ModelVersion
 * currently in `UPLOADING` — i.e. one that a prior `init` call legitimately
 * created. There is no blind write-anywhere surface.
 */
@Controller()
export class LocalUploadController {
  constructor(
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    private readonly prisma: PrismaService,
  ) {}

  @Put('local-upload/*')
  async upload(@Req() req: Request): Promise<{ ok: true; key: string; size: number }> {
    // This proxy only makes sense for the local filesystem adapter.
    if (!(this.storage instanceof LocalStorageAdapter)) {
      throw new NotFoundException('Direct upload proxy is only available in local storage mode');
    }

    const key = extractKey(req.path);
    if (!key) {
      throw new BadRequestException('Missing storage key in upload path');
    }

    // Only allow writing to a key that an init call legitimately reserved.
    const mv = await this.prisma.modelVersion.findFirst({
      where: { originalKey: key, status: 'UPLOADING' },
      select: { id: true },
    });
    if (!mv) {
      throw new ForbiddenException('No pending upload matches this key');
    }

    const contentLength = Number(req.headers['content-length']);
    const result = await this.storage.put({
      key,
      body: req, // raw request stream — never buffered in memory
      contentType: req.headers['content-type'],
      size: Number.isFinite(contentLength) ? contentLength : undefined,
    });

    return { ok: true, key: result.key, size: result.size };
  }
}

/**
 * Reconstruct the storage key from the request path. The local adapter
 * percent-encodes each path segment, so we decode them individually.
 */
function extractKey(path: string): string | null {
  const idx = path.indexOf(ROUTE_PREFIX);
  if (idx === -1) return null;
  const encoded = path.slice(idx + ROUTE_PREFIX.length);
  if (!encoded) return null;
  return encoded
    .split('/')
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join('/');
}
