import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { enqueueModelProcessing } from '../queue';
import { logJob } from '../log';
import {
  ArchiveError,
  extractMaxArchive,
  readArchiveLimits,
  type ExtractedArchive,
} from './archive-extract';
import { BoundedCapture } from './bounded-output';
import {
  killProcessTree,
  readMemoryCapBytes,
  readSystemHeadroomBytes,
  sampleSystemMemory,
  startMemoryWatchdog,
} from './memory-watchdog';
import { parseMaxReportJson, sanitizeMaxReport, type SanitizedReport } from './report-parser';
import {
  classifyExportFailure,
  createSplitPolicyConfig,
  planInitialExport,
  planRetryExport,
  type ExportFailureTrigger,
  type ExportPlan,
  type SplitPolicyConfig,
  type SplitStrategy,
} from './split-policy';
import { markConverted, markConverting, markFailed } from './state';
import type { ConversionResult, ConverterDeps } from './types';

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000; // 15 min
/** Default cap on captured stdout/stderr (chars). Keeps head+tail, drops middle. */
const DEFAULT_LOG_CAP_CHARS = 1_000_000; // ~1 MB per stream
const MODE = 'windows-local' as const;

type WindowsConfig = {
  batchExe?: string;
  maxExe?: string;
  scriptPath: string;
  tempBaseDir: string;
  timeoutMs: number;
  keepFailedTemp: boolean;
  logCapChars: number;
  /**
   * Requested split strategy from env: `off | selected | merge | auto`.
   * `auto` resolves at runtime against the source size.
   */
  splitStrategyRequested: SplitStrategy;
  splitPolicy: SplitPolicyConfig;
  /** Opt-in material proxy normalization (off by default). */
  normalizeMaterials: boolean;
  /** 3ds Max process-tree commit cap in bytes; 0 disables the tree check. */
  memoryCapBytes: number;
  /** System commit-headroom floor in bytes; 0 disables the system check. */
  systemHeadroomBytes: number;
  /**
   * Pre-flight multiplier: refuse to start 3ds Max when system commit
   * headroom < source bytes × this factor. Measured on real 2 GB sources:
   * 3dsmax.exe + MaxATFExporter.exe peak at >= 11× the .max size in commit.
   * 0 disables the pre-flight.
   */
  preflightFactor: number;
};

const VALID_SPLIT_STRATEGIES = ['off', 'selected', 'merge', 'auto'] as const;

/**
 * Default auto-split threshold. A .max this size makes 3ds Max + its glTF
 * exporter peak at ~7× the source (measured: 2 GB → ~14 GB combined), so
 * sources at/over 1 GB export per-batch to bound the exporter's peak.
 */

function readConfig(env: NodeJS.ProcessEnv): WindowsConfig {
  // `auto` by default: small .max behave exactly as before; only sources over
  // the threshold flip to the (safe) `selected` split. Opt out with `off`.
  const requested = (env.MAX_SPLIT_STRATEGY ?? 'auto').toLowerCase();
  return {
    batchExe: env.MAX_3DSMAX_BATCH_PATH,
    maxExe: env.MAX_3DSMAX_EXE_PATH,
    scriptPath: env.MAX_CONVERTER_SCRIPT_PATH ?? '',
    tempBaseDir: env.MAX_CONVERTER_TEMP_DIR ?? 'C:\\viewmark\\tmp',
    timeoutMs: Number(env.MAX_CONVERTER_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
    keepFailedTemp: env.MAX_CONVERTER_KEEP_FAILED_TEMP === 'true',
    logCapChars: Number(env.MAX_CONVERTER_LOG_CAP_BYTES ?? DEFAULT_LOG_CAP_CHARS),
    splitStrategyRequested: (VALID_SPLIT_STRATEGIES as readonly string[]).includes(requested)
      ? (requested as SplitStrategy)
      : 'auto',
    splitPolicy: createSplitPolicyConfig(env),
    normalizeMaterials: env.MAX_NORMALIZE_MATERIALS === 'true',
    memoryCapBytes: readMemoryCapBytes(env),
    systemHeadroomBytes: readSystemHeadroomBytes(env),
    preflightFactor: parsePreflightFactor(env.MAX_CONVERTER_PREFLIGHT_FACTOR),
  };
}

/** Default off: try the conversion and let the runtime watchdog enforce safety. */
const DEFAULT_PREFLIGHT_FACTOR = 0;

/** Pre-flight factor from env. Explicit 0 (or negative) disables; garbage → default. */
export function parsePreflightFactor(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_PREFLIGHT_FACTOR;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_PREFLIGHT_FACTOR;
  return Math.max(0, n);
}

/**
 * Auto-split threshold from env. Explicit `0` (or negative) disables the
 * threshold — auto mode then never splits. Unset/garbage → 1 GB default.
 */

/**
 * Resolve `auto` against the source size. `merge` is intentionally NOT
 * picked automatically — it can shift parent/child world transforms.
 * Operators who want it must spell it out via env.
 */

/**
 * Windows-local converter.
 *
 * High-level flow (executed on a Windows host with 3ds Max installed):
 *   1. Resolve unique temp dir under MAX_CONVERTER_TEMP_DIR.
 *   2. Pull the original .max from storage into temp/in.max.
 *   3. Spawn 3dsmaxbatch.exe with our MAXScript, passing input/output paths.
 *      Fall back to 3dsmax.exe -U PythonHost / -secure off if the batch
 *      binary is not configured.
 *   4. Apply a hard timeout (MAX_CONVERTER_TIMEOUT_MS).
 *   5. On success: upload temp/out.glb to storage at processedKey.
 *   6. Read the MAXScript JSON report if produced (objectCount, warnings...).
 *   7. Mark READY; clean up temp dir unless MAX_CONVERTER_KEEP_FAILED_TEMP.
 *
 * Until a Windows machine is available, this function must not be called.
 * Setting MAX_CONVERTER_MODE=windows-local on MacOS/Linux will reach this
 * code and fail fast with a clear, useful error message.
 */
export async function convertWindowsLocalJob({
  job,
  prisma,
  storage,
  env,
}: ConverterDeps): Promise<ConversionResult> {
  const { modelVersionId, processingJobId } = job.data;
  const cfg = readConfig(env);

  const mv = await prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
  if (!mv) throw new Error(`ModelVersion ${modelVersionId} not found`);

  // Don't even start on a non-Windows OS — bail with a clear message.
  if (process.platform !== 'win32') {
    const message =
      `windows-local mode requires Windows (current platform: ${process.platform}). ` +
      `Use MAX_CONVERTER_MODE=mock for local development on MacOS/Linux.`;
    await markFailed(prisma, {
      modelVersionId,
      processingJobId,
      message,
      contextPatch: { mode: MODE, platform: process.platform },
    });
    logJob({
      event: 'job.failed',
      modelVersionId,
      processingJobId,
      sourceFormat: mv.sourceFormat,
      mode: MODE,
      message,
    });
    throw new Error(message);
  }

  if (!cfg.batchExe && !cfg.maxExe) {
    const message =
      'Neither MAX_3DSMAX_BATCH_PATH nor MAX_3DSMAX_EXE_PATH is set. ' +
      'Point one of them at the 3ds Max executable.';
    await markFailed(prisma, {
      modelVersionId,
      processingJobId,
      message,
      contextPatch: { mode: MODE, platform: process.platform },
    });
    logJob({
      event: 'job.failed',
      modelVersionId,
      processingJobId,
      sourceFormat: mv.sourceFormat,
      mode: MODE,
      message,
    });
    throw new Error(message);
  }
  if (!cfg.scriptPath) {
    const message =
      'MAX_CONVERTER_SCRIPT_PATH is not set. Copy ' +
      'packages/max-scripts/export-to-glb.ms onto the Windows machine and ' +
      'point this env var at it.';
    await markFailed(prisma, {
      modelVersionId,
      processingJobId,
      message,
      contextPatch: { mode: MODE, platform: process.platform, scriptPath: cfg.scriptPath },
    });
    logJob({
      event: 'job.failed',
      modelVersionId,
      processingJobId,
      sourceFormat: mv.sourceFormat,
      mode: MODE,
      message,
    });
    throw new Error(message);
  }

  const tempDir = join(cfg.tempBaseDir, `${mv.id}-${Date.now()}`);
  // For plain MAX uploads the downloaded original lives at `in.max`. For
  // MAX_ARCHIVE uploads we drop the .zip into `archive.zip`, extract it,
  // and rebind `inputPath` to the discovered .max inside.
  const archivePath = join(tempDir, 'archive.zip');
  let inputPath = join(tempDir, 'in.max');

  const isArchive = mv.sourceFormat === 'MAX_ARCHIVE';
  let archive: ExtractedArchive | null = null;

  await markConverting(prisma, modelVersionId, processingJobId, {
    mode: MODE,
    platform: process.platform,
    inputFileSize: mv.originalSize,
    tempDir,
    scriptPath: cfg.scriptPath,
    sourceFormat: mv.sourceFormat,
  });

  const startedAt = new Date();
  logJob({
    event: 'job.start',
    modelVersionId,
    processingJobId,
    sourceFormat: mv.sourceFormat,
    mode: MODE,
    originalKey: mv.originalKey,
    startedAt: startedAt.toISOString(),
  });

  let cleanupOnExit = true;
  let logsKey: string | null = null;
  let commandStr: string | undefined;
  let provider: 'MAXSCRIPT_3DSMAXBATCH' | 'MAXSCRIPT_3DSMAX' = 'MAXSCRIPT_3DSMAXBATCH';

  try {
    await mkdir(tempDir, { recursive: true });

    // Stream the upload to disk — we never want a 2-5 GB .max or .zip
    // sitting in a Buffer.concat next to a 3ds Max process that's already
    // close to its memory ceiling.
    const downloadTarget = isArchive ? archivePath : inputPath;
    const original = await storage.get(mv.originalKey);
    await pipeline(original.body, createWriteStream(downloadTarget));
    if (!statSync(downloadTarget).size) {
      throw new Error(
        `Downloaded ${isArchive ? '.zip archive' : '.max'} is empty: ${mv.originalKey}`,
      );
    }

    // For archive uploads, expand to a per-job extract dir under tempDir.
    // The MAXScript will recursively scan `assetSearchRoots` to relink
    // BitmapTextures by basename. On any extraction failure we abort
    // BEFORE spawning 3ds Max so the operator sees a clean message.
    let assetSearchRoots: string[] = [];
    if (isArchive) {
      try {
        archive = await extractMaxArchive(archivePath, tempDir, readArchiveLimits(env));
      } catch (e) {
        if (e instanceof ArchiveError) {
          throw new Error(`Archive rejected: ${e.message}`);
        }
        throw e;
      }
      inputPath = archive.maxFilePath;
      assetSearchRoots = archive.assetSearchRoots;
    }

    // ---- Fidelity-first split policy: plan + run the attempt ladder. -------
    // Use the on-disk scene size (the extracted .max for archives, not the
    // uploaded .zip) so size-based thresholds are accurate.
    const sceneBytes = statSync(inputPath).size;
    const initialPlan = planInitialExport(
      { requestedStrategy: cfg.splitStrategyRequested, fileSizeBytes: sceneBytes },
      cfg.splitPolicy,
    );

    // Never silently honor `off` for a large scene — the policy upgraded it.
    if (cfg.splitStrategyRequested === 'off' && initialPlan.effectiveStrategy !== 'off') {
      logJob({
        event: 'job.warning',
        modelVersionId,
        processingJobId,
        sourceFormat: mv.sourceFormat,
        mode: MODE,
        reason: initialPlan.reason,
        message: `MAX_SPLIT_STRATEGY=off ignored for large scene; monolithic export disabled; using ${initialPlan.effectiveStrategy} split`,
      });
    }

    // 3dsmaxbatch.exe is preferred because it doesn't open the UI. These are
    // attempt-invariant, so resolve them once.
    const useBatch = Boolean(cfg.batchExe);
    const exe = useBatch ? cfg.batchExe! : cfg.maxExe!;
    provider = useBatch ? 'MAXSCRIPT_3DSMAXBATCH' : 'MAXSCRIPT_3DSMAX';
    // `;`-joined dir list; forward slashes for -mxsString escape-safety.
    const rootsArg = assetSearchRoots.map(toMaxCliPath).join(';');

    type AttemptOutcome = {
      attemptDir: string;
      outputPath: string;
      exitCode?: number;
      stdout: string;
      stderr: string;
      report: SanitizedReport | null;
      exporterLog?: string;
      thrownMessage?: string;
    };

    // Run ONE export attempt in its own fresh directory + 3ds Max process — a
    // process that OOM'd / crashed / overran is never reused.
    const runOneAttempt = async (
      plan: ExportPlan,
      attemptIndex: number,
    ): Promise<AttemptOutcome> => {
      const attemptDir = join(tempDir, `attempt-${attemptIndex}`);
      await mkdir(attemptDir, { recursive: true });
      const outputPath = join(attemptDir, 'out.glb');
      const reportPath = join(attemptDir, 'report.json');
      const stdoutPath = join(attemptDir, 'stdout.log');
      const stderrPath = join(attemptDir, 'stderr.log');
      const exporterLogPath = `${outputPath}.log`;

      // Pre-flight only guards the MONOLITHIC path (factor is calibrated for a
      // single full export's ~11× peak). Split attempts rely on the runtime
      // watchdog so a conservative preflight can't wrongly block them.
      if (plan.effectiveStrategy === 'off' && cfg.preflightFactor > 0) {
        const neededBytes = Math.floor(sceneBytes * cfg.preflightFactor);
        const system = await sampleSystemMemory();
        if (system && system.freeCommitBytes < neededBytes) {
          const neededGb = (neededBytes / 1024 ** 3).toFixed(1);
          const haveGb = (system.freeCommitBytes / 1024 ** 3).toFixed(1);
          throw new Error(
            `Pre-flight: this scene needs ~${neededGb} GB of memory headroom to convert ` +
              `(${cfg.preflightFactor}× the ${Math.round(sceneBytes / 1024 / 1024)} MB source), ` +
              `but the node only has ${haveGb} GB free. Use a converter node with more ` +
              `RAM/pagefile, or tune MAX_CONVERTER_PREFLIGHT_FACTOR (0 disables).`,
          );
        }
      }

      const args = useBatch
        ? [
            cfg.scriptPath,
            '-mxsString',
            `input:${toMaxCliPath(inputPath)}`,
            '-mxsString',
            `output:${toMaxCliPath(outputPath)}`,
            '-mxsString',
            `splitStrategy:${plan.effectiveStrategy}`,
            '-mxsString',
            `splitBatchNodes:${plan.batchSize}`,
            '-mxsString',
            `requestedSplitStrategy:${plan.requestedStrategy}`,
            '-mxsString',
            `strategyReason:${plan.reason}`,
            '-mxsString',
            `assetSearchRoots:${rootsArg}`,
            '-mxsString',
            `normalizeMaterials:${cfg.normalizeMaterials ? '1' : '0'}`,
          ]
        : ['-U', 'MAXScript', cfg.scriptPath, '-q', '-silent', '-mip'];
      // Debug only — never includes env values that might carry credentials.
      commandStr = `${exe} ${args.map((a) => `"${a}"`).join(' ')}`;

      try {
        const run = await runWithTimeout(exe, args, {
          timeoutMs: cfg.timeoutMs,
          logCapChars: cfg.logCapChars,
          memoryCapBytes: cfg.memoryCapBytes,
          systemHeadroomBytes: cfg.systemHeadroomBytes,
        });
        await writeFile(stdoutPath, run.stdout);
        await writeFile(stderrPath, run.stderr);
        let report: SanitizedReport | null = null;
        if (existsSync(reportPath)) {
          try {
            report = sanitizeMaxReport(parseMaxReportJson(await readFile(reportPath, 'utf8')));
          } catch {
            report = null;
          }
        }
        let exporterLog: string | undefined;
        if (existsSync(exporterLogPath)) {
          try {
            exporterLog = (await readFile(exporterLogPath, 'utf8')).slice(0, 20_000);
          } catch {
            exporterLog = undefined;
          }
        }
        return {
          attemptDir,
          outputPath,
          exitCode: run.exitCode,
          stdout: run.stdout,
          stderr: run.stderr,
          report,
          exporterLog,
        };
      } catch (runErr) {
        // Timeout / watchdog breach / spawn error — surface as a classified
        // failure so the ladder can fall back instead of aborting outright.
        return {
          attemptDir,
          outputPath,
          stdout: '',
          stderr: '',
          report: null,
          thrownMessage: runErr instanceof Error ? runErr.message : String(runErr),
        };
      }
    };

    type AttemptRecord = {
      attemptNumber: number;
      requestedStrategy: string;
      attemptStrategy: string;
      strategyChangeReason: string;
      batchSize: number;
      exitCode?: number;
      reportSuccess: boolean | null;
      outputExists: boolean;
      producedParts: number;
      exporterErrorSignature: string | null;
      fallbackTrigger?: ExportFailureTrigger;
      errorMessage?: string;
    };

    // ---- The ladder: selected → merge → merge@reduced → controlled failure.
    let plan: ExportPlan = initialPlan;
    let attemptIndex = 0;
    const attempts: AttemptRecord[] = [];
    let lastTrigger: ExportFailureTrigger | undefined;
    let winner: { plan: ExportPlan; outcome: AttemptOutcome } | null = null;

    for (;;) {
      attemptIndex += 1;
      logJob({
        event: 'job.attempt',
        modelVersionId,
        processingJobId,
        sourceFormat: mv.sourceFormat,
        mode: MODE,
        attempt: attemptIndex,
        splitStrategy: plan.effectiveStrategy,
        effectiveStrategy: plan.effectiveStrategy,
        batchSize: plan.batchSize,
        reason: plan.reason,
        ...(plan.fallbackTrigger ? { fallbackTrigger: plan.fallbackTrigger } : {}),
      });

      const outcome = await runOneAttempt(plan, attemptIndex);
      const producedParts = outcome.report?.parts.length ?? 0;
      const reportSuccess = outcome.report ? outcome.report.success : null;
      const outputExists =
        plan.effectiveStrategy === 'off'
          ? existsSync(outcome.outputPath) && statSync(outcome.outputPath).size > 0
          : producedParts > 0;
      const attemptOk =
        !outcome.thrownMessage &&
        outcome.exitCode === 0 &&
        reportSuccess !== false &&
        outputExists;

      const record: AttemptRecord = {
        attemptNumber: attemptIndex,
        requestedStrategy: plan.requestedStrategy,
        attemptStrategy: plan.effectiveStrategy,
        strategyChangeReason: plan.reason,
        batchSize: plan.batchSize,
        exitCode: outcome.exitCode,
        reportSuccess,
        outputExists,
        producedParts,
        exporterErrorSignature: outcome.report?.strategyDiagnostics.exporterErrorSignature ?? null,
        ...(outcome.thrownMessage ? { errorMessage: outcome.thrownMessage.slice(0, 500) } : {}),
      };

      if (attemptOk) {
        attempts.push(record);
        winner = { plan, outcome };
        break;
      }

      const trigger = classifyExportFailure({
        exitCode: outcome.exitCode,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        exporterLog: outcome.exporterLog,
        errorMessage: outcome.thrownMessage,
        reportSuccess: outcome.report?.success,
        producedParts,
      });
      record.fallbackTrigger = trigger;
      lastTrigger = trigger;
      attempts.push(record);
      logJob({
        event: 'job.attempt-failed',
        modelVersionId,
        processingJobId,
        sourceFormat: mv.sourceFormat,
        mode: MODE,
        attempt: attemptIndex,
        splitStrategy: plan.effectiveStrategy,
        batchSize: plan.batchSize,
        fallbackTrigger: trigger,
        ...(outcome.exitCode !== undefined ? { exitCode: outcome.exitCode } : {}),
        message: outcome.thrownMessage ?? `attempt failed (${trigger})`,
      });

      const next = planRetryExport(plan, trigger, cfg.splitPolicy);
      if (!next) {
        // Controlled failure with diagnostics. Monolithic is NEVER retried
        // after a safety-classified failure (planRetryExport enforces this).
        throw new Error(
          `MAX conversion failed after ${attemptIndex} attempt(s). ` +
            `Last: strategy="${plan.effectiveStrategy}" batch=${plan.batchSize} trigger=${trigger}. ` +
            `${outcome.thrownMessage ?? 'See conversion logs for details.'}`,
        );
      }
      plan = next;
    }

    const winningPlan = winner.plan;
    const splitStrategyResolved = winningPlan.effectiveStrategy;
    const sanitizedReport = winner.outcome.report;
    const winDir = winner.outcome.attemptDir;
    const outputPath = winner.outcome.outputPath;
    const winnerStdout = winner.outcome.stdout;
    const winnerStderr = winner.outcome.stderr;

    const baseKey = `projects/${mv.projectId}/versions/${mv.id}`;
    const useSplit = splitStrategyResolved !== 'off' && (sanitizedReport?.parts.length ?? 0) > 0;

    // `processedKey` is the PRIMARY GLB (compat: exists/size checks, viewer
    // Babylon fallback). For a split export it's part 0; `conversionParts`
    // carries every part for the optimizer to merge.
    let processedKey: string;
    let primarySize: number;
    let conversionParts: string[] | undefined;

    if (useSplit) {
      const partKeys: string[] = [];
      for (const baseName of sanitizedReport!.parts) {
        const partPath = join(winDir, baseName);
        if (!existsSync(partPath) || statSync(partPath).size === 0) {
          throw new Error(`Split export listed "${baseName}" but the file is missing or empty.`);
        }
        const partKey = `${baseKey}/parts/${baseName}`;
        await storage.put({
          key: partKey,
          body: createReadStream(partPath),
          contentType: 'model/gltf-binary',
          size: statSync(partPath).size,
        });
        partKeys.push(partKey);
      }
      conversionParts = partKeys;
      processedKey = partKeys[0]!;
      primarySize = statSync(join(winDir, sanitizedReport!.parts[0]!)).size;
    } else {
      if (!existsSync(outputPath) || statSync(outputPath).size === 0) {
        throw new Error(
          'MAXScript finished but no .glb was produced. ' +
            'Check for missing plugins or unsupported renderer-specific materials.',
        );
      }
      processedKey = `${baseKey}/processed.glb`;
      primarySize = statSync(outputPath).size;
      await storage.put({
        key: processedKey,
        body: createReadStream(outputPath),
        contentType: 'model/gltf-binary',
        size: primarySize,
      });
      const ok = await storage.exists(processedKey);
      if (!ok) throw new Error(`Failed to store processed asset at "${processedKey}"`);
    }
    const size = primarySize;

    const logsKeyCandidate = `projects/${mv.projectId}/versions/${mv.id}/conversion-logs.txt`;
    await storage.put({
      key: logsKeyCandidate,
      body: Buffer.from(
        `--- stdout ---\n${winnerStdout}\n--- stderr ---\n${winnerStderr}\n`,
        'utf8',
      ),
      contentType: 'text/plain; charset=utf-8',
    });
    logsKey = logsKeyCandidate;

    // What lands on ModelVersion.metadata. Strip the texture
    // diagnostics from the raw report — they're sanitized once and
    // surface on ProcessingJob.metadata; carrying them twice would
    // double the JSON for no reader.
    const runResult = {
      provider,
      report: sanitizedReport
        ? {
            success: sanitizedReport.success,
            outputFileSize: sanitizedReport.outputFileSize,
            objectCount: sanitizedReport.objectCount,
            materialCount: sanitizedReport.materialCount,
            warnings: sanitizedReport.warnings,
          }
        : null,
      processedSize: size,
      tempDir,
      // Fidelity-first split policy outcome — what was requested, what actually
      // ran, why it changed, and the full attempt ladder for triage.
      strategy: {
        requestedStrategy: winningPlan.requestedStrategy,
        effectiveStrategy: splitStrategyResolved,
        strategyChangeReason: winningPlan.reason,
        batchSize: winningPlan.batchSize,
        mergeFallbackEnabled: winningPlan.mergeFallbackEnabled,
        attemptCount: attemptIndex,
        ...(lastTrigger ? { fallbackTrigger: lastTrigger } : {}),
        attempts,
      },
      // When the scene was split, the optimizer must consume + merge every part;
      // process-model reads this off ModelVersion.metadata. Absent for single export.
      ...(conversionParts ? { conversionParts } : {}),
    };

    await markConverted(prisma, {
      modelVersionId,
      processingJobId,
      processedKey,
      provider,
      runResult,
      contextPatch: {
        outputFileSize: size,
        command: commandStr,
        ...(sanitizedReport
          ? { textureDiagnostics: sanitizedReport.textureDiagnostics }
          : {}),
        ...(archive
          ? {
              archive: archive.archiveDiagnostics,
              // Echo the resolved roots count so the operator can sanity-check
              // the relink scan landed on the right places — basenames only.
            }
          : {}),
        ...(sanitizedReport
          ? {
              splitExport: pickSplitExportContext(sanitizedReport, winningPlan, cfg),
              ...(sanitizedReport.materialNormalization
                ? { materialNormalization: sanitizedReport.materialNormalization }
                : {}),
            }
          : {}),
      },
      logsKey,
    });
    // Hand off to the model-processing pipeline (optimize → scene package →
    // analyze → READY) — the same path native GLB uploads take. Without this,
    // converted MAX versions reached READY with no viewable scene package.
    await enqueueModelProcessing(
      prisma,
      {
        host: env.REDIS_HOST ?? 'localhost',
        port: Number(env.REDIS_PORT ?? 6379),
        password: env.REDIS_PASSWORD || undefined,
      },
      modelVersionId,
    );

    const finishedAt = new Date();
    logJob({
      event: 'job.success',
      modelVersionId,
      processingJobId,
      sourceFormat: mv.sourceFormat,
      conversionProvider: provider,
      mode: MODE,
      originalKey: mv.originalKey,
      processedKey,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
    });

    return { status: 'CONVERTED', processedKey, provider, metadata: runResult };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    cleanupOnExit = !cfg.keepFailedTemp;
    await markFailed(prisma, {
      modelVersionId,
      processingJobId,
      message,
      logsKey,
      contextPatch: { command: commandStr },
    });
    const finishedAt = new Date();
    logJob({
      event: 'job.failed',
      modelVersionId,
      processingJobId,
      sourceFormat: mv.sourceFormat,
      conversionProvider: provider,
      mode: MODE,
      originalKey: mv.originalKey,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      message,
    });
    throw err;
  } finally {
    if (cleanupOnExit) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

function toMaxCliPath(path: string): string {
  return path.replace(/\\/g, '/');
}

/**
 * Build the `splitExport` summary the dashboard renders. Pulls data from
 * the sanitized report (parts + per-part stats) and falls back to env
 * config for what the script didn't echo back.
 */
function pickSplitExportContext(
  report: SanitizedReport,
  plan: ExportPlan,
  cfg: WindowsConfig,
): {
  splitStrategy: string;
  splitBatchNodes: number;
  partsCount: number;
  partBasenames: string[];
  partOutputSizes: number[];
  partDurations: number[];
  totalOutputSize: number;
  mergeStatus: 'not-applicable' | 'pending' | 'merged' | 'failed';
} {
  const partsCount = report.parts.length;
  // If `auto` selected `off`, surface that explicitly so the operator sees
  // why the report shows zero parts.
  const strategyLabel =
    cfg.splitStrategyRequested === 'auto'
      ? `auto-${plan.effectiveStrategy}`
      : plan.effectiveStrategy;
  return {
    splitStrategy: strategyLabel,
    splitBatchNodes: plan.batchSize,
    partsCount,
    partBasenames: report.parts,
    partOutputSizes: report.partOutputSizes,
    partDurations: report.partDurations,
    totalOutputSize: report.partOutputSizes.reduce((a, b) => a + b, 0),
    // The optimizer's `mergeScenePackages` handles the merge step, so at
    // converter exit the merge is "pending" if we produced >1 part.
    mergeStatus: partsCount > 1 ? 'pending' : 'not-applicable',
  };
}

type RunLimits = {
  timeoutMs: number;
  logCapChars: number;
  memoryCapBytes: number;
  systemHeadroomBytes: number;
};

function runWithTimeout(
  exe: string,
  args: string[],
  limits: RunLimits,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const { timeoutMs, logCapChars, memoryCapBytes, systemHeadroomBytes } = limits;
  return new Promise((resolveProm, rejectProm) => {
    const child = spawn(exe, args, { windowsHide: true });
    // Bound the captured logs so a chatty 3ds Max run can't grow stdout/stderr
    // unbounded in RAM right next to a 3ds Max process that's already near its
    // memory ceiling. Keeps the head + tail (where errors live), drops the middle.
    const stdout = new BoundedCapture(logCapChars);
    const stderr = new BoundedCapture(logCapChars);
    // Kill the TREE, not just 3dsmaxbatch: the real memory lives in its
    // 3dsmax.exe child and the MaxATFExporter.exe grandchild, which a plain
    // child.kill() would orphan still holding gigabytes.
    const killTree = () => {
      if (child.pid !== undefined) killProcessTree(child.pid);
      else child.kill('SIGKILL');
    };
    const timer = setTimeout(() => {
      watchdog.stop();
      killTree();
      rejectProm(new Error(`3ds Max exceeded ${timeoutMs}ms timeout`));
    }, timeoutMs);
    // Memory watchdog: a too-heavy scene OOM-kills the whole machine — fail
    // the JOB instead. Tracks the tree's COMMIT and the system's remaining
    // commit headroom (working set goes blind under pressure; combined
    // pressure can kill the host with the tree still under its own cap).
    const watchdog = startMemoryWatchdog({
      rootPid: child.pid ?? -1,
      capBytes: child.pid !== undefined ? memoryCapBytes : 0,
      systemHeadroomBytes,
      onBreach: (reason) => {
        clearTimeout(timer);
        killTree();
        const message =
          reason.kind === 'tree-cap'
            ? `3ds Max exceeded the memory cap: ${Math.round(reason.treeBytes / 1024 / 1024)} MB > ` +
              `${Math.round(reason.capBytes / 1024 / 1024)} MB (MAX_CONVERTER_MEMORY_CAP_MB). ` +
              `The scene is too heavy for this converter node — try split export ` +
              `(MAX_SPLIT_STRATEGY) or a node with more RAM.`
            : `Conversion stopped: the machine was running out of memory ` +
              `(${Math.round(reason.freeCommitBytes / 1024 / 1024)} MB commit headroom left, ` +
              `floor ${Math.round(reason.floorBytes / 1024 / 1024)} MB — MAX_CONVERTER_SYSTEM_HEADROOM_MB). ` +
              `The scene is too heavy for this converter node.`;
        rejectProm(new Error(message));
      },
    });

    child.stdout.on('data', (d: Buffer) => {
      stdout.push(d.toString());
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr.push(d.toString());
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      watchdog.stop();
      rejectProm(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      watchdog.stop();
      resolveProm({ exitCode: code ?? -1, stdout: stdout.toString(), stderr: stderr.toString() });
    });
  });
}
