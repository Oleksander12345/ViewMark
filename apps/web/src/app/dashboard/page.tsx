import Link from 'next/link';
import { redirect } from 'next/navigation';

import { apiServer } from '@/lib/api-server';

export const dynamic = 'force-dynamic';

/**
 * Projects index. Kept deliberately simple — the dashboard's real value
 * is on the per-project page. The empty state pitches the product
 * instead of just saying "no projects".
 */
export default async function DashboardPage() {
  const session = await apiServer.meOrNull();
  if (!session) redirect('/login');
  const projects = await apiServer.listProjects().catch(() => []);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-50">
            Projects
          </h1>
          <p className="mt-1 text-sm text-ink-200/60">
            3D scenes you're reviewing. Open a project to upload a model and share it with a client.
          </p>
        </div>
        <Link href="/dashboard/projects/new" className="vm-btn-primary">
          <span aria-hidden>＋</span> New project
        </Link>
      </div>

      {projects.length === 0 ? (
        <div className="vm-card-empty p-10 text-center">
          <h2 className="text-base font-medium text-ink-50">No projects yet</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-ink-200/60">
            Start a project to upload a 3D interior scene. ViewMark will run
            automatic scene QA, generate an AI review summary, and give you a
            client-shareable browser link.
          </p>
          <div className="mt-5">
            <Link href="/dashboard/projects/new" className="vm-btn-primary">
              Create your first project
            </Link>
          </div>
        </div>
      ) : (
        <ul className="vm-card vm-row-divider">
          {projects.map((p) => (
            <li
              key={p.id}
              className="flex items-center justify-between gap-4 px-5 py-4 transition hover:bg-ink-800/30"
            >
              <div className="min-w-0">
                <Link
                  href={`/dashboard/projects/${p.id}`}
                  className="text-base font-medium text-ink-50 hover:text-white"
                >
                  {p.name}
                </Link>
                {p.description ? (
                  <p className="mt-0.5 line-clamp-1 text-sm text-ink-200/55">
                    {p.description}
                  </p>
                ) : null}
              </div>
              <span className="shrink-0 text-xs text-ink-200/45">
                {new Date(p.updatedAt).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
