import 'dotenv/config';

import {
  createAiSummaryProvider,
  runAiSummary,
  type AiSummaryEvent,
} from '@viewmark/ai-summary';
import { prisma } from '@viewmark/db';
import { readMissingTextures, type PersistedSceneAnalysis, type RuleIssueCandidate } from '@viewmark/scene-analyzer';

/**
 * Manual smoke-test for the AI summary pipeline.
 *
 * Usage:
 *   pnpm --filter @viewmark/worker ai:summary -- --modelVersionId=cl...
 *
 * Behavior:
 *   - Loads env (`.env` in apps/worker).
 *   - Builds the provider exactly the way the worker does at startup. A
 *     missing ANTHROPIC_API_KEY or AI_SUMMARY_DISABLED=true skips
 *     cleanly with exit 0 — same contract as the worker.
 *   - Reads `metadata.sceneAnalysis` + current OPEN RULE issues +
 *     missing textures from the latest ProcessingJob. Refuses to run
 *     if no scene analysis snapshot is on the version.
 *   - Calls `runAiSummary` (never throws — failures land in
 *     `metadata.aiSummaryError`).
 *   - Prints the discriminated result as JSON on stdout.
 *
 * Safety: this script is intentionally NOT wired into vitest. It is the
 * only place in the worker that may dial out to the real Anthropic API,
 * and it requires `ANTHROPIC_API_KEY` to do so.
 */
async function main(): Promise<void> {
  const modelVersionId = parseFlag('modelVersionId');
  if (!modelVersionId) {
    fail(
      'Missing --modelVersionId.\n\n' +
        'Usage: pnpm --filter @viewmark/worker ai:summary -- --modelVersionId=<cuid>',
    );
  }

  const provider = createAiSummaryProvider(process.env);
  if (!provider.enabled) {
    print({ status: 'skipped', reason: provider.disabledReason ?? 'disabled' });
    return;
  }

  const mv = await prisma.modelVersion.findUnique({
    where: { id: modelVersionId },
    select: {
      id: true,
      sourceFormat: true,
      conversionProvider: true,
      errorMessage: true,
      metadata: true,
    },
  });
  if (!mv) fail(`ModelVersion ${modelVersionId} not found`);

  const sceneAnalysis = pickSceneAnalysis(mv.metadata);
  if (!sceneAnalysis) {
    fail(
      `ModelVersion ${modelVersionId} has no metadata.sceneAnalysis. ` +
        'Run scene analysis first, then retry.',
    );
  }

  const issues = await loadRuleIssues(modelVersionId);
  const missingTextures = await readMissingTextures(prisma, modelVersionId);

  const result = await runAiSummary({
    prisma,
    provider,
    modelVersionId,
    sourceFormat: mv.sourceFormat,
    conversionProvider: mv.conversionProvider,
    conversionErrorMessage: mv.errorMessage,
    analysis: sceneAnalysis,
    issues,
    missingTextureSamples: missingTextures ?? [],
    missingTextureCount: missingTextures?.length ?? null,
    onEvent: (event: AiSummaryEvent) => {
      // eslint-disable-next-line no-console
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          tag: 'ai-summary-script',
          modelVersionId,
          ...event,
        }),
      );
    },
  });

  print(result);
}

function parseFlag(name: string): string | null {
  const prefix = `--${name}=`;
  const match = process.argv.find((a) => a.startsWith(prefix));
  if (match) return match.slice(prefix.length);
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1] ?? null;
  return null;
}

function pickSceneAnalysis(raw: unknown): PersistedSceneAnalysis | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const meta = raw as Record<string, unknown>;
  const v = meta.sceneAnalysis;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const obj = v as Record<string, unknown>;
  if (typeof obj.version !== 'number' || obj.source !== 'scene-analyzer') return null;
  if (!obj.summary || typeof obj.summary !== 'object') return null;
  if (!Array.isArray(obj.perMesh)) return null;
  return obj as unknown as PersistedSceneAnalysis;
}

async function loadRuleIssues(modelVersionId: string): Promise<RuleIssueCandidate[]> {
  const rows = await prisma.sceneIssue.findMany({
    where: { modelVersionId, source: 'RULE', status: 'OPEN' },
  });
  return rows.map((r): RuleIssueCandidate => ({
    type: r.type as RuleIssueCandidate['type'],
    severity: r.severity as RuleIssueCandidate['severity'],
    title: r.title,
    description: r.description,
    ...(r.meshName ? { meshName: r.meshName } : {}),
    ...(r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
      ? { metadata: r.metadata as Record<string, unknown> }
      : {}),
  }));
}

function print(value: unknown): void {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(value, null, 2));
}

function fail(message: string): never {
  // eslint-disable-next-line no-console
  console.error(message);
  process.exit(1);
}

main()
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[ai-summary] unexpected error:', err instanceof Error ? err.stack ?? err.message : err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
