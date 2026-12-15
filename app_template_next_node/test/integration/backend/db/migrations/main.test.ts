import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { parse, stringify } from 'yaml';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { loadTestConfig } from '../../../../support/config.js';
import { postgresDatabaseTest } from '../../../../support/backend/postgres.js';
import { isPostgresConfig } from '../../../../../src/backend/config/schema.js';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const first = '20261205000001';
const second = '20261205000002';
const third = '20261205000003';
let compiled: string;
let workspace: string;
let state: Awaited<ReturnType<typeof postgresDatabaseTest>> | undefined;
beforeAll(async () => {
  await mkdir(join(root, 'test-result'), { recursive: true });
  compiled = await mkdtemp(join(root, 'test-result/migrate-build-'));
  await build({
    entryPoints: [join(root, 'src/backend/db/migrations/main.ts')],
    outfile: join(compiled, 'main.mjs'),
    platform: 'node',
    target: 'node22',
    format: 'esm',
    bundle: true,
    packages: 'external',
    define: {
      BUILD_VERSION: '"0.1.0"',
      BUILD_COMMIT: '"1234567890123456789012345678901234567890"',
    },
  });
});
afterAll(async () => {
  if (compiled) await rm(compiled, { recursive: true, force: true });
});
beforeEach(async () => {
  workspace = await mkdtemp(join(root, 'test-result/migrate-command-'));
  await mkdir(join(workspace, 'caller'));
  await writeFile(
    join(workspace, 'main.mjs'),
    await readFile(join(compiled, 'main.mjs')),
  );
});
afterEach(async () => {
  try {
    await state?.close();
  } finally {
    state = undefined;
    if (workspace) await rm(workspace, { recursive: true, force: true });
  }
});

function run(
  args: string[],
  options: {
    source?: string;
    env?: NodeJS.ProcessEnv;
    preload?: string;
    cwd?: string;
  } = {},
) {
  return new Promise<{ code: number | string; stdout: string; stderr: string }>(
    (resolve) => {
      execFile(
        process.execPath,
        [
          ...(options.preload
            ? ['--import', pathToFileURL(options.preload).href]
            : []),
          join(workspace, 'main.mjs'),
          ...args,
          ...(options.source
            ? [
                '--source',
                options.source,
                '--config',
                workspace,
                '--env',
                'test',
              ]
            : []),
        ],
        {
          cwd: options.cwd ?? join(workspace, 'caller'),
          env: options.env ?? process.env,
          windowsHide: true,
          timeout: 8000,
        },
        (error, stdout, stderr) =>
          resolve({ code: error?.code ?? 0, stdout, stderr }),
      );
    },
  );
}
function entries(value: string) {
  if (!value.trim()) return [];
  return value
    .trim()
    .split('\n')
    .map((line) => {
      const entry = JSON.parse(line);
      expect(entry).toMatchObject({
        timestamp: expect.any(String),
        elapsed_ms: expect.any(Number),
        event: expect.any(String),
      });
      expect(Number.isFinite(Date.parse(entry.timestamp))).toBe(true);
      expect(entry.elapsed_ms).toBeGreaterThanOrEqual(0);
      return entry;
    });
}
function failure(stderr: string) {
  const lines = entries(stderr);
  const last = lines.at(-1);
  expect(last).toMatchObject({
    event: 'migration_failed',
    level: 'error',
    error: {
      name: expect.any(String),
      message: expect.any(String),
      stack: expect.any(String),
      causes: expect.any(Array),
    },
    result: { status: 'failed' },
  });
  return last;
}
async function config(databases?: unknown) {
  const value =
    databases ?? (await loadTestConfig(['databases'], ['primary'])).databases;
  await writeFile(
    join(workspace, 'test.yaml'),
    stringify({ databases: value }, { aliasDuplicateObjects: false }),
  );
}
async function addVersion(
  value = first,
  data = 'INSERT INTO public.samples VALUES (1);',
  upgrade = 'CREATE TABLE public.samples (id integer PRIMARY KEY);',
  rollback = 'DROP TABLE public.samples;',
) {
  const path = join(workspace, 'sql/primary', value);
  await mkdir(path, { recursive: true });
  for (const [type, content] of Object.entries({
    upgrade,
    data,
    snapshot: 'CREATE TABLE public.samples (id integer PRIMARY KEY);',
    rollback,
  }))
    await writeFile(join(path, type + '.sql'), content);
}
async function incomplete(sqlRoot = join(workspace, 'sql')) {
  await mkdir(join(sqlRoot, 'primary', first), { recursive: true });
  await writeFile(join(sqlRoot, 'primary', first, 'upgrade.sql'), 'SELECT 1;');
}

describe('参数、配置与SQL路径', () => {
  // 测试方法：执行真实迁移入口，以 preload 替换连接池并读取其语句期限，不连接数据库。
  // 验证点：
  // 1. 情况：业务期限为1ms、迁移期限为4321ms。预期结果：迁移连接收到4321而非业务值。
  it('迁移连接使用独立语句期限', async () => {
    const { databases } = await loadTestConfig(['databases'], ['primary']);
    const database = databases.primary;
    if (!isPostgresConfig(database)) throw new Error('需要PG配置');
    await config({
      primary: {
        ...database,
        statementTimeoutMs: 1,
        migration: { ...database.migration, statementTimeoutMs: 4321 },
      },
    });
    await mkdir(join(workspace, 'sql/primary'), { recursive: true });
    const preload = join(workspace, 'pool-options.mjs');
    await writeFile(
      preload,
      `import pg from 'pg'; pg.Pool = class { constructor(options) { throw Error('migration-timeout=' + options.statement_timeout); } };`,
    );
    const result = await run(['up'], { source: 'primary', preload });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('migration-timeout=4321');
  });

  // 测试方法：在子进程加载真实迁移入口前设置原生驱动环境变量。
  // 验证点：
  // 1. 情况：请求隐式选择原生驱动。预期结果：先由项目拒绝变量，不加载pg-native，不输出变量值。
  it('驱动导入前拒绝原生驱动环境开关', async () => {
    const result = await run(['up'], {
      env: { ...process.env, NODE_PG_FORCE_NATIVE: 'private-native-value' },
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('不支持驱动环境变量：NODE_PG_FORCE_NATIVE');
    expect(result.stderr).not.toContain('private-native-value');
    expect(result.stderr).not.toContain("Cannot find module 'pg-native'");
  });
  // 测试方法：为每例配置删除migration对象或一个必填字段，不准备SQL目录。
  // 验证点：
  // 1. 情况：迁移登记配置不完整。预期结果：初始化前configuration失败、错误指出migration路径、计划未知且不产生进度。
  it.each(['migration', 'schema', 'table'])(
    '缺少必填迁移配置时拒绝启动：%s',
    async (field) => {
      const { databases } = await loadTestConfig(['databases'], ['primary']);
      if (!isPostgresConfig(databases.primary))
        throw new Error('本例需要PostgreSQL数据源');
      const { migration, ...database } = databases.primary;
      const invalid =
        field === 'migration'
          ? database
          : {
              ...database,
              migration:
                field === 'schema'
                  ? { table: migration.table }
                  : { schema: migration.schema },
            };
      await config({ primary: invalid });
      const result = await run(['up'], { source: 'primary' });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(failure(result.stderr)).toMatchObject({
        stage: 'configuration',
        error: { message: expect.stringContaining('migration') },
        result: { planned_versions: null, final_version_confirmed: false },
      });
    },
  );

  // 测试方法：每例从没有配置的工作目录执行编译入口，提供一种非法参数。
  // 验证点：
  // 1. 情况：缺命令/源/版本、未知命令、非法版本或up误传版本。预期结果：退出1，用法错误发生在配置和SQL处理前，最终计划及版本未确认。
  it.each([
    { label: '无命令', args: [] },
    { label: '未知命令', args: ['unknown'] },
    { label: '无源', args: ['up'] },
    { label: '无回退版本', args: ['down', '--source', 'primary'] },
    {
      label: '非法版本',
      args: ['down', '--source', 'primary', '--version', 'latest'],
    },
    {
      label: '升级指定版本',
      args: ['up', '--source', 'primary', '--version', first],
    },
  ])('初始化前拒绝参数：$label', async ({ args }) => {
    const result = await run(args);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(failure(result.stderr)).toMatchObject({
      stage: 'arguments',
      error: { message: expect.stringContaining('用法：migrate') },
      result: { planned_versions: null, final_version_confirmed: false },
    });
  });

  // 测试方法：每例独立准备数据库组配置与缺少data.sql的随包目录，从另一个工作目录运行命令。
  // 验证点：
  // 1. 情况：默认随包SQL目录。预期结果：按模块位置读取，files失败且含缺失文件、完整未知汇总，不写本地日志。
  it('默认SQL路径相对入口且预检失败不连接数据库', async () => {
    await config();
    await incomplete();
    const result = await run(['up'], { source: 'primary' });
    expect(result.code).toBe(1);
    expect(failure(result.stderr)).toMatchObject({
      stage: 'files',
      error: { message: expect.stringContaining('data.sql') },
      result: {
        from_version: null,
        planned_versions: null,
        succeeded_versions: [],
        final_version_confirmed: false,
      },
    });
    expect(
      entries(result.stdout).some(
        (entry) => entry.event === 'migration_completed',
      ),
    ).toBe(false);
    await expect(
      readdir(join(workspace, 'caller/test-result/logs')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // 测试方法：每例为绝对或相对自定义SQL根准备独立的不完整版本，不创建默认目录。
  // 验证点：
  // 1. 情况：--directory指定根。预期结果：追加primary后找到版本，报告data.sql缺失而非目录不存在，无完成事件或本地日志。
  it.each(['绝对路径', '相对路径'])('显式SQL根追加数据源：%s', async (kind) => {
    await config();
    const target = join(workspace, 'caller/custom-sql');
    await incomplete(target);
    const result = await run(
      ['up', '--directory', kind === '绝对路径' ? target : 'custom-sql'],
      { source: 'primary' },
    );
    expect(result.code).toBe(1);
    const entry = failure(result.stderr);
    expect(entry.error.message).toContain(first);
    expect(entry.error.message).toContain('data.sql');
    expect(entry.stage).toBe('files');
    expect(
      entries(result.stdout).some(
        (item) => item.event === 'migration_completed',
      ),
    ).toBe(false);
    await expect(
      readdir(join(workspace, 'caller/test-result/logs')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // 测试方法：每例只准备当前拒绝条件所需配置，SQL目录不存在。
  // 验证点：
  // 1. 情况：源缺失或非PG。预期结果：configuration失败，错误指出源或类型，stdout为空且不创建日志。
  it.each(['未知源', '非PG类型'])('选择源时拒绝：%s', async (kind) => {
    await config(
      kind === '非PG类型'
        ? { documents: { type: 'mongodb', uri: 'mongodb://invalid.test/db' } }
        : undefined,
    );
    const result = await run(['up'], {
      source: kind === '非PG类型' ? 'documents' : 'missing',
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(failure(result.stderr)).toMatchObject({
      stage: 'configuration',
      error: {
        message: expect.stringMatching(
          kind === '非PG类型'
            ? /不支持.*mongodb|mongodb.*不支持/
            : /数据源|databases/,
        ),
      },
    });
    await expect(readdir(join(workspace, 'logs'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  // 测试方法：每例独立准备.env、test配置和不完整SQL，控制继承环境及显式--env。
  // 验证点：
  // 1. 情况：文件提供、进程覆盖或命令覆盖环境。预期结果：均选择test并进入files，报告data.sql而非配置文件缺失。
  it.each(['环境文件', '进程优先', '命令优先'])(
    '环境选择：%s',
    async (selection) => {
      await config();
      await incomplete();
      const env = { ...process.env };
      delete env.APP_ENV;
      if (selection !== '环境文件')
        env.APP_ENV = selection === '命令优先' ? 'production' : 'test';
      await writeFile(
        join(workspace, 'caller/.env'),
        'APP_ENV=' + (selection === '环境文件' ? 'test' : 'production') + '\n',
      );
      const result = await run(
        [
          'up',
          '--source',
          'primary',
          '--config',
          workspace,
          ...(selection === '命令优先' ? ['--env', 'test'] : []),
        ],
        { env },
      );
      expect(result.code).toBe(1);
      expect(failure(result.stderr)).toMatchObject({
        stage: 'files',
        error: { message: expect.stringContaining('data.sql') },
      });
    },
  );
});

describe('真实驱动首次连接失败', () => {
  // 测试方法：使用真实pg驱动及独立配置，本机随机端口关闭监听以拒绝连接，或接受TCP但不回复PG握手以触发连接期限。
  // 验证点：
  // 1. 情况：首次连接失败。预期结果：命令自行退出1，报告connect步骤及原拒绝连接/超时异常，计划和最终版本未知，无成功或版本开始事件。
  // 2. 情况：握手超时。预期结果：等待配置期限后退出且不超过命令期限，所有测试socket和监听最终清理，不更改.env连接。
  it.each(['拒绝连接', '握手超时'])('真实PG驱动处理：%s', async (kind) => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => sockets.delete(socket));
      socket.resume();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing TCP address');
    try {
      if (kind === '拒绝连接')
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      const { databases } = await loadTestConfig(['databases'], ['primary']);
      await config({
        primary: {
          ...databases.primary,
          host: '127.0.0.1',
          port: address.port,
          connectionTimeoutMs: 300,
        },
      });
      await addVersion();
      const started = performance.now();
      const result = await run(['up'], { source: 'primary' });
      const duration = performance.now() - started;
      expect(result.code).toBe(1);
      const last = failure(result.stderr);
      expect(last).toMatchObject({
        stage: 'connect',
        result: {
          failed_step: 'connect',
          from_version: null,
          to_version: null,
          planned_versions: null,
          succeeded_versions: [],
          failed_version: null,
          not_executed_versions: null,
          final_version_confirmed: false,
        },
      });
      if (kind === '拒绝连接')
        expect(last.error).toMatchObject({ code: 'ECONNREFUSED' });
      else {
        expect(last.error.message).toMatch(/timeout|timed out/i);
        expect(duration).toBeGreaterThanOrEqual(250);
      }
      expect(duration).toBeLessThan(8000);
      const progress = entries(result.stdout);
      expect(
        progress.some((entry) => entry.event === 'migration_files_checked'),
      ).toBe(true);
      expect(
        progress.some(
          (entry) =>
            entry.event === 'migration_completed' ||
            entry.event.startsWith('migration_version_'),
        ),
      ).toBe(false);
    } finally {
      for (const socket of sockets) socket.destroy();
      if (server.listening)
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
    }
  });
});

describe('真实迁移与最终结果', () => {
  beforeEach(async () => {
    state = await postgresDatabaseTest();
    const database = {
      ...state.config,
      migration: {
        schema: 'deploy_meta',
        table: 'versions',
        statementTimeoutMs: 5000,
      },
      password: {
        env: 'TEST_POSTGRES_PRIMARY_PASSWORD',
        fileEnv: 'TEST_POSTGRES_PRIMARY_PASSWORD_FILE',
      },
    };
    await config({
      primary: database,
      reporting: { ...database, defaultSchema: 'reporting' },
    });
    await state.postgres.pool.query('CREATE SCHEMA reporting');
    await addVersion();
    await mkdir(join(workspace, 'sql/reporting', first), { recursive: true });
    for (const type of ['upgrade', 'data', 'snapshot', 'rollback'])
      await writeFile(
        join(workspace, 'sql/reporting', first, type + '.sql'),
        await readFile(join(workspace, 'sql/primary', first, type + '.sql')),
      );
  });

  // 测试方法：仅在子进程中令stdout完成事件或stderr清理事件同步抛错，执行真实迁移。
  // 验证点：
  // 1. 情况：提交后最终输出失败。预期结果：report失败仍保留已提交版本和确认最终版本。
  // 2. 情况：SQL/关池/清理输出同时失败。预期结果：原23505保留，close/report清理异常都在最终汇总，不丢失累计结果。
  it.each(['最终输出', '清理输出'])(
    '输出失败保留迁移结果：%s',
    async (kind) => {
      if (kind === '清理输出')
        await writeFile(
          join(workspace, 'sql/primary', first, 'data.sql'),
          'INSERT INTO public.samples VALUES (1), (1);',
        );
      const preload = join(workspace, 'output-failure.mjs');
      await writeFile(
        preload,
        kind === '最终输出'
          ? "const write=process.stdout.write.bind(process.stdout);process.stdout.write=function(chunk,...args){if(String(chunk).includes('migration_completed')) throw new Error('completion output failed');return write(chunk,...args);};"
          : "import pg from 'pg';const end=pg.Pool.prototype.end;pg.Pool.prototype.end=async function(){await end.call(this);throw new Error('close failed');};const write=process.stderr.write.bind(process.stderr);process.stderr.write=function(chunk,...args){if(String(chunk).includes('migration_cleanup_failed'))throw new Error('cleanup output failed');return write(chunk,...args);};",
      );
      const result = await run(['up'], { source: 'primary', preload });
      expect(result.code).toBe(1);
      const last = failure(result.stderr);
      if (kind === '最终输出')
        expect(last).toMatchObject({
          stage: 'report',
          error: { message: 'completion output failed' },
          result: {
            succeeded_versions: [first],
            to_version: first,
            final_version_confirmed: true,
          },
        });
      else
        expect(last).toMatchObject({
          stage: 'data.sql',
          error: { code: '23505' },
          result: {
            succeeded_versions: [],
            to_version: null,
            final_version_confirmed: true,
            cleanup_errors: [
              { step: 'close', error: { message: 'close failed' } },
              { step: 'report', error: { message: 'cleanup output failed' } },
            ],
          },
        });
      expect(
        (
          await state!.postgres.pool.query(
            'SELECT version FROM deploy_meta.versions',
          )
        ).rows,
      ).toEqual(kind === '最终输出' ? [{ version: first }] : []);
    },
  );

  // 测试方法：执行编译命令升级一版，读取事件、配置与真实数据库。
  // 验证点：
  // 1. 情况：成功升级。预期结果：退出0、完整有序阶段和准确步骤、提交后成功、起止/目标及列表明确，构建及目标字段完整。
  // 2. 情况：自定义登记及输出。预期结果：只在deploy_meta.versions登记，snapshot不重复建表，不依赖服务/日志配置，不写本地日志或凭据。
  it('升级输出完整结果并使用配置的登记位置', async () => {
    const result = await run(['up'], { source: 'primary' });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const lines = entries(result.stdout);
    expect(
      lines
        .filter((entry) => entry.event !== 'migration_step_started')
        .map((entry) => entry.event),
    ).toEqual([
      'migration_started',
      'migration_files_checked',
      'migration_lock_acquired',
      'migration_history_checked',
      'migration_version_started',
      'migration_version_applied',
      'migration_completed',
    ]);
    expect(
      lines
        .filter((entry) => entry.event === 'migration_step_started')
        .map((entry) => entry.step),
    ).toEqual([
      'files',
      'connect',
      'lock',
      'history',
      'begin',
      'upgrade.sql',
      'data.sql',
      'register',
      'commit',
    ]);
    expect(lines[0]).toMatchObject({
      app_version: '0.1.0',
      commit: '1234567890123456789012345678901234567890',
    });
    expect(lines[0]).not.toHaveProperty('version');
    for (const entry of lines)
      expect(entry).toMatchObject({
        command: 'up',
        source: 'primary',
        database: state!.config.database,
        level: 'info',
      });
    expect(lines.at(-1)).toMatchObject({
      versions: [first],
      result: {
        status: 'succeeded',
        from_version: null,
        target_version: first,
        to_version: first,
        final_version_confirmed: true,
        succeeded_versions: [first],
        failed_version: null,
        failed_step: null,
        not_executed_versions: [],
        uncertain_versions: [],
        cleanup_errors: [],
      },
    });
    expect(
      (await state!.postgres.pool.query('SELECT id FROM public.samples')).rows,
    ).toEqual([{ id: 1 }]);
    expect(
      (
        await state!.postgres.pool.query(
          'SELECT version FROM deploy_meta.versions',
        )
      ).rows,
    ).toEqual([{ version: first }]);
    expect(
      (
        await state!.postgres.pool.query(
          "SELECT to_regclass('app_migrations.schema_migrations') AS name",
        )
      ).rows[0].name,
    ).toBeNull();
    const yaml = await readFile(join(workspace, 'test.yaml'), 'utf8');
    expect(Object.keys(parse(yaml))).toEqual(['databases']);
    expect(yaml).toContain('TEST_POSTGRES_PRIMARY_PASSWORD');
    expect(yaml).not.toContain('TEST_POSTGRES_REPORTING_PASSWORD');
    expect(yaml + result.stdout + result.stderr).not.toContain(
      state!.config.password,
    );
    await expect(readdir(join(workspace, 'logs'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(
      readdir(join(workspace, 'test-result/logs')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // 测试方法：独立升级后以同库不同默认Schema的别名重跑。
  // 验证点：
  // 1. 情况：重复升级。预期结果：退出0、起止为原版本、成功列表为空且无版本执行事件，不在另一个Schema创建表或历史。
  it('别名重跑返回空计划且不重复迁移', async () => {
    expect((await run(['up'], { source: 'primary' })).code).toBe(0);
    const result = await run(['up'], { source: 'reporting' });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const lines = entries(result.stdout);
    expect(
      lines.some((entry) => entry.event.startsWith('migration_version_')),
    ).toBe(false);
    expect(lines.at(-1).result).toMatchObject({
      from_version: first,
      target_version: first,
      to_version: first,
      planned_versions: [],
      succeeded_versions: [],
    });
    expect(
      (
        await state!.postgres.pool.query(
          "SELECT to_regclass('reporting.samples') AS business, to_regclass('reporting.schema_migrations') AS history",
        )
      ).rows,
    ).toEqual([{ business: null, history: null }]);
  });

  // 测试方法：独立升级后修改已应用snapshot再执行命令。
  // 验证点：
  // 1. 情况：校验冲突。预期结果：退出1、原异常字段及history失败汇总完整、原版本确认保持，无完成事件或版本丢失。
  it('历史校验失败仍输出原始异常和确认的当前版本', async () => {
    expect((await run(['up'], { source: 'primary' })).code).toBe(0);
    await writeFile(
      join(workspace, 'sql/primary', first, 'snapshot.sql'),
      '-- changed',
    );
    const result = await run(['up'], { source: 'primary' });
    expect(result.code).toBe(1);
    expect(failure(result.stderr)).toMatchObject({
      stage: 'history',
      error: { message: expect.stringContaining('校验值不符') },
      result: {
        from_version: first,
        to_version: first,
        final_version_confirmed: true,
        planned_versions: null,
      },
    });
    expect(
      entries(result.stdout).some(
        (entry) => entry.event === 'migration_completed',
      ),
    ).toBe(false);
    expect(
      (
        await state!.postgres.pool.query(
          'SELECT version FROM deploy_meta.versions',
        )
      ).rows,
    ).toEqual([{ version: first }]);
  });

  // 测试方法：独立应用两版，回退第二版，查询登记及数据。
  // 验证点：
  // 1. 情况：回退成功。预期结果：起始第二版、目标/最终第一版，成功列表是被撤销版本，只报告rolled_back，数据库一致。
  it('回退明确反馈撤销后的目标版本', async () => {
    await addVersion(
      second,
      'INSERT INTO public.samples VALUES (2);',
      '-- no structure',
      'DELETE FROM public.samples WHERE id=2;',
    );
    expect((await run(['up'], { source: 'primary' })).code).toBe(0);
    const result = await run(['down', '--version', second], {
      source: 'primary',
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const lines = entries(result.stdout);
    expect(
      lines
        .filter((entry) =>
          [
            'migration_version_applied',
            'migration_version_rolled_back',
          ].includes(entry.event),
        )
        .map((entry) => entry.event),
    ).toEqual(['migration_version_rolled_back']);
    expect(lines.at(-1).result).toMatchObject({
      from_version: second,
      target_version: first,
      to_version: first,
      succeeded_versions: [second],
      final_version_confirmed: true,
    });
    expect(
      (await state!.postgres.pool.query('SELECT id FROM public.samples')).rows,
    ).toEqual([{ id: 1 }]);
    expect(
      (
        await state!.postgres.pool.query(
          'SELECT version FROM deploy_meta.versions',
        )
      ).rows,
    ).toEqual([{ version: first }]);
  });

  // 测试方法：同次升级三版，第二版数据违反约束。
  // 验证点：
  // 1. 情况：部分成功。预期结果：最终失败事件包含从空历史开始、成功首版、失败第二版data.sql、第三版未执行及确认最终首版；原23505保留，数据库只含首版。
  it('中途失败完整汇总成功失败未执行及最终版本', async () => {
    await addVersion(
      second,
      'INSERT INTO public.samples VALUES (2), (1);',
      '-- no structure',
    );
    await addVersion(
      third,
      'INSERT INTO public.samples VALUES (3);',
      '-- no structure',
    );
    const result = await run(['up'], { source: 'primary' });
    expect(result.code).toBe(1);
    expect(failure(result.stderr)).toMatchObject({
      stage: 'data.sql',
      version: second,
      error: { code: '23505' },
      result: {
        from_version: null,
        target_version: third,
        succeeded_versions: [first],
        failed_version: second,
        not_executed_versions: [third],
        to_version: first,
        final_version_confirmed: true,
      },
    });
    expect(
      entries(result.stdout)
        .filter((entry) => entry.event === 'migration_version_applied')
        .map((entry) => entry.version),
    ).toEqual([first]);
    expect(
      (await state!.postgres.pool.query('SELECT id FROM public.samples')).rows,
    ).toEqual([{ id: 1 }]);
    expect(
      (
        await state!.postgres.pool.query(
          'SELECT version FROM deploy_meta.versions',
        )
      ).rows,
    ).toEqual([{ version: first }]);
  });

  // 测试方法：仅在命令子进程中注入真实Pool结束后的异常，每例独立选择SQL同时失败或正常提交。
  // 验证点：
  // 1. 情况：迁移及关闭同时失败。预期结果：退出1，独立清理异常和原23505均存在，无版本提交，数据回滚。
  // 2. 情况：仅关闭失败。预期结果：退出1，成功提交列表与最终版本保持，close步骤失败且无最终完成事件。
  // 3. 情况：输出。预期结果：最终清理数组保留异常，无SQL全文或凭据。
  it.each([true, false])(
    '关闭失败仍保留完整结果，SQL同时失败：%s',
    async (sqlFailed) => {
      if (sqlFailed)
        await writeFile(
          join(workspace, 'sql/primary', first, 'data.sql'),
          'INSERT INTO public.samples VALUES (1), (1);',
        );
      const preload = join(workspace, 'close-failure.mjs');
      await writeFile(
        preload,
        "import pg from 'pg'; const end=pg.Pool.prototype.end; pg.Pool.prototype.end=async function(){await end.call(this);throw new Error('injected pool close failure');};",
      );
      const result = await run(['up'], { source: 'primary', preload });
      expect(result.code).toBe(1);
      const last = failure(result.stderr);
      expect(
        entries(result.stderr).some(
          (entry) => entry.event === 'migration_cleanup_failed',
        ),
      ).toBe(true);
      expect(last).toMatchObject({
        stage: sqlFailed ? 'data.sql' : 'close',
        error: sqlFailed
          ? { code: '23505' }
          : { message: 'injected pool close failure' },
        result: {
          succeeded_versions: sqlFailed ? [] : [first],
          to_version: sqlFailed ? null : first,
          final_version_confirmed: true,
          cleanup_errors: [
            {
              step: 'close',
              error: { message: 'injected pool close failure' },
            },
          ],
        },
      });
      expect(
        entries(result.stdout).some(
          (entry) => entry.event === 'migration_completed',
        ),
      ).toBe(false);
      if (!sqlFailed) {
        expect(last).not.toHaveProperty('version');
        expect(
          (await state!.postgres.pool.query('SELECT id FROM public.samples'))
            .rows,
        ).toEqual([{ id: 1 }]);
      } else
        expect(
          (
            await state!.postgres.pool.query(
              "SELECT to_regclass('public.samples') AS name",
            )
          ).rows[0].name,
        ).toBeNull();
      expect(
        (
          await state!.postgres.pool.query(
            'SELECT version FROM deploy_meta.versions',
          )
        ).rows,
      ).toEqual(sqlFailed ? [] : [{ version: first }]);
      expect(JSON.stringify(result)).not.toContain(state!.config.password);
      expect(JSON.stringify(result)).not.toContain('INSERT INTO');
    },
  );

  // 测试方法：子进程真实COMMIT成功后注入通信异常，执行器只能看到提交抛错；用独立连接检查真实结果。
  // 验证点：
  // 1. 情况：提交确认丢失。预期结果：退出1、commit失败、首版不确定，最终版本未确认，不伪造成功或已回滚。
  // 2. 情况：真实数据库。预期结果：版本确已提交；输出如实保留未知且不与后续ROLLBACK混淆。
  it('COMMIT确认丢失时保守报告未知最终版本', async () => {
    const preload = join(workspace, 'commit-failure.mjs');
    await writeFile(
      preload,
      "import pg from 'pg'; const query=pg.Client.prototype.query; pg.Client.prototype.query=async function(...args){const result=await query.apply(this,args);if(args[0]==='COMMIT') throw new Error('commit acknowledgement lost');return result;};",
    );
    const result = await run(['up'], { source: 'primary', preload });
    expect(result.code).toBe(1);
    expect(failure(result.stderr)).toMatchObject({
      stage: 'commit',
      error: { message: 'commit acknowledgement lost' },
      result: {
        succeeded_versions: [],
        uncertain_versions: [first],
        to_version: null,
        last_confirmed_version: null,
        final_version_confirmed: false,
      },
    });
    expect(
      entries(result.stdout).some((entry) =>
        ['migration_version_applied', 'migration_completed'].includes(
          entry.event,
        ),
      ),
    ).toBe(false);
    expect(
      (
        await state!.postgres.pool.query(
          'SELECT version FROM deploy_meta.versions',
        )
      ).rows,
    ).toEqual([{ version: first }]);
  });
});
