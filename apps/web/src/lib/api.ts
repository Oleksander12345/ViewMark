import type {
  AiSummaryRegenerateResponseDto,
  AuthSessionDto,
  CommentDto,
  CommentReplyDto,
  ConversionReportDto,
  InitUploadResponseDto,
  ModelVersionDto,
  PaginatedModelVersionsDto,
  PaginatedSceneIssuesDto,
  ProcessingCapacityDto,
  ProjectDto,
  SceneAnalysisResponseDto,
  SceneIssueDto,
  SceneIssueSummaryDto,
  ShareLinkDto,
  SignedUploadDto,
  ViewerIssuesPageDto,
  PreviewPayloadDto,
  ViewerPayloadDto,
  WorkspaceDto,
} from '@viewmark/contracts';
import type {
  CreateCommentInput,
  CreateProjectInput,
  CreateReplyInput,
  CreateShareLinkInput,
  LoginInput,
  RegisterInput,
  UpdateCommentInput,
  UpdateProjectInput,
} from '@viewmark/shared';

/**
 * Browser-side API base. We route through Next.js rewrites (see
 * `apps/web/next.config.mjs`) so the cookie set by the API for `:4000`
 * lands on `:3000`'s origin and flows back on every fetch. Override
 * `NEXT_PUBLIC_API_URL` only if you intentionally want to bypass the
 * proxy (e.g. when consuming the API from a non-Next host).
 */
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? '/api';

/** Error carrying the HTTP status so callers can branch (e.g. 429 backpressure). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init?.body && !(init.body instanceof FormData)
        ? { 'content-type': 'application/json' }
        : {}),
      ...(init?.headers ?? {}),
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ApiError(res.status, `API ${res.status} ${path}: ${text || res.statusText}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function toQuery(params: { limit?: number; offset?: number }): string {
  const q = new URLSearchParams();
  if (params.limit !== undefined) q.set('limit', String(params.limit));
  if (params.offset !== undefined) q.set('offset', String(params.offset));
  const s = q.toString();
  return s ? `?${s}` : '';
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
    credentials: 'include',
    headers: {
      ...(init?.body && !(init.body instanceof FormData)
        ? { 'content-type': 'application/json' }
        : {}),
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

export type UploadProgress = { loaded: number; total: number };

/**
 * PUT a file straight to a signed storage URL (S3/MinIO presigned, or the
 * local-dev proxy) using XHR so we can report byte-level progress — fetch()
 * has no upload progress event.
 */
function putFileToSignedUrl(
  upload: SignedUploadDto,
  file: File,
  onProgress?: (p: UploadProgress) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(upload.method, upload.url);
    xhr.withCredentials = upload.credentials === 'include';
    for (const [key, value] of Object.entries(upload.headers ?? {})) {
      xhr.setRequestHeader(key, value);
    }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.({ loaded: e.loaded, total: e.total });
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`Upload failed: ${xhr.status} ${xhr.responseText || xhr.statusText}`));
      }
    };
    xhr.onerror = () => reject(new Error('Upload failed: network error'));
    xhr.onabort = () => reject(new Error('Upload aborted'));
    xhr.send(file);
  });
}

export const api = {
  // Auth
  register: (input: RegisterInput) =>
    request<AuthSessionDto>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  login: (input: LoginInput) =>
    request<AuthSessionDto>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  /** Returns the authenticated session; throws ApiError(401) for anon. */
  me: () => request<AuthSessionDto>('/auth/me'),

  // Workspaces
  listWorkspaces: () => request<WorkspaceDto[]>('/workspaces'),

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
  listModelVersionsPage: (projectId: string, params: { limit?: number; offset?: number } = {}) =>
    request<PaginatedModelVersionsDto>(
      `/projects/${projectId}/model-versions/page${toQuery(params)}`,
    ),
  /**
   * Legacy multipart upload: the file streams through the API process.
   * Kept for compatibility; prefer `uploadModelVersionDirect`.
   */
  uploadModelVersion: async (projectId: string, file: File): Promise<ModelVersionDto> => {
    const form = new FormData();
    form.append('file', file);
    return request<ModelVersionDto>(`/projects/${projectId}/model-versions/upload`, {
      method: 'POST',
      body: form,
    });
  },

  /**
   * Direct-to-storage upload. Bytes go straight to S3/MinIO (or the local
   * proxy in dev), never through the API process — so large files no longer
   * pressure API memory. Three steps: init → PUT (with progress) → complete.
   */
  uploadModelVersionDirect: async (
    projectId: string,
    file: File,
    onProgress?: (p: UploadProgress) => void,
    /** Called while the upload is paused by queue backpressure (429 on init). */
    onQueueWait?: (waitedSeconds: number) => void,
  ): Promise<ModelVersionDto> => {
    const initBody = JSON.stringify({
      fileName: file.name,
      size: file.size,
      contentType: file.type || undefined,
    });
    // Backpressure: the API returns 429 from `init` when the processing queues
    // are saturated. Pause and retry (polling every 5s) until the gate reopens,
    // rather than uploading a file that would just pile up unprocessed.
    let init: InitUploadResponseDto | undefined;
    const POLL_MS = 5000;
    const MAX_WAITS = 240; // ~20 min ceiling, then surface the error
    for (let attempt = 0; ; attempt++) {
      try {
        init = await request<InitUploadResponseDto>(`/projects/${projectId}/model-versions/init`, {
          method: 'POST',
          body: initBody,
        });
        break;
      } catch (e) {
        if (e instanceof ApiError && e.status === 429 && attempt < MAX_WAITS) {
          onQueueWait?.((attempt + 1) * (POLL_MS / 1000));
          await new Promise((r) => setTimeout(r, POLL_MS));
          continue;
        }
        throw e;
      }
    }
    await putFileToSignedUrl(init.upload, file, onProgress);
    return request<ModelVersionDto>(
      `/projects/${projectId}/model-versions/${init.modelVersion.id}/complete`,
      { method: 'POST' },
    );
  },
  getProcessingCapacity: () => request<ProcessingCapacityDto>('/processing/capacity'),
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
  listSceneIssuesPage: (modelVersionId: string, params: { limit?: number; offset?: number } = {}) =>
    request<PaginatedSceneIssuesDto>(
      `/model-versions/${modelVersionId}/issues/page${toQuery(params)}`,
    ),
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
  listShareLinks: (projectId: string) =>
    request<ShareLinkDto[]>(`/projects/${projectId}/share-links`),
  revokeShareLink: (projectId: string, shareId: string) =>
    request<void>(`/projects/${projectId}/share-links/${shareId}/revoke`, { method: 'PATCH' }),
  resolvePreview: (projectId: string, versionId: string) =>
    request<PreviewPayloadDto>(
      `/projects/${projectId}/preview?version=${encodeURIComponent(versionId)}`,
    ),
  resolveShare: (shareId: string) => request<ViewerPayloadDto>(`/share-links/${shareId}`),
  getShareIssuesPage: (shareId: string, page = 1, pageSize = 100) =>
    request<ViewerIssuesPageDto>(
      `/share-links/${shareId}/issues?page=${page}&pageSize=${pageSize}`,
    ),

  // Comments
  listComments: (modelVersionId: string) =>
    request<CommentDto[]>(`/model-versions/${modelVersionId}/comments`),
  createComment: (modelVersionId: string, input: CreateCommentInput) =>
    request<CommentDto>(`/model-versions/${modelVersionId}/comments`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  listShareComments: (shareId: string, modelVersionId: string) =>
    request<CommentDto[]>(
      `/share-links/${shareId}/comments?modelVersionId=${encodeURIComponent(modelVersionId)}`,
    ),
  createShareComment: (shareId: string, modelVersionId: string, input: CreateCommentInput) =>
    request<CommentDto>(
      `/share-links/${shareId}/comments?modelVersionId=${encodeURIComponent(modelVersionId)}`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    ),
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
  addShareReply: (shareId: string, commentId: string, input: CreateReplyInput) =>
    request<CommentReplyDto>(`/share-links/${shareId}/comments/${commentId}/replies`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
};
