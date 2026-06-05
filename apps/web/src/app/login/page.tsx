import { redirect } from 'next/navigation';

import { apiServer } from '@/lib/api-server';

import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

/**
 * Already-signed-in users land on /dashboard directly so a stale tab
 * doesn't show a misleading login form. The actual form lives in the
 * client component below.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: { next?: string };
}) {
  const session = await apiServer.meOrNull();
  if (session) redirect(safeReturnTo(searchParams.next));
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-12">
      <LoginForm next={safeReturnTo(searchParams.next)} />
    </main>
  );
}

/** Allow only same-origin relative paths so a copy-pasted `?next=https://...`
 *  link can't be turned into an open redirect. */
function safeReturnTo(raw: string | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/dashboard';
  return raw;
}
