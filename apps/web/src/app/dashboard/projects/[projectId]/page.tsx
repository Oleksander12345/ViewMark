import { notFound, redirect } from 'next/navigation';

import { apiServer } from '@/lib/api-server';
import { ApiError } from '@/lib/api';

import { ProjectDetailClient } from './project-detail-client';

export const dynamic = 'force-dynamic';

export default async function ProjectDetailPage({
  params,
}: {
  params: { projectId: string };
}) {
  let project;
  try {
    project = await apiServer.getProject(params.projectId);
  } catch (e) {
    // 401 ⇒ not signed in; 403 ⇒ signed in but no workspace access; both end at /login.
    if (e instanceof ApiError && e.status === 401) redirect('/login');
    notFound();
  }

  const modelVersionsPage = await apiServer
    .listModelVersionsPage(project.id, { limit: 20, offset: 0 })
    .catch(() => ({ items: [], page: { limit: 20, offset: 0, hasMore: false } }));
  const activeId = project.activeModelVersionId;
  const initialComments = activeId
    ? await apiServer.listComments(activeId).catch(() => [])
    : [];

  return (
    <ProjectDetailClient
      project={project}
      initialModelVersions={modelVersionsPage.items}
      initialComments={initialComments}
    />
  );
}
