import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { requestLogging } from '../api/middleware/request-log.js';
import { loadConfig } from '../config/index.js';
import { createLogger } from '../logging/logger.js';
import { createApp } from './app.js';

declare const BUILD_VERSION: string;
declare const BUILD_COMMIT: string;

async function main() {
  const { values } = parseArgs({ options: { config: { type: 'string' } } });
  const config = await loadConfig(values.config ?? '');
  const logger = await createLogger(config.logging);
  const deadline = config.server.shutdownTimeoutMs;
  try {
    const app = createApp({
      apiDocs: config.apiDocs.enabled,
      requestLog: requestLogging(logger),
      logError: logger.error,
    });
    const server = app.listen(config.server.port, config.server.host);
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
        void logger.close(deadline);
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
