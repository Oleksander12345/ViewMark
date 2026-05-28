import { z } from 'zod';

/**
 * Strict Zod schema that mirrors the shape the LLM must emit. Used both
 * as the Anthropic structured-output schema (via `messages.parse()`) and
 * as a safety net on hand-rolled mock providers in tests.
 */
export const AiSummarySchema = z
  .object({
    title: z.string().min(1).max(120),
    summary: z.string().min(1).max(800),
    priority: z.enum(['low', 'medium', 'high']),
    recommendations: z.array(z.string().min(1).max(300)).max(8),
    riskAreas: z.array(z.string().min(1).max(300)).max(8),
    clientFriendlySummary: z.string().min(1).max(500),
  })
  .strict();

export type AiSummary = z.infer<typeof AiSummarySchema>;

/**
 * Curated, dashboard-safe view of the data the provider is allowed to see.
 *
 * The full SceneAnalysisResult/perMesh/SceneIssue rows live in the DB.
 * `buildPromptInput()` distills them into this shape — anything not listed
 * here is dropped before the prompt goes anywhere near the network.
 */
export type AiSummaryInput = {
  modelVersionId: string;
  sourceFormat: string;
  conversionProvider: string | null;
  scene: {
    meshCount: number;
    renderableMeshCount: number;
    materialCount: number;
    textureCount: number;
    vertexCount: number;
    triangleCount: number;
    rootNodeCount: number;
    fileSize: number;
    performance: 'good' | 'medium' | 'heavy';
    bounds: {
      sizeX: number;
      sizeY: number;
      sizeZ: number;
      diagonal: number;
    } | null;
  };
  heaviestMeshes: Array<{
    name: string;
    triangleCount?: number;
    vertexCount?: number;
    materialName?: string;
    diagonal?: number;
  }>;
  detectedIssues: Array<{
    severity: 'INFO' | 'WARNING' | 'CRITICAL';
    type: string;
    title: string;
    description: string;
    meshName?: string;
    /** Whitelisted, non-secret subset of the issue's metadata. */
    metadata?: Record<string, string | number | boolean>;
  }>;
  conversion: {
    sourceFormat: string;
    provider: string | null;
    /** Number of textures the conversion reported as missing (if known). */
    missingTextureCount: number | null;
    /** Up to 8 missing-texture basenames (never full paths). */
    missingTextureSamples: string[];
    errorMessage: string | null;
  };
};

export type AiSummaryEvent =
  | { kind: 'skipped'; reason: string }
  | { kind: 'success'; durationMs: number }
  | { kind: 'failure'; durationMs: number; message: string };
