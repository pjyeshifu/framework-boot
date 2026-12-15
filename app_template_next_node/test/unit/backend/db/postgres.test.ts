import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { createPostgres } from '../../../../src/backend/db/postgres.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
  connect: vi.fn(),
  end: vi.fn(),
  options: vi.fn(),
}));
vi.mock('pg', () => ({
  default: {
    Pool: class extends EventEmitter {
      constructor(options: unknown) {
        super();
        mocks.options(options);
      }
      connect = mocks.connect;
      end = mocks.end;
    },
  },
}));
const config = {
  type: 'postgres' as const,
  host: '127.0.0.1',
  port: 5432,
  database: 'example',
  user: 'test',
  password: 'private@:/?#%',
  defaultSchema: 'example',
  migration: {
    schema: 'app_migrations',
    table: 'schema_migrations',
    statementTimeoutMs: 5000,
  },
  maxConnections: 4,
  connectionTimeoutMs: 500,
  idleTimeoutMs: 1000,
  statementTimeoutMs: 2000,
};
afterEach(() => {
  vi.resetAllMocks();
});

// 测试方法：替换 pg 连接池，检查创建时传入的配置及连接行为。
// 验证点：
// 1. 情况：创建组件。预期结果：连接参数、池容量、超时和search_path完整映射，尚未提前连接数据库。
it('创建时映射连接池配置且不提前连接数据库', async () => {
  const postgres = createPostgres(config, vi.fn());
  expect(mocks.connect).not.toHaveBeenCalled();
  expect(mocks.options).toHaveBeenCalledWith(
    expect.objectContaining({
      max: 4,
      connectionTimeoutMillis: 500,
      idleTimeoutMillis: 1000,
      statement_timeout: 2000,
      ssl: false,
      host: '127.0.0.1',
      port: 5432,
      database: 'example',
      user: 'test',
      password: 'private@:/?#%',
      options: '-c search_path="example",public',
    }),
  );
  await postgres.close();
});

// 测试方法：替换 pg 连接传输，通过回调收到的连接执行查询，检查事务调用协议。
// 验证点：
// 1. 情况：事务回调成功。预期结果：同一连接先BEGIN、执行业务查询后COMMIT，返回回调结果并归还连接。
it('在同一连接提交事务并返回回调结果', async () => {
  const client = { query: mocks.query, release: mocks.release };
  mocks.connect.mockResolvedValue(client);
  const postgres = createPostgres(config, vi.fn());
  await expect(
    postgres.transaction(async (connection) => {
      expect(connection).toBe(client);
      await connection.query('SELECT $1', [42]);
      return 42;
    }),
  ).resolves.toBe(42);
  expect(mocks.query.mock.calls.map(([sql]) => sql)).toEqual([
    'BEGIN',
    'SELECT $1',
    'COMMIT',
  ]);
  expect(mocks.query).toHaveBeenNthCalledWith(2, 'SELECT $1', [42]);
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(false);
  await postgres.close();
});

// 测试方法：可控 pg 查询在业务语句或 COMMIT 失败，分别令回滚成功或失败。
// 验证点：
// 1. 情况：业务语句或COMMIT抛错且回滚成功。预期结果：执行ROLLBACK、保留原错误并正常归还连接；不推断COMMIT是否实际提交。
// 2. 情况：上述失败后回滚也失败。预期结果：仍抛出原错误，弃用连接并单独报告回滚故障。
it.each([
  { step: 'INSERT', rollbackFails: false },
  { step: 'INSERT', rollbackFails: true },
  { step: 'COMMIT', rollbackFails: false },
  { step: 'COMMIT', rollbackFails: true },
])(
  '$step抛错时保留原错误并清理连接，回滚失败=$rollbackFails',
  async ({ step, rollbackFails }) => {
    const original = new Error(`${step} failed`);
    const rollback = new Error('rollback failed');
    const report = vi.fn();
    mocks.connect.mockResolvedValue({
      query: mocks.query,
      release: mocks.release,
    });
    mocks.query.mockResolvedValueOnce(undefined);
    if (step === 'COMMIT') mocks.query.mockResolvedValueOnce(undefined);
    mocks.query.mockRejectedValueOnce(original);
    if (rollbackFails) mocks.query.mockRejectedValueOnce(rollback);
    const postgres = createPostgres(config, report);
    await expect(
      postgres.transaction(async (client) => {
        await client.query('INSERT');
      }),
    ).rejects.toBe(original);
    expect(mocks.query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN',
      'INSERT',
      ...(step === 'COMMIT' ? ['COMMIT'] : []),
      'ROLLBACK',
    ]);
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(rollbackFails);
    expect(report.mock.calls).toEqual(rollbackFails ? [[rollback]] : []);
    await postgres.close();
  },
);

// 测试方法：业务或COMMIT抛错后回滚也失败，报告器再抛错，分别捕获备用诊断或模拟其同步失败。
// 验证点：
// 1. 情况：三重失败。预期结果：仍传播同一个原异常，执行ROLLBACK并弃用连接；备用诊断含回滚及报告器错误的消息/堆栈。
// 2. 情况：备用标准错误输出也失败。预期结果：不替换原事务异常，仍完整清理失效连接。
it.each([
  { step: 'INSERT', stderrFails: false },
  { step: 'COMMIT', stderrFails: false },
  { step: 'INSERT', stderrFails: true },
])(
  '$step失败不被回滚报告异常覆盖，备用输出失败=$stderrFails',
  async ({ step, stderrFails }) => {
    const original = new Error('original failed');
    const rollback = new Error('rollback failed');
    const reporting = new Error('report failed');
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    if (stderrFails)
      stderr.mockImplementation(() => {
        throw new Error('stderr failed');
      });
    const report = vi.fn(() => {
      throw reporting;
    });
    mocks.connect.mockResolvedValue({
      query: mocks.query,
      release: mocks.release,
    });
    mocks.query.mockResolvedValueOnce(undefined);
    if (step === 'COMMIT') mocks.query.mockResolvedValueOnce(undefined);
    mocks.query.mockRejectedValueOnce(original).mockRejectedValueOnce(rollback);
    const postgres = createPostgres(config, report);
    try {
      await expect(
        postgres.transaction(async (client) => {
          await client.query('INSERT');
        }),
      ).rejects.toBe(original);
      expect(mocks.query.mock.calls.map(([sql]) => sql)).toEqual([
        'BEGIN',
        'INSERT',
        ...(step === 'COMMIT' ? ['COMMIT'] : []),
        'ROLLBACK',
      ]);
      expect(mocks.release).toHaveBeenCalledExactlyOnceWith(true);
      expect(report).toHaveBeenCalledExactlyOnceWith(rollback);
      expect(stderr).toHaveBeenCalledOnce();
      const output = JSON.parse(String(stderr.mock.calls[0][0]));
      expect(output).toMatchObject({
        event: 'database_error_report_failed',
        error: {
          causes: [
            { message: rollback.message, stack: rollback.stack },
            { message: reporting.message, stack: reporting.stack },
          ],
        },
      });
    } finally {
      stderr.mockRestore();
      await postgres.close();
    }
  },
);

// 测试方法：重复调用公共关闭入口，观察连接池结束结果。
// 验证点：
// 1. 情况：重复关闭组件。预期结果：连接池只结束一次，调用共享同一关闭结果。
it('关闭连接池可重复调用', async () => {
  mocks.end.mockResolvedValue(undefined);
  const postgres = createPostgres(config, vi.fn());
  await Promise.all([postgres.close(), postgres.close()]);
  expect(mocks.end).toHaveBeenCalledTimes(1);
});

// 测试方法：可控连接模拟数据库事务已中止，COMMIT返回ROLLBACK但不抛传输错误。
// 验证点：
// 1. 情况：回调吞掉SQL错误后提交。预期结果：公共事务拒绝成功返回，抛出事务已回滚并归还连接。
it('事务已中止时不将COMMIT返回的ROLLBACK误报为成功', async () => {
  mocks.connect.mockResolvedValue({
    query: mocks.query,
    release: mocks.release,
  });
  mocks.query
    .mockResolvedValueOnce({ command: 'BEGIN' })
    .mockResolvedValueOnce({ command: 'ROLLBACK' });
  const postgres = createPostgres(config, vi.fn());
  await expect(postgres.transaction(async () => 'success')).rejects.toThrow(
    '事务已回滚',
  );
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(false);
  await postgres.close();
});

// 测试方法：通过池事件接入可控客户端，发出借出连接错误及同一空闲错误的池转发事件。
// 验证点：
// 1. 情况：借出客户端断连。预期结果：错误事件有监听器，不抛未处理事件且记录原错误。
// 2. 情况：空闲错误被池再次转发。预期结果：同一错误只报告一次，池错误事件被正常接收。
it('统一监听客户端断连，空闲错误转发不重复报告', async () => {
  const report = vi.fn();
  const postgres = createPostgres(config, report);
  const client = new EventEmitter();
  postgres.pool.emit('connect', client);
  const error = new Error('socket disconnected');
  expect(() => client.emit('error', error)).not.toThrow();
  expect(() => postgres.pool.emit('error', error, client)).not.toThrow();
  expect(report).toHaveBeenCalledExactlyOnceWith(error);
  await postgres.close();
});
