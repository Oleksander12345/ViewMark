import { describe, expect, it } from 'vitest';

import {
  buildRedisConnectionOptions,
  describeRedisConnection,
  parseRedisConfig,
  parseSentinelList,
} from '../src/redis-connection';

describe('parseSentinelList', () => {
  it('parses a comma-separated host:port list', () => {
    expect(parseSentinelList('a:26379,b:26380, c:26381 ')).toEqual([
      { host: 'a', port: 26379 },
      { host: 'b', port: 26380 },
      { host: 'c', port: 26381 },
    ]);
  });

  it('defaults a missing port to 26379', () => {
    expect(parseSentinelList('sentinel-1')).toEqual([{ host: 'sentinel-1', port: 26379 }]);
  });

  it('returns [] for empty/undefined', () => {
    expect(parseSentinelList(undefined)).toEqual([]);
    expect(parseSentinelList('')).toEqual([]);
    expect(parseSentinelList('  ')).toEqual([]);
  });

  it('throws on a non-numeric port', () => {
    expect(() => parseSentinelList('host:nope')).toThrow(/Invalid REDIS_SENTINELS/);
  });
});

describe('parseRedisConfig — standalone', () => {
  it('defaults to standalone localhost:6379 with no env', () => {
    const cfg = parseRedisConfig({});
    expect(cfg).toMatchObject({ mode: 'standalone', host: 'localhost', port: 6379, sentinels: [] });
    expect(cfg.password).toBeUndefined();
    expect(cfg.db).toBeUndefined();
  });

  it('reads host/port/password/db', () => {
    const cfg = parseRedisConfig({
      REDIS_HOST: 'redis.internal',
      REDIS_PORT: '6380',
      REDIS_PASSWORD: 's3cret',
      REDIS_DB: '3',
    });
    expect(cfg).toMatchObject({
      mode: 'standalone',
      host: 'redis.internal',
      port: 6380,
      password: 's3cret',
      db: 3,
    });
  });

  it('rejects an invalid mode', () => {
    expect(() => parseRedisConfig({ REDIS_MODE: 'cluster' })).toThrow(/Invalid REDIS_MODE/);
  });

  it('rejects an invalid db', () => {
    expect(() => parseRedisConfig({ REDIS_DB: '-1' })).toThrow(/Invalid REDIS_DB/);
  });
});

describe('parseRedisConfig — sentinel', () => {
  const baseSentinelEnv = {
    REDIS_MODE: 'sentinel',
    REDIS_SENTINEL_MASTER_NAME: 'viewmark-master',
    REDIS_SENTINELS: 's1:26379,s2:26379,s3:26379',
  };

  it('parses a valid sentinel config', () => {
    const cfg = parseRedisConfig({
      ...baseSentinelEnv,
      REDIS_PASSWORD: 'datapass',
      REDIS_SENTINEL_PASSWORD: 'sentpass',
    });
    expect(cfg.mode).toBe('sentinel');
    expect(cfg.masterName).toBe('viewmark-master');
    expect(cfg.sentinels).toHaveLength(3);
    expect(cfg.password).toBe('datapass');
    expect(cfg.sentinelPassword).toBe('sentpass');
  });

  it('requires a master name', () => {
    expect(() => parseRedisConfig({ ...baseSentinelEnv, REDIS_SENTINEL_MASTER_NAME: '' })).toThrow(
      /REDIS_SENTINEL_MASTER_NAME/,
    );
  });

  it('requires at least one sentinel', () => {
    expect(() => parseRedisConfig({ ...baseSentinelEnv, REDIS_SENTINELS: '' })).toThrow(
      /REDIS_SENTINELS/,
    );
  });
});

describe('buildRedisConnectionOptions', () => {
  it('standalone → host/port options (byte-for-byte the legacy shape)', () => {
    const opts = buildRedisConnectionOptions({
      REDIS_HOST: 'h',
      REDIS_PORT: '6379',
      REDIS_PASSWORD: 'p',
    });
    expect(opts).toEqual({ host: 'h', port: 6379, password: 'p' });
    // No sentinel fields leak into standalone.
    expect(opts.sentinels).toBeUndefined();
    expect(opts.name).toBeUndefined();
  });

  it('standalone without password omits the field entirely', () => {
    expect(buildRedisConnectionOptions({ REDIS_HOST: 'h' })).toEqual({ host: 'h', port: 6379 });
  });

  it('sentinel → sentinels[]/name options ioredis understands', () => {
    const opts = buildRedisConnectionOptions({
      REDIS_MODE: 'sentinel',
      REDIS_SENTINEL_MASTER_NAME: 'mymaster',
      REDIS_SENTINELS: 's1:26379,s2:26379',
      REDIS_PASSWORD: 'dp',
      REDIS_SENTINEL_PASSWORD: 'sp',
      REDIS_DB: '2',
    });
    expect(opts).toEqual({
      sentinels: [
        { host: 's1', port: 26379 },
        { host: 's2', port: 26379 },
      ],
      name: 'mymaster',
      password: 'dp',
      sentinelPassword: 'sp',
      db: 2,
    });
    // No standalone host/port in sentinel mode.
    expect(opts.host).toBeUndefined();
    expect(opts.port).toBeUndefined();
  });

  it('never sets maxRetriesPerRequest (BullMQ owns blocking-client semantics)', () => {
    expect('maxRetriesPerRequest' in buildRedisConnectionOptions({})).toBe(false);
  });
});

describe('describeRedisConnection (secret-free)', () => {
  it('describes standalone without leaking the password', () => {
    const desc = describeRedisConnection({
      REDIS_HOST: 'h',
      REDIS_PORT: '6379',
      REDIS_PASSWORD: 'topsecret',
    });
    expect(desc).toBe('standalone(h:6379, db=0)');
    expect(desc).not.toContain('topsecret');
  });

  it('describes sentinel without leaking passwords', () => {
    const desc = describeRedisConnection({
      REDIS_MODE: 'sentinel',
      REDIS_SENTINEL_MASTER_NAME: 'mymaster',
      REDIS_SENTINELS: 's1:26379,s2:26379',
      REDIS_PASSWORD: 'dp',
      REDIS_SENTINEL_PASSWORD: 'sp',
    });
    expect(desc).toContain('sentinel(master=mymaster');
    expect(desc).toContain('s1:26379,s2:26379');
    expect(desc).not.toContain('dp');
    expect(desc).not.toContain('sp');
  });
});
