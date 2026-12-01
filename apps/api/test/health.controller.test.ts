import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HealthController } from '../src/common/health.controller';
import type { PrismaService } from '../src/modules/prisma/prisma.service';
import type { ProcessingService } from '../src/modules/processing/processing.service';

function fixture(sha?: string) {
  const db = { $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]) };
  const queue = { pingQueue: vi.fn().mockResolvedValue(undefined) };
  return {
    controller: new HealthController(
      new ConfigService({ VIEWMARK_RELEASE_SHA: sha }),
      db as unknown as PrismaService,
      queue as unknown as ProcessingService,
    ),
    db,
    queue,
  };
}

afterEach(() => vi.useRealTimers());

describe('release identity and readiness', () => {
  it('returns only a full release SHA or an unknown identity', () => {
    const sha = '316060e3911a4cf29503a3274b9be7f9dd326c7e';
    expect(fixture(sha).controller.version()).toEqual({ sha });
    expect(fixture('main').controller.version()).toEqual({ sha: null });
    expect(fixture().controller.version()).toEqual({ sha: null });
  });

  it('requires both dependencies and probes again after failure', async () => {
    const { controller, db, queue } = fixture();
    db.$queryRaw.mockRejectedValueOnce(new Error('internal connection information'));
    await expect(controller.readiness()).rejects.toMatchObject({
      status: 503,
      message: 'API dependencies unavailable',
    });
    queue.pingQueue.mockRejectedValueOnce(new Error('queue unavailable'));
    await expect(controller.readiness()).rejects.toMatchObject({ status: 503 });
    await expect(controller.readiness()).resolves.toEqual({ ready: true });
  });

  it('bounds response time and shares the pending probe', async () => {
    vi.useFakeTimers();
    const { controller, db, queue } = fixture();
    let finish!: () => void;
    queue.pingQueue.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    const first = expect(controller.readiness()).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1000);
    const second = expect(controller.readiness()).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1500);
    await Promise.all([first, second]);
    expect(queue.pingQueue).toHaveBeenCalledOnce();
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    await expect(controller.readiness()).resolves.toEqual({ ready: true });
    expect(queue.pingQueue).toHaveBeenCalledTimes(2);
  });
});
