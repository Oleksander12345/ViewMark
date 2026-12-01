import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { ViewerShell } from '@/app/viewer/[shareId]/viewer-shell';
import { ApiError } from '@/lib/api';
import { apiServer } from '@/lib/api-server';

export const dynamic = 'force-dynamic';

export default async function PreviewPage({
  params: { projectId },
  searchParams,
}: {
  params: { projectId: string };
  searchParams: { version?: string; comment?: string; issue?: string };
}) {
  const projectPath = `/dashboard/projects/${projectId}`;
  const version = typeof searchParams.version === 'string' ? searchParams.version : undefined;
  const issue = typeof searchParams.issue === 'string' ? searchParams.issue : undefined;
  let payload;
  try {
    payload = await apiServer.resolvePreview(projectId, version, issue);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401) redirect('/login');
    if (error.status === 403 || error.status === 404) notFound();
    if (error.status !== 409 && error.status !== 503) throw error;

    const versions = await apiServer.listModelVersions(projectId);
    const attempted = version ? versions.find((item) => item.id === version) : versions[0];
    const message =
      error.status === 503
        ? 'The model asset is unavailable. Check processing and retry from the project.'
        : attempted?.status === 'FAILED'
          ? 'Model processing failed. Check the model activity in the project.'
          : attempted
            ? 'The model is still processing.'
            : 'Upload a model to preview it.';
    return (
      <section className="vm-card vm-card-body">
        <h1 className="vm-section-title">Preview unavailable</h1>
        <p className="vm-section-hint">{message}</p>
        <Link className="vm-btn-secondary mt-4" href={projectPath}>
          Back to project
        </Link>
      </section>
    );
  }

  const versions = (await apiServer.listModelVersions(projectId)).filter(
    (item) => item.status === 'READY',
  );
  const commentId = payload.comments.find((item) => item.id === searchParams.comment)?.id;
  const issueId = payload.issues.find((item) => item.id === issue)?.id;
  return (
    <section className="flex h-[75vh] min-h-[28rem] flex-col overflow-hidden rounded-lg border border-ink-700 bg-black">
      <header className="flex flex-wrap items-center justify-between gap-2 bg-ink-950 p-2">
        <Link className="vm-btn-secondary min-h-11" href={projectPath}>
          Back to project
        </Link>
        <form action={`${projectPath}/preview`} className="flex items-center gap-2">
          <label className="sr-only" htmlFor="preview-version">
            Model version
          </label>
          <select
            id="preview-version"
            name="version"
            defaultValue={payload.modelVersion.id}
            className="min-h-11 rounded bg-ink-800 px-2 text-ink-50"
          >
            {versions.map((item) => (
              <option key={item.id} value={item.id}>
                v{item.version} · {item.sourceFormat}
              </option>
            ))}
          </select>
          <button type="submit" className="vm-btn-secondary min-h-11">
            Open version
          </button>
        </form>
      </header>
      <div className="min-h-0 flex-1">
        <ViewerShell
          payload={payload}
          initialCommentId={commentId}
          initialIssueId={issueId}
          shareSettingsHref={`${projectPath}#share-management`}
        />
      </div>
    </section>
  );
}
