import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  migrate,
  readMigrations,
} from '../../../../../src/backend/db/migrations/runner.js';

const first = '20261205000001';
const second = '20261205000002';
const third = '20261205000003';
const metadata = { schema: 'app_migrations', table: 'schema_migrations' };
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pg-migrations-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
async function version(value = first) {
  await mkdir(join(directory, value));
  const files = {
    upgrade: `SELECT '${value} upgrade';`,
    data: `SELECT '${value} data';`,
    snapshot: `SELECT '${value} snapshot';`,
    rollback: `SELECT '${value} rollback';`,
  };
  for (const [type, content] of Object.entries(files))
    await writeFile(join(directory, value, type + '.sql'), content);
  return files;
}
function connection(
  applied: unknown[] = [],
  failure?: (sql: string) => unknown,
) {
  const query = vi.fn(async (sql: string) => {
    const error = failure?.(sql);
    if (error) throw error;
    return {
      rows: sql.startsWith('SELECT version') ? applied : [],
      command: sql,
    };
  });
  const release = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));
  return { query, release, postgres: { pool: { connect } } };
}

describe('读取迁移文件', () => {
  // 测试方法：逆序创建两个版本并增加隐藏文件，调用公开文件读取入口。
  // 验证点：
  // 1. 情况：合法目录。预期结果：隐藏文件忽略，版本升序，各文件内容及独立计算的原始字节哈希完整。
  it('排序版本并完整保留四文件内容及校验值', async () => {
    await version(second);
    const files = await version();
    await writeFile(join(directory, '.gitkeep'), '');
    const migrations = await readMigrations(directory);
    expect(migrations.map((item) => item.version)).toEqual([first, second]);
    expect(migrations[0].files).toEqual(files);
    expect(migrations[0].checksums).toEqual(
      Object.fromEntries(
        Object.entries(files).map(([type, content]) => [
          type,
          createHash('sha256').update(content).digest('hex'),
        ]),
      ),
    );
  });

  // 测试方法：每例独立准备一项非法文件条件，通过migrate执行预检。
  // 验证点：
  // 1. 情况：目录名、文件缺失、SQL语法、顶层事务或会话设置非法。预期结果：files步骤失败、结果未知且尚未借连接。
  it.each(['非法目录', '缺少文件', '语法错误', '顶层事务', '会话设置'])(
    '连接前拒绝：%s',
    async (kind) => {
      await version();
      if (kind === '非法目录') await mkdir(join(directory, 'invalid'));
      else if (kind === '缺少文件')
        await rm(join(directory, first, 'rollback.sql'));
      else
        await writeFile(
          join(directory, first, 'upgrade.sql'),
          kind === '语法错误'
            ? 'CREATE broken syntax'
            : kind === '顶层事务'
              ? 'BEGIN; SELECT 1; COMMIT;'
              : 'SET statement_timeout=0;',
        );
      const state = connection();
      await expect(
        migrate(state.postgres, directory, metadata),
      ).rejects.toMatchObject({
        result: {
          failed_step: 'files',
          planned_versions: null,
          final_version_confirmed: false,
        },
        cause: expect.any(Error),
      });
      expect(state.postgres.pool.connect).not.toHaveBeenCalled();
    },
  );

  // 测试方法：SQL包含字符串、注释和函数体内的事务关键词，直接读取。
  // 验证点：
  // 1. 情况：关键词不是顶层控制语句。预期结果：合法SQL解析成功，版本被保留。
  it('字符串注释和函数体内的关键词不误报', async () => {
    await version();
    await writeFile(
      join(directory, first, 'upgrade.sql'),
      "SELECT 'COMMIT'; -- SET statement_timeout=0;\nCREATE FUNCTION sample() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END $$;",
    );
    await expect(readMigrations(directory)).resolves.toHaveLength(1);
  });
});

describe('历史与计划', () => {
  // 测试方法：空历史升级两版，以可控连接观察SQL及回调，独立读取返回结果。
  // 验证点：
  // 1. 情况：升级成功。预期结果：从空历史到第二版，计划和累计成功完整，无失败或未执行项。
  // 2. 情况：执行SQL。预期结果：同一借用连接持锁、执行upgrade/data及登记但不执行snapshot/rollback，最后解锁归还。
  // 3. 情况：提交事件。预期结果：每个applied事件发生在COMMIT后，成功事件数与版本数一致。
  it('多版本升级返回完整结果并在提交后报告成功', async () => {
    const files2 = await version(second);
    const files1 = await version();
    const state = connection();
    const events: string[] = [];
    const result = await migrate(
      state.postgres,
      directory,
      metadata,
      undefined,
      (progress) => {
        events.push(progress.event);
        if (progress.event === 'migration_version_applied')
          expect(state.query.mock.lastCall?.[0]).toBe('COMMIT');
      },
    );
    expect(result).toMatchObject({
      status: 'succeeded',
      from_version: null,
      target_version: second,
      planned_versions: [first, second],
      succeeded_versions: [first, second],
      to_version: second,
      last_confirmed_version: second,
      final_version_confirmed: true,
      failed_version: null,
      failed_step: null,
      not_executed_versions: [],
      uncertain_versions: [],
      cleanup_errors: [],
    });
    const sql = state.query.mock.calls.map(([text]) => text);
    for (const files of [files1, files2]) {
      expect(sql).toContain(files.upgrade);
      expect(sql).toContain(files.data);
      expect(sql).not.toContain(files.snapshot);
      expect(sql).not.toContain(files.rollback);
    }
    expect(sql[0]).toContain('pg_advisory_lock');
    expect(sql).toContain('BEGIN');
    expect(
      sql.some((text) =>
        text.startsWith('INSERT INTO "app_migrations"."schema_migrations"'),
      ),
    ).toBe(true);
    expect(sql.at(-1)).toContain('pg_advisory_unlock');
    expect(state.postgres.pool.connect).toHaveBeenCalledTimes(1);
    expect(state.release).toHaveBeenCalledExactlyOnceWith(false);
    expect(
      events.filter((event) => event === 'migration_version_applied'),
    ).toHaveLength(2);
  });

  // 测试方法：以文件对应的完整历史重跑，收集版本进度及SQL。
  // 验证点：
  // 1. 情况：无待应用版本。预期结果：起止相同、空计划，无版本事件及事务，不重复登记。
  it('重复升级返回明确的空计划', async () => {
    await version();
    const state = connection(await readMigrations(directory));
    const report = vi.fn();
    await expect(
      migrate(state.postgres, directory, metadata, undefined, report),
    ).resolves.toMatchObject({
      from_version: first,
      target_version: first,
      to_version: first,
      planned_versions: [],
      succeeded_versions: [],
    });
    expect(state.query.mock.calls.map(([sql]) => sql)).not.toContain('BEGIN');
    expect(
      report.mock.calls.some(([entry]) =>
        entry.event.startsWith('migration_version_'),
      ),
    ).toBe(false);
  });

  // 测试方法：各例准备已登记历史后，独立改动四文件之一、删除版本或插入历史中间版本。
  // 验证点：
  // 1. 情况：本地历史与数据库前缀不一致。预期结果：history失败、当前版本保持确认、无事务并释放连接。
  it.each(['upgrade', 'data', 'snapshot', 'rollback', '缺失版本', '中间插入'])(
    '拒绝历史变动：%s',
    async (kind) => {
      await version();
      await version(third);
      const state = connection(await readMigrations(directory));
      if (kind === '缺失版本')
        await rm(join(directory, first), { recursive: true });
      else if (kind === '中间插入') await version(second);
      else await writeFile(join(directory, first, kind + '.sql'), '-- changed');
      await expect(
        migrate(state.postgres, directory, metadata),
      ).rejects.toMatchObject({
        result: {
          failed_step: 'history',
          from_version: third,
          to_version: third,
          final_version_confirmed: true,
        },
        cause: expect.objectContaining({
          message: expect.stringMatching(/缺失|顺序|校验/),
        }),
      });
      expect(state.query.mock.calls.map(([sql]) => sql)).not.toContain('BEGIN');
      expect(state.release).toHaveBeenCalledExactlyOnceWith(false);
    },
  );

  // 测试方法：模拟发现其他位置已有历史，传入自定义登记位置。
  // 验证点：
  // 1. 情况：旧登记存在。预期结果：不新建任何历史或执行业务事务，保留错误、解锁归还连接。
  it('其他登记位置存在时拒绝创建第二套历史', async () => {
    await version();
    const state = connection();
    state.query.mockImplementation(async (sql) => ({
      rows: sql.includes('pg_catalog.pg_class') ? [{ schema: 'legacy' }] : [],
      command: sql,
    }));
    await expect(
      migrate(state.postgres, directory, {
        schema: 'deploy',
        table: 'versions',
      }),
    ).rejects.toThrow('旧位置');
    const sql = state.query.mock.calls.map(([text]) => text);
    expect(sql.some((text) => text.startsWith('CREATE'))).toBe(false);
    expect(sql).not.toContain('BEGIN');
    expect(sql.at(-1)).toContain('pg_advisory_unlock');
    expect(state.release).toHaveBeenCalledExactlyOnceWith(false);
  });

  // 测试方法：完整两版历史显式回退第二版，观察结果及语句。
  // 验证点：
  // 1. 情况：回退最近版。预期结果：from为第二版、target/to为第一版，只执行rollback并删除登记，提交后报告rolled_back。
  it('回退结果明确指向撤销后的版本', async () => {
    await version();
    const files = await version(second);
    const state = connection(await readMigrations(directory));
    const report = vi.fn();
    await expect(
      migrate(state.postgres, directory, metadata, second, report),
    ).resolves.toMatchObject({
      from_version: second,
      target_version: first,
      to_version: first,
      succeeded_versions: [second],
    });
    const sql = state.query.mock.calls.map(([text]) => text);
    expect(sql).toContain(files.rollback);
    expect(sql).not.toContain(files.upgrade);
    expect(sql.some((text) => text.startsWith('DELETE FROM'))).toBe(true);
    expect(report.mock.lastCall?.[0]).toMatchObject({
      event: 'migration_version_rolled_back',
      version: second,
    });
  });

  // 测试方法：对已有两版历史独立传入非法格式、非最新版本或不存在版本。
  // 验证点：
  // 1. 情况：非法回退。预期结果：拒绝且不开始事务，非法格式也不借连接。
  it.each(['latest', first, third])('拒绝非法回退：%s', async (target) => {
    await version();
    await version(second);
    const state = connection(await readMigrations(directory));
    await expect(
      migrate(state.postgres, directory, metadata, target),
    ).rejects.toThrow(/14 位|最近已应用/);
    expect(state.query.mock.calls.map(([sql]) => sql)).not.toContain('BEGIN');
    if (target === 'latest')
      expect(state.postgres.pool.connect).not.toHaveBeenCalled();
  });
});

describe('失败及清理', () => {
  // 测试方法：独立注入连接、加锁、BEGIN、upgrade/data、登记、COMMIT的错误。
  // 验证点：
  // 1. 情况：操作失败。预期结果：保留原异常及准确步骤，不报告成功；锁/BEGIN确认失败销毁连接，其余归还，连接失败无释放。
  // 2. 情况：COMMIT失败。预期结果：当前版本不确定、最终版本未确认；其他已知失败保持原版本。
  it.each([
    { step: 'connect', match: '' },
    { step: 'lock', match: 'pg_advisory_lock(' },
    { step: 'begin', match: 'BEGIN' },
    { step: 'upgrade.sql', match: ' upgrade' },
    { step: 'data.sql', match: ' data' },
    { step: 'register', match: 'INSERT INTO' },
    { step: 'commit', match: 'COMMIT' },
  ])('$step 失败保留原因和结果', async ({ step, match }) => {
    await version();
    const error = new Error('operation failed');
    const state = connection([], (sql) =>
      step !== 'connect' &&
      (['begin', 'commit'].includes(step) ? sql === match : sql.includes(match))
        ? error
        : undefined,
    );
    if (step === 'connect')
      state.postgres.pool.connect.mockRejectedValue(error);
    await expect(
      migrate(state.postgres, directory, metadata),
    ).rejects.toMatchObject({
      cause: error,
      result: {
        failed_step: step,
        succeeded_versions: [],
        final_version_confirmed: !['connect', 'lock', 'commit'].includes(step),
        uncertain_versions: step === 'commit' ? [first] : [],
      },
    });
    if (step === 'connect') expect(state.release).not.toHaveBeenCalled();
    else
      expect(state.release).toHaveBeenCalledExactlyOnceWith(
        ['lock', 'begin'].includes(step),
      );
  });

  // 测试方法：第一版提交，第二版数据错误，第三版仍在计划中。
  // 验证点：
  // 1. 情况：部分成功。预期结果：第一版保留、第二版失败并回滚、第三版不执行，最终版本为第一版。
  it('中途失败保留成功列表和未执行列表', async () => {
    await version();
    await version(second);
    const files3 = await version(third);
    const error = new Error('data failed');
    const state = connection([], (sql) =>
      sql.includes(second + ' data') ? error : undefined,
    );
    await expect(
      migrate(state.postgres, directory, metadata),
    ).rejects.toMatchObject({
      cause: error,
      result: {
        from_version: null,
        target_version: third,
        succeeded_versions: [first],
        failed_version: second,
        failed_step: 'data.sql',
        not_executed_versions: [third],
        to_version: first,
        final_version_confirmed: true,
      },
    });
    const sql = state.query.mock.calls.map(([text]) => text);
    expect(sql).toContain('ROLLBACK');
    expect(sql).not.toContain(files3.upgrade);
  });

  // 测试方法：COMMIT明确返回ROLLBACK，模拟事务已中止但驱动没有抛错。
  // 验证点：
  // 1. 情况：提交实际回滚。预期结果：失败且最终版本保持确认，无不确定或成功版本，归还连接。
  it('COMMIT返回ROLLBACK不误报成功或未知', async () => {
    await version();
    const state = connection();
    state.query.mockImplementation(async (sql) => ({
      rows: [],
      command: sql === 'COMMIT' ? 'ROLLBACK' : sql,
    }));
    await expect(
      migrate(state.postgres, directory, metadata),
    ).rejects.toMatchObject({
      result: {
        failed_step: 'commit',
        succeeded_versions: [],
        uncertain_versions: [],
        final_version_confirmed: true,
      },
    });
    expect(state.release).toHaveBeenCalledExactlyOnceWith(false);
  });

  // 测试方法：独立注入回滚失败、解锁失败或释放失败，观察回调及最终异常。
  // 验证点：
  // 1. 情况：清理失败。预期结果：独立记录步骤及异常，原SQL错误不被覆盖，单独清理失败也拒绝成功结果。
  // 2. 情况：回滚/解锁失败。预期结果：销毁连接，回滚失败不再解锁；释放失败保留已确认提交。
  it.each(['rollback', 'unlock', 'release'])(
    '独立报告清理失败：%s',
    async (step) => {
      await version();
      const original = new Error('SQL failed');
      const cleanup = new Error('cleanup failed');
      const state = connection([], (sql) => {
        if (step === 'rollback' && sql.includes(' upgrade')) return original;
        if (
          (step === 'rollback' && sql === 'ROLLBACK') ||
          (step === 'unlock' && sql.includes('pg_advisory_unlock'))
        )
          return cleanup;
      });
      if (step === 'release')
        state.release.mockImplementation(() => {
          throw cleanup;
        });
      const report = vi.fn();
      await expect(
        migrate(state.postgres, directory, metadata, undefined, report),
      ).rejects.toMatchObject({
        cause: step === 'rollback' ? original : cleanup,
        result: {
          cleanup_errors: [{ step, error: cleanup }],
          succeeded_versions: step === 'rollback' ? [] : [first],
        },
      });
      expect(
        report.mock.calls.some(
          ([entry]) =>
            entry.event === 'migration_cleanup_failed' &&
            entry.step === step &&
            entry.error === cleanup,
        ),
      ).toBe(true);
      expect(state.release).toHaveBeenCalledExactlyOnceWith(step !== 'release');
      if (step === 'rollback')
        expect(
          state.query.mock.calls.some(([sql]) =>
            sql.includes('pg_advisory_unlock'),
          ),
        ).toBe(false);
    },
  );

  // 测试方法：确认提交后让applied回调抛错。
  // 验证点：
  // 1. 情况：提交后输出失败。预期结果：原输出异常和report步骤保留，版本计为成功且最终版本已确认，不执行ROLLBACK，仍解锁释放。
  it('提交后报告失败不撤销已提交结果', async () => {
    await version();
    const state = connection();
    const error = new Error('output failed');
    await expect(
      migrate(state.postgres, directory, metadata, undefined, (entry) => {
        if (entry.event === 'migration_version_applied') throw error;
      }),
    ).rejects.toMatchObject({
      cause: error,
      result: {
        failed_step: 'report',
        failed_version: null,
        succeeded_versions: [first],
        to_version: first,
        final_version_confirmed: true,
      },
    });
    expect(state.query.mock.calls.map(([sql]) => sql)).not.toContain(
      'ROLLBACK',
    );
    expect(state.query.mock.lastCall?.[0]).toContain('pg_advisory_unlock');
    expect(state.release).toHaveBeenCalledExactlyOnceWith(false);
  });
});
