import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { requestLogging } from '../api/middleware/request-log.js';
import { loadConfig } from '../config/index.js';
import { createLogger } from '../logging/logger.js';
import { createApp } from './app.js';
import { createSources } from '../db/sources.js';
import { loadEnvironment } from '../config/environment.js';
import { isPostgresConfig } from '../config/schema.js';

declare const BUILD_VERSION: string;
declare const BUILD_COMMIT: string;

async function main() {
  const started = performance.now();
  let previous = started;
  function completed(values: Record<string, unknown> = {}) {
    const now = performance.now();
    const result = {
      ...values,
      finished_at: new Date().toISOString(),
      elapsed_ms: Math.round(now - previous),
    };
    previous = now;
    return result;
  }
  const { values } = parseArgs({
    options: { config: { type: 'string' }, env: { type: 'string' } },
  });
  const argumentsCompleted = completed();
  const env = await loadEnvironment();
  const environmentCompleted = completed();
  const environment = values.env ?? env.APP_ENV;
  const config = await loadConfig(values.config ?? 'config', {
    ...env,
    APP_ENV: environment,
  });
  const configurationCompleted = completed({
    environment,
    file: resolve(values.config ?? 'config', `${environment}.yaml`),
  });
  const logger = await createLogger(config.logging);
  const loggerCompleted = completed();
  // 配置决定日志目录；logger建立前完成的步骤按顺序补写，finished_at保留实际完成时间。
  logger.application('arguments_parsed', argumentsCompleted);
  logger.application('environment_loaded', environmentCompleted);
  logger.application('configuration_loaded', configurationCompleted);
  logger.application('logger_initialized', loggerCompleted);
  const deadline = config.server.shutdownTimeoutMs;
  const databases = await createSources(config.databases, logger.error).catch(
    async (error: unknown) => {
      logger.error(error);
      await logger.close(deadline);
      throw error;
    },
  );
  logger.application(
    'database_pools_created',
    completed({
      sources: Object.entries(config.databases)
        .filter(([, database]) => isPostgresConfig(database))
        .map(([name]) => name),
    }),
  );
  async function closeResources() {
    try {
      await databases.close();
    } catch (error) {
      logger.error(error);
      process.exitCode = 1;
    } finally {
      await logger.close(deadline);
    }
  }
  try {
    const app = createApp({
      apiDocs: config.apiDocs.enabled,
      bodyMaxSizeBytes: config.api.bodyMaxSizeBytes,
      requestLog: requestLogging(logger),
      logError: logger.error,
    });
    logger.application(
      'application_created',
      completed({ api_docs: config.apiDocs.enabled }),
    );
    const connections = new Set<Promise<void>>();
    const server = app.listen(config.server.port, config.server.host);
    // 接收期限不等同于处理器执行期限；代理信任由 createApp 固定关闭。
    server.requestTimeout = 300_000;
    server.headersTimeout = 60_000;
    server.keepAliveTimeout = 5000;
    server.timeout = 0;
    server.on('connection', (socket) => {
      const closed = new Promise<void>((resolve) => {
        socket.once('close', resolve);
      });
      connections.add(closed);
      void closed.then(() => connections.delete(closed));
    });
    try {
      await once(server, 'listening');
    } catch (cause) {
      throw new Error('无法监听配置的 HTTP 地址', { cause });
    }
    logger.application(
      'http_listening',
      completed({ host: config.server.host, port: config.server.port }),
    );

    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      const timer = setTimeout(() => server.closeAllConnections(), deadline);
      timer.unref();
      server.close(() => {
        clearTimeout(timer);
        // 强制断连时监听关闭早于连接 close，等其响应结束日志入队后再关闭日志。
        void Promise.all(connections)
          .then(closeResources)
          .catch(() => {
            process.stderr.write('服务退出失败\n');
            process.exitCode = 1;
          });
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    logger.application('shutdown_handlers_registered', completed());
    logger.application('server_started', {
      version: BUILD_VERSION,
      commit: BUILD_COMMIT,
      host: config.server.host,
      port: config.server.port,
      elapsed_ms: Math.round(performance.now() - started),
    });
  } catch (error) {
    logger.error(error);
    await closeResources();
    throw error;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    (error instanceof Error ? error.message : '启动失败') + '\n',
  );
  process.exitCode = 1;
});
