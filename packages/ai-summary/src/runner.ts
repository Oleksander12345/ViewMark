import type { PrismaClient } from '@viewmark/db';
import type { PersistedSceneAnalysis, RuleIssueCandidate } from '@viewmark/scene-analyzer';

import { clearAiSummaryError, recordAiSummaryError } from './error-store';
import { AI_SUMMARY_PROMPT_VERSION, buildAiSummaryInput } from './prompt-builder';
import { persistAiSummary } from './persist';
import type { AiSummaryProvider } from './provider';
import type { AiSummary, AiSummaryEvent } from './types';

export type RunAiSummaryInput = {
  prisma: PrismaClient;
  provider: AiSummaryProvider;
  modelVersionId: string;
  sourceFormat: string;
  conversionProvider: string | null;
  conversionErrorMessage: string | null;
  analysis: PersistedSceneAnalysis;
  issues: RuleIssueCandidate[];
  missingTextureSamples: string[];
  missingTextureCount: number | null;
  onEvent?: (event: AiSummaryEvent) => void;
};

export type RunAiSummaryResult =
  | { ok: 'skipped'; reason: string }
  | { ok: 'persisted'; summary: AiSummary }
  | { ok: 'failed'; error: string };

/**
 * Top-level orchestrator the workers call right after `runSceneAnalysis()`
 * completes successfully.
 *
 * Failure isolation: this function never throws. Any provider/parse/DB
 * error is recorded as `metadata.aiSummaryError` and reported via
 * `onEvent({kind:'failure'})`. The caller treats the AI step as best-effort.
 */
export async function runAiSummary(input: RunAiSummaryInput): Promise<RunAiSummaryResult> {
  const { provider, onEvent } = input;

  if (!provider.enabled) {
    const reason = provider.disabledReason ?? 'disabled';
    onEvent?.({ kind: 'skipped', reason });
    return { ok: 'skipped', reason };
  }

  const started = Date.now();
  try {
    const promptInput = buildAiSummaryInput({
      modelVersionId: input.modelVersionId,
      sourceFormat: input.sourceFormat,
      conversionProvider: input.conversionProvider,
      conversionErrorMessage: input.conversionErrorMessage,
      analysis: input.analysis,
      issues: input.issues,
      missingTextureSamples: input.missingTextureSamples,
      missingTextureCount: input.missingTextureCount,
    });

    const summary = await provider.generate(promptInput);
    await persistAiSummary(input.prisma, input.modelVersionId, summary, {
      model: provider.model,
      provider: provider.providerName,
      promptVersion: AI_SUMMARY_PROMPT_VERSION,
      issueCountUsed: promptInput.detectedIssues.length,
      perMeshCountUsed: promptInput.heaviestMeshes.length,
    });
    await clearAiSummaryError(input.prisma, input.modelVersionId);

    onEvent?.({ kind: 'success', durationMs: Date.now() - started });
    return { ok: 'persisted', summary };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Best-effort: a failure to record the failure is logged but never
    // thrown — the worker must not crash because the AI step couldn't
    // write a marker to the DB.
    try {
      await recordAiSummaryError(input.prisma, input.modelVersionId, message, provider.model);
    } catch (recordErr) {
      const recordMsg = recordErr instanceof Error ? recordErr.message : String(recordErr);
      onEvent?.({
        kind: 'failure',
        durationMs: Date.now() - started,
        message: `${message} (and failed to record: ${recordMsg})`,
      });
      return { ok: 'failed', error: message };
    }
    onEvent?.({ kind: 'failure', durationMs: Date.now() - started, message });
    return { ok: 'failed', error: message };
  }
}
