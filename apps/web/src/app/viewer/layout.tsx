import type { ReactNode } from 'react';

// Full-bleed layout for the public viewer. Intentionally distinct from the
// dashboard so the viewer bundle stays small and the chrome stays minimal.
export default function ViewerLayout({ children }: { children: ReactNode }) {
  return <div className="h-screen w-screen overflow-hidden bg-black">{children}</div>;
}
