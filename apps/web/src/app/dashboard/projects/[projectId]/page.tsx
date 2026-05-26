import { notFound } from 'next/navigation';

import { api } from '@/lib/api';

import { ProjectDetailClient } from './project-detail-client';

export const dynamic = 'force-dynamic';

export default async function ProjectDetailPage({
  params,
}: {
  params: { projectId: string };
}) {
  let project;
  try {
    project = await api.getProject(params.projectId);
  } catch {
    notFound();
  }

  const modelVersions = await api.listModelVersions(project.id).catch(() => []);
  const activeId = project.activeModelVersionId;
  const initialComments = activeId
    ? await api.listComments(activeId).catch(() => [])
    : [];

  return (
    <ProjectDetailClient
      project={project}
      initialModelVersions={modelVersions}
      initialComments={initialComments}
    />
  );
}
