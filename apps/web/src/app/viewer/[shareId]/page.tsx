import { notFound } from 'next/navigation';

import { apiServer } from '@/lib/api-server';

import { ViewerShell } from './viewer-shell';

// No dashboard layout: the viewer route has its own minimal full-bleed layout.
// See viewer/layout.tsx.
export const dynamic = 'force-dynamic';

export default async function ViewerPage({ params }: { params: { shareId: string } }) {
  try {
    const payload = await apiServer.resolveShare(params.shareId);
    return <ViewerShell payload={payload} />;
  } catch {
    notFound();
  }
}
