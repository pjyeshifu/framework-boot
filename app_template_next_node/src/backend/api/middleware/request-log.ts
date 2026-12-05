import { randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';
import type { RequestHandler } from 'express';
import type { createLogger } from '../../logging/logger.js';

type RequestLogger = Pick<
  Awaited<ReturnType<typeof createLogger>>,
  'request' | 'withRequest'
>;

export function requestLogging(logger: RequestLogger): RequestHandler {
  const pending = new WeakMap<Socket, Set<() => void>>();
  function closeConnection(this: Socket) {
    const callbacks = pending.get(this);
    pending.delete(this);
    for (const finish of callbacks ?? []) finish();
  }
  return (request, response, next) => {
    const requestId = randomUUID();
    const initialPath = request.path;
    const method = request.method;
    const socket = request.socket;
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
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        response.off('finish', finish);
        response.off('close', finish);
        const callbacks = pending.get(socket);
        callbacks?.delete(finish);
        if (callbacks?.size === 0) {
          pending.delete(socket);
          socket.off('close', closeConnection);
        }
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
      // 排队响应可能没有 close；同连接共用一个监听器，避免流水线请求堆积监听。
      let callbacks = pending.get(socket);
      if (!callbacks) {
        callbacks = new Set();
        pending.set(socket, callbacks);
        socket.once('close', closeConnection);
      }
      callbacks.add(finish);
      next();
    });
  };
}
