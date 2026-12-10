import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../../../../../src/backend/db/migrations/runner.js';
import { postgresDatabaseTest } from '../../../../support/backend/postgres.js';
import { createPostgres } from '../../../../../src/backend/db/postgres.js';
import { createSources } from '../../../../../src/backend/db/sources.js';

let state: Awaited<ReturnType<typeof postgresDatabaseTest>> | undefined;
let directory: string;
let historyTable: string;
async function addVersion(
  version: string,
  upgrade: string,
  data: string,
  rollback: string,
) {
  const target = join(directory, version);
  await mkdir(target);
  for (const [file, content] of Object.entries({
    upgrade,
    data,
    snapshot: '-- snapshot is not executed',
    rollback,
  }))
    await writeFile(join(target, file + '.sql'), content);
}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pg-real-migrations-'));
  state = await postgresDatabaseTest();
  const { schema, table } = state.config.migration;
  historyTable = `"${schema}"."${table}"`;
});
afterEach(async () => {
  try {
    await state?.close();
  } finally {
    state = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});

// 测试方法：同次up处理三版，第二版违反唯一约束；修复未应用版后重跑。
// 验证点：
// 1. 情况：中途失败。预期结果：首版提交、第二版回滚、第三版不执行，失败结果明确各列表及最终版本。
// 2. 情况：修复后重跑。预期结果：仅应用第二/三版，历史与三条业务数据一致。
it('同次多版本中途失败保留前版且重跑只处理剩余版本', async () => {
  const { postgres } = state!;
  await addVersion(
    '20261205000001',
    'CREATE TABLE samples (id integer PRIMARY KEY);',
    'INSERT INTO samples VALUES (1);',
    'DROP TABLE samples;',
  );
  await addVersion(
    '20261205000002',
    '-- no structure',
    'INSERT INTO samples VALUES (2), (1);',
    'DELETE FROM samples WHERE id=2;',
  );
  await addVersion(
    '20261205000003',
    '-- no structure',
    'INSERT INTO samples VALUES (3);',
    'DELETE FROM samples WHERE id=3;',
  );
  await expect(
    migrate(postgres, directory, state!.config.migration),
  ).rejects.toMatchObject({
    cause: { code: '23505' },
    result: {
      from_version: null,
      target_version: '20261205000003',
      succeeded_versions: ['20261205000001'],
      failed_version: '20261205000002',
      failed_step: 'data.sql',
      not_executed_versions: ['20261205000003'],
      to_version: '20261205000001',
      final_version_confirmed: true,
    },
  });
  expect((await postgres.pool.query('SELECT id FROM samples')).rows).toEqual([
    { id: 1 },
  ]);
  expect(
    (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
  ).toEqual([{ version: '20261205000001' }]);
  await writeFile(
    join(directory, '20261205000002/data.sql'),
    'INSERT INTO samples VALUES (2);',
  );
  await expect(
    migrate(postgres, directory, state!.config.migration),
  ).resolves.toMatchObject({
    from_version: '20261205000001',
    succeeded_versions: ['20261205000002', '20261205000003'],
    to_version: '20261205000003',
  });
  expect(
    (await postgres.pool.query('SELECT id FROM samples ORDER BY id')).rows,
  ).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  expect(
    (
      await postgres.pool.query(
        `SELECT version FROM ${historyTable} ORDER BY version`,
      )
    ).rows.map((row) => row.version),
  ).toEqual(['20261205000001', '20261205000002', '20261205000003']);
});

// 测试方法：升级前就准备会先删除数据再报错的rollback，应用后执行回退。
// 验证点：
// 1. 情况：回退SQL失败。预期结果：数据删除被回滚、原登记保持，结果指出rollback.sql且最终版本确认未变。
it('回退脚本失败时业务数据和版本登记保持', async () => {
  const { postgres } = state!;
  await addVersion(
    '20261205000001',
    'CREATE TABLE samples (id integer PRIMARY KEY);',
    'INSERT INTO samples VALUES (1);',
    "DELETE FROM samples; DO $$ BEGIN RAISE EXCEPTION 'rollback blocked'; END $$;",
  );
  await migrate(postgres, directory, state!.config.migration);
  await expect(
    migrate(postgres, directory, state!.config.migration, '20261205000001'),
  ).rejects.toMatchObject({
    cause: { message: 'rollback blocked' },
    result: {
      failed_version: '20261205000001',
      failed_step: 'rollback.sql',
      to_version: '20261205000001',
      final_version_confirmed: true,
    },
  });
  expect((await postgres.pool.query('SELECT id FROM samples')).rows).toEqual([
    { id: 1 },
  ]);
  expect(
    (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
  ).toEqual([{ version: '20261205000001' }]);
});

// 测试方法：先应用首/第三版，再在本地插入第二版并重跑。
// 验证点：
// 1. 情况：历史中间插入。预期结果：history失败、不创建插入版对象，已登记两版保持。
it('历史中间插入版本时拒绝执行并保持已有版本', async () => {
  const { postgres } = state!;
  await addVersion('20261205000001', 'SELECT 1;', '-- none', '-- none');
  await addVersion('20261205000003', 'SELECT 3;', '-- none', '-- none');
  await migrate(postgres, directory, state!.config.migration);
  await addVersion(
    '20261205000002',
    'CREATE TABLE forbidden (id int);',
    '-- none',
    '-- none',
  );
  await expect(
    migrate(postgres, directory, state!.config.migration),
  ).rejects.toMatchObject({
    result: { failed_step: 'history', to_version: '20261205000003' },
  });
  expect(
    (await postgres.pool.query("SELECT to_regclass('forbidden') AS name"))
      .rows[0].name,
  ).toBeNull();
  expect(
    (
      await postgres.pool.query(
        `SELECT version FROM ${historyTable} ORDER BY version`,
      )
    ).rows.map((row) => row.version),
  ).toEqual(['20261205000001', '20261205000003']);
});

// 测试方法：每例真实升级及重跑使用自定义登记位置，再选择一种新位置。
// 验证点：
// 1. 情况：自定义位置。预期结果：仅指定表登记，不创建默认登记；重跑为空计划。
// 2. 情况：切换位置。预期结果：独立拒绝，不创建第二套历史，原登记保持。
it.each(['Schema', '表名', '原固定位置'])(
  '自定义登记位置不能静默切换：%s',
  async (selection) => {
    const { postgres } = state!;
    await addVersion('20261205000001', 'SELECT 1;', '-- none', '-- none');
    const metadata = { schema: 'deploy_meta', table: 'versions' };
    await expect(migrate(postgres, directory, metadata)).resolves.toMatchObject(
      { to_version: '20261205000001' },
    );
    await expect(migrate(postgres, directory, metadata)).resolves.toMatchObject(
      { succeeded_versions: [] },
    );
    expect(
      (
        await postgres.pool.query(
          "SELECT to_regclass('app_migrations.schema_migrations') AS name",
        )
      ).rows[0].name,
    ).toBeNull();
    const next =
      selection === 'Schema'
        ? { schema: 'other_meta', table: 'versions' }
        : selection === '表名'
          ? { ...metadata, table: 'other_versions' }
          : { schema: 'app_migrations', table: 'schema_migrations' };
    await expect(migrate(postgres, directory, next)).rejects.toThrow('旧位置');
    expect(
      (
        await postgres.pool.query(
          "SELECT to_regclass('other_meta.versions') AS schema_target, to_regclass('deploy_meta.other_versions') AS table_target",
        )
      ).rows,
    ).toEqual([{ schema_target: null, table_target: null }]);
    expect(
      (await postgres.pool.query('SELECT version FROM deploy_meta.versions'))
        .rows,
    ).toEqual([{ version: '20261205000001' }]);
  },
);

// 测试方法：在登记目标创建部分字段或完整相似字段的业务表，保留数据、注释、同名函数及触发器后执行迁移。
// 验证点：
// 1. 情况：目标无迁移身份标记。预期结果：history阶段拒绝、计划未知，不开始版本或修改任何原对象。
// 2. 情况：拒绝后再次查询。预期结果：表/列注释、业务数据、函数定义和触发器均与执行前一致。
it.each(['部分字段', '完整相似字段'])(
  '拒绝接管登记目标已有业务表：%s',
  async (shape) => {
    const { postgres, config } = state!;
    const { schema } = config.migration;
    await postgres.pool.query(`CREATE SCHEMA "${schema}"`);
    await postgres.pool.query(
      `CREATE TABLE ${historyTable} (id bigint PRIMARY KEY${
        shape === '完整相似字段'
          ? ', version text UNIQUE, checksums_json jsonb, insert_tms timestamptz DEFAULT now(), update_tms timestamptz DEFAULT now()'
          : ''
      })`,
    );
    await postgres.pool.query(`INSERT INTO ${historyTable} (id) VALUES (42)`);
    await postgres.pool.query(
      `COMMENT ON TABLE ${historyTable} IS '业务表说明'`,
    );
    await postgres.pool.query(
      `COMMENT ON COLUMN ${historyTable}.id IS '业务编号'`,
    );
    await postgres.pool.query(
      `CREATE FUNCTION "${schema}".touch_schema_migrations_update_tms() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$`,
    );
    await postgres.pool.query(
      `CREATE TRIGGER touch_update_tms BEFORE UPDATE ON ${historyTable} FOR EACH ROW EXECUTE FUNCTION "${schema}".touch_schema_migrations_update_tms()`,
    );
    async function snapshot() {
      const table = (
        await postgres.pool.query(
          `SELECT c.oid, obj_description(c.oid) AS comment FROM pg_class c WHERE c.oid=$1::regclass`,
          [historyTable],
        )
      ).rows[0];
      return {
        table,
        columns: (
          await postgres.pool.query(
            `SELECT attname, col_description(attrelid, attnum) AS comment FROM pg_attribute WHERE attrelid=$1 AND attnum>0 AND NOT attisdropped ORDER BY attnum`,
            [table.oid],
          )
        ).rows,
        data: (
          await postgres.pool.query(`SELECT * FROM ${historyTable} ORDER BY id`)
        ).rows,
        functions: (
          await postgres.pool.query(
            `SELECT pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 ORDER BY p.oid`,
            [schema],
          )
        ).rows,
        triggers: (
          await postgres.pool.query(
            `SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid=$1 ORDER BY oid`,
            [table.oid],
          )
        ).rows,
      };
    }
    const before = await snapshot();
    await addVersion(
      '20261205000001',
      'CREATE TABLE should_not_exist (id int);',
      '-- none',
      '-- none',
    );
    const events: string[] = [];
    await expect(
      migrate(postgres, directory, config.migration, undefined, (event) =>
        events.push(event.event),
      ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringContaining('已被非迁移对象占用') },
      result: {
        failed_step: 'history',
        planned_versions: null,
        succeeded_versions: [],
      },
    });
    expect(events).not.toContain('migration_version_started');
    expect(await snapshot()).toEqual(before);
    expect(
      (
        await postgres.pool.query(
          "SELECT to_regclass('should_not_exist') AS name",
        )
      ).rows,
    ).toEqual([{ name: null }]);
  },
);

// 测试方法：先创建字段形状与历史相似但无迁移标记的业务表，再使用自定义位置迁移。
// 验证点：
// 1. 情况：普通业务表含version/checksums_json。预期结果：不误判成历史，迁移成功且业务表保留。
it('不把字段相似的业务表误认为迁移历史', async () => {
  const { postgres } = state!;
  await postgres.pool.query(
    'CREATE TABLE documents (version text, checksums_json jsonb)',
  );
  await addVersion('20261205000001', 'SELECT 1;', '-- none', '-- none');
  await expect(
    migrate(
      postgres,
      directory,
      {
        schema: 'deploy_meta',
        table: 'versions',
      },
      undefined,
      undefined,
    ),
  ).resolves.toMatchObject({ to_version: '20261205000001' });
  expect(
    (await postgres.pool.query("SELECT to_regclass('documents') AS name"))
      .rows[0].name,
  ).toBe('documents');
});

// 测试方法：同一进程的两个真实PostgreSQL连接并发执行同一SQL版本，再重跑。
// 验证点：
// 1. 情况：两个连接并发升级。预期结果：只有一个应用版本，表中仅一条初始化数据，重跑为空计划。
it('真实并发迁移串行且重跑不重复应用', async () => {
  if (state!.config.maxConnections < 2)
    throw new Error('同池并发迁移测试需maxConnections至少为2');
  const { postgres } = state!;
  await addVersion(
    '20261205000001',
    'CREATE TABLE samples (id integer PRIMARY KEY);',
    'INSERT INTO samples (id) VALUES (1);',
    'DROP TABLE samples;',
  );
  const results = await Promise.all([
    migrate(postgres, directory, state!.config.migration),
    migrate(postgres, directory, state!.config.migration),
  ]);
  expect(results.flatMap((result) => result.succeeded_versions)).toEqual([
    '20261205000001',
  ]);
  expect((await postgres.pool.query('SELECT id FROM samples')).rows).toEqual([
    { id: 1 },
  ]);
  await expect(
    migrate(postgres, directory, state!.config.migration),
  ).resolves.toMatchObject({
    succeeded_versions: [],
    from_version: '20261205000001',
    to_version: '20261205000001',
  });
});

// 测试方法：独立应用一版后仅改动snapshot文件并重跑。
// 验证点：
// 1. 情况：已应用快照变化。预期结果：history校验拒绝，版本与数据保持。
it('已应用快照变化时保留数据库历史和数据', async () => {
  const { postgres } = state!;
  await addVersion(
    '20261205000001',
    'CREATE TABLE samples (id integer PRIMARY KEY);',
    'INSERT INTO samples VALUES (1);',
    'DROP TABLE samples;',
  );
  await migrate(postgres, directory, state!.config.migration);
  const snapshot = join(directory, '20261205000001/snapshot.sql');
  await writeFile(snapshot, '-- changed');
  await expect(
    migrate(postgres, directory, state!.config.migration),
  ).rejects.toThrow('校验值不符');
  expect(
    (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
  ).toEqual([{ version: '20261205000001' }]);
  expect((await postgres.pool.query('SELECT id FROM samples')).rows).toEqual([
    { id: 1 },
  ]);
});

// 测试方法：独立应用一版后显式回退，查询业务表及历史。
// 验证点：
// 1. 情况：回退成功。预期结果：起始为首版、目标及最终版本为空，业务表与登记共同删除。
it('回退首版明确返回空历史并删除结构', async () => {
  const { postgres } = state!;
  await addVersion(
    '20261205000001',
    'CREATE TABLE samples (id integer PRIMARY KEY);',
    'INSERT INTO samples VALUES (1);',
    'DROP TABLE samples;',
  );
  await migrate(postgres, directory, state!.config.migration);
  await expect(
    migrate(postgres, directory, state!.config.migration, '20261205000001'),
  ).resolves.toMatchObject({
    succeeded_versions: ['20261205000001'],
    from_version: '20261205000001',
    target_version: null,
    to_version: null,
    final_version_confirmed: true,
  });
  expect(
    (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
  ).toEqual([]);
  expect(
    (await postgres.pool.query("SELECT to_regclass('samples') AS name")).rows[0]
      .name,
  ).toBeNull();
});

// 测试方法：两个连接池访问同一临时数据库，但使用不同defaultSchema，先后执行完全相同版本目录。
// 验证点：
// 1. 情况：更换数据源默认Schema后重跑。预期结果：共用数据库迁移历史，第二次为空操作且固定登记表只有一个版本。
// 2. 情况：迁移中的表名未限定Schema。预期结果：首次执行使用primary的默认public，另一源重跑不在reporting重复建表。
it('同数据库不同默认Schema共用迁移历史', async () => {
  const { postgres, config } = state!;
  await postgres.pool.query('CREATE SCHEMA reporting');
  const reporting = createPostgres(
    { ...config, defaultSchema: 'reporting' },
    () => undefined,
  );
  try {
    await addVersion(
      '20261205000001',
      'CREATE TABLE samples (id integer PRIMARY KEY);',
      '-- no data',
      'DROP TABLE samples;',
    );
    await expect(
      migrate(postgres, directory, state!.config.migration),
    ).resolves.toMatchObject({
      succeeded_versions: ['20261205000001'],
    });
    await expect(
      migrate(reporting, directory, state!.config.migration),
    ).resolves.toMatchObject({
      succeeded_versions: [],
    });
    expect(
      (
        await postgres.pool.query(
          "SELECT to_regclass('public.samples')::text AS primary, to_regclass('reporting.samples')::text AS reporting",
        )
      ).rows,
    ).toEqual([{ primary: 'samples', reporting: null }]);
    expect(
      (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
    ).toEqual([{ version: '20261205000001' }]);
  } finally {
    await reporting.close();
  }
});

// 测试方法：真实PostgreSQL执行先建表、后违反约束的失败版本，再修正尚未应用的数据脚本重试。
// 验证点：
// 1. 情况：数据SQL失败。预期结果：结构及数据全部回滚，版本未登记。
// 2. 情况：修复未应用版本后重跑。预期结果：升级成功，数据及登记一致。
it('真实迁移失败回滚并允许修正未应用版本后重试', async () => {
  const { postgres } = state!;
  await addVersion(
    '20261205000001',
    'CREATE TABLE samples (id integer PRIMARY KEY);',
    'INSERT INTO samples VALUES (1), (1);',
    'DROP TABLE samples;',
  );
  await expect(
    migrate(postgres, directory, state!.config.migration),
  ).rejects.toMatchObject({
    cause: { code: '23505' },
    result: { failed_step: 'data.sql' },
  });
  expect(
    (await postgres.pool.query("SELECT to_regclass('samples') AS name")).rows[0]
      .name,
  ).toBeNull();
  expect(
    (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
  ).toEqual([]);
  await writeFile(
    join(directory, '20261205000001/data.sql'),
    'INSERT INTO samples VALUES (1);',
  );
  await expect(
    migrate(postgres, directory, state!.config.migration),
  ).resolves.toMatchObject({
    succeeded_versions: ['20261205000001'],
  });
  expect((await postgres.pool.query('SELECT id FROM samples')).rows).toEqual([
    { id: 1 },
  ]);
});

// 测试方法：运行真实迁移后查询系统目录、列元数据与登记时间，在事务内更新后回滚测试改动。
// 验证点：
// 1. 情况：首次创建登记表。预期结果：identity主键、四文件校验值、全部表列注释和时间默认值完整。
// 2. 情况：更新登记。预期结果：触发器推进update_tms并保留insert_tms；回滚测试事务后重跑迁移仍为空操作。
it('迁移登记表具备规范字段、注释和自动更新时间', async () => {
  const { postgres } = state!;
  await addVersion(
    '20261205000001',
    'SELECT 1;',
    '-- no data',
    '-- no changes',
  );
  await migrate(postgres, directory, state!.config.migration);
  const columns = await postgres.pool.query(
    `SELECT a.attname AS name, a.attidentity AS identity, col_description(c.oid, a.attnum) AS comment
     FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname=$1 AND c.relname=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,
    [state!.config.migration.schema, state!.config.migration.table],
  );
  expect(columns.rows.map((row) => row.name)).toEqual([
    'id',
    'version',
    'checksums_json',
    'insert_tms',
    'update_tms',
  ]);
  expect(columns.rows[0].identity).toBe('a');
  expect(
    columns.rows.every(
      (row) => typeof row.comment === 'string' && row.comment.length > 0,
    ),
  ).toBe(true);
  expect(
    (
      await postgres.pool.query(
        'SELECT obj_description($1::regclass) AS comment',
        [historyTable],
      )
    ).rows[0].comment,
  ).toBe('数据库迁移版本与四文件完整性登记');
  const before = (
    await postgres.pool.query(
      `SELECT id, insert_tms, update_tms, checksums_json FROM ${historyTable}`,
    )
  ).rows[0];
  expect(BigInt(before.id)).toBeGreaterThan(0n);
  expect(Object.keys(before.checksums_json).sort()).toEqual([
    'data',
    'rollback',
    'snapshot',
    'upgrade',
  ]);
  expect(
    Object.values(before.checksums_json).every(
      (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
    ),
  ).toBe(true);
  expect(before.insert_tms).toBeInstanceOf(Date);
  const client = await postgres.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_sleep(0.01)');
    const updated = (
      await client.query(
        `UPDATE ${historyTable} SET version=version RETURNING insert_tms, update_tms`,
      )
    ).rows[0];
    expect(updated.insert_tms).toEqual(before.insert_tms);
    expect(updated.update_tms.getTime()).toBeGreaterThan(
      before.update_tms.getTime(),
    );
  } finally {
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }
  await expect(
    migrate(postgres, directory, state!.config.migration),
  ).resolves.toMatchObject({
    succeeded_versions: [],
  });
});

// 测试方法：创建随机迁移及运行登录角色，仅向本次临时数据库及业务Schema授权；用不同账号连接真实数据库，结束时删除本次角色及其权限。
// 验证点：
// 1. 情况：迁移账号有Schema创建权限。预期结果：可升级并登记版本，运行账号可按授权读写业务表。
// 2. 情况：运行账号尝试DDL或篡改迁移登记。预期结果：42501权限拒绝且登记保持不变，两个角色均无超级用户/建库/建角色权限。
it('迁移与应用账号职责隔离且运行账号不能修改结构和登记', async () => {
  const { postgres, config } = state!;
  const suffix = randomUUID().replaceAll('-', '');
  const roles = ['migration_' + suffix, 'runtime_' + suffix];
  const clients: ReturnType<typeof createPostgres>[] = [];
  const created: string[] = [];
  try {
    for (const role of roles) {
      const password = randomBytes(24).toString('hex');
      await postgres.pool.query(
        `CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE`,
      );
      created.push(role);
      clients.push(
        createPostgres({ ...config, user: role, password }, () => undefined),
      );
    }
    await postgres.pool.query(
      `GRANT USAGE, CREATE ON SCHEMA "${config.defaultSchema}" TO "${roles[0]}"`,
    );
    await postgres.pool.query(
      `GRANT CREATE ON DATABASE "${config.database.replaceAll('"', '""')}" TO "${roles[0]}"`,
    );
    await addVersion(
      '20261205000001',
      'CREATE TABLE samples (id integer PRIMARY KEY);',
      'INSERT INTO samples VALUES (1);',
      'DROP TABLE samples;',
    );
    await expect(
      migrate(clients[0], directory, state!.config.migration),
    ).resolves.toMatchObject({
      succeeded_versions: ['20261205000001'],
    });
    await postgres.pool.query(
      `GRANT USAGE ON SCHEMA "${config.defaultSchema}" TO "${roles[1]}"`,
    );
    await postgres.pool.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON "${config.defaultSchema}".samples TO "${roles[1]}"`,
    );
    await clients[1].pool.query('INSERT INTO samples VALUES (2)');
    expect(
      (await clients[1].pool.query('SELECT id FROM samples ORDER BY id')).rows,
    ).toEqual([{ id: 1 }, { id: 2 }]);
    await expect(
      clients[1].pool.query('CREATE TABLE forbidden (id integer)'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      clients[1].pool.query(`DELETE FROM ${historyTable}`),
    ).rejects.toMatchObject({ code: '42501' });
    expect(
      (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
    ).toEqual([{ version: '20261205000001' }]);
    const attributes = await postgres.pool.query(
      'SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname=ANY($1::text[])',
      [roles],
    );
    expect(attributes.rows).toEqual(
      Array.from({ length: 2 }, () => ({
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
      })),
    );
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    for (const role of created.reverse()) {
      await postgres.pool.query(`DROP OWNED BY "${role}" CASCADE`);
      await postgres.pool.query(`DROP ROLE "${role}"`);
    }
  }
});

describe('同库跨Schema迁移', () => {
  let sources: Awaited<ReturnType<typeof createSources>> | undefined;
  beforeEach(async () => {
    const { postgres, config } = state!;
    await postgres.pool.query('CREATE SCHEMA sales; CREATE SCHEMA reporting');
    sources = await createSources(
      {
        primary: { ...config, defaultSchema: 'sales' },
        reporting: { ...config, defaultSchema: 'reporting' },
      },
      () => undefined,
    );
    await addVersion(
      '20261205000001',
      'CREATE TABLE sales.orders (id integer PRIMARY KEY); CREATE TABLE reporting.orders (id integer PRIMARY KEY);',
      'INSERT INTO sales.orders VALUES (1); INSERT INTO reporting.orders VALUES (10); SELECT pg_sleep(0.05);',
      'DROP TABLE sales.orders; DROP TABLE reporting.orders;',
    );
  });
  afterEach(async () => {
    await sources?.close();
    sources = undefined;
  });

  // 测试方法：两个不同默认Schema的数据源并发执行显式限定两Schema对象的同一版本。
  // 验证点：
  // 1. 情况：并发升级。预期结果：仅应用一次，两Schema数据各一条，共用唯一版本登记。
  it('跨源共用数据库锁且只执行一次', async () => {
    const { postgres } = state!;
    const results = await Promise.all([
      migrate(sources!.get('primary'), directory, state!.config.migration),
      migrate(sources!.get('reporting'), directory, state!.config.migration),
    ]);
    expect(results.flatMap((result) => result.succeeded_versions)).toEqual([
      '20261205000001',
    ]);
    expect(
      (await postgres.pool.query('SELECT id FROM sales.orders')).rows,
    ).toEqual([{ id: 1 }]);
    expect(
      (await postgres.pool.query('SELECT id FROM reporting.orders')).rows,
    ).toEqual([{ id: 10 }]);
    expect(
      (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
    ).toEqual([{ version: '20261205000001' }]);
  });

  // 测试方法：独立应用跨Schema首版，第二版先写两Schema再违反约束，修复未应用版后重跑。
  // 验证点：
  // 1. 情况：第二版失败。预期结果：两Schema新增写入共同回滚，登记仅保留首版。
  // 2. 情况：修复后重跑。预期结果：仅应用第二版，两Schema新数据均可见。
  it('跨Schema失败共同回滚且允许修复重试', async () => {
    const { postgres } = state!;
    await migrate(sources!.get('primary'), directory, state!.config.migration);
    await addVersion(
      '20261205000002',
      '-- no structure',
      'INSERT INTO sales.orders VALUES (2); INSERT INTO reporting.orders VALUES (20); INSERT INTO sales.orders VALUES (1);',
      'DELETE FROM sales.orders WHERE id=2; DELETE FROM reporting.orders WHERE id=20;',
    );
    await expect(
      migrate(sources!.get('reporting'), directory, state!.config.migration),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
    expect(
      (await postgres.pool.query('SELECT id FROM sales.orders')).rows,
    ).toEqual([{ id: 1 }]);
    expect(
      (await postgres.pool.query('SELECT id FROM reporting.orders')).rows,
    ).toEqual([{ id: 10 }]);
    expect(
      (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
    ).toEqual([{ version: '20261205000001' }]);
    await writeFile(
      join(directory, '20261205000002/data.sql'),
      'INSERT INTO sales.orders VALUES (2); INSERT INTO reporting.orders VALUES (20);',
    );
    await expect(
      migrate(sources!.get('primary'), directory, state!.config.migration),
    ).resolves.toMatchObject({ succeeded_versions: ['20261205000002'] });
    expect(
      (await postgres.pool.query('SELECT id FROM sales.orders ORDER BY id'))
        .rows,
    ).toEqual([{ id: 1 }, { id: 2 }]);
    expect(
      (await postgres.pool.query('SELECT id FROM reporting.orders ORDER BY id'))
        .rows,
    ).toEqual([{ id: 10 }, { id: 20 }]);
  });

  // 测试方法：独立应用两版跨Schema变更，从另一个默认Schema先尝试越级回退，再逐版逆序回退。
  // 验证点：
  // 1. 情况：越级回退。预期结果：明确拒绝，不能跳过最新版本。
  // 2. 情况：逆序回退。预期结果：第二版撤销后两Schema保留首版数据，首版撤销后两表和登记共同删除。
  it('跨Schema只能按最近版本逆序回退', async () => {
    const { postgres } = state!;
    await addVersion(
      '20261205000002',
      '-- none',
      'INSERT INTO sales.orders VALUES (2); INSERT INTO reporting.orders VALUES (20);',
      'DELETE FROM sales.orders WHERE id=2; DELETE FROM reporting.orders WHERE id=20;',
    );
    await migrate(sources!.get('primary'), directory, state!.config.migration);
    await expect(
      migrate(
        sources!.get('reporting'),
        directory,
        state!.config.migration,
        '20261205000001',
      ),
    ).rejects.toThrow('最近已应用');
    await migrate(
      sources!.get('reporting'),
      directory,
      state!.config.migration,
      '20261205000002',
    );
    expect(
      (await postgres.pool.query('SELECT id FROM sales.orders')).rows,
    ).toEqual([{ id: 1 }]);
    expect(
      (await postgres.pool.query('SELECT id FROM reporting.orders')).rows,
    ).toEqual([{ id: 10 }]);
    await migrate(
      sources!.get('reporting'),
      directory,
      state!.config.migration,
      '20261205000001',
    );
    expect(
      (
        await postgres.pool.query(
          "SELECT to_regclass('sales.orders') AS sales, to_regclass('reporting.orders') AS reporting",
        )
      ).rows,
    ).toEqual([{ sales: null, reporting: null }]);
    expect(
      (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
    ).toEqual([]);
  });
});

// 测试方法：每例数据库已应用一个版本后，另建冲突或缺失历史的目录，从另一个默认Schema访问同一数据库。
// 验证点：
// 1. 情况：不同源目录与统一历史冲突或缺失已应用版本。预期结果：校验失败，不创建其他Schema的业务表，不覆盖已登记校验值。
it.each(['校验冲突', '缺失版本'])('同库不同目录拒绝：%s', async (kind) => {
  const { postgres, config } = state!;
  await addVersion(
    '20261205000001',
    'CREATE TABLE samples (id integer);',
    '-- no data',
    'DROP TABLE samples;',
  );
  await migrate(postgres, directory, state!.config.migration);
  const otherDirectory = await mkdtemp(join(tmpdir(), 'pg-conflict-'));
  const other = createPostgres(
    { ...config, defaultSchema: 'reporting' },
    () => undefined,
  );
  try {
    await postgres.pool.query('CREATE SCHEMA reporting');
    await mkdir(join(otherDirectory, '20261205000001'));
    for (const file of ['upgrade', 'data', 'snapshot', 'rollback'])
      await writeFile(
        join(otherDirectory, '20261205000001', file + '.sql'),
        file === 'upgrade'
          ? 'CREATE TABLE wrong_target (id integer);'
          : '-- different',
      );
    if (kind === '缺失版本')
      await rm(join(otherDirectory, '20261205000001'), { recursive: true });
    await expect(
      migrate(other, otherDirectory, state!.config.migration),
    ).rejects.toThrow(kind === '缺失版本' ? '缺失' : '校验值不符');
    expect(
      (
        await other.pool.query(
          "SELECT to_regclass('reporting.wrong_target') AS name",
        )
      ).rows[0].name,
    ).toBeNull();
    await expect(
      migrate(postgres, directory, state!.config.migration),
    ).resolves.toMatchObject({
      succeeded_versions: [],
    });
  } finally {
    try {
      await other.close();
    } finally {
      await rm(otherDirectory, { recursive: true, force: true });
    }
  }
});

// 测试方法：在临时数据库的非固定Schema创建旧版登记表，再尝试升级。
// 验证点：
// 1. 情况：发现旧Schema级迁移历史。预期结果：明确拒绝，不执行新SQL、不创建统一历史或自动复制旧记录。
it('发现旧Schema迁移登记时拒绝自动重跑或迁移历史', async () => {
  const { postgres } = state!;
  await postgres.pool.query(
    'CREATE SCHEMA legacy; CREATE TABLE legacy.schema_migrations (version text)',
  );
  await addVersion(
    '20261205000001',
    'CREATE TABLE forbidden (id integer);',
    '-- none',
    '-- none',
  );
  await expect(
    migrate(postgres, directory, state!.config.migration),
  ).rejects.toThrow(/旧|历史/);
  expect(
    (
      await postgres.pool.query(
        "SELECT to_regclass('public.forbidden') AS business, to_regclass($1) AS history",
        [historyTable],
      )
    ).rows,
  ).toEqual([{ business: null, history: null }]);
  expect(
    (await postgres.pool.query('SELECT version FROM legacy.schema_migrations'))
      .rows,
  ).toEqual([]);
});

// 测试方法：创建两个独立临时数据库，以相同文件应用同一版本，只回退第一个数据库。
// 验证点：
// 1. 情况：真正不同数据库。预期结果：各自独立登记，回退一个不影响另一个的业务表、数据和历史。
it('不同数据库的迁移历史和回退互不影响', async () => {
  const { postgres } = state!;
  const other = await postgresDatabaseTest();
  try {
    await addVersion(
      '20261205000001',
      'CREATE TABLE samples (id integer PRIMARY KEY);',
      'INSERT INTO samples VALUES (1);',
      'DROP TABLE samples;',
    );
    await migrate(postgres, directory, state!.config.migration);
    await migrate(other.postgres, directory, state!.config.migration);
    await migrate(
      postgres,
      directory,
      state!.config.migration,
      '20261205000001',
    );
    expect(
      (await other.postgres.pool.query('SELECT id FROM samples')).rows,
    ).toEqual([{ id: 1 }]);
    expect(
      (await other.postgres.pool.query(`SELECT version FROM ${historyTable}`))
        .rows,
    ).toEqual([{ version: '20261205000001' }]);
    expect(
      (await postgres.pool.query(`SELECT version FROM ${historyTable}`)).rows,
    ).toEqual([]);
  } finally {
    await other.close();
  }
});
