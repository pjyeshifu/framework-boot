import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { createLogger } from '../../logging/logger.js';

type RequestLogger = Pick<
  Awaited<ReturnType<typeof createLogger>>,
  'request' | 'withRequest'
>;

function safePath(path: string) {
  return path
    .split('/')
    .map((segment) =>
      /^(?:|api|v[1-9]\d*|health|live|ready|docs|openapi\.json)$/.test(segment)
        ? segment
        : '[REDACTED]',
    )
    .join('/');
}

export function requestLogging(logger: RequestLogger): RequestHandler {
  return (request, response, next) => {
    const requestId = randomUUID();
    const initialPath = safePath(request.path);
    const method = request.method;
    logger.withRequest(requestId, () => {
      logger.request(
        'info',
        'request_started',
        requestId,
        method,
        initialPath,
        '-',
        '-',
        '-',
        '请求开始',
      );
      const finish = () => {
        response.off('finish', finish);
        response.off('close', finish);
        const status = response.headersSent ? response.statusCode : '-';
        const completed = response.writableFinished;
        const level =
          typeof status === 'number' && status >= 500
            ? 'error'
            : !completed || (typeof status === 'number' && status >= 400)
              ? 'warn'
              : 'info';
        const routePath: unknown = request.route?.path;
        const code: unknown = response.locals.businessCode;
        logger.request(
          level,
          'request_finished',
          requestId,
          method,
          typeof routePath === 'string' ? routePath : initialPath,
          status,
          typeof code === 'string' ? code : '-',
          completed ? 'completed' : 'aborted',
          '请求结束',
        );
      };
      response.once('finish', finish);
      response.once('close', finish);
      next();
    });
  };
}
