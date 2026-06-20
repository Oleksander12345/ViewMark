import { Module } from '@nestjs/common';

import { ProcessingController } from './processing.controller';
import { ProcessingService } from './processing.service';
import { ReconcilerService } from './reconciler.service';

@Module({
  controllers: [ProcessingController],
  providers: [ProcessingService, ReconcilerService],
  exports: [ProcessingService, ReconcilerService],
})
export class ProcessingModule {}
