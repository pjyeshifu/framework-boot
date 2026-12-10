import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import type { Config } from '../config/index.js';
import { summarizeError } from './error.js';

function field(value: string | number) {
  return String(value)
    .replace(/[\r\n]/g, '\\n')
    .replaceAll('|', '\\u007c');
}

function contextJson(value: Record<string, unknown>) {
  const visited = new WeakSet();
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item && typeof item === 'object') {
      if (visited.has(item)) return '[Circular]';
      visited.add(item);
    }
    return typeof item === 'bigint' ? item.toString() : item;
  });
}

class LogFile extends DailyRotateFile {
  readonly drained: Promise<void>;
  private finishFile!: () => void;

  constructor(
    options: ConstructorParameters<typeof DailyRotateFile>[0],
    reportFailure: (error: unknown) => void,
  ) {
    super(options);
    this.drained = new Promise((done) => {
      this.finishFile = done;
    });
    this.logStream.on('error', reportFailure);
  }

  override close() {
    this.logStream.end(() => this.finishFile());
  }
}

export async function createLogger(config: Config['logging']) {
  const directory = resolve(config.directory);
  await mkdir(directory, { recursive: true });
  const context = new AsyncLocalStorage<{ request_id: string }>();
  const reportFailure = (error: unknown) => {
    process.stderr.write(
      '日志写入失败 ' + field(summarizeError(error).message) + '\n',
    );
  };
  const types = ['request', 'application', 'error'] as const;
  const transports = types.map((type) => {
    return new LogFile(
      {
        dirname: directory,
        filename: type + '-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        utc: true,
        maxSize: config.maxSizeBytes,
        maxFiles: config.retentionDays + 'd',
        auditFile: resolve(directory, '.' + type + '-rotation.json'),
        format: winston.format((info) =>
          info.channel === type ? info : false,
        )(),
      },
      reportFailure,
    );
  });
  const logger = winston.createLogger({
    level: 'debug',
    format: winston.format.printf((info) => String(info.message)),
    transports,
  });
  logger.on('error', reportFailure);

  function write(
    channel: (typeof types)[number],
    level: string,
    ...values: (string | number)[]
  ) {
    const levels = winston.config.npm.levels;
    const mandatory =
      channel === 'request' ||
      (channel === 'application' && values[1] === 'server_started');
    if (!mandatory && levels[level] > levels[config.level]) return;
    const fields = [level, new Date().toISOString(), '-', '-', '-', ...values];
    logger.log({ level, channel, message: fields.map(field).join(' || ') });
  }

  let draining: Promise<void> | undefined;
  return {
    withRequest(requestId: string, run: () => void) {
      context.run({ request_id: requestId }, run);
    },
    request(level: Config['logging']['level'], ...values: (string | number)[]) {
      write('request', level, ...values);
    },
    error(error: unknown) {
      const { name, message, stack, causes } = summarizeError(error);
      write(
        'error',
        'error',
        'server',
        'request_failed',
        'INTERNAL_ERROR',
        name + ': ' + message,
        stack,
        contextJson({ ...context.getStore(), causes }),
      );
    },
    application(event: string, values: Record<string, unknown>) {
      write(
        'application',
        'info',
        'server',
        event,
        event,
        contextJson({ ...values, ...context.getStore() }),
      );
    },
    close(timeoutMs: number) {
      draining ??= new Promise<void>((done) => {
        const finish = () => {
          logger.off('finish', finish);
          logger.close();
        };
        const timeout = setTimeout(() => {
          finish();
          done();
        }, timeoutMs);
        logger.once('finish', finish);
        void Promise.all(transports.map((transport) => transport.drained)).then(
          () => {
            clearTimeout(timeout);
            done();
          },
        );
        logger.end();
      });
      return draining;
    },
  };
}
