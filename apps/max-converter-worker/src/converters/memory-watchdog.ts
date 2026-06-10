import { spawn } from 'node:child_process';
import { totalmem } from 'node:os';

/**
 * Memory watchdog for the 3ds Max conversion process tree.
 *
 * Why: a heavy .max scene makes 3dsmax.exe + its MaxATFExporter.exe child
 * consume many times the source size (measured on a 2 GB .max: 11.3 GB +
 * 10.8 GB of COMMIT respectively), which on a small node exhausts memory and
 * takes down the whole machine — not just the job.
 *
 * Two lessons from the post-mortems are baked in:
 *
 *  1. The metric is PRIVATE COMMIT (PrivatePageCount), not working set.
 *     Under memory pressure Windows trims working sets into the pagefile
 *     while commit keeps growing — a working-set watchdog goes blind exactly
 *     when the machine is dying.
 *  2. A per-tree cap alone is not enough: the host can die from combined
 *     pressure (3ds Max + WSL + browser) with the tree still under its cap.
 *     So the watchdog also enforces a SYSTEM-WIDE floor on remaining commit
 *     headroom and kills the conversion when the whole box nears exhaustion,
 *     regardless of who is to blame.
 *
 * Knobs:
 *   MAX_CONVERTER_MEMORY_CAP_MB       per-tree commit cap;
 *                                     default 80% of physical RAM; 0 disables.
 *   MAX_CONVERTER_SYSTEM_HEADROOM_MB  system commit-headroom floor;
 *                                     default 2048 MB; 0 disables.
 */

export type ProcessRow = {
  pid: number;
  ppid: number;
  /** Private commit bytes (PrivatePageCount) — the metric that exhausts a host. */
  bytes: number;
};

export type SystemMemory = {
  /** Free physical RAM, bytes. */
  freePhysicalBytes: number;
  /** Remaining commit headroom (commit limit − committed), bytes. */
  freeCommitBytes: number;
};

export type MemorySample = {
  rows: ProcessRow[];
  /** Null when the system query failed — system checks are skipped that tick. */
  system: SystemMemory | null;
};

export type BreachReason =
  | { kind: 'tree-cap'; treeBytes: number; capBytes: number }
  | { kind: 'system-headroom'; freeCommitBytes: number; floorBytes: number };

/** Default per-tree cap: 80% of physical RAM — leaves room for the OS + workers. */
export function defaultMemoryCapBytes(): number {
  return Math.floor(totalmem() * 0.8);
}

/** Resolve the per-tree cap from env. 0/negative disables; garbage → default. */
export function readMemoryCapBytes(env: NodeJS.ProcessEnv): number {
  return readMbEnv(env.MAX_CONVERTER_MEMORY_CAP_MB, defaultMemoryCapBytes());
}

const DEFAULT_SYSTEM_HEADROOM_BYTES = 2048 * 1024 * 1024; // 2 GB

/** Resolve the system headroom floor from env. 0/negative disables; garbage → default. */
export function readSystemHeadroomBytes(env: NodeJS.ProcessEnv): number {
  return readMbEnv(env.MAX_CONVERTER_SYSTEM_HEADROOM_MB, DEFAULT_SYSTEM_HEADROOM_BYTES);
}

function readMbEnv(raw: string | undefined, defaultBytes: number): number {
  if (raw === undefined || raw === '') return defaultBytes;
  const n = Number(raw);
  if (!Number.isFinite(n)) return defaultBytes;
  if (n <= 0) return 0;
  return Math.floor(n * 1024 * 1024);
}

/**
 * Sum private-commit bytes over `rootPid` and all its descendants. Pure —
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
 * Sample every process's pid/ppid/private-commit plus the system memory
 * picture in ONE PowerShell CIM invocation per poll (~tens of ms). Returns
 * empty rows / null system on any failure so a flaky sample never kills a
 * healthy job.
 */
export function sampleMemory(): Promise<MemorySample> {
  return new Promise((resolve) => {
    const ps = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        // FreePhysicalMemory / FreeVirtualMemory are reported in KB.
        '$os = Get-CimInstance Win32_OperatingSystem; ' +
          '"SYS,$($os.FreePhysicalMemory),$($os.FreeVirtualMemory)"; ' +
          'Get-CimInstance Win32_Process | ForEach-Object { ' +
          '"$($_.ProcessId),$($_.ParentProcessId),$($_.PrivatePageCount)" }',
      ],
      { windowsHide: true },
    );
    let out = '';
    ps.stdout.on('data', (d: Buffer) => {
      out += d.toString();
    });
    ps.on('error', () => resolve({ rows: [], system: null }));
    ps.on('close', () => {
      const rows: ProcessRow[] = [];
      let system: SystemMemory | null = null;
      for (const line of out.split(/\r?\n/)) {
        const parts = line.trim().split(',');
        if (parts[0] === 'SYS') {
          const freePhysKb = Number(parts[1]);
          const freeCommitKb = Number(parts[2]);
          if (Number.isFinite(freePhysKb) && Number.isFinite(freeCommitKb)) {
            system = {
              freePhysicalBytes: freePhysKb * 1024,
              freeCommitBytes: freeCommitKb * 1024,
            };
          }
          continue;
        }
        const pid = Number(parts[0]);
        const ppid = Number(parts[1]);
        const bytes = Number(parts[2]);
        if (Number.isFinite(pid) && Number.isFinite(ppid) && Number.isFinite(bytes)) {
          rows.push({ pid, ppid, bytes });
        }
      }
      resolve({ rows, system });
    });
  });
}

/** One-shot system memory reading — used by the pre-flight gate. */
export async function sampleSystemMemory(): Promise<SystemMemory | null> {
  return (await sampleMemory()).system;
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
  /** Per-tree commit cap in bytes; <= 0 disables the tree check. */
  capBytes: number;
  /** System commit-headroom floor in bytes; <= 0 disables the system check. */
  systemHeadroomBytes?: number;
  /** Poll interval. Default 5s — commit can grow GBs in seconds near the end. */
  intervalMs?: number;
  /** Injectable sampler for tests. */
  sample?: () => Promise<MemorySample>;
  /** Called once, with the reason, when either limit is breached. */
  onBreach: (reason: BreachReason) => void;
};

const DEFAULT_INTERVAL_MS = 5_000;

/**
 * Start polling. The caller owns the consequence: `onBreach` should kill the
 * tree + fail the job. The watchdog stops itself after the first breach.
 */
export function startMemoryWatchdog(opts: MemoryWatchdogOptions): { stop: () => void } {
  const capBytes = Math.max(0, opts.capBytes);
  const floorBytes = Math.max(0, opts.systemHeadroomBytes ?? 0);
  if (capBytes <= 0 && floorBytes <= 0) return { stop: () => {} };
  const sample = opts.sample ?? sampleMemory;
  let stopped = false;
  let inFlight = false;

  const breach = (reason: BreachReason, timer: NodeJS.Timeout) => {
    stopped = true;
    clearInterval(timer);
    opts.onBreach(reason);
  };

  const timer = setInterval(() => {
    if (stopped || inFlight) return;
    inFlight = true;
    void sample()
      .then(({ rows, system }) => {
        inFlight = false;
        if (stopped) return;
        // System floor first: it catches combined pressure (tree + WSL +
        // browser) that a per-tree cap can't attribute.
        if (floorBytes > 0 && system && system.freeCommitBytes < floorBytes) {
          breach(
            { kind: 'system-headroom', freeCommitBytes: system.freeCommitBytes, floorBytes },
            timer,
          );
          return;
        }
        if (capBytes > 0) {
          const treeBytes = sumProcessTreeBytes(rows, opts.rootPid);
          if (treeBytes > capBytes) {
            breach({ kind: 'tree-cap', treeBytes, capBytes }, timer);
          }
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
