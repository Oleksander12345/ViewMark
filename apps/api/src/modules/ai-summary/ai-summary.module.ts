import { Logger, Module } from '@nestjs/common';
import { createAiSummaryProvider } from '@viewmark/ai-summary';

import { AiSummaryController } from './ai-summary.controller';
import { AI_SUMMARY_PROVIDER_TOKEN, AiSummaryService } from './ai-summary.service';

/**
 * Builds the AI summary provider once at app boot and exposes the
 * regenerate endpoint backed by it.
 *
 * The provider is constructed the same way both workers do
 * (`createAiSummaryProvider(process.env)`) — so a missing API key, a
 * disabled flag, or an invalid `AI_SUMMARY_MODEL` flips every caller to
 * the same fallback in lockstep, and any model-validation failure
 * surfaces at boot rather than mid-request.
 */
@Module({
  controllers: [AiSummaryController],
  providers: [
    {
      provide: AI_SUMMARY_PROVIDER_TOKEN,
      useFactory: () => {
        const logger = new Logger('AiSummaryProvider');
        const provider = createAiSummaryProvider(process.env, {
          logger: (msg) => logger.warn(msg),
        });
        logger.log(
          `provider=${provider.providerName} enabled=${provider.enabled} model=${provider.model}` +
            (provider.disabledReason ? ` reason=${provider.disabledReason}` : ''),
        );
        return provider;
      },
    },
    AiSummaryService,
  ],
  exports: [AiSummaryService],
})
export class AiSummaryModule {}
