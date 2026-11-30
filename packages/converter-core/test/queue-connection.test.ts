import { describe, expect, it } from 'vitest';

import { queueConnectionFromEnv } from '../src/queue';

/**
 * Converters (DCC/MAX) re-enqueue model-processing through this connection.
 * It must honor Sentinel env so a converter farm follows the same failover.
 */
describe('queueConnectionFromEnv', () => {
  it('standalone by default', () => {
    expect(
      queueConnectionFromEnv({ REDIS_HOST: 'h', REDIS_PORT: '6379' } as NodeJS.ProcessEnv),
    ).toEqual({
      host: 'h',
      port: 6379,
    });
  });

  it('Sentinel when REDIS_MODE=sentinel', () => {
    const conn = queueConnectionFromEnv({
      REDIS_MODE: 'sentinel',
      REDIS_SENTINEL_MASTER_NAME: 'viewmark-master',
      REDIS_SENTINELS: 's1:26379,s2:26379',
    } as NodeJS.ProcessEnv);
    expect(conn.name).toBe('viewmark-master');
    expect(conn.sentinels).toHaveLength(2);
  });
});
