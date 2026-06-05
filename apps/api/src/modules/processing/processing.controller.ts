import { Controller, Get, UseGuards } from '@nestjs/common';
import type { ProcessingCapacityDto } from '@viewmark/contracts';

import { AuthGuard } from '../auth/auth.guard';
import { ProcessingService } from './processing.service';

/**
 * Read-only capacity endpoint for upload backpressure. The web client polls
 * this to show "queue busy, waiting…" and to decide when to resume uploads.
 */
@Controller('processing')
@UseGuards(AuthGuard)
export class ProcessingController {
  constructor(private readonly processing: ProcessingService) {}

  @Get('capacity')
  getCapacity(): Promise<ProcessingCapacityDto> {
    return this.processing.getCapacity();
  }
}
