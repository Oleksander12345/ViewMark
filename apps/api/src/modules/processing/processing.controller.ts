import { Controller, Get } from '@nestjs/common';
import type { ProcessingCapacityDto } from '@viewmark/contracts';

import { ProcessingService } from './processing.service';

/**
 * Read-only capacity endpoint for upload backpressure. The web client polls
 * this to show "queue busy, waiting…" and to decide when to resume uploads.
 */
@Controller('processing')
export class ProcessingController {
  constructor(private readonly processing: ProcessingService) {}

  @Get('capacity')
  getCapacity(): Promise<ProcessingCapacityDto> {
    return this.processing.getCapacity();
  }
}
