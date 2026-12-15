import express from 'express';
import type { RequestHandler } from 'express';
import { BusinessError, errorBoundary } from '../api/errors.js';
import { registerRoutes } from '../api/router.js';
import type { Route } from '../api/router.js';
import { routes } from '../api/routes.js';

export function createApp(options: {
  apiDocs: boolean;
  bodyMaxSizeBytes: number;
  routes?: readonly Route[];
  requestLog?: RequestHandler;
  logError?: (error: unknown) => void;
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  if (options.requestLog) app.use(options.requestLog);
  registerRoutes(
    app,
    options.routes ?? routes,
    options.apiDocs,
    options.bodyMaxSizeBytes,
  );
  app.use((_request, _response, next) => next(new BusinessError('NOT_FOUND')));
  app.use(errorBoundary(options.logError ?? (() => undefined)));
  return app;
}
