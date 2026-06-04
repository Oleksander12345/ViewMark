import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { enqueueModelProcessing } from '../queue';
import { logJob } from '../log';
import { BoundedCapture } from './bounded-output';
import { parseMaxReportJson, sanitizeMaxReport, type SanitizedReport } from './report-parser';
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
  /** 'off' (single export) | 'selected' | 'merge'. Bounds 3ds Max peak RAM. */
  splitStrategy: string;
  /** Nodes per exported part when splitting. */
  splitBatchNodes: number;
};

function readConfig(env: NodeJS.ProcessEnv): WindowsConfig {
  const splitStrategy = (env.MAX_SPLIT_STRATEGY ?? 'off').toLowerCase();
  return {
    batchExe: env.MAX_3DSMAX_BATCH_PATH,
    maxExe: env.MAX_3DSMAX_EXE_PATH,
    scriptPath: env.MAX_CONVERTER_SCRIPT_PATH ?? '',
    tempBaseDir: env.MAX_CONVERTER_TEMP_DIR ?? 'C:\\viewmark\\tmp',
    timeoutMs: Number(env.MAX_CONVERTER_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
    keepFailedTemp: env.MAX_CONVERTER_KEEP_FAILED_TEMP === 'true',
    logCapChars: Number(env.MAX_CONVERTER_LOG_CAP_BYTES ?? DEFAULT_LOG_CAP_CHARS),
    splitStrategy: ['off', 'selected', 'merge'].includes(splitStrategy) ? splitStrategy : 'off',
    splitBatchNodes: Math.max(1, Number(env.MAX_SPLIT_BATCH_NODES ?? 2000) || 2000),
  };
}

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
  const inputPath = join(tempDir, 'in.max');
  const outputPath = join(tempDir, 'out.glb');
  const reportPath = join(tempDir, 'report.json');
  const stdoutPath = join(tempDir, 'stdout.log');
  const stderrPath = join(tempDir, 'stderr.log');

  await markConverting(prisma, modelVersionId, processingJobId, {
    mode: MODE,
    platform: process.platform,
    inputFileSize: mv.originalSize,
    tempDir,
    scriptPath: cfg.scriptPath,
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

    const original = await storage.get(mv.originalKey);
    await pipeline(original.body, createWriteStream(inputPath));
    if (!statSync(inputPath).size) {
      throw new Error(`Downloaded .max is empty: ${mv.originalKey}`);
    }

    // 3dsmaxbatch.exe is preferred because it doesn't open the UI.
    const useBatch = Boolean(cfg.batchExe);
    const exe = useBatch ? cfg.batchExe! : cfg.maxExe!;
    const args = useBatch
      ? [
          cfg.scriptPath,
          '-mxsString',
          `input:${toMaxCliPath(inputPath)}`,
          '-mxsString',
          `output:${toMaxCliPath(outputPath)}`,
          '-mxsString',
          `splitStrategy:${cfg.splitStrategy}`,
          '-mxsString',
          `splitBatchNodes:${cfg.splitBatchNodes}`,
        ]
      : ['-U', 'MAXScript', cfg.scriptPath, '-q', '-silent', '-mip'];
    provider = useBatch ? 'MAXSCRIPT_3DSMAXBATCH' : 'MAXSCRIPT_3DSMAX';
    // Stored for debugging only — never include env var values that might
    // contain credentials.
    commandStr = `${exe} ${args.map((a) => `"${a}"`).join(' ')}`;

    const { exitCode, stdout, stderr } = await runWithTimeout(
      exe,
      args,
      cfg.timeoutMs,
      cfg.logCapChars,
    );
    await writeFile(stdoutPath, stdout);
    await writeFile(stderrPath, stderr);

    if (exitCode !== 0) {
      throw new Error(`3ds Max exited with code ${exitCode}. See logs at ${stderrPath}`);
    }

    // Parse the report first — it tells us whether the export was split into
    // parts (part.000.glb, …) instead of a single out.glb.
    let sanitizedReport: SanitizedReport | null = null;
    if (existsSync(reportPath)) {
      try {
        const raw = parseMaxReportJson(await readFile(reportPath, 'utf8'));
        sanitizedReport = sanitizeMaxReport(raw);
      } catch {
        sanitizedReport = null;
      }
    }

    const baseKey = `projects/${mv.projectId}/versions/${mv.id}`;
    const useSplit = cfg.splitStrategy !== 'off' && (sanitizedReport?.parts.length ?? 0) > 0;

    // `processedKey` is the PRIMARY GLB (compat: exists/size checks, viewer
    // Babylon fallback). For a split export it's part 0; `conversionParts`
    // carries every part for the optimizer to merge.
    let processedKey: string;
    let primarySize: number;
    let conversionParts: string[] | undefined;

    if (useSplit) {
      const partKeys: string[] = [];
      for (const baseName of sanitizedReport!.parts) {
        const partPath = join(tempDir, baseName);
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
      primarySize = statSync(join(tempDir, sanitizedReport!.parts[0]!)).size;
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
        `--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}\n`,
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

    return { status: 'READY', processedKey, provider, metadata: runResult };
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

function runWithTimeout(
  exe: string,
  args: string[],
  timeoutMs: number,
  logCapChars: number,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolveProm, rejectProm) => {
    const child = spawn(exe, args, { windowsHide: true });
    // Bound the captured logs so a chatty 3ds Max run can't grow stdout/stderr
    // unbounded in RAM right next to a 3ds Max process that's already near its
    // memory ceiling. Keeps the head + tail (where errors live), drops the middle.
    const stdout = new BoundedCapture(logCapChars);
    const stderr = new BoundedCapture(logCapChars);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectProm(new Error(`3ds Max exceeded ${timeoutMs}ms timeout`));
    }, timeoutMs);

    child.stdout.on('data', (d: Buffer) => {
      stdout.push(d.toString());
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr.push(d.toString());
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      rejectProm(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolveProm({ exitCode: code ?? -1, stdout: stdout.toString(), stderr: stderr.toString() });
    });
  });
}
