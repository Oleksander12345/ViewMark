import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type {
  InitUploadResponseDto,
  ModelVersionDto,
  PaginatedModelVersionsDto,
} from '@viewmark/contracts';
import type {
  ConversionProvider,
  InitUploadInput,
  ModelSourceFormat,
  ModelVersionStatus,
} from '@viewmark/shared';

import { FilesService, type UploadedModelFile } from '../files/files.service';
import {
  normalizePagination,
  toPaginatedResponse,
  type PaginationInput,
} from '../../common/pagination';
import { PrismaService } from '../prisma/prisma.service';
import { ProcessingService } from '../processing/processing.service';
import { ProjectsService } from '../projects/projects.service';
import { UploadVersionsRepository } from './upload-versions.repository';

@Injectable()
export class ModelVersionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly processing: ProcessingService,
    private readonly projects: ProjectsService,
    private readonly uploads: UploadVersionsRepository,
  ) {}

  async listByProject(workspaceId: string, projectId: string): Promise<ModelVersionDto[]> {
    await this.projects.get(workspaceId, projectId);
    const rows = await this.prisma.modelVersion.findMany({
      where: { projectId },
      orderBy: { version: 'desc' },
    });
    return rows.map(toDto);
  }

  async listByProjectPaginated(
    workspaceId: string,
    projectId: string,
    input: PaginationInput,
  ): Promise<PaginatedModelVersionsDto> {
    await this.projects.get(workspaceId, projectId);
    const page = normalizePagination(input, { defaultLimit: 20, maxLimit: 100 });
    const rows = await this.prisma.modelVersion.findMany({
      where: { projectId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: page.offset,
      take: page.take,
    });
    return toPaginatedResponse(rows.map(toDto), page);
  }

  async getById(modelVersionId: string): Promise<ModelVersionDto> {
    const row = await this.prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
    if (!row) throw new NotFoundException('Model version not found');
    return toDto(row);
  }

  async getStatus(modelVersionId: string): Promise<{
    status: ModelVersionStatus;
    errorMessage: string | null;
  }> {
    const row = await this.prisma.modelVersion.findUnique({
      where: { id: modelVersionId },
      select: { status: true, errorMessage: true },
    });
    if (!row) throw new NotFoundException('Model version not found');
    return row as { status: ModelVersionStatus; errorMessage: string | null };
  }

  async upload(
    workspaceId: string,
    projectId: string,
    file: UploadedModelFile,
    actorId?: string,
  ): Promise<ModelVersionDto> {
    const project = await this.projects.get(workspaceId, projectId);
    const { sourceFormat, extension } = this.files.validateModelUpload(file);

    const updated = await this.uploads.reserve(project.id, sourceFormat, extension, file);
    await this.files.storeOriginal(updated.originalKey, file);

    await this.processing.enqueueForModelVersion(
      updated.id,
      sourceFormat as ModelSourceFormat,
      actorId,
    );

    // Re-read to surface the latest status the enqueue step set (QUEUED).
    const final = await this.prisma.modelVersion.findUnique({ where: { id: updated.id } });
    return toDto(final ?? updated);
  }

  /**
   * Phase 1 of the direct-to-storage upload. Validates the file metadata,
   * creates the ModelVersion row in `UPLOADING`, and returns a presigned
   * upload instruction. NO bytes touch the API process — the browser PUTs
   * them straight to storage, then calls `completeUpload`.
   */
  async initUpload(
    workspaceId: string,
    projectId: string,
    input: InitUploadInput,
  ): Promise<InitUploadResponseDto> {
    // Backpressure: refuse to start a new upload when the processing queues are
    // saturated, so we never accumulate uploaded-but-stuck files. The client
    // pauses on 429 and retries once the gate reopens.
    await this.processing.assertCapacityAvailable();
    const project = await this.projects.get(workspaceId, projectId);
    const file = {
      originalName: input.fileName,
      size: input.size,
      mimeType: input.contentType,
    };
    const { sourceFormat, extension } = this.files.validateModelUpload(file);
    const updated = await this.uploads.reserve(project.id, sourceFormat, extension, file);

    const upload = await this.files.getSignedUploadUrl(updated.originalKey, input.contentType);
    return { modelVersion: toDto(updated), upload };
  }

  /**
   * Phase 2 of the direct-to-storage upload. Confirms the bytes actually
   * landed in storage, then enqueues processing. Idempotent: re-calling
   * after the version has already left `UPLOADING` is a no-op that returns
   * the current state.
   */
  async completeUpload(
    workspaceId: string,
    projectId: string,
    modelVersionId: string,
    actorId?: string,
  ): Promise<ModelVersionDto> {
    const project = await this.projects.get(workspaceId, projectId);
    const mv = await this.prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
    if (!mv || mv.projectId !== project.id) {
      throw new NotFoundException('Model version not found');
    }

    // Already completed (QUEUED/CONVERTING/READY/...) — don't double-enqueue.
    if (mv.status !== 'UPLOADING') {
      return toDto(mv);
    }

    const storedSize = await this.files.getUploadedSize(mv.originalKey);
    if (storedSize === null) {
      throw new BadRequestException(
        'Uploaded file was not found in storage. The upload may have failed — please retry.',
      );
    }

    if (storedSize !== mv.originalSize) {
      throw new BadRequestException(
        'The uploaded file size does not match the reserved size. Retry the upload.',
      );
    }

    // `.zip` is ambiguous at init time (extension → MAX_ARCHIVE). Now that the
    // bytes are in storage, peek at the ZIP central directory and reclassify:
    // a glTF bundle goes to model-processing (no 3ds Max host involved), an
    // OBJ bundle goes to DCC conversion, and archives without a scene fail here.
    let sourceFormat = mv.sourceFormat as ModelSourceFormat;
    if (sourceFormat === 'MAX_ARCHIVE') {
      const kind = await this.files.classifyUploadedArchive(mv.originalKey);
      if (kind === 'gltf' || kind === 'obj') {
        sourceFormat = kind === 'gltf' ? 'GLTF_ARCHIVE' : 'OBJ_ARCHIVE';
        await this.prisma.modelVersion.update({
          where: { id: mv.id },
          data: { sourceFormat },
        });
      } else if (kind === 'unknown') {
        const message =
          'Archive contains neither a .max scene, .gltf/.glb bundle, nor .obj bundle. ' +
          'Pack one scene file (plus its materials/textures) per .zip.';
        await this.prisma.modelVersion.update({
          where: { id: mv.id },
          data: { status: 'FAILED', errorMessage: message },
        });
        throw new BadRequestException(message);
      }
    }

    await this.processing.assertCapacityAvailable();
    await this.processing.enqueueForModelVersion(mv.id, sourceFormat, actorId);

    const final = await this.prisma.modelVersion.findUnique({ where: { id: mv.id } });
    return toDto(final ?? mv);
  }

  async reprocess(modelVersionId: string): Promise<{ processingJobId: string }> {
    await this.processing.assertCapacityAvailable();
    const mv = await this.prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
    if (!mv) throw new NotFoundException('Model version not found');

    // Reset transient state before re-enqueueing.
    await this.prisma.modelVersion.update({
      where: { id: modelVersionId },
      data: {
        status: 'QUEUED',
        errorMessage: null,
        conversionFinishedAt: null,
      },
    });

    const { processingJobId } = await this.processing.enqueueForModelVersion(
      modelVersionId,
      mv.sourceFormat as ModelSourceFormat,
    );
    return { processingJobId };
  }
}

type ModelVersionRow = {
  id: string;
  projectId: string;
  version: number;
  status: ModelVersionStatus;
  sourceFormat: ModelSourceFormat;
  originalFileName: string;
  originalSize: number;
  errorMessage: string | null;
  conversionProvider: ConversionProvider | null;
  conversionStartedAt: Date | null;
  conversionFinishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function toDto(row: ModelVersionRow): ModelVersionDto {
  return {
    id: row.id,
    projectId: row.projectId,
    version: row.version,
    status: row.status,
    sourceFormat: row.sourceFormat,
    originalFileName: row.originalFileName,
    originalSize: row.originalSize,
    errorMessage: row.errorMessage,
    conversionProvider: row.conversionProvider,
    conversionStartedAt: row.conversionStartedAt?.toISOString() ?? null,
    conversionFinishedAt: row.conversionFinishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
