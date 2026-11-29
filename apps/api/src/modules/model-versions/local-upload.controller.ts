import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Inject,
  NotFoundException,
  PayloadTooLargeException,
  Put,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { LocalStorageAdapter, UploadSizeLimitError, type StorageAdapter } from '@viewmark/storage';
import { PassThrough } from 'node:stream';

import { LOCAL_UPLOAD_PREFIX } from '../../common/body-parsers';
import { AuthGuard, type RequestWithUser } from '../auth/auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE } from '../storage/storage.module';

/**
 * Dev-only streaming proxy that backs the local storage adapter's
 * presigned-upload URLs. In S3/MinIO mode the browser PUTs straight to the
 * bucket and never hits this route; in local mode the adapter points the
 * browser here so bytes still bypass the multipart/in-memory path.
 *
 * A session may write only to a pending reservation in its active workspace.
 */
@Controller()
export class LocalUploadController {
  constructor(
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    private readonly prisma: PrismaService,
    private readonly auth: AuthGuard,
  ) {}

  @Put('local-upload/*')
  async upload(@Req() req: RequestWithUser): Promise<{ ok: true; key: string; size: number }> {
    // This proxy only makes sense for the local filesystem adapter.
    if (!(this.storage instanceof LocalStorageAdapter)) {
      throw new NotFoundException('Direct upload proxy is only available in local storage mode');
    }

    const session = await this.auth.tryResolve(req);
    if (!session) throw new UnauthorizedException('Authentication required.');

    const key = extractKey(req.path);
    if (!key) {
      throw new BadRequestException('Missing storage key in upload path');
    }

    const workspaceId = session.activeWorkspaceId;
    if (!workspaceId) throw new ForbiddenException('No active workspace');

    const mv = await this.prisma.modelVersion.findFirst({
      where: { originalKey: key, status: 'UPLOADING', project: { workspaceId } },
      select: { originalSize: true },
    });
    if (!mv) {
      throw new ForbiddenException('No pending upload matches this key');
    }

    const contentLength = Number(req.headers['content-length']);
    if (contentLength > mv.originalSize) {
      throw new PayloadTooLargeException('Upload exceeds its reserved size');
    }

    // Keep the HTTP socket open for the status response when the storage
    // pipeline rejects a chunk. Forward client disconnects to that pipeline.
    const body = new PassThrough();
    const abort = () => body.destroy(new Error('Upload request aborted'));
    // The adapter may be awaiting directory creation before attaching pipeline listeners.
    body.on('error', () => {});
    req.once('aborted', abort);
    if (req.destroyed) abort();
    else req.pipe(body);

    try {
      const result = await this.storage.putBounded(key, body, mv.originalSize);
      return { ok: true, ...result };
    } catch (error) {
      if (error instanceof UploadSizeLimitError) {
        throw new PayloadTooLargeException(error.message);
      }
      throw error;
    } finally {
      req.off('aborted', abort);
      req.unpipe(body);
      body.destroy();
    }
  }
}

/**
 * Reconstruct the storage key from the request path. The local adapter
 * percent-encodes each path segment, so we decode them individually.
 */
function extractKey(path: string): string | null {
  if (!path.startsWith(LOCAL_UPLOAD_PREFIX)) return null;
  const encoded = path.slice(LOCAL_UPLOAD_PREFIX.length);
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
