import type { NestExpressApplication } from '@nestjs/platform-express';
import { json, urlencoded, type RequestHandler } from 'express';

export const LOCAL_UPLOAD_PREFIX = '/local-upload/';

export function useApiBodyParsers(app: NestExpressApplication): void {
  const parseJson = json();
  const parseForm = urlencoded({ extended: true });
  const parseBody: RequestHandler = (req, res, next) => {
    if (req.method === 'PUT' && req.path.startsWith(LOCAL_UPLOAD_PREFIX)) return next();
    parseJson(req, res, (error?: unknown) => {
      if (error) return next(error);
      parseForm(req, res, next);
    });
  };
  app.use(parseBody);
}
