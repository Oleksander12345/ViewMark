import { Controller, Get, Header, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../modules/prisma/prisma.service';
import { ProcessingService } from '../modules/processing/processing.service';

const READINESS_TIMEOUT_MS = 1_500;

@Controller()
export class HealthController {
  private pending?: Promise<void>;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly processing: ProcessingService,
  ) {}

  @Get('version')
  @Header('Cache-Control', 'no-store')
  version(): { sha: string | null } {
    const sha = this.config.get<string>('VIEWMARK_RELEASE_SHA');
    return { sha: sha && /^[a-f0-9]{40}$/.test(sha) ? sha : null };
  }

  @Get('readiness')
  @Header('Cache-Control', 'no-store')
  async readiness(): Promise<{ ready: true }> {
    this.pending ??= Promise.allSettled([
      this.prisma.$queryRaw`SELECT 1`,
      this.processing.pingQueue(),
    ])
      .then((results) => {
        if (results.some(({ status }) => status === 'rejected')) {
          throw new Error('Readiness dependency unavailable');
        }
      })
      .finally(() => {
        this.pending = undefined;
      });

    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.pending,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Readiness timed out')),
            READINESS_TIMEOUT_MS,
          );
        }),
      ]);
      return { ready: true };
    } catch {
      throw new ServiceUnavailableException('API dependencies unavailable');
    } finally {
      clearTimeout(timeout);
    }
  }
}
