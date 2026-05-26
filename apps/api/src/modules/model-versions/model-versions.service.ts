import { Injectable, NotFoundException } from '@nestjs/common';
import type { ModelVersionDto } from '@viewmark/contracts';
import type {
  ConversionProvider,
  ModelSourceFormat,
  ModelVersionStatus,
} from '@viewmark/shared';

import { FilesService, type UploadedModelFile } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProcessingService } from '../processing/processing.service';
import { ProjectsService } from '../projects/projects.service';

@Injectable()
export class ModelVersionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly processing: ProcessingService,
    private readonly projects: ProjectsService,
  ) {}

  async listByProject(workspaceId: string, projectId: string): Promise<ModelVersionDto[]> {
    await this.projects.get(workspaceId, projectId);
    const rows = await this.prisma.modelVersion.findMany({
      where: { projectId },
      orderBy: { version: 'desc' },
    });
    return rows.map(toDto);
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
  ): Promise<ModelVersionDto> {
    const project = await this.projects.get(workspaceId, projectId);
    const { sourceFormat, extension } = this.files.validateModelUpload(file);

    const latest = await this.prisma.modelVersion.findFirst({
      where: { projectId: project.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const nextVersion = (latest?.version ?? 0) + 1;

    // 1) Create the row first so we have an id for the storage key.
    const created = await this.prisma.modelVersion.create({
      data: {
        projectId: project.id,
        version: nextVersion,
        sourceFormat: sourceFormat as ModelSourceFormat,
        status: 'UPLOADING',
        originalKey: '',
        originalFileName: file.originalName,
        originalSize: file.size,
      },
    });

    // 2) Stream bytes into storage.
    const key = this.files.buildOriginalKey(project.id, created.id, extension);
    await this.files.storeOriginal(key, file);

    // 3) Persist the storage key, flip status — enqueue will move it to QUEUED.
    const updated = await this.prisma.modelVersion.update({
      where: { id: created.id },
      data: { originalKey: key },
    });

    await this.processing.enqueueForModelVersion(updated.id, sourceFormat as ModelSourceFormat);

    // Re-read to surface the latest status the enqueue step set (QUEUED).
    const final = await this.prisma.modelVersion.findUnique({ where: { id: updated.id } });
    return toDto(final ?? updated);
  }

  async reprocess(modelVersionId: string): Promise<{ processingJobId: string }> {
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
