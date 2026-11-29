import { afterEach, describe, expect, it } from 'vitest';

import { redisConnection } from '../src/run-worker';

/**
 * The worker must connect via the shared factory so flipping REDIS_MODE=sentinel
 * routes BullMQ workers/producers through Sentinel with no code change.
 */
const SENTINEL_KEYS = [
  'REDIS_MODE',
  'REDIS_HOST',
  'REDIS_PORT',
  'REDIS_PASSWORD',
  'REDIS_SENTINEL_MASTER_NAME',
  'REDIS_SENTINELS',
  'REDIS_SENTINEL_PASSWORD',
] as const;

const saved: Record<string, string | undefined> = {};
afterEach(() => {
  for (const k of SENTINEL_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
function setEnv(env: Record<string, string>): void {
  for (const k of SENTINEL_KEYS) saved[k] = process.env[k];
  for (const k of SENTINEL_KEYS) delete process.env[k];
  Object.assign(process.env, env);
}

describe('worker redisConnection()', () => {
  it('returns standalone options by default', () => {
    setEnv({ REDIS_HOST: 'h', REDIS_PORT: '6390' });
    expect(redisConnection()).toEqual({ host: 'h', port: 6390 });
  });

  it('returns Sentinel options when REDIS_MODE=sentinel', () => {
    setEnv({
      REDIS_MODE: 'sentinel',
      REDIS_SENTINEL_MASTER_NAME: 'viewmark-master',
      REDIS_SENTINELS: 's1:26379,s2:26379,s3:26379',
    });
    const conn = redisConnection();
    expect(conn.sentinels).toHaveLength(3);
    expect(conn.name).toBe('viewmark-master');
    expect(conn.host).toBeUndefined();
  });
});
