import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { resolve } from 'node:path';

import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: true,
  });

  // Parse `Cookie:` headers into `req.cookies` so AuthGuard can read the
  // session cookie without a custom regex.
  app.use(cookieParser());

  app.enableCors({
    origin: (process.env.CORS_ORIGIN ?? 'http://localhost:3000').split(','),
    credentials: true,
  });

  // Per-route validation is done with ZodValidationPipe (see common/zod.pipe.ts)
  // so we intentionally do not register Nest's class-validator-based pipe here.

  // Serve the local storage dir publicly so the dev viewer can fetch models.
  // In prod we serve assets via S3 / CDN instead.
  if ((process.env.STORAGE_PROVIDER ?? 'local') === 'local') {
    const baseDir = resolve(process.env.LOCAL_STORAGE_DIR ?? '../../.storage');
    const allowedOrigins = (process.env.CORS_ORIGIN ?? 'http://localhost:3000').split(',');
    app.use(
      '/storage',
      (req: Request, res: Response, next: NextFunction) => {
        // Babylon fetches the .glb from a cross-origin URL; allow it explicitly.
        const origin = req.headers.origin;
        if (origin && allowedOrigins.includes(origin)) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
        } else if (allowedOrigins.length === 1) {
          res.setHeader('Access-Control-Allow-Origin', allowedOrigins[0] ?? '*');
        }
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        next();
      },
      express.static(baseDir, { fallthrough: false }),
    );
  }

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`[api] listening on http://localhost:${port}`);
}

void bootstrap();
