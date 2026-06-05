'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { ApiError, api } from '@/lib/api';

export function LoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.login({ email, password });
      router.push(next);
      router.refresh(); // Trigger RSC re-render so the dashboard sees the cookie.
    } catch (e) {
      if (e instanceof ApiError) {
        setError(
          e.status === 401
            ? 'Invalid email or password.'
            : 'Could not sign you in. Please try again.',
        );
      } else {
        setError('Network error. Check your connection.');
      }
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink-50">Sign in to ViewMark</h1>
        <p className="mt-1 text-sm text-ink-200/60">
          Welcome back. New here?{' '}
          <Link href="/register" className="text-accent-300 hover:text-accent-200">
            Create an account
          </Link>
          .
        </p>
      </div>
      <form onSubmit={onSubmit} className="vm-card vm-card-body space-y-4">
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={setEmail}
          disabled={busy}
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={setPassword}
          disabled={busy}
        />
        {error ? (
          <p className="text-sm text-status-fail-400" role="alert">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          className="vm-btn-primary w-full"
          disabled={busy || !email || !password}
        >
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  ...props
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  return (
    <label className="block space-y-1.5">
      <span className="vm-label">{label}</span>
      <input
        {...props}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="block w-full rounded-md border border-ink-700/70 bg-ink-900/60 px-3 py-2 text-sm text-ink-50 outline-none transition focus:border-accent-500/70 focus:ring-2 focus:ring-accent-500/30 disabled:opacity-60"
      />
    </label>
  );
}
