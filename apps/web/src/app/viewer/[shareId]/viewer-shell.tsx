'use client';

import type { ViewerPayloadDto } from '@viewmark/contracts';
import dynamic from 'next/dynamic';

// Dynamic import: Babylon.js (the heavy dep) is only loaded on the viewer route,
// not in the dashboard bundle. SSR disabled because it needs DOM + WebGL/WebGPU.
const ViewerCanvas = dynamic(() => import('./viewer-canvas').then((m) => m.ViewerCanvas), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center text-white/80">
      Loading 3D viewer…
    </div>
  ),
});

export function ViewerShell({ payload }: { payload: ViewerPayloadDto }) {
  return <ViewerCanvas payload={payload} />;
}
