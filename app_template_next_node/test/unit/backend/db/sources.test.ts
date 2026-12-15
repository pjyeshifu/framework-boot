import { afterEach, expect, it, vi } from 'vitest';
import { createSources } from '../../../../src/backend/db/sources.js';

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../../../../src/backend/db/postgres.js', () => ({
  createPostgres: mocks.create,
}));
afterEach(() => vi.resetAllMocks());
const config = {
  type: 'postgres' as const,
  host: 'localhost',
  port: 5432,
  database: 'test',
  user: 'test',
  password: 'unused',
  defaultSchema: 'test',
  migration: {
    schema: 'app_migrations',
    table: 'schema_migrations',
    statementTimeoutMs: 5000,
  },
  maxConnections: 2,
  connectionTimeoutMs: 500,
  idleTimeoutMs: 1000,
  statementTimeoutMs: 1000,
};

// 测试方法：以可控池创建两个具名源，通过公共入口反复查找。
// 验证点：
// 1. 情况：同源/不同源查找。预期结果：同源对象复用、不同源独立，未知源明确失败。
// 2. 情况：完成查找后关闭。预期结果：两个池均正常关闭一次。
it('按名称复用同一池并隔离不同池', async () => {
  const first = { close: vi.fn().mockResolvedValue(undefined) };
  const second = { close: vi.fn().mockResolvedValue(undefined) };
  mocks.create.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const sources = await createSources(
    { primary: config, reporting: config },
    vi.fn(),
  );
  expect(sources.get('primary')).toBe(first);
  expect(sources.get('primary')).not.toBe(sources.get('reporting'));
  expect(() => sources.get('missing')).toThrow('数据源不存在');
  await sources.close();
  expect(first.close).toHaveBeenCalledOnce();
  expect(second.close).toHaveBeenCalledOnce();
});

// 测试方法：模拟一个池关闭失败，重复调用公共关闭入口。
// 验证点：
// 1. 情况：部分关闭失败。预期结果：仍关闭其他池，以AggregateError保留原错误；重复关闭共享结果且各池只关闭一次。
it('关闭部分失败时回收所有池并复用失败结果', async () => {
  const original = new Error('close failed');
  const first = { close: vi.fn().mockRejectedValue(original) };
  const second = { close: vi.fn().mockResolvedValue(undefined) };
  mocks.create.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const sources = await createSources(
    { primary: config, reporting: config },
    vi.fn(),
  );
  const closing = sources.close();
  expect(sources.close()).toBe(closing);
  await expect(closing).rejects.toBeInstanceOf(AggregateError);
  await expect(closing).rejects.toMatchObject({ errors: [original] });
  await expect(sources.close()).rejects.toThrow('关闭数据源失败');
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(second.close).toHaveBeenCalledTimes(1);
});

// 测试方法：混合配置PG和MongoDB，检查PG池创建及按名称查找结果。
// 验证点：
// 1. 情况：混合类型。预期结果：只创建一个PG池，非PG名称不可作为PG源查找，正常关闭PG池。
it('PostgreSQL管理器只初始化postgres类型的数据源', async () => {
  const source = { close: vi.fn().mockResolvedValue(undefined) };
  mocks.create.mockReturnValue(source);
  const sources = await createSources(
    {
      primary: config,
      documents: { type: 'mongodb', uri: 'mongodb://localhost/documents' },
    },
    vi.fn(),
  );
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(sources.get('primary')).toBe(source);
  expect(() => sources.get('documents')).toThrow('数据源不存在');
  await sources.close();
  expect(source.close).toHaveBeenCalledOnce();
});

// 测试方法：第二个池创建抛错，检查第一个池的回收。
// 验证点：
// 1. 情况：初始化部分失败。预期结果：关闭已创建池并保留原错误。
it('创建部分失败时回收已创建数据源', async () => {
  const close = vi.fn().mockResolvedValue(undefined);
  const error = new Error('create failed');
  mocks.create.mockReturnValueOnce({ close }).mockImplementationOnce(() => {
    throw error;
  });
  await expect(
    createSources({ primary: config, reporting: config }, vi.fn()),
  ).rejects.toBe(error);
  expect(close).toHaveBeenCalledOnce();
});
