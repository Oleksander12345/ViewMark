'use client';

import { useEffect, useState } from 'react';

import { api } from '@/lib/api';

const MAX_THUMBNAILS = 16;

export function ProjectThumbnail({
  projectId,
  versionId,
  cache,
}: {
  projectId: string;
  versionId: string;
  cache: Map<string, string>;
}) {
  const cacheKey = JSON.stringify([projectId, versionId]);
  const [image, setImage] = useState(() => cache.get(cacheKey) ?? null);

  useEffect(() => {
    const cached = cache.get(cacheKey);
    if (cached !== undefined) {
      cache.delete(cacheKey);
      cache.set(cacheKey, cached);
      setImage(cached);
      return;
    }

    let cancelled = false;
    let dispose: (() => void) | undefined;

    async function renderThumbnail() {
      try {
        const preview = await api.resolvePreview(projectId, versionId);
        if (cancelled || preview.modelVersion.id !== versionId) return;

        const { createViewerEngine, loadGltfModel, computeSceneBounds, frameCameraOnBounds } =
          await import('@viewmark/viewer-core');
        if (cancelled) return;

        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 270;
        const viewer = await createViewerEngine(canvas, { preferWebGPU: false });
        if (cancelled) {
          viewer.dispose();
          return;
        }

        dispose = viewer.dispose;
        viewer.engine.stopRenderLoop();
        const url = new URL(`/api${preview.modelVersion.modelUrl}`, window.location.origin);
        const model = await loadGltfModel(viewer.scene, url.href);
        if (cancelled || !model.meshes.some((mesh) => mesh.getTotalVertices() > 0)) return;

        frameCameraOnBounds(viewer.camera, computeSceneBounds(viewer.scene), {
          radiusFactor: 1.35,
        });
        await viewer.scene.whenReadyAsync();
        if (cancelled) return;
        viewer.scene.render();
        const thumbnail = canvas.toDataURL();
        cache.set(cacheKey, thumbnail);
        const oldestKey = cache.keys().next().value;
        if (cache.size > MAX_THUMBNAILS && oldestKey !== undefined) cache.delete(oldestKey);
        setImage(thumbnail);
      } catch {
        // Keep the project glyph when the private asset or renderer is unavailable.
      } finally {
        dispose?.();
        dispose = undefined;
      }
    }

    void renderThumbnail();
    return () => {
      cancelled = true;
      dispose?.();
      dispose = undefined;
    };
  }, [cache, cacheKey, projectId, versionId]);

  if (!image) return null;
  return (
    // The image is generated in this browser and has no server URL.
    <img
      src={image}
      alt="Active model thumbnail"
      className="absolute inset-0 h-full w-full object-cover"
    />
  );
}
