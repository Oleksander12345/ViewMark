import 'dotenv/config';

import { prisma } from '@viewmark/db';
import { QUEUE_NAMES } from '@viewmark/shared';
import { createStorageFromEnv } from '@viewmark/storage';
import { Queue } from 'bullmq';
import { accessSync, constants, statSync } from 'node:fs';
import { totalmem } from 'node:os';
import { isAbsolute, resolve } from 'node:path';

import {
  readMemoryCapBytes,
  readSystemHeadroomBytes,
  sampleSystemMemory,
} from './converters/memory-watchdog';

/**
 * Diagnostics for the max-converter-worker.
 *
 * Goal: catch every misconfiguration that would make a real Windows test
 * fail in the field. Never throws — every check writes a row and we exit
 * with code 0 (all green or warnings only) or 1 (at least one hard FAIL).
 */

type Status = 'PASS' | 'WARN' | 'FAIL';
type Row = { name: string; status: Status; detail: string };

const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;
const DEFAULT_PREFLIGHT_FACTOR = 0;

const rows: Row[] = [];
function record(name: string, status: Status, detail: string): void {
  rows.push({ name, status, detail });
}

function safeStat(path: string): { exists: boolean; size?: number; isFile?: boolean } {
  try {
    const s = statSync(path);
    return { exists: true, size: s.size, isFile: s.isFile() };
  } catch {
    return { exists: false };
  }
}

function checkWritable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function formatGb(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`;
}

function formatMb(bytes: number): string {
  return `${Math.round(bytes / MB)} MB`;
}

function readPreflightFactor(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_PREFLIGHT_FACTOR;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_PREFLIGHT_FACTOR;
  return Math.max(0, n);
}

async function checkDatabase(timeoutMs = 3000): Promise<Row> {
  const url = process.env.DATABASE_URL;
  if (!url) return { name: 'database', status: 'FAIL', detail: 'DATABASE_URL is not set' };
  // Redact the password before reporting.
  const hostInfo = url.replace(/:[^:@/]+@/, ':***@');
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`query timed out after ${timeoutMs}ms`)), timeoutMs),
      ),
    ]);
    return { name: 'database', status: 'PASS', detail: `connected to ${hostInfo}` };
  } catch (err) {
    return {
      name: 'database',
      status: 'FAIL',
      detail: `${hostInfo}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function checkRedis(timeoutMs = 3000): Promise<Row> {
  const host = process.env.REDIS_HOST ?? 'localhost';
  const port = Number(process.env.REDIS_PORT ?? 6379);
  const queue = new Queue('doctor-probe', {
    connection: { host, port, password: process.env.REDIS_PASSWORD || undefined },
  });
  try {
    await Promise.race([
      queue.waitUntilReady(),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error(`waitUntilReady timeout after ${timeoutMs}ms`)),
          timeoutMs,
        ),
      ),
    ]);
    return { name: 'redis', status: 'PASS', detail: `connected to ${host}:${port}` };
  } catch (err) {
    return {
      name: 'redis',
      status: 'FAIL',
      detail: `${host}:${port}: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    await queue.close().catch(() => {});
  }
}

function checkMode(): { mode: 'mock' | 'windows-local' | null } {
  const raw = (process.env.MAX_CONVERTER_MODE ?? 'mock').toLowerCase();
  if (raw === 'mock' || raw === 'windows-local') {
    record('mode', 'PASS', `MAX_CONVERTER_MODE=${raw}`);
    return { mode: raw };
  }
  record('mode', 'FAIL', `MAX_CONVERTER_MODE="${raw}" is invalid (use "mock" or "windows-local")`);
  return { mode: null };
}

function checkPlatform(mode: 'mock' | 'windows-local' | null): void {
  record('platform', 'PASS', `process.platform=${process.platform}`);
  if (mode === 'windows-local' && process.platform !== 'win32') {
    record(
      'platform-mode-match',
      'FAIL',
      `windows-local mode requires win32, current platform is "${process.platform}". ` +
        `Use MAX_CONVERTER_MODE=mock for local dev.`,
    );
  } else if (mode === 'mock' && process.platform === 'win32') {
    record(
      'platform-mode-match',
      'WARN',
      `Running mock mode on Windows. That works, but you probably want windows-local on this host.`,
    );
  } else {
    record('platform-mode-match', 'PASS', `mode "${mode}" matches platform "${process.platform}"`);
  }
}

function checkMockMode(): void {
  const raw = process.env.MAX_CONVERTER_MOCK_GLB_PATH ?? './fixtures/sample-converted.glb';
  const resolved = isAbsolute(raw) ? raw : resolve(raw);
  record('mock.sample.path', 'PASS', `MAX_CONVERTER_MOCK_GLB_PATH=${resolved}`);
  const s = safeStat(resolved);
  if (!s.exists) {
    record(
      'mock.sample.exists',
      'FAIL',
      `Sample GLB not found at ${resolved}. Drop any small .glb there before testing mock conversion.`,
    );
    return;
  }
  if (!s.isFile) {
    record('mock.sample.exists', 'FAIL', `${resolved} exists but is not a regular file`);
    return;
  }
  if (!s.size || s.size === 0) {
    record(
      'mock.sample.size',
      'FAIL',
      `Sample GLB at ${resolved} is empty. Mock conversion will fail every job with "empty".`,
    );
    return;
  }
  record('mock.sample.size', 'PASS', `${resolved} (${s.size} bytes)`);
}

function checkWindowsLocalMode(): void {
  const batchExe = process.env.MAX_3DSMAX_BATCH_PATH;
  const maxExe = process.env.MAX_3DSMAX_EXE_PATH;
  const scriptPath = process.env.MAX_CONVERTER_SCRIPT_PATH;
  const tempBase = process.env.MAX_CONVERTER_TEMP_DIR ?? 'C:\\viewmark\\tmp';
  const timeoutMs = Number(process.env.MAX_CONVERTER_TIMEOUT_MS ?? 15 * 60 * 1000);

  if (!batchExe && !maxExe) {
    record(
      'windows.exe',
      'FAIL',
      'Neither MAX_3DSMAX_BATCH_PATH nor MAX_3DSMAX_EXE_PATH is set. ' +
        'Point one at the 3ds Max executable.',
    );
  } else {
    const exe = batchExe ?? maxExe!;
    const which = batchExe ? 'MAX_3DSMAX_BATCH_PATH' : 'MAX_3DSMAX_EXE_PATH';
    const s = safeStat(exe);
    if (s.exists && s.isFile) {
      record('windows.exe', 'PASS', `${which}=${exe}`);
    } else if (process.platform !== 'win32') {
      record(
        'windows.exe',
        'WARN',
        `${which}=${exe} not reachable from current platform (${process.platform}). ` +
          `That's expected when configuring before running on Windows.`,
      );
    } else {
      record('windows.exe', 'FAIL', `${which}=${exe} — file not found on this Windows host`);
    }
  }

  if (!scriptPath) {
    record(
      'windows.script',
      'FAIL',
      'MAX_CONVERTER_SCRIPT_PATH is not set. Copy packages/max-scripts/export-to-glb.ms ' +
        'onto the Windows machine and point this env var at it.',
    );
  } else {
    const s = safeStat(scriptPath);
    if (s.exists && s.isFile && (s.size ?? 0) > 0) {
      record('windows.script', 'PASS', `${scriptPath} (${s.size} bytes)`);
    } else if (process.platform !== 'win32') {
      record(
        'windows.script',
        'WARN',
        `${scriptPath} not reachable from current platform; verify on the Windows host`,
      );
    } else {
      record('windows.script', 'FAIL', `${scriptPath} — missing or empty`);
    }
  }

  // Temp dir: try to access it, but on a non-Windows host don't FAIL — just WARN.
  const tempStat = safeStat(tempBase);
  if (tempStat.exists) {
    if (checkWritable(tempBase)) {
      record('windows.tempDir', 'PASS', `${tempBase} (writable)`);
    } else {
      record('windows.tempDir', 'FAIL', `${tempBase} exists but is not writable`);
    }
  } else if (process.platform !== 'win32') {
    record(
      'windows.tempDir',
      'WARN',
      `${tempBase} does not exist on this platform (${process.platform}); ` +
        `the worker creates it on Windows`,
    );
  } else {
    record(
      'windows.tempDir',
      'WARN',
      `${tempBase} does not exist yet; the worker will create it on first job`,
    );
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    record(
      'windows.timeout',
      'FAIL',
      `MAX_CONVERTER_TIMEOUT_MS="${process.env.MAX_CONVERTER_TIMEOUT_MS}" is not a positive number`,
    );
  } else if (timeoutMs < 60_000) {
    record(
      'windows.timeout',
      'WARN',
      `MAX_CONVERTER_TIMEOUT_MS=${timeoutMs} is < 60s. Most scenes need 1–10 minutes.`,
    );
  } else {
    record('windows.timeout', 'PASS', `MAX_CONVERTER_TIMEOUT_MS=${timeoutMs}`);
  }
}

async function checkWindowsMemoryPolicy(): Promise<void> {
  const memoryCapBytes = readMemoryCapBytes(process.env);
  const systemHeadroomBytes = readSystemHeadroomBytes(process.env);
  const preflightFactor = readPreflightFactor(process.env.MAX_CONVERTER_PREFLIGHT_FACTOR);

  record(
    'windows.memoryCap',
    memoryCapBytes > 0 ? 'PASS' : 'WARN',
    memoryCapBytes > 0
      ? `MAX_CONVERTER_MEMORY_CAP_MB=${Math.round(memoryCapBytes / MB)} (physical RAM: ${formatGb(totalmem())})`
      : 'MAX_CONVERTER_MEMORY_CAP_MB=0 disables the process-tree cap',
  );
  record(
    'windows.systemHeadroom',
    systemHeadroomBytes > 0 ? 'PASS' : 'WARN',
    systemHeadroomBytes > 0
      ? `MAX_CONVERTER_SYSTEM_HEADROOM_MB=${Math.round(systemHeadroomBytes / MB)}`
      : 'MAX_CONVERTER_SYSTEM_HEADROOM_MB=0 disables the system headroom floor',
  );
  record(
    'windows.preflightFactor',
    'PASS',
    preflightFactor > 0
      ? `MAX_CONVERTER_PREFLIGHT_FACTOR=${preflightFactor}`
      : 'MAX_CONVERTER_PREFLIGHT_FACTOR=0 disables the pre-flight gate',
  );

  const system = await sampleSystemMemory();
  if (!system) {
    record(
      'windows.commitHeadroom',
      'WARN',
      'could not read Win32_OperatingSystem.FreeVirtualMemory; pre-flight will skip this sample',
    );
    return;
  }

  if (preflightFactor <= 0) {
    record(
      'windows.commitHeadroom',
      'PASS',
      `free commit ${formatGb(system.freeCommitBytes)}; pre-flight is disabled`,
    );
    return;
  }

  const maxSourceBytes = Math.floor(system.freeCommitBytes / preflightFactor);
  record(
    'windows.commitHeadroom',
    maxSourceBytes >= 512 * MB ? 'PASS' : 'WARN',
    `free commit ${formatGb(system.freeCommitBytes)} allows ~${formatMb(maxSourceBytes)} .max at ${preflightFactor}x before pre-flight refuses the job`,
  );
}

function checkStorageConfig(): 'local' | 's3' | null {
  const provider = (process.env.STORAGE_PROVIDER ?? 'local').toLowerCase();
  if (provider === 'local') {
    const dir = process.env.LOCAL_STORAGE_DIR ?? '../../.storage';
    const resolved = isAbsolute(dir) ? dir : resolve(dir);
    const s = safeStat(resolved);
    if (!s.exists) {
      record(
        'storage',
        'WARN',
        `local: ${resolved} does not exist yet; will be created on first upload`,
      );
    } else if (checkWritable(resolved)) {
      record('storage', 'PASS', `local: ${resolved} (writable)`);
    } else {
      record('storage', 'FAIL', `local: ${resolved} exists but is not writable`);
    }
    return 'local';
  }
  if (provider === 's3') {
    const required = ['S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_BUCKET'];
    const missing = required.filter((k) => !process.env[k]);
    if (missing.length) {
      record('storage', 'FAIL', `s3: missing env vars: ${missing.join(', ')}`);
      return null;
    }
    record(
      'storage',
      'PASS',
      `s3: region=${process.env.S3_REGION} bucket=${process.env.S3_BUCKET}` +
        (process.env.S3_ENDPOINT ? ` endpoint=${process.env.S3_ENDPOINT}` : ''),
    );
    return 's3';
  }
  record(
    'storage',
    'FAIL',
    `STORAGE_PROVIDER="${provider}" is not supported (use "local" or "s3")`,
  );
  return null;
}

/**
 * Live S3 round-trip: put a tiny probe object, confirm it shows up via
 * exists(), generate a public URL, then delete it.
 *
 * Each step is recorded separately so the operator can tell whether the
 * bucket is missing (put fails) vs. read-only credentials (delete fails)
 * vs. wrong endpoint (everything fails).
 */
async function probeS3(timeoutMs = 5000): Promise<void> {
  let storage;
  try {
    storage = createStorageFromEnv({
      STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
      S3_ENDPOINT: process.env.S3_ENDPOINT,
      S3_REGION: process.env.S3_REGION,
      S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
      S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
      S3_BUCKET: process.env.S3_BUCKET,
      S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
      S3_PUBLIC_BASE_URL: process.env.S3_PUBLIC_BASE_URL,
    });
  } catch (err) {
    record('s3.client', 'FAIL', err instanceof Error ? err.message : String(err));
    return;
  }
  record('s3.client', 'PASS', 'adapter constructed');

  const probeKey = `_doctor-probe/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`;
  const probeBody = Buffer.from('viewmark-doctor', 'utf8');

  const withTimeout = <T>(p: Promise<T>, label: string): Promise<T> =>
    Promise.race([
      p,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs),
      ),
    ]);

  // PUT
  try {
    await withTimeout(
      storage.put({
        key: probeKey,
        body: probeBody,
        contentType: 'text/plain',
        size: probeBody.length,
      }),
      'put',
    );
    record('s3.put', 'PASS', `wrote ${probeKey} (${probeBody.length} bytes)`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    record(
      's3.put',
      'FAIL',
      `${msg.slice(0, 200)} — most often: wrong endpoint, bucket missing, or bad credentials`,
    );
    return; // No point checking the rest if put failed.
  }

  // EXISTS (HEAD)
  try {
    const found = await withTimeout(storage.exists(probeKey), 'exists');
    if (found) {
      record('s3.exists', 'PASS', `${probeKey} reachable via HEAD`);
    } else {
      record('s3.exists', 'FAIL', `put succeeded but HEAD says the object is not there`);
    }
  } catch (err) {
    record('s3.exists', 'FAIL', err instanceof Error ? err.message : String(err));
  }

  // Public URL strategy
  try {
    const url = await withTimeout(storage.getPublicUrl(probeKey), 'getPublicUrl');
    // Redact query strings when we eventually use presigned URLs (the dev
    // setup uses unsigned URLs so this is usually a no-op).
    const redacted = url.split('?')[0];
    record(
      's3.publicUrl',
      'PASS',
      process.env.S3_PUBLIC_BASE_URL ? `unsigned: ${redacted}` : `presigned (1h): ${redacted}…`,
    );
  } catch (err) {
    record('s3.publicUrl', 'FAIL', err instanceof Error ? err.message : String(err));
  }

  // DELETE
  try {
    await withTimeout(storage.delete(probeKey), 'delete');
    record('s3.delete', 'PASS', `${probeKey} removed`);
  } catch (err) {
    // Not fatal — the bucket may be configured for write-only delete-protect
    // policies. Warn instead of fail.
    record('s3.delete', 'WARN', err instanceof Error ? err.message : String(err));
  }
}

function renderRow(r: Row): string {
  const tag = r.status === 'PASS' ? '[ OK ]' : r.status === 'WARN' ? '[WARN]' : '[FAIL]';
  return `${tag} ${r.name.padEnd(28)} ${r.detail}`;
}

async function main(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log('ViewMark max-converter-worker doctor\n');

  const { mode } = checkMode();
  checkPlatform(mode);
  const storageProvider = checkStorageConfig();

  if (mode === 'mock') {
    checkMockMode();
  }
  if (mode === 'windows-local') {
    checkWindowsLocalMode();
    await checkWindowsMemoryPolicy();
  }

  // Heavy I/O checks last, so the simpler checks have already printed if
  // these hang.
  rows.push(await checkDatabase());
  rows.push(await checkRedis());
  if (storageProvider === 's3') {
    await probeS3();
  }

  for (const r of rows) {
    // eslint-disable-next-line no-console
    console.log(renderRow(r));
  }

  const failed = rows.filter((r) => r.status === 'FAIL').length;
  const warned = rows.filter((r) => r.status === 'WARN').length;
  // eslint-disable-next-line no-console
  console.log(
    `\nSummary: ${rows.length - failed - warned} OK, ${warned} warning(s), ${failed} failure(s)`,
  );

  await prisma.$disconnect().catch(() => {});
  process.exit(failed > 0 ? 1 : 0);
}

void main();
