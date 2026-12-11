import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { initUploadSchema, MAX_MODEL_UPLOAD_BYTES, type InitUploadInput } from '@viewmark/shared';

import { ZodValidationPipe } from '../../common/zod.pipe';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { WorkspaceAccessService } from '../auth/workspace-access.service';
import { ModelVersionsService } from './model-versions.service';

type MulterFile = {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
};

@Controller()
@UseGuards(AuthGuard)
export class ModelVersionsController {
  constructor(
    private readonly modelVersions: ModelVersionsService,
    private readonly auth: CurrentUserService,
    private readonly access: WorkspaceAccessService,
  ) {}

  @Get('projects/:projectId/model-versions')
  async listByProject(@Param('projectId') projectId: string) {
    const { workspaceId } = await this.auth.resolve();
    return this.modelVersions.listByProject(workspaceId, projectId);
  }

  @Get('projects/:projectId/model-versions/page')
  async listByProjectPaginated(
    @Param('projectId') projectId: string,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ) {
    const { workspaceId } = await this.auth.resolve();
    return this.modelVersions.listByProjectPaginated(workspaceId, projectId, { limit, offset });
  }

  /**
   * Phase 1 of a direct-to-storage upload: validate metadata and return a
   * presigned PUT instruction. The browser uploads the bytes itself, then
   * calls the `complete` route below.
   */
  @Post('projects/:projectId/model-versions/init')
  async initUpload(
    @Param('projectId') projectId: string,
    @Body(new ZodValidationPipe(initUploadSchema)) body: InitUploadInput,
  ) {
    const { workspaceId } = await this.auth.resolve();
    return this.modelVersions.initUpload(workspaceId, projectId, body);
  }

  /**
   * Phase 2 of a direct-to-storage upload: confirm the bytes landed and
   * enqueue processing.
   */
  @Post('projects/:projectId/model-versions/:modelVersionId/complete')
  async completeUpload(
    @Param('projectId') projectId: string,
    @Param('modelVersionId') modelVersionId: string,
  ) {
    const { workspaceId, userId } = await this.auth.resolve();
    return this.modelVersions.completeUpload(workspaceId, projectId, modelVersionId, userId);
  }

  @Post('projects/:projectId/model-versions/upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_MODEL_UPLOAD_BYTES },
    }),
  )
  async upload(
    @Param('projectId') projectId: string,
    @UploadedFile() file: MulterFile | undefined,
  ) {
    if (!file) throw new BadRequestException('Missing file upload (field "file")');
    const { workspaceId, userId } = await this.auth.resolve();
    return this.modelVersions.upload(
      workspaceId,
      projectId,
      {
        buffer: file.buffer,
        originalName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
      },
      userId,
    );
  }

  @Get('model-versions/:modelVersionId')
  async getOne(@Param('modelVersionId') modelVersionId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.modelVersions.getById(modelVersionId);
  }

  @Get('model-versions/:modelVersionId/status')
  async getStatus(@Param('modelVersionId') modelVersionId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.modelVersions.getStatus(modelVersionId);
  }
}
