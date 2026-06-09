/**
 * One-off: re-run the scene-optimizer on an already-converted `processed.glb`
 * (no 3ds Max) so an existing model version gets re-packaged with the current
 * optimizer — e.g. the Phase 1 split-manifest layout. Overwrites the scene
 * package in place and refreshes `ModelVersion.metadata.viewerAsset`.
 *
 * Usage (env must carry DATABASE_URL + S3_*):
 *   ts-node src/scripts/reoptimize.ts <modelVersionId> <processedKey>
 *
 * Set VIEWMARK_INSTANCE=1 to rebuild with GPU instancing (identical local
 * geometry collapsed into instanced chunks). Off by default.
 */
import { PrismaClient } from '@viewmark/db';
import { runScenePackageBuild } from '@viewmark/scene-optimizer';
import { createStorageFromEnv } from '@viewmark/storage';

async function main(): Promise<void> {
  const modelVersionId = process.argv[2];
  const processedKey = process.argv[3];
  if (!modelVersionId || !processedKey) {
    throw new Error('usage: reoptimize <modelVersionId> <processedKey>');
  }

  const storage = createStorageFromEnv({
    STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_REGION: process.env.S3_REGION,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
    S3_PUBLIC_BASE_URL: process.env.S3_PUBLIC_BASE_URL,
  });
  const prisma = new PrismaClient();

  const instance = process.env.VIEWMARK_INSTANCE === '1';
  const lod = process.env.VIEWMARK_LOD === '1';
  // streaming omitted → runScenePackageBuild auto-resolves from VIEWMARK_STREAMING
  // + GLB size (same as production). Force it with VIEWMARK_STREAMING=1|0.
  const streamingEnv = process.env.VIEWMARK_STREAMING ?? 'auto';
  // eslint-disable-next-line no-console
  console.log(`[reoptimize] start mv=${modelVersionId} key=${processedKey} instance=${instance} lod=${lod} streaming=${streamingEnv}`);
  const res = await runScenePackageBuild({
    prisma,
    storage,
    modelVersionId,
    processedKey,
    instance,
    lod,
    onEvent: (event, payload) => {
      // eslint-disable-next-line no-console
      console.log(`[reoptimize] ${event}`, JSON.stringify(payload));
    },
  });
  // eslint-disable-next-line no-console
  console.log('[reoptimize] result', JSON.stringify(res, null, 2));
  await prisma.$disconnect();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[reoptimize] FAILED', err);
  process.exit(1);
});
