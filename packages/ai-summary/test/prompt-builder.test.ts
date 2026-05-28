import { describe, expect, it } from 'vitest';

import type {
  PersistedSceneAnalysis,
  RuleIssueCandidate,
} from '@viewmark/scene-analyzer';

import {
  AI_SUMMARY_SYSTEM_PROMPT,
  buildAiSummaryInput,
  renderUserPayload,
} from '../src/prompt-builder';

function makeAnalysis(): PersistedSceneAnalysis {
  // 40 meshes — top 30 should survive the cap, sorted by triangleCount desc.
  const perMesh = Array.from({ length: 40 }, (_, i) => ({
    name: `mesh-${i.toString().padStart(2, '0')}`,
    triangleCount: 100 + i * 10,
    vertexCount: 50 + i,
    materialName: `mat-${i % 3}`,
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1, y: 1, z: 1 },
      center: { x: 0.5, y: 0.5, z: 0.5 },
      size: { x: 1, y: 1, z: 1 },
      diagonal: 1.7,
    },
  }));
  return {
    version: 1,
    analyzedAt: '2026-05-28T00:00:00.000Z',
    source: 'scene-analyzer',
    summary: {
      meshCount: 40,
      renderableMeshCount: 38,
      materialCount: 5,
      textureCount: 12,
      vertexCount: 4000,
      triangleCount: 9000,
      rootNodeCount: 1,
      sceneCount: 1,
      fileSize: 1024 * 1024,
      bounds: {
        min: { x: -5, y: 0, z: -3 },
        max: { x: 5, y: 2.8, z: 3 },
        size: { x: 10, y: 2.8, z: 6 },
        diagonal: 12.1,
      },
      performance: 'medium',
    },
    perMesh,
    perMeshTruncated: false,
    originalPerMeshCount: 40,
    limit: 2000,
  };
}

const ISSUES: RuleIssueCandidate[] = [
  {
    type: 'scene.texture.missing',
    severity: 'WARNING',
    title: '3 textures missing',
    description: '3 paths missing on disk',
    metadata: {
      // unsafe — contains full host paths and must be dropped
      paths: ['C:\\Users\\alice\\textures\\wood.jpg', '/Users/alice/textures/wood.jpg'],
      count: 3,
    },
  },
  {
    type: 'scene.geometry.tri-count-heavy',
    severity: 'CRITICAL',
    title: 'Too many triangles',
    description: 'Polycount above threshold',
    metadata: { triangleCount: 1_700_000 },
  },
];

describe('buildAiSummaryInput', () => {
  it('caps perMesh to 30 entries sorted by triangleCount desc', () => {
    const input = buildAiSummaryInput({
      modelVersionId: 'mv1',
      sourceFormat: 'GLB',
      conversionProvider: 'NATIVE_GLB_PASSTHROUGH',
      conversionErrorMessage: null,
      analysis: makeAnalysis(),
      issues: [],
      missingTextureSamples: [],
      missingTextureCount: null,
    });
    expect(input.heaviestMeshes).toHaveLength(30);
    expect(input.heaviestMeshes[0]?.name).toBe('mesh-39'); // highest triCount
    expect(input.heaviestMeshes[29]?.name).toBe('mesh-10'); // 30th-highest
  });

  it('sorts issues by severity (CRITICAL > WARNING > INFO)', () => {
    const input = buildAiSummaryInput({
      modelVersionId: 'mv1',
      sourceFormat: 'GLB',
      conversionProvider: null,
      conversionErrorMessage: null,
      analysis: makeAnalysis(),
      issues: ISSUES,
      missingTextureSamples: [],
      missingTextureCount: null,
    });
    expect(input.detectedIssues[0]?.severity).toBe('CRITICAL');
    expect(input.detectedIssues[1]?.severity).toBe('WARNING');
  });

  it('strips unsafe metadata keys like file paths', () => {
    const input = buildAiSummaryInput({
      modelVersionId: 'mv1',
      sourceFormat: 'MAX',
      conversionProvider: 'MAX_WINDOWS_LOCAL',
      conversionErrorMessage: null,
      analysis: makeAnalysis(),
      issues: ISSUES,
      missingTextureSamples: ['wood.jpg', 'tile.png'],
      missingTextureCount: 2,
    });
    const missingTex = input.detectedIssues.find((i) => i.type === 'scene.texture.missing');
    expect(missingTex?.metadata).toBeDefined();
    expect(missingTex?.metadata?.count).toBe(3);
    // `paths` is NOT in the whitelist and must be dropped.
    expect(missingTex?.metadata && 'paths' in missingTex.metadata).toBe(false);
    expect(input.conversion.missingTextureSamples).toEqual(['wood.jpg', 'tile.png']);
  });

  it('caps missingTextureSamples to 8', () => {
    const many = Array.from({ length: 20 }, (_, i) => `tex-${i}.jpg`);
    const input = buildAiSummaryInput({
      modelVersionId: 'mv1',
      sourceFormat: 'MAX',
      conversionProvider: 'MAX_WINDOWS_LOCAL',
      conversionErrorMessage: null,
      analysis: makeAnalysis(),
      issues: [],
      missingTextureSamples: many,
      missingTextureCount: 20,
    });
    expect(input.conversion.missingTextureSamples).toHaveLength(8);
  });

  it('redacts host paths from conversion error messages', () => {
    const input = buildAiSummaryInput({
      modelVersionId: 'mv1',
      sourceFormat: 'MAX',
      conversionProvider: 'MAX_WINDOWS_LOCAL',
      conversionErrorMessage:
        'MAXScript failed: file C:\\viewmark\\tmp\\abc.max not found, see /Users/me/log.txt',
      analysis: makeAnalysis(),
      issues: [],
      missingTextureSamples: [],
      missingTextureCount: null,
    });
    expect(input.conversion.errorMessage).not.toContain('C:\\viewmark');
    expect(input.conversion.errorMessage).not.toContain('/Users/me');
    expect(input.conversion.errorMessage).toContain('[path]');
  });
});

describe('renderUserPayload', () => {
  it('produces deterministic JSON regardless of property insertion order', () => {
    const analysis = makeAnalysis();
    const a = renderUserPayload(
      buildAiSummaryInput({
        modelVersionId: 'mv1',
        sourceFormat: 'GLB',
        conversionProvider: null,
        conversionErrorMessage: null,
        analysis,
        issues: ISSUES,
        missingTextureSamples: [],
        missingTextureCount: null,
      }),
    );
    const b = renderUserPayload(
      buildAiSummaryInput({
        modelVersionId: 'mv1',
        sourceFormat: 'GLB',
        conversionProvider: null,
        conversionErrorMessage: null,
        analysis,
        issues: [...ISSUES].reverse(),
        missingTextureSamples: [],
        missingTextureCount: null,
      }),
    );
    expect(a).toBe(b);
  });
});

describe('AI_SUMMARY_SYSTEM_PROMPT', () => {
  it('forbids legal-compliance claims and naming internal tooling', () => {
    expect(AI_SUMMARY_SYSTEM_PROMPT).toMatch(/non-compliant/i);
    expect(AI_SUMMARY_SYSTEM_PROMPT).toMatch(/ViewMark/);
    expect(AI_SUMMARY_SYSTEM_PROMPT).toMatch(/JSON/);
  });

  it('forbids verdict-style language (approved/rejected/passed/failed)', () => {
    expect(AI_SUMMARY_SYSTEM_PROMPT).toMatch(/approved/i);
    expect(AI_SUMMARY_SYSTEM_PROMPT).toMatch(/rejected/i);
    expect(AI_SUMMARY_SYSTEM_PROMPT).toMatch(/never a verdict/i);
  });

  it('explicitly forbids exposing file paths and raw logs', () => {
    expect(AI_SUMMARY_SYSTEM_PROMPT).toMatch(/file paths/i);
  });
});
