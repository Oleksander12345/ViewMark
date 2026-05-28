import type {
  ModelVersionDto,
  ProjectDto,
  SceneAnalysisResponseDto,
  SceneIssueDto,
} from '@viewmark/contracts';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ISSUE_FILTERS,
  deriveAiSummaryUiState,
  deriveConversionStatus,
  deriveSceneHealth,
  deriveShareReadiness,
  extractAiSummary,
  filterIssues,
  groupIssuesBySeverity,
  isAiSummary,
  summarizeIssues,
} from '@/lib/intelligence';

function makeProject(overrides: Partial<ProjectDto> = {}): ProjectDto {
  return {
    id: 'p1',
    workspaceId: 'w1',
    name: 'Demo project',
    description: null,
    activeModelVersionId: null,
    createdAt: '2026-05-28T00:00:00.000Z',
    updatedAt: '2026-05-28T00:00:00.000Z',
    ...overrides,
  } as ProjectDto;
}

function makeMv(overrides: Partial<ModelVersionDto> = {}): ModelVersionDto {
  return {
    id: 'mv1',
    projectId: 'p1',
    version: 1,
    status: 'READY',
    sourceFormat: 'GLB',
    originalFileName: 'scene.glb',
    originalSize: 1024,
    errorMessage: null,
    conversionProvider: 'NATIVE_GLB_PASSTHROUGH',
    conversionStartedAt: null,
    conversionFinishedAt: null,
    createdAt: '2026-05-28T00:00:00.000Z',
    updatedAt: '2026-05-28T00:00:00.000Z',
    ...overrides,
  } as ModelVersionDto;
}

function makeIssue(overrides: Partial<SceneIssueDto> = {}): SceneIssueDto {
  return {
    id: `issue-${Math.random().toString(36).slice(2, 8)}`,
    modelVersionId: 'mv1',
    type: 'scene.geometry.tri-count-heavy',
    severity: 'WARNING',
    title: 'Heavy geo',
    description: 'too many tris',
    meshName: null,
    position: null,
    metadata: null,
    source: 'RULE',
    status: 'OPEN',
    createdAt: '2026-05-28T00:00:00.000Z',
    updatedAt: '2026-05-28T00:00:00.000Z',
    resolvedAt: null,
    ...overrides,
  } as SceneIssueDto;
}

function makeAnalysis(
  overrides: Partial<SceneAnalysisResponseDto> = {},
): SceneAnalysisResponseDto {
  return {
    modelVersionId: 'mv1',
    available: true,
    sceneAnalysis: {
      version: 1,
      analyzedAt: '2026-05-28T00:00:00.000Z',
      source: 'scene-analyzer',
      summary: {
        meshCount: 5,
        renderableMeshCount: 5,
        materialCount: 2,
        textureCount: 1,
        vertexCount: 100,
        triangleCount: 200,
        rootNodeCount: 1,
        sceneCount: 1,
        fileSize: 1024,
        bounds: null,
        performance: 'good',
      },
      perMesh: [],
      perMeshTruncated: false,
      originalPerMeshCount: 0,
      limit: 2000,
    },
    error: null,
    aiSummaryError: null,
    ...overrides,
  };
}

describe('deriveConversionStatus', () => {
  it('returns idle when no model version is present', () => {
    expect(deriveConversionStatus(null)).toEqual({ kind: 'idle' });
  });

  it('returns ready with provider when version is READY', () => {
    expect(deriveConversionStatus(makeMv({ status: 'READY' }))).toEqual({
      kind: 'ready',
      provider: 'NATIVE_GLB_PASSTHROUGH',
    });
  });

  it('returns failed with the persisted error message', () => {
    expect(
      deriveConversionStatus(
        makeMv({ status: 'FAILED', errorMessage: '3ds Max not on PATH' }),
      ),
    ).toEqual({ kind: 'failed', message: '3ds Max not on PATH' });
  });

  it('maps in-progress statuses to friendly labels', () => {
    expect(deriveConversionStatus(makeMv({ status: 'CONVERTING' })).kind).toBe('processing');
    expect(deriveConversionStatus(makeMv({ status: 'OPTIMIZING' })).kind).toBe('processing');
    expect(deriveConversionStatus(makeMv({ status: 'QUEUED' })).kind).toBe('processing');
  });
});

describe('deriveSceneHealth', () => {
  it('reads the snapshot performance tier', () => {
    expect(deriveSceneHealth(makeAnalysis())).toBe('good');
  });
  it('returns unknown when analysis is missing', () => {
    expect(deriveSceneHealth(null)).toBe('unknown');
  });
});

describe('deriveShareReadiness', () => {
  it('is ready when active version is READY', () => {
    const mv = makeMv({ status: 'READY' });
    const r = deriveShareReadiness(makeProject({ activeModelVersionId: mv.id }), mv);
    expect(r).toEqual({ ready: true });
  });
  it('blocks on no-active-version', () => {
    expect(deriveShareReadiness(makeProject(), null)).toEqual({
      ready: false,
      reason: 'no-active-version',
    });
  });
  it('blocks on failed conversion', () => {
    const mv = makeMv({ status: 'FAILED' });
    expect(
      deriveShareReadiness(makeProject({ activeModelVersionId: mv.id }), mv),
    ).toEqual({ ready: false, reason: 'conversion-failed' });
  });
  it('blocks while still processing', () => {
    const mv = makeMv({ status: 'CONVERTING' });
    expect(
      deriveShareReadiness(makeProject({ activeModelVersionId: mv.id }), mv),
    ).toEqual({ ready: false, reason: 'still-processing' });
  });
});

describe('summarizeIssues', () => {
  it('counts by status, severity, and source — and excludes the AI summary from openExcludingAi', () => {
    const issues = [
      makeIssue({ severity: 'CRITICAL', status: 'OPEN' }),
      makeIssue({ severity: 'WARNING', status: 'IGNORED' }),
      makeIssue({ severity: 'INFO', status: 'RESOLVED' }),
      makeIssue({ source: 'AI', type: 'ai.summary', severity: 'INFO', status: 'OPEN' }),
      makeIssue({ source: 'MANUAL', severity: 'INFO', status: 'OPEN' }),
    ];
    const c = summarizeIssues(issues);
    expect(c.total).toBe(5);
    expect(c.open).toBe(3);
    expect(c.ignored).toBe(1);
    expect(c.resolved).toBe(1);
    expect(c.bySeverity).toEqual({ CRITICAL: 1, WARNING: 1, INFO: 3 });
    expect(c.bySource).toEqual({ RULE: 3, AI: 1, MANUAL: 1 });
    // 3 OPEN total, minus the AI summary
    expect(c.openExcludingAi).toBe(2);
  });
});

describe('extractAiSummary', () => {
  it('pulls structured fields from the AI summary issue metadata', () => {
    const issue = makeIssue({
      source: 'AI',
      type: 'ai.summary',
      title: 'Solid scene',
      description: 'Reads well.',
      metadata: {
        priority: 'medium',
        recommendations: ['Rebake textures', 'Check floor units'],
        riskAreas: ['Mesh near origin'],
        clientFriendlySummary: 'Looking good.',
        model: 'claude-opus-4-7',
        promptVersion: 1,
        provider: 'anthropic',
        generatedAt: '2026-05-28T00:00:00.000Z',
      },
    });
    const details = extractAiSummary([issue]);
    expect(details).not.toBeNull();
    expect(details?.priority).toBe('medium');
    expect(details?.recommendations).toEqual(['Rebake textures', 'Check floor units']);
    expect(details?.model).toBe('claude-opus-4-7');
    expect(details?.promptVersion).toBe(1);
  });

  it('returns null when no AI summary issue is present', () => {
    expect(extractAiSummary([makeIssue()])).toBeNull();
  });

  it('rejects unknown priority strings rather than passing them through', () => {
    const issue = makeIssue({
      source: 'AI',
      type: 'ai.summary',
      metadata: { priority: 'urgent' },
    });
    expect(extractAiSummary([issue])?.priority).toBeNull();
  });
});

describe('deriveAiSummaryUiState', () => {
  it('returns generated when the summary issue is present', () => {
    const issue = makeIssue({
      source: 'AI',
      type: 'ai.summary',
      metadata: { priority: 'low' },
    });
    const state = deriveAiSummaryUiState([issue], makeAnalysis());
    expect(state.kind).toBe('generated');
  });

  it('returns awaiting_analysis when scene analysis snapshot is missing', () => {
    expect(deriveAiSummaryUiState([], makeAnalysis({ available: false, sceneAnalysis: null })).kind).toBe(
      'awaiting_analysis',
    );
  });

  it('returns not_generated when analysis exists but no AI summary issue', () => {
    expect(deriveAiSummaryUiState([], makeAnalysis()).kind).toBe('not_generated');
  });

  it('returns failed with previous summary preserved when aiSummaryError is set', () => {
    const previous = makeIssue({
      source: 'AI',
      type: 'ai.summary',
      metadata: { priority: 'high' },
    });
    const analysis = makeAnalysis({
      aiSummaryError: {
        message: 'timeout',
        generatedAt: '2026-05-28T00:00:00.000Z',
        model: 'claude-opus-4-7',
      },
    });
    const state = deriveAiSummaryUiState([previous], analysis);
    expect(state.kind).toBe('failed');
    if (state.kind === 'failed') {
      expect(state.previous?.priority).toBe('high');
      expect(state.error.message).toBe('timeout');
    }
  });
});

describe('filterIssues / groupIssuesBySeverity', () => {
  const issues = [
    makeIssue({ id: '1', severity: 'CRITICAL', status: 'OPEN', source: 'RULE' }),
    makeIssue({ id: '2', severity: 'WARNING', status: 'OPEN', source: 'RULE' }),
    makeIssue({ id: '3', severity: 'INFO', status: 'RESOLVED', source: 'MANUAL' }),
    makeIssue({ id: '4', source: 'AI', type: 'ai.summary', severity: 'INFO', status: 'OPEN' }),
  ];

  it('default filter shows OPEN only', () => {
    const visible = filterIssues(issues, DEFAULT_ISSUE_FILTERS);
    expect(visible.map((i) => i.id).sort()).toEqual(['1', '2', '4']);
  });

  it('filters by severity and source', () => {
    expect(
      filterIssues(issues, { status: 'ALL', severity: 'CRITICAL', source: 'ALL' }).map(
        (i) => i.id,
      ),
    ).toEqual(['1']);
    expect(
      filterIssues(issues, { status: 'ALL', severity: 'ALL', source: 'MANUAL' }).map(
        (i) => i.id,
      ),
    ).toEqual(['3']);
  });

  it('groupIssuesBySeverity drops AI summary and orders Critical → Warning → Info', () => {
    const groups = groupIssuesBySeverity(issues);
    expect(groups.CRITICAL.map((i) => i.id)).toEqual(['1']);
    expect(groups.WARNING.map((i) => i.id)).toEqual(['2']);
    expect(groups.INFO.map((i) => i.id)).toEqual(['3']);
    // AI summary never appears in any group
    const allInGroups = [...groups.CRITICAL, ...groups.WARNING, ...groups.INFO];
    expect(allInGroups.some(isAiSummary)).toBe(false);
  });
});
