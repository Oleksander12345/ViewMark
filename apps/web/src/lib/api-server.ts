import { cookies } from 'next/headers';
import type {
  AuthSessionDto,
  CommentDto,
  ModelVersionDto,
  PaginatedModelVersionsDto,
  PreviewPayloadDto,
  ProjectDto,
  ViewerPayloadDto,
} from '@viewmark/contracts';

import { ApiError } from './api';

/**
 * Server-side fetch helpers for React Server Components. Two reasons this
 * is a separate file from `api.ts`:
 *
 *   1. Server fetches need the ABSOLUTE API URL (no origin available
 *      under Node), while the browser bundle uses the relative `/api`
 *      proxy. Hardcoding either one breaks the other.
 *   2. Server fetches must forward the session cookie via
 *      `next/headers`, which is a server-only import. Including it in
 *      `api.ts` would taint every client component that imports `api`.
 *
 * The shape of each helper mirrors its `api.*` counterpart 1:1, so a
 * server component and a client component look interchangeable.
 */
const API_URL =
  process.env.VIEWMARK_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

async function serverRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const cookieHeader = serializeCookies();
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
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

function serializeCookies(): string {
  try {
    // `cookies()` can only be called inside a request scope; if called
    // somewhere it isn't valid (build-time, etc.) we degrade gracefully
    // to "no cookies sent" and let the API return 401.
    const jar = cookies();
    return jar
      .getAll()
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  } catch {
    return '';
  }
}

function toQuery(params: { limit?: number; offset?: number }): string {
  const q = new URLSearchParams();
  if (params.limit !== undefined) q.set('limit', String(params.limit));
  if (params.offset !== undefined) q.set('offset', String(params.offset));
  const s = q.toString();
  return s ? `?${s}` : '';
}

export const apiServer = {
  /** Lifts an authenticated session from the cookie. Returns `null` on 401
   * so RSC callers can branch into `redirect('/login')` instead of throwing. */
  meOrNull: async (): Promise<AuthSessionDto | null> => {
    try {
      return await serverRequest<AuthSessionDto>('/auth/me');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    }
  },
  listProjects: () => serverRequest<ProjectDto[]>('/projects'),
  getProject: (id: string) => serverRequest<ProjectDto>(`/projects/${id}`),
  listModelVersions: (projectId: string) =>
    serverRequest<ModelVersionDto[]>(`/projects/${projectId}/model-versions`),
  listModelVersionsPage: (projectId: string, params: { limit?: number; offset?: number } = {}) =>
    serverRequest<PaginatedModelVersionsDto>(
      `/projects/${projectId}/model-versions/page${toQuery(params)}`,
    ),
  listComments: (modelVersionId: string) =>
    serverRequest<CommentDto[]>(`/model-versions/${modelVersionId}/comments`),
  resolvePreview: (projectId: string, version?: string, issue?: string) => {
    const query = new URLSearchParams();
    if (version) query.set('version', version);
    if (issue) query.set('issue', issue);
    return serverRequest<PreviewPayloadDto>(`/projects/${projectId}/preview?${query}`);
  },
  /** Public — share-link viewer. No auth required, but routed through the
   *  same API so a logged-in operator's cookie is still forwarded harmlessly. */
  resolveShare: (shareId: string) => serverRequest<ViewerPayloadDto>(`/share-links/${shareId}`),
};
