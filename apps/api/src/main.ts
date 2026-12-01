import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { startTelemetry } from '@viewmark/observability';

import { AppModule } from './app.module';
import { useApiBodyParsers } from './common/body-parsers';
import { observeHttp } from './common/observability';

async function bootstrap() {
  startTelemetry('viewmark-api');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  if (process.env.VIEWMARK_METRICS_ENABLED === '1' || process.env.VIEWMARK_OTLP_ENDPOINT) {
    app.use(observeHttp);
    app.enableShutdownHooks();
  }

  // Parse `Cookie:` headers into `req.cookies` so AuthGuard can read the
  // session cookie without a custom regex.
  app.use(cookieParser());

  app.enableCors({
    origin: (process.env.CORS_ORIGIN ?? 'http://localhost:3000').split(','),
    credentials: true,
  });
  useApiBodyParsers(app);

  // Per-route validation is done with ZodValidationPipe (see common/zod.pipe.ts)
  // so we intentionally do not register Nest's class-validator-based pipe here.

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);

  console.log(`[api] listening on http://localhost:${port}`);
}

void bootstrap();
