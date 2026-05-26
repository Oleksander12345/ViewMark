import Link from 'next/link';

import { api } from '@/lib/api';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const projects = await api.listProjects().catch(() => []);

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Projects</h1>
        <Link
          href="/dashboard/projects/new"
          className="rounded-md bg-white px-3 py-2 text-sm font-medium text-ink-900 hover:bg-ink-200"
        >
          New project
        </Link>
      </div>

      {projects.length === 0 ? (
        <div className="mt-8 rounded-md border border-dashed border-ink-600 bg-ink-900/50 p-8 text-center text-ink-200/70">
          No projects yet. Create your first project to upload a model.
        </div>
      ) : (
        <ul className="mt-6 divide-y divide-ink-700 rounded-md border border-ink-700 bg-ink-900/50">
          {projects.map((p) => (
            <li key={p.id} className="flex items-center justify-between px-4 py-3">
              <div>
                <Link
                  href={`/dashboard/projects/${p.id}`}
                  className="font-medium hover:underline"
                >
                  {p.name}
                </Link>
                {p.description ? (
                  <p className="text-sm text-ink-200/60">{p.description}</p>
                ) : null}
              </div>
              <span className="text-xs text-ink-200/50">
                {new Date(p.updatedAt).toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
