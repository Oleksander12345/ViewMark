import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@viewmark/db';
import type { ModelSourceFormat } from '@viewmark/shared';

import { FilesService, type ModelUploadMetadata } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';

const MAX_RESERVATION_ATTEMPTS = 8;

@Injectable()
export class UploadVersionsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
  ) {}

  async findPendingUpload(
    key: string,
    workspaceId: string,
  ): Promise<{ originalSize: number } | null> {
    return this.prisma.modelVersion.findFirst({
      where: { originalKey: key, status: 'UPLOADING', project: { workspaceId } },
      select: { originalSize: true },
    });
  }

  async reserve(
    projectId: string,
    sourceFormat: ModelSourceFormat,
    extension: string,
    file: ModelUploadMetadata,
  ) {
    for (let attempt = 0; attempt < MAX_RESERVATION_ATTEMPTS; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const latest = await tx.modelVersion.findFirst({
            where: { projectId },
            orderBy: { version: 'desc' },
            select: { version: true },
          });
          const created = await tx.modelVersion.create({
            data: {
              projectId,
              version: (latest?.version ?? 0) + 1,
              sourceFormat,
              status: 'UPLOADING',
              originalKey: '',
              originalFileName: file.originalName,
              originalSize: file.size,
            },
          });
          return tx.modelVersion.update({
            where: { id: created.id },
            data: { originalKey: this.files.buildOriginalKey(projectId, created.id, extension) },
          });
        });
      } catch (error) {
        // The unique constraint serializes competing version allocations.
        // Retry the read as well as the insert, outside the failed transaction.
        if (!isVersionConflict(error)) throw error;
      }
    }
    throw new ConflictException('Another upload is reserving a version. Retry the upload.');
  }
}

function isVersionConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return false;
  }
  const target = error.meta?.target;
  return Array.isArray(target) && target.includes('projectId') && target.includes('version');
}
