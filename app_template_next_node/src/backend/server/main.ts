import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { requestLogging } from '../api/middleware/request-log.js';
import { loadConfig } from '../config/index.js';
import { createLogger } from '../logging/logger.js';
import { createApp } from './app.js';

declare const BUILD_VERSION: string;
declare const BUILD_COMMIT: string;

async function main() {
  const { values } = parseArgs({
    options: { config: { type: 'string' }, env: { type: 'string' } },
  });
  const config = await loadConfig(values.config ?? 'config', {
    ...process.env,
    APP_ENV: values.env ?? process.env.APP_ENV,
  });
  const logger = await createLogger(config.logging);
  const deadline = config.server.shutdownTimeoutMs;
  try {
    const app = createApp({
      apiDocs: config.apiDocs.enabled,
      requestLog: requestLogging(logger),
      logError: logger.error,
    });
    const connections = new Set<Promise<void>>();
    const server = app.listen(config.server.port, config.server.host);
    server.on('connection', (socket) => {
      const closed = new Promise<void>((resolve) => {
        socket.once('close', resolve);
      });
      connections.add(closed);
      void closed.then(() => connections.delete(closed));
    });
    try {
      await once(server, 'listening');
    } catch {
      throw new Error('无法监听配置的 HTTP 地址');
    }

    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      const timer = setTimeout(() => server.closeAllConnections(), deadline);
      timer.unref();
      server.close(() => {
        clearTimeout(timer);
        // 强制断连时监听关闭早于连接 close，等其响应结束日志入队后再关闭日志。
        void Promise.all(connections).then(() => logger.close(deadline));
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    logger.application('server_started', {
      version: BUILD_VERSION,
      commit: BUILD_COMMIT,
      port: config.server.port,
    });
  } catch (error) {
    await logger.close(deadline);
    throw error;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    (error instanceof Error ? error.message : '启动失败') + '\n',
  );
  process.exitCode = 1;
});
