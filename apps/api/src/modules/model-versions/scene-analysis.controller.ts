import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import type {
  PersistedSceneAnalysisDto,
  SceneAnalysisResponseDto,
} from '@viewmark/contracts';

import { PrismaService } from '../prisma/prisma.service';

/**
 * Dashboard-only endpoint that exposes
 * `ModelVersion.metadata.sceneAnalysis`. Always returns 200 (with
 * `available: false` when the field isn't there) so the dashboard can
 * distinguish "not analyzed yet" from a 4xx caused by an unrelated bug.
 *
 * Never embedded in the public viewer payload — see
 * `ViewerPayloadDto` in `@viewmark/contracts` for the safe surface.
 */
@Controller('model-versions')
export class SceneAnalysisController {
  constructor(private readonly prisma: PrismaService) {}

  @Get(':modelVersionId/scene-analysis')
  async get(
    @Param('modelVersionId') modelVersionId: string,
  ): Promise<SceneAnalysisResponseDto> {
    const mv = await this.prisma.modelVersion.findUnique({
      where: { id: modelVersionId },
      select: { metadata: true },
    });
    if (!mv) throw new NotFoundException('Model version not found');

    const meta = parseObject(mv.metadata);
    const sceneAnalysis = parseSceneAnalysis(meta?.sceneAnalysis);
    const error = parseAnalysisError(meta?.sceneAnalysisError);
    const aiSummaryError = parseAiSummaryError(meta?.aiSummaryError);

    return {
      modelVersionId,
      available: Boolean(sceneAnalysis),
      sceneAnalysis,
      error,
      aiSummaryError,
    };
  }
}

function parseObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function parseSceneAnalysis(raw: unknown): PersistedSceneAnalysisDto | null {
  const obj = parseObject(raw);
  if (!obj) return null;
  if (typeof obj.version !== 'number') return null;
  if (typeof obj.analyzedAt !== 'string') return null;
  if (obj.source !== 'scene-analyzer') return null;
  if (!parseObject(obj.summary)) return null;
  if (!Array.isArray(obj.perMesh)) return null;
  // Trust the writer's shape — we already validated the top-level
  // discriminators, and the DTO mirrors the worker's output 1:1.
  return obj as unknown as PersistedSceneAnalysisDto;
}

function parseAnalysisError(
  raw: unknown,
): SceneAnalysisResponseDto['error'] {
  const obj = parseObject(raw);
  if (!obj) return null;
  if (typeof obj.message !== 'string' || typeof obj.analyzedAt !== 'string') return null;
  return { message: obj.message, analyzedAt: obj.analyzedAt };
}

function parseAiSummaryError(
  raw: unknown,
): SceneAnalysisResponseDto['aiSummaryError'] {
  const obj = parseObject(raw);
  if (!obj) return null;
  if (typeof obj.message !== 'string' || typeof obj.generatedAt !== 'string') return null;
  const model = typeof obj.model === 'string' ? obj.model : null;
  return { message: obj.message, generatedAt: obj.generatedAt, model };
}
