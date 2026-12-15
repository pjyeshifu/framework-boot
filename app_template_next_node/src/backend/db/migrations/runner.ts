import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'libpg-query';
import { z } from 'zod';
import { migrationSchema } from '../../config/schema.js';

export type Migration = {
  version: string;
  files: Record<'upgrade' | 'data' | 'snapshot' | 'rollback', string>;
  checksums: Record<'upgrade' | 'data' | 'snapshot' | 'rollback', string>;
};
export type MigrationProgress = {
  event:
    | 'migration_files_checked'
    | 'migration_lock_acquired'
    | 'migration_history_checked'
    | 'migration_step_started'
    | 'migration_cleanup_failed'
    | 'migration_version_started'
    | 'migration_version_applied'
    | 'migration_version_rolled_back';
  version?: string;
  count?: number;
  step?: string;
  error?: unknown;
};
export type MigrationResult = {
  status: 'succeeded' | 'failed';
  from_version: string | null;
  target_version: string | null;
  planned_versions: string[] | null;
  succeeded_versions: string[];
  failed_version: string | null;
  failed_step: string | null;
  not_executed_versions: string[] | null;
  uncertain_versions: string[];
  to_version: string | null;
  last_confirmed_version: string | null;
  final_version_confirmed: boolean;
  cleanup_errors: { step: string; error: unknown }[];
};

export function emptyMigrationResult(): MigrationResult {
  return {
    status: 'failed',
    from_version: null,
    target_version: null,
    planned_versions: null,
    succeeded_versions: [],
    failed_version: null,
    failed_step: null,
    not_executed_versions: null,
    uncertain_versions: [],
    to_version: null,
    last_confirmed_version: null,
    final_version_confirmed: false,
    cleanup_errors: [],
  };
}

export class MigrationFailure extends Error {
  constructor(
    public readonly result: MigrationResult,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : '迁移失败', { cause });
    this.name = 'MigrationFailure';
  }
}
const fileTypes = ['upgrade', 'data', 'snapshot', 'rollback'] as const;
const appliedVersions = z.array(
  z.object({
    version: z.string().regex(/^\d{14}$/),
    checksums: z.object({
      upgrade: z.string(),
      data: z.string(),
      snapshot: z.string(),
      rollback: z.string(),
    }),
  }),
);
export async function readMigrations(directory: string): Promise<Migration[]> {
  const versions = (await readdir(directory, { withFileTypes: true })).filter(
    (entry) => !entry.name.startsWith('.'),
  );
  if (
    versions.some(
      (entry) => !entry.isDirectory() || !/^\d{14}$/.test(entry.name),
    )
  )
    throw new Error('迁移目录必须使用 14 位数字版本');
  const migrations: Migration[] = [];
  for (const { name: version } of versions.sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const files = { upgrade: '', data: '', snapshot: '', rollback: '' };
    const checksums = { ...files };
    for (const type of fileTypes) {
      const content = await readFile(join(directory, version, type + '.sql'));
      files[type] = content.toString('utf8');
      checksums[type] = createHash('sha256').update(content).digest('hex');
      try {
        const tree = await parse(files[type]);
        if (
          tree.stmts.some(
            ({ stmt }: { stmt?: Record<string, unknown> }) =>
              stmt && ('TransactionStmt' in stmt || 'VariableSetStmt' in stmt),
          )
        )
          throw new Error('transaction control');
      } catch (cause) {
        throw new Error(
          `迁移 ${version}/${type}.sql 语法无效或包含事务、会话设置`,
          { cause },
        );
      }
    }
    migrations.push({ version, files, checksums });
  }
  return migrations;
}
export async function migrate(
  postgres: {
    pool: {
      connect(): Promise<{
        query(
          text: string,
          values?: unknown[],
        ): Promise<{ rows: unknown[]; command?: string | null }>;
        release(destroy?: boolean): void;
      }>;
    };
  },
  directory: string,
  metadata: z.infer<typeof migrationSchema>,
  rollback?: string,
  report: (progress: MigrationProgress) => void = () => undefined,
) {
  const result = emptyMigrationResult();
  let step = 'configuration';
  let current: string | undefined;
  let primary: { error: unknown } | undefined;
  let client: Awaited<ReturnType<typeof postgres.pool.connect>> | undefined;
  let locked = false;
  let discard = false;
  function advance(value: string) {
    step = value;
    report({ event: 'migration_step_started', step, version: current });
  }
  function cleanupFailure(value: string, error: unknown) {
    result.cleanup_errors.push({ step: value, error });
    if (!primary) {
      primary = { error };
      result.failed_step = value;
    }
    try {
      report({ event: 'migration_cleanup_failed', step: value, error });
    } catch (outputError) {
      result.cleanup_errors.push({ step: 'report', error: outputError });
    }
  }
  try {
    const { schema, table: tableName } = migrationSchema.parse({
      schema: metadata.schema,
      table: metadata.table,
    });
    const table = `"${schema}"."${tableName}"`;
    step = 'arguments';
    if (rollback !== undefined && !/^\d{14}$/.test(rollback))
      throw new Error('回退版本必须是 14 位数字');
    advance('files');
    const migrations = await readMigrations(directory);
    report({ event: 'migration_files_checked', count: migrations.length });
    advance('connect');
    client = await postgres.pool.connect();
    // 历史和锁按实际database共享，与数据源别名及业务search_path无关。
    // 版本SQL保留连接search_path；跨Schema对象应显式限定，登记及附属对象始终限定在此Schema。
    advance('lock');
    try {
      await client.query(
        "SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtextextended('framework-boot:migrations', 0))",
      );
    } catch (error) {
      // 加锁确认可能丢失，不能将可能持有会话锁的连接归还池。
      discard = true;
      throw error;
    }
    locked = true;
    report({ event: 'migration_lock_acquired' });
    advance('history');
    const legacy = await client.query(
      `SELECT n.nspname AS schema FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE c.relkind IN ('r','p')
         AND NOT (n.nspname=$1 AND c.relname=$2)
         AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
         AND (c.relname='schema_migrations'
           OR pg_catalog.obj_description(c.oid)='数据库迁移版本与四文件完整性登记')`,
      [schema, tableName],
    );
    if (legacy.rows.length)
      throw new Error(
        '旧位置存在迁移登记表，请先核对并迁移历史，不能重新初始化',
      );
    const target = await client.query(
      `SELECT c.relkind, pg_catalog.obj_description(c.oid) AS marker
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relname=$2`,
      [schema, tableName],
    );
    if (
      target.rows.length &&
      !target.rows.every(
        (row) =>
          z
            .object({
              relkind: z.enum(['r', 'p']),
              marker: z.literal('数据库迁移版本与四文件完整性登记'),
            })
            .safeParse(row).success,
      )
    )
      throw new Error(`迁移登记目标 ${table} 已被非迁移对象占用`);
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    if (!target.rows.length)
      await client.query(
        `CREATE TABLE ${table} (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, version text NOT NULL UNIQUE, checksums_json jsonb NOT NULL, insert_tms timestamptz NOT NULL DEFAULT now(), update_tms timestamptz NOT NULL DEFAULT now())`,
      );
    await client.query(
      `COMMENT ON TABLE ${table} IS '数据库迁移版本与四文件完整性登记'`,
    );
    await client.query(`COMMENT ON COLUMN ${table}.id IS '迁移登记自增主键'`);
    await client.query(
      `COMMENT ON COLUMN ${table}.version IS '按升序应用的14位迁移版本'`,
    );
    await client.query(
      `COMMENT ON COLUMN ${table}.checksums_json IS '各SQL文件原始字节的SHA-256校验值'`,
    );
    await client.query(
      `COMMENT ON COLUMN ${table}.insert_tms IS '本次迁移登记创建的UTC时间点'`,
    );
    await client.query(
      `COMMENT ON COLUMN ${table}.update_tms IS '迁移登记最近更新的UTC时间点'`,
    );
    await client.query(
      `CREATE OR REPLACE FUNCTION "${schema}".touch_schema_migrations_update_tms() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.update_tms = clock_timestamp(); RETURN NEW; END; $$`,
    );
    await client.query(
      `CREATE OR REPLACE TRIGGER touch_update_tms BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION "${schema}".touch_schema_migrations_update_tms()`,
    );
    const { rows } = await client.query(
      `SELECT version, checksums_json AS checksums FROM ${table} ORDER BY version`,
    );
    const applied = appliedVersions.parse(rows);
    result.from_version = applied.at(-1)?.version ?? null;
    result.to_version = result.from_version;
    result.last_confirmed_version = result.from_version;
    result.final_version_confirmed = true;
    for (const [index, row] of applied.entries()) {
      const local = migrations[index];
      if (
        !local ||
        local.version !== row.version ||
        fileTypes.some((type) => local.checksums[type] !== row.checksums[type])
      )
        throw new Error(`迁移 ${row.version} 缺失、顺序改变或校验值不符`);
    }
    const selected =
      rollback === undefined
        ? migrations.slice(applied.length)
        : migrations.filter((item) => item.version === rollback);
    if (
      rollback !== undefined &&
      (applied.at(-1)?.version !== rollback || selected.length !== 1)
    )
      throw new Error('只能显式回退最近已应用版本');
    result.planned_versions = selected.map((item) => item.version);
    result.not_executed_versions = [...result.planned_versions];
    result.target_version =
      rollback === undefined
        ? (migrations.at(-1)?.version ?? null)
        : (applied.at(-2)?.version ?? null);
    report({ event: 'migration_history_checked', count: applied.length });
    for (const migration of selected) {
      current = migration.version;
      result.not_executed_versions = result.not_executed_versions.filter(
        (value) => value !== current,
      );
      step = 'version';
      report({
        event: 'migration_version_started',
        version: migration.version,
      });
      advance('begin');
      try {
        await client.query('BEGIN');
      } catch (error) {
        discard = true;
        throw error;
      }
      try {
        if (rollback === undefined) {
          for (const type of ['upgrade', 'data'] as const)
            if (migration.files[type].trim()) {
              advance(type + '.sql');
              await client.query(migration.files[type]);
            }
          advance('register');
          await client.query(
            `INSERT INTO ${table} (version, checksums_json) VALUES ($1, $2::jsonb)`,
            [migration.version, JSON.stringify(migration.checksums)],
          );
        } else {
          advance('rollback.sql');
          await client.query(migration.files.rollback);
          advance('unregister');
          await client.query(`DELETE FROM ${table} WHERE version = $1`, [
            migration.version,
          ]);
        }
        advance('commit');
        let committed;
        try {
          committed = await client.query('COMMIT');
        } catch (error) {
          result.uncertain_versions.push(migration.version);
          result.to_version = null;
          result.final_version_confirmed = false;
          throw error;
        }
        if (committed.command === 'ROLLBACK')
          throw new Error(`迁移 ${migration.version} 已回滚，未登记版本`);
      } catch (error) {
        primary = { error };
        result.failed_step = step;
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          discard = true;
          cleanupFailure('rollback', rollbackError);
        }
        throw error;
      }
      result.succeeded_versions.push(migration.version);
      result.to_version =
        rollback === undefined ? migration.version : result.target_version;
      result.last_confirmed_version = result.to_version;
      step = 'report';
      // 提交后的报告不进入事务回滚路径；历史才是已提交状态的依据。
      report({
        event:
          rollback === undefined
            ? 'migration_version_applied'
            : 'migration_version_rolled_back',
        version: migration.version,
      });
    }
  } catch (error) {
    primary ??= { error };
    result.failed_step ??= step;
    if (current && !result.succeeded_versions.includes(current))
      result.failed_version = current;
  } finally {
    if (client && locked && !discard) {
      try {
        await client.query(
          "SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended('framework-boot:migrations', 0))",
        );
      } catch (error) {
        discard = true;
        cleanupFailure('unlock', error);
      }
    }
    if (client) {
      try {
        client.release(discard);
      } catch (error) {
        cleanupFailure('release', error);
      }
    }
  }
  if (primary) throw new MigrationFailure(result, primary.error);
  result.status = 'succeeded';
  return result;
}
