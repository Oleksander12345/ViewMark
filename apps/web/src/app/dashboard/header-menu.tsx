'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { api } from '@/lib/api';
import type { UserDto, WorkspaceRoleDto } from '@viewmark/contracts';

/**
 * Compact header chip with the active workspace + role and a logout
 * button. Kept client-side so the logout action can mutate the cookie
 * and refresh the RSC tree without a full page reload.
 */
export function DashboardHeaderMenu({
  user,
  workspaceLabel,
  workspaceRole,
}: {
  user: UserDto;
  workspaceLabel: string;
  workspaceRole: WorkspaceRoleDto | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);

  async function onLogout() {
    setBusy(true);
    setSignOutFailed(false);
    try {
      await api.logout();
      router.push('/login');
      router.refresh();
    } catch {
      setSignOutFailed(true);
      setBusy(false);
    }
  }

  return (
    <nav className="flex items-center gap-2 text-xs text-ink-200/70">
      <span
        className="inline-flex items-center gap-1.5 rounded-md border border-ink-700/80 bg-ink-900/60 px-2 py-1"
        title={workspaceRole ? `Role: ${workspaceRole.toLowerCase()}` : undefined}
      >
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-status-ready-400" />
        {workspaceLabel}
      </span>
      <span className="hidden text-ink-200/55 sm:inline">{user.email}</span>
      {signOutFailed && <span role="alert">Could not sign out. Try again.</span>}
      <button type="button" onClick={onLogout} disabled={busy} className="vm-btn-ghost">
        {busy ? 'Signing out…' : 'Sign out'}
      </button>
    </nav>
  );
}
