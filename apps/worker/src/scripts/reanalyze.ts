/**
 * Re-run the scene-analyzer on an already-processed model version and update
 * the SceneIssues in the DB — without re-running 3ds Max or the optimizer.
 * Useful after analyzer rule fixes (e.g. the below-floor centre-based check).
 *
 * Usage:
 *   ts-node src/scripts/reanalyze.ts <modelVersionId> <processedKey>
 */
import { PrismaClient } from '@viewmark/db';
import { runSceneAnalysis } from '@viewmark/scene-analyzer';
import { createStorageFromEnv } from '@viewmark/storage';

async function main(): Promise<void> {
  const modelVersionId = process.argv[2];
  const processedKey   = process.argv[3];
  if (!modelVersionId || !processedKey) {
    throw new Error('usage: reanalyze <modelVersionId> <processedKey>');
  }

  const storage = createStorageFromEnv({
    STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    S3_ENDPOINT:      process.env.S3_ENDPOINT,
    S3_REGION:        process.env.S3_REGION,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_BUCKET:        process.env.S3_BUCKET,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
    S3_PUBLIC_BASE_URL:  process.env.S3_PUBLIC_BASE_URL,
  });
  const prisma = new PrismaClient();

  // eslint-disable-next-line no-console
  console.log(`[reanalyze] running analysis on mv=${modelVersionId} key=${processedKey}`);
  const result = await runSceneAnalysis({ prisma, storage, modelVersionId, processedKey, format: 'GLB' });
  if (result.ok) {
    // eslint-disable-next-line no-console
    console.log(`[reanalyze] done — deleted ${result.persisted.deleted}, created ${result.persisted.created} issues`);
  } else {
    // eslint-disable-next-line no-console
    console.error('[reanalyze] analysis failed:', result.error);
    process.exit(1);
  }
  await prisma.$disconnect();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[reanalyze] FAILED', err);
  process.exit(1);
});
