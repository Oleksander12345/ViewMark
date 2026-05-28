import type {
  AiSummaryRegenerateResponseDto,
  CommentDto,
  CommentReplyDto,
  ConversionReportDto,
  ModelVersionDto,
  ProjectDto,
  SceneAnalysisResponseDto,
  SceneIssueDto,
  SceneIssueSummaryDto,
  ShareLinkDto,
  ViewerPayloadDto,
} from '@viewmark/contracts';
import type {
  CreateCommentInput,
  CreateProjectInput,
  CreateReplyInput,
  CreateShareLinkInput,
  UpdateCommentInput,
  UpdateProjectInput,
} from '@viewmark/shared';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`API ${res.status} ${path}: ${text || res.statusText}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/**
 * Variant of `request` that returns the parsed body even when the HTTP
 * status is in the 4xx/5xx range, surfacing the status code so the caller
 * can render it inline rather than as a thrown exception. Used by AI
 * regenerate: 503 (skipped) and 502 (failed) are "expected" outcomes the
 * dashboard should render in the UI, not log to the console.
 */
async function requestWithStatus<T>(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: T | null; raw: string }> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    cache: 'no-store',
  });
  const raw = await res.text().catch(() => '');
  let body: T | null = null;
  if (raw) {
    try {
      body = JSON.parse(raw) as T;
    } catch {
      body = null;
    }
  }
  return { status: res.status, body, raw };
}

export const api = {
  // Projects
  listProjects: () => request<ProjectDto[]>('/projects'),
  getProject: (id: string) => request<ProjectDto>(`/projects/${id}`),
  createProject: (input: CreateProjectInput) =>
    request<ProjectDto>('/projects', { method: 'POST', body: JSON.stringify(input) }),
  updateProject: (id: string, input: UpdateProjectInput) =>
    request<ProjectDto>(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteProject: (id: string) => request<{ ok: true }>(`/projects/${id}`, { method: 'DELETE' }),

  // Model versions
  listModelVersions: (projectId: string) =>
    request<ModelVersionDto[]>(`/projects/${projectId}/model-versions`),
  uploadModelVersion: async (projectId: string, file: File): Promise<ModelVersionDto> => {
    const form = new FormData();
    form.append('file', file);
    return request<ModelVersionDto>(`/projects/${projectId}/model-versions/upload`, {
      method: 'POST',
      body: form,
    });
  },
  getModelVersion: (id: string) => request<ModelVersionDto>(`/model-versions/${id}`),
  getModelVersionStatus: (id: string) =>
    request<{ status: ModelVersionDto['status']; errorMessage: string | null }>(
      `/model-versions/${id}/status`,
    ),
  reprocessModelVersion: (id: string) =>
    request<{ processingJobId: string }>(`/model-versions/${id}/reprocess`, { method: 'POST' }),
  getConversionReport: (id: string) =>
    request<ConversionReportDto>(`/model-versions/${id}/conversion-report`),
  getSceneAnalysis: (id: string) =>
    request<SceneAnalysisResponseDto>(`/model-versions/${id}/scene-analysis`),

  /**
   * AI summary regeneration. Returns the discriminated DTO from the
   * server alongside the HTTP status so the caller can render skipped /
   * failed states inline. A network-level error still throws.
   */
  regenerateAiSummary: async (
    modelVersionId: string,
  ): Promise<{
    status: number;
    body: AiSummaryRegenerateResponseDto | null;
    raw: string;
  }> =>
    requestWithStatus<AiSummaryRegenerateResponseDto>(
      `/model-versions/${modelVersionId}/ai-summary/regenerate`,
      { method: 'POST' },
    ),

  // Scene issues
  listSceneIssues: (modelVersionId: string) =>
    request<SceneIssueDto[]>(`/model-versions/${modelVersionId}/issues`),
  getSceneIssueSummary: (modelVersionId: string) =>
    request<SceneIssueSummaryDto>(`/model-versions/${modelVersionId}/issues/summary`),
  resolveSceneIssue: (issueId: string) =>
    request<SceneIssueDto>(`/scene-issues/${issueId}/resolve`, { method: 'PATCH' }),
  ignoreSceneIssue: (issueId: string) =>
    request<SceneIssueDto>(`/scene-issues/${issueId}/ignore`, { method: 'PATCH' }),
  reopenSceneIssue: (issueId: string) =>
    request<SceneIssueDto>(`/scene-issues/${issueId}/reopen`, { method: 'PATCH' }),

  // Share links
  createShareLink: (projectId: string, input: CreateShareLinkInput) =>
    request<ShareLinkDto>(`/projects/${projectId}/share-links`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  resolveShare: (shareId: string) => request<ViewerPayloadDto>(`/share-links/${shareId}`),

  // Comments
  listComments: (modelVersionId: string) =>
    request<CommentDto[]>(`/model-versions/${modelVersionId}/comments`),
  createComment: (modelVersionId: string, input: CreateCommentInput) =>
    request<CommentDto>(`/model-versions/${modelVersionId}/comments`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateComment: (commentId: string, input: UpdateCommentInput) =>
    request<CommentDto>(`/comments/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  resolveComment: (commentId: string) =>
    request<CommentDto>(`/comments/${commentId}/resolve`, { method: 'PATCH' }),
  addReply: (commentId: string, input: CreateReplyInput) =>
    request<CommentReplyDto>(`/comments/${commentId}/replies`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
};
