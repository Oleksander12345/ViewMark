import { redirect } from 'next/navigation';

import { apiServer } from '@/lib/api-server';
import { DashboardWorkspace } from './dashboard-workspace';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const session = await apiServer.meOrNull();
  if (!session) redirect('/login');
  const projects = await apiServer.listProjects().catch(() => []);

  return (
    <DashboardWorkspace
      key={JSON.stringify([session.user.id, session.activeWorkspaceId])}
      projects={projects}
    />
  );
}
