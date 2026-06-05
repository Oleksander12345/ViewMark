import { redirect } from 'next/navigation';

import { apiServer } from '@/lib/api-server';

import { RegisterForm } from './register-form';

export const dynamic = 'force-dynamic';

export default async function RegisterPage() {
  const session = await apiServer.meOrNull();
  if (session) redirect('/dashboard');
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-12">
      <RegisterForm />
    </main>
  );
}
