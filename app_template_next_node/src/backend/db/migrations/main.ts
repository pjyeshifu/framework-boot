import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { loadConfigFile } from '../../config/index.js';
import {
  environmentSchema,
  sourceNameSchema,
  isPostgresConfig,
} from '../../config/schema.js';
import { loadEnvironment } from '../../config/environment.js';
import { summarizeError } from '../../logging/error.js';
import { createPostgres } from '../postgres.js';
import { migrate, emptyMigrationResult, MigrationFailure } from './runner.js';
import type { MigrationResult } from './runner.js';

declare const BUILD_VERSION: string;
declare const BUILD_COMMIT: string;

const started = performance.now();
let context: { command?: string; source?: string; database?: string } = {};
let stage = 'arguments';
let currentVersion: string | undefined;
function errorRecord(error: unknown) {
  return {
    ...summarizeError(error),
    ...(error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string'
      ? { code: error.code }
      : {}),
  };
}

function resultRecord(result: MigrationResult) {
  return {
    ...result,
    cleanup_errors: result.cleanup_errors.map(({ step, error }) => ({
      step,
      error: errorRecord(error),
    })),
  };
}
function output(
  event: string,
  values: Record<string, unknown> = {},
  error?: unknown,
) {
  const record = {
    timestamp: new Date().toISOString(),
    level: error === undefined ? 'info' : 'error',
    event,
    ...context,
    elapsed_ms: Math.round(performance.now() - started),
    ...values,
    ...(error === undefined
      ? {}
      : {
          error: errorRecord(error),
        }),
  };
  (error === undefined ? process.stdout : process.stderr).write(
    JSON.stringify(record) + '\n',
  );
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      env: { type: 'string' },
      directory: { type: 'string' },
      version: { type: 'string' },
      source: { type: 'string' },
    },
  });
  const command = positionals[0];
  context = { command, source: values.source };
  if (
    positionals.length !== 1 ||
    !sourceNameSchema.safeParse(values.source).success ||
    !['up', 'down'].includes(command) ||
    (command === 'down' && !/^\d{14}$/.test(values.version ?? '')) ||
    (command === 'up' && values.version !== undefined)
  )
    throw new Error(
      '用法：migrate up | down --version <14位版本> --source <数据源> [--config <目录>] [--env <环境>] [--directory <SQL根目录>]',
    );
  const source = sourceNameSchema.parse(values.source);
  stage = 'configuration';
  const env = await loadEnvironment();
  const environment = environmentSchema.parse(values.env ?? env.APP_ENV);
  const config = await loadConfigFile(
    resolve(values.config ?? 'config', environment + '.yaml'),
    ['databases'],
    {
      ...env,
      APP_ENV: environment,
    },
    [source],
  );
  const database = config.databases[source];
  if (!isPostgresConfig(database))
    throw new Error(`数据源 ${source} 的类型 ${database.type} 暂不支持迁移`);
  context = { command, source, database: database.database };
  stage = 'migration_started';
  output('migration_started', {
    app_version: BUILD_VERSION,
    commit: BUILD_COMMIT,
  });
  const postgres = createPostgres(
    { ...database, statementTimeoutMs: database.migration.statementTimeoutMs },
    (error) =>
      output(
        'migration_connection_error',
        { stage, version: currentVersion },
        error,
      ),
  );
  let result = emptyMigrationResult();
  let failure: { error: unknown } | undefined;
  try {
    result = await migrate(
      postgres,
      resolve(
        values.directory ?? fileURLToPath(new URL('./sql/', import.meta.url)),
        source,
      ),
      { schema: database.migration.schema, table: database.migration.table },
      command === 'down' ? values.version : undefined,
      (progress) => {
        stage = progress.step ?? progress.event;
        currentVersion = progress.version;
        const { event, error, ...details } = progress;
        output(event, details, error);
      },
    );
  } catch (error) {
    if (error instanceof MigrationFailure) {
      result = error.result;
      failure = { error: error.cause };
    } else failure = { error };
  }
  try {
    await postgres.close();
  } catch (error) {
    result.cleanup_errors.push({ step: 'close', error });
    if (failure) result.status = 'failed';
    else {
      stage = 'close';
      currentVersion = undefined;
      result.status = 'failed';
      result.failed_step = 'close';
      failure = { error };
    }
    try {
      output('migration_cleanup_failed', { stage: 'close' }, error);
    } catch (outputError) {
      result.cleanup_errors.push({ step: 'report', error: outputError });
    }
  }
  if (failure) throw new MigrationFailure(result, failure.error);
  try {
    output('migration_completed', {
      versions: result.succeeded_versions,
      result: resultRecord(result),
    });
  } catch (error) {
    result.status = 'failed';
    result.failed_step = 'report';
    throw new MigrationFailure(result, error);
  }
}

main().catch((error: unknown) => {
  const result =
    error instanceof MigrationFailure ? error.result : emptyMigrationResult();
  result.failed_step ??= stage;
  output(
    'migration_failed',
    {
      stage: result.failed_step,
      version: result.failed_version ?? undefined,
      result: resultRecord(result),
    },
    error instanceof MigrationFailure ? error.cause : error,
  );
  process.exitCode = 1;
});
