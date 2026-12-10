import { randomUUID } from 'node:crypto';
import { createPostgres } from '../../../src/backend/db/postgres.js';
import { loadTestConfig } from '../config.js';
import { isPostgresConfig } from '../../../src/backend/config/schema.js';

export async function postgresTestConfig(source = 'primary') {
  const { databases } = await loadTestConfig(['databases'], [source]);
  const database = databases[source];
  if (!isPostgresConfig(database))
    throw new Error(`数据库测试不支持类型 ${database.type}`);
  return database;
}

async function cleanup(steps: (() => Promise<unknown>)[]) {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1)
    throw new AggregateError(errors, '清理PostgreSQL测试资源失败', {
      cause: errors[0],
    });
}

async function preparationFailed(
  original: unknown,
  pools: ReturnType<typeof createPostgres>[],
): Promise<never> {
  try {
    await cleanup(pools.map((pool) => () => pool.close()));
  } catch (error) {
    throw new AggregateError(
      [original, ...(error instanceof AggregateError ? error.errors : [error])],
      '准备PostgreSQL测试资源失败，且清理失败',
      { cause: original },
    );
  }
  throw original;
}

export async function postgresSchemaTest(source = 'primary') {
  const database = await postgresTestConfig(source);
  const schema = 'test_pg_' + randomUUID().replaceAll('-', '');
  const config = { ...database, defaultSchema: schema };
  const errors: unknown[] = [];
  const postgres = createPostgres(config, (error) => errors.push(error));
  try {
    await postgres.pool.query(`CREATE SCHEMA "${schema}"`);
  } catch (error) {
    return preparationFailed(error, [postgres]);
  }
  return {
    postgres,
    config,
    errors,
    async close() {
      await cleanup([
        () => postgres.pool.query(`DROP SCHEMA "${schema}" CASCADE`),
        () => postgres.close(),
      ]);
    },
  };
}

export async function postgresDatabaseTest(source = 'primary') {
  const administrator = await postgresTestConfig(source);
  const admin = createPostgres(administrator, () => undefined);
  const database = 'test_migrations_' + randomUUID().replaceAll('-', '');
  let created = false;
  const config = { ...administrator, database, defaultSchema: 'public' };
  const errors: unknown[] = [];
  const postgres = createPostgres(config, (error) => errors.push(error));
  try {
    await admin.pool.query(`CREATE DATABASE "${database}"`);
    created = true;
  } catch (error) {
    return preparationFailed(error, [postgres, admin]);
  }
  return {
    postgres,
    config,
    errors,
    async close() {
      await cleanup([
        () => postgres.close(),
        async () => {
          if (created) {
            await admin.pool.query(`DROP DATABASE "${database}"`);
            created = false;
          }
        },
        () => admin.close(),
      ]);
    },
  };
}
