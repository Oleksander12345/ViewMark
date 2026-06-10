import { spawn } from 'node:child_process';
import { totalmem } from 'node:os';

/**
 * Memory watchdog for the 3ds Max conversion process tree.
 *
 * Why: a heavy .max scene makes 3dsmax.exe + its MaxATFExporter.exe child
 * consume many times the source size (measured: a 2 GB .max → ~8.9 GB +
 * ~5.3 GB respectively), which on a small node exhausts physical RAM and
 * takes down the whole machine — not just the job. The watchdog samples the
 * working set of the spawned process TREE (3dsmaxbatch → 3dsmax →
 * MaxATFExporter) and, past the cap, kills the tree so the job fails with a
 * clear diagnostic instead of the OS dying.
 *
 * The cap comes from `MAX_CONVERTER_MEMORY_CAP_MB`:
 *   unset / garbage → default: 80% of physical RAM (adapts to the node size);
 *   0 or negative   → watchdog disabled.
 */

export type ProcessRow = {
  pid: number;
  ppid: number;
  /** Working-set bytes. */
  bytes: number;
};

/** Default cap: 80% of physical RAM — leaves headroom for the OS + workers. */
export function defaultMemoryCapBytes(): number {
  return Math.floor(totalmem() * 0.8);
}

/** Resolve the cap from env. 0/negative disables; garbage falls back to default. */
export function readMemoryCapBytes(env: NodeJS.ProcessEnv): number {
  const raw = env.MAX_CONVERTER_MEMORY_CAP_MB;
  if (raw === undefined || raw === '') return defaultMemoryCapBytes();
  const n = Number(raw);
  if (!Number.isFinite(n)) return defaultMemoryCapBytes();
  if (n <= 0) return 0;
  return Math.floor(n * 1024 * 1024);
}

/**
 * Sum working-set bytes over `rootPid` and all its descendants. Pure —
 * the sampler feeds it rows; tests feed it fixtures.
 */
export function sumProcessTreeBytes(rows: readonly ProcessRow[], rootPid: number): number {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    const list = children.get(row.ppid);
    if (list) list.push(row);
    else children.set(row.ppid, [row]);
  }
  let total = 0;
  const queue = [rootPid];
  const seen = new Set<number>();
  while (queue.length > 0) {
    const pid = queue.pop()!;
    if (seen.has(pid)) continue; // defensive: cyclic/reused pids can't loop us
    seen.add(pid);
    const self = rows.find((r) => r.pid === pid);
    if (self) total += self.bytes;
    for (const child of children.get(pid) ?? []) queue.push(child.pid);
  }
  return total;
}

/**
 * Sample every process's pid/ppid/working-set via PowerShell CIM. One query
 * per poll (~tens of ms) — negligible next to a multi-minute conversion.
 * Returns [] on any failure so a flaky sample never kills a healthy job.
 */
export function sampleProcessRows(): Promise<ProcessRow[]> {
  return new Promise((resolve) => {
    const ps = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId),$($_.WorkingSetSize)" }',
      ],
      { windowsHide: true },
    );
    let out = '';
    ps.stdout.on('data', (d: Buffer) => {
      out += d.toString();
    });
    ps.on('error', () => resolve([]));
    ps.on('close', () => {
      const rows: ProcessRow[] = [];
      for (const line of out.split(/\r?\n/)) {
        const [pid, ppid, bytes] = line.trim().split(',');
        const p = Number(pid);
        const pp = Number(ppid);
        const b = Number(bytes);
        if (Number.isFinite(p) && Number.isFinite(pp) && Number.isFinite(b)) {
          rows.push({ pid: p, ppid: pp, bytes: b });
        }
      }
      resolve(rows);
    });
  });
}

/** Kill a process and all its descendants (Windows: taskkill /T). */
export function killProcessTree(pid: number): void {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true });
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

export type MemoryWatchdogOptions = {
  rootPid: number;
  /** Cap in bytes; <= 0 disables (start() returns a no-op handle). */
  capBytes: number;
  /** Poll interval. Default 10s — fine-grained enough for a multi-minute job. */
  intervalMs?: number;
  /** Injectable sampler for tests. */
  sample?: () => Promise<ProcessRow[]>;
  /** Called once, with the offending total, when the cap is exceeded. */
  onBreach: (totalBytes: number) => void;
};

const DEFAULT_INTERVAL_MS = 10_000;

/**
 * Start polling. The caller owns the consequence: `onBreach` should kill the
 * tree + fail the job. The watchdog stops itself after the first breach.
 */
export function startMemoryWatchdog(opts: MemoryWatchdogOptions): { stop: () => void } {
  if (opts.capBytes <= 0) return { stop: () => {} };
  const sample = opts.sample ?? sampleProcessRows;
  let stopped = false;
  let inFlight = false;

  const timer = setInterval(() => {
    if (stopped || inFlight) return;
    inFlight = true;
    void sample()
      .then((rows) => {
        inFlight = false;
        if (stopped) return;
        const total = sumProcessTreeBytes(rows, opts.rootPid);
        if (total > opts.capBytes) {
          stopped = true;
          clearInterval(timer);
          opts.onBreach(total);
        }
      })
      .catch(() => {
        inFlight = false; // sampling failure is never fatal
      });
  }, opts.intervalMs ?? DEFAULT_INTERVAL_MS);
  // Don't hold the event loop open because of the watchdog alone.
  timer.unref?.();

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
