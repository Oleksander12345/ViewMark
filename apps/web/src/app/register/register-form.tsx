'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { ApiError, api } from '@/lib/api';

export function RegisterForm() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.register({
        email,
        password,
        ...(name ? { name } : {}),
        ...(workspaceName ? { workspaceName } : {}),
      });
      router.push('/dashboard');
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError) {
        setError(
          e.status === 409
            ? 'An account with that email already exists. Try signing in instead.'
            : e.status === 400
              ? 'Please check the form — at least one field is invalid.'
              : 'Could not create your account. Please try again.',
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
        <h1 className="text-2xl font-semibold tracking-tight text-ink-50">
          Create a ViewMark account
        </h1>
        <p className="mt-1 text-sm text-ink-200/60">
          Already have one?{' '}
          <Link href="/login" className="text-accent-300 hover:text-accent-200">
            Sign in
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
          autoComplete="new-password"
          minLength={8}
          required
          value={password}
          onChange={setPassword}
          disabled={busy}
        />
        <Field
          label="Your name (optional)"
          type="text"
          autoComplete="name"
          value={name}
          onChange={setName}
          disabled={busy}
        />
        <Field
          label="Workspace name (optional)"
          type="text"
          placeholder="My studio"
          value={workspaceName}
          onChange={setWorkspaceName}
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
          disabled={busy || !email || password.length < 8}
        >
          {busy ? 'Creating account…' : 'Create account'}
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
