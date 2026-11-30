/**
 * Single source of truth for how every ViewMark process connects to Redis.
 *
 * H1 (Redis SPOF mitigation): the API enqueue path, the BullMQ producers, the
 * workers, and the reconciler must ALL connect the same way so that switching
 * to Redis Sentinel is one env change — never a code change per service.
 *
 * This module is deliberately dependency-free: it returns a plain options
 * object that is structurally a BullMQ/ioredis `ConnectionOptions`
 * (`RedisOptions`). We do NOT set `maxRetriesPerRequest` here — BullMQ manages
 * that for its own blocking clients (Worker/QueueEvents), and overriding it
 * would break them. Standalone behavior is byte-for-byte what it was before
 * (host/port/password); Sentinel just adds the sentinel fields ioredis expects.
 */

export type RedisConnectionMode = 'standalone' | 'sentinel';

export interface RedisSentinelEndpoint {
  host: string;
  port: number;
}

/** Parsed, validated view of the Redis env — useful for logging/diagnostics. */
export interface RedisConnectionConfig {
  mode: RedisConnectionMode;
  host: string;
  port: number;
  password?: string;
  db?: number;
  /** Sentinel endpoints (empty in standalone mode). */
  sentinels: RedisSentinelEndpoint[];
  /** Sentinel master group name (sentinel mode only). */
  masterName?: string;
  /** Password for the sentinel processes themselves (often differs from the data password). */
  sentinelPassword?: string;
}

/**
 * The object passed straight to BullMQ's `connection` field. A structural
 * subset of ioredis `RedisOptions` — every field is optional there, so this is
 * assignable to `ConnectionOptions` without importing ioredis.
 */
export interface RedisConnectionOptions {
  host?: string;
  port?: number;
  password?: string;
  db?: number;
  /** ioredis switches into Sentinel mode when `sentinels` is present. */
  sentinels?: RedisSentinelEndpoint[];
  /** ioredis Sentinel master group name (maps to `name`). */
  name?: string;
  sentinelPassword?: string;
}

/** Minimal env shape — `process.env` satisfies it, and so does any plain record. */
export type RedisEnvSource = Record<string, string | undefined>;

const DEFAULT_REDIS_PORT = 6379;
const DEFAULT_SENTINEL_PORT = 26379;

/**
 * Parse `REDIS_SENTINELS="host1:26379,host2:26379,host3"` into endpoints.
 * A missing port defaults to 26379. Entries are split on the LAST colon so a
 * bare hostname works; IPv6 literals are not supported here (use Sentinel
 * hostnames in dev/staging).
 */
export function parseSentinelList(raw: string | undefined): RedisSentinelEndpoint[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.lastIndexOf(':');
      if (idx === -1) return { host: entry, port: DEFAULT_SENTINEL_PORT };
      const host = entry.slice(0, idx).trim();
      const port = Number(entry.slice(idx + 1).trim());
      if (!host || !Number.isFinite(port) || port <= 0) {
        throw new Error(
          `Invalid REDIS_SENTINELS entry "${entry}" — expected "host:port" (e.g. redis-sentinel-1:26379).`,
        );
      }
      return { host, port };
    });
}

function parseDb(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const db = Number(raw);
  if (!Number.isInteger(db) || db < 0) {
    throw new Error(`Invalid REDIS_DB "${raw}" — expected a non-negative integer.`);
  }
  return db;
}

/**
 * Read + validate the Redis connection config from env. Throws a clear error
 * for misconfigured Sentinel mode (missing master name or sentinel list) so a
 * deploy fails fast instead of silently falling back to a dead standalone host.
 */
export function parseRedisConfig(env: RedisEnvSource): RedisConnectionConfig {
  const rawMode = (env.REDIS_MODE ?? 'standalone').trim().toLowerCase();
  if (rawMode !== 'standalone' && rawMode !== 'sentinel') {
    throw new Error(
      `Invalid REDIS_MODE "${env.REDIS_MODE}" — expected "standalone" or "sentinel".`,
    );
  }
  const mode = rawMode as RedisConnectionMode;

  const host = env.REDIS_HOST?.trim() || 'localhost';
  const port = Number(env.REDIS_PORT ?? DEFAULT_REDIS_PORT);
  if (!Number.isFinite(port) || port <= 0) {
    throw new Error(`Invalid REDIS_PORT "${env.REDIS_PORT}".`);
  }
  const password = env.REDIS_PASSWORD || undefined;
  const db = parseDb(env.REDIS_DB);

  if (mode === 'standalone') {
    return { mode, host, port, password, db, sentinels: [] };
  }

  // Sentinel mode — validate the extra required knobs.
  const masterName = env.REDIS_SENTINEL_MASTER_NAME?.trim();
  const sentinels = parseSentinelList(env.REDIS_SENTINELS);
  const sentinelPassword = env.REDIS_SENTINEL_PASSWORD || undefined;
  if (!masterName) {
    throw new Error('REDIS_MODE=sentinel requires REDIS_SENTINEL_MASTER_NAME.');
  }
  if (sentinels.length === 0) {
    throw new Error(
      'REDIS_MODE=sentinel requires REDIS_SENTINELS (comma-separated host:port list of Sentinel nodes).',
    );
  }
  return { mode, host, port, password, db, sentinels, masterName, sentinelPassword };
}

/**
 * Build the BullMQ/ioredis `connection` options. This is THE function every
 * service uses — pass the result to `new Queue(name, { connection })`,
 * `new Worker(name, fn, { connection })`, etc.
 */
export function buildRedisConnectionOptions(env: RedisEnvSource): RedisConnectionOptions {
  const cfg = parseRedisConfig(env);
  if (cfg.mode === 'sentinel') {
    return {
      sentinels: cfg.sentinels,
      name: cfg.masterName,
      ...(cfg.password ? { password: cfg.password } : {}),
      ...(cfg.sentinelPassword ? { sentinelPassword: cfg.sentinelPassword } : {}),
      ...(cfg.db !== undefined ? { db: cfg.db } : {}),
    };
  }
  return {
    host: cfg.host,
    port: cfg.port,
    ...(cfg.password ? { password: cfg.password } : {}),
    ...(cfg.db !== undefined ? { db: cfg.db } : {}),
  };
}

/** Secret-free one-line description of the connection, for startup logs. */
export function describeRedisConnection(env: RedisEnvSource): string {
  const cfg = parseRedisConfig(env);
  if (cfg.mode === 'sentinel') {
    const list = cfg.sentinels.map((s) => `${s.host}:${s.port}`).join(',');
    return `sentinel(master=${cfg.masterName}, sentinels=[${list}], db=${cfg.db ?? 0})`;
  }
  return `standalone(${cfg.host}:${cfg.port}, db=${cfg.db ?? 0})`;
}
