import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  postgresSchemaTest,
  postgresDatabaseTest,
  postgresTestConfig,
} from '../../../support/backend/postgres.js';

const mocks = vi.hoisted(() => ({ create: vi.fn(), load: vi.fn() }));
vi.mock('../../../../src/backend/db/postgres.js', () => ({
  createPostgres: mocks.create,
}));
vi.mock('../../../support/config.js', () => ({ loadTestConfig: mocks.load }));

const config = {
  type: 'postgres' as const,
  host: 'localhost',
  port: 5432,
  database: 'test',
  user: 'test',
  password: 'unused',
  defaultSchema: 'public',
  migration: {
    schema: 'migrations',
    table: 'versions',
    statementTimeoutMs: 5000,
  },
  maxConnections: 2,
  connectionTimeoutMs: 500,
  idleTimeoutMs: 1000,
  statementTimeoutMs: 1000,
};
beforeEach(() => {
  mocks.load.mockResolvedValue({ databases: { primary: config } });
});
afterEach(() => vi.resetAllMocks());

describe('配置读取', () => {
  // 测试方法：提供池容量为1的合法PG配置，通过公共辅助入口加载。
  // 验证点：
  // 1. 情况：用例只需单连接。预期结果：返回原配置，按指定源加载，不附加至少两条连接的要求。
  it('基础配置读取接受单连接池', async () => {
    const single = { ...config, maxConnections: 1 };
    mocks.load.mockResolvedValue({ databases: { primary: single } });
    await expect(postgresTestConfig()).resolves.toBe(single);
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(
      ['databases'],
      ['primary'],
    );
  });
});

describe('资源准备失败', () => {
  // 测试方法：可控池令CREATE SCHEMA失败，再分别令关闭成功或失败。
  // 验证点：
  // 1. 情况：准备失败且关闭成功。预期结果：抛出同一个准备错误且关闭池。
  // 2. 情况：准备和关闭均失败。预期结果：聚合异常的cause保留准备错误，errors按顺序含准备及关闭错误，池只关闭一次。
  it.each([false, true])('Schema准备失败后关闭失败=%s', async (closeFails) => {
    const original = new Error('create schema failed');
    const closing = new Error('close failed');
    const close = vi.fn().mockResolvedValue(undefined);
    if (closeFails) close.mockRejectedValue(closing);
    mocks.create.mockReturnValue({
      pool: { query: vi.fn().mockRejectedValue(original) },
      close,
    });
    const result = postgresSchemaTest();
    if (closeFails) {
      await expect(result).rejects.toBeInstanceOf(AggregateError);
      await expect(result).rejects.toMatchObject({
        cause: original,
        errors: [original, closing],
      });
    } else await expect(result).rejects.toBe(original);
    expect(close).toHaveBeenCalledOnce();
  });

  // 测试方法：可控管理员池令CREATE DATABASE失败，分别令目标池、管理员池或两者关闭失败。
  // 验证点：
  // 1. 情况：准备失败但清理成功。预期结果：保留原错误，两池均关闭一次。
  // 2. 情况：清理也失败。预期结果：仍尝试关闭全部池，以cause保留准备错误，errors依次包含准备错误及所有清理错误。
  it.each([
    { targetFails: false, adminFails: false },
    { targetFails: true, adminFails: false },
    { targetFails: false, adminFails: true },
    { targetFails: true, adminFails: true },
  ])(
    'database准备失败后清理：$targetFails/$adminFails',
    async ({ targetFails, adminFails }) => {
      const original = new Error('create database failed');
      const targetError = new Error('target close failed');
      const adminError = new Error('admin close failed');
      const targetClose = vi.fn().mockResolvedValue(undefined);
      const adminClose = vi.fn().mockResolvedValue(undefined);
      if (targetFails) targetClose.mockRejectedValue(targetError);
      if (adminFails) adminClose.mockRejectedValue(adminError);
      mocks.create
        .mockReturnValueOnce({
          pool: { query: vi.fn().mockRejectedValue(original) },
          close: adminClose,
        })
        .mockReturnValueOnce({ close: targetClose });
      const result = postgresDatabaseTest();
      if (targetFails || adminFails) {
        await expect(result).rejects.toBeInstanceOf(AggregateError);
        await expect(result).rejects.toMatchObject({
          cause: original,
          errors: [
            original,
            ...(targetFails ? [targetError] : []),
            ...(adminFails ? [adminError] : []),
          ],
        });
      } else await expect(result).rejects.toBe(original);
      expect(targetClose).toHaveBeenCalledOnce();
      expect(adminClose).toHaveBeenCalledOnce();
    },
  );
});

describe('资源清理失败', () => {
  // 测试方法：Schema准备成功后，令DROP和关池同时失败，通过返回的close入口清理。
  // 验证点：
  // 1. 情况：删除Schema失败。预期结果：仍关闭池，聚合错误按顺序保留删除和关池异常，以cause保留首个失败。
  // 2. 情况：清理已创建Schema。预期结果：DROP使用创建时的同一个随机名称，池只关闭一次。
  it('删除Schema失败后仍关闭池并保留两项异常', async () => {
    const dropping = new Error('drop schema failed');
    const closing = new Error('close failed');
    const query = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(dropping);
    const close = vi.fn().mockRejectedValue(closing);
    mocks.create.mockReturnValue({ pool: { query }, close });
    const state = await postgresSchemaTest();
    const result = state.close();
    await expect(result).rejects.toBeInstanceOf(AggregateError);
    await expect(result).rejects.toMatchObject({
      cause: dropping,
      errors: [dropping, closing],
    });
    expect(query).toHaveBeenNthCalledWith(
      1,
      `CREATE SCHEMA "${state.config.defaultSchema}"`,
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      `DROP SCHEMA "${state.config.defaultSchema}" CASCADE`,
    );
    expect(close).toHaveBeenCalledOnce();
  });

  // 测试方法：database准备成功后，令目标池关闭、删库和管理员池关闭全部失败。
  // 验证点：
  // 1. 情况：连续清理失败。预期结果：仍按关目标池、删库、关管理员池的顺序执行全部步骤，异常完整按序保留且cause为首个失败。
  // 2. 情况：删除已创建database。预期结果：CREATE和DROP指向本例同一个随机库。
  it('database清理三步失败仍全部执行且不丢失异常', async () => {
    const targetError = new Error('target close failed');
    const dropError = new Error('drop database failed');
    const adminError = new Error('admin close failed');
    const order: string[] = [];
    const query = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => {
        order.push('drop');
        throw dropError;
      });
    const targetClose = vi.fn(async () => {
      order.push('target');
      throw targetError;
    });
    const adminClose = vi.fn(async () => {
      order.push('admin');
      throw adminError;
    });
    mocks.create
      .mockReturnValueOnce({ pool: { query }, close: adminClose })
      .mockReturnValueOnce({ close: targetClose });
    const state = await postgresDatabaseTest();
    const result = state.close();
    await expect(result).rejects.toBeInstanceOf(AggregateError);
    await expect(result).rejects.toMatchObject({
      cause: targetError,
      errors: [targetError, dropError, adminError],
    });
    expect(order).toEqual(['target', 'drop', 'admin']);
    expect(query).toHaveBeenNthCalledWith(
      1,
      `CREATE DATABASE "${state.config.database}"`,
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      `DROP DATABASE "${state.config.database}"`,
    );
  });
});
