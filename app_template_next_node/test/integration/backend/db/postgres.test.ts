import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { createRelation } from '../../../../src/backend/db/relation/client.js';
import { createPostgres } from '../../../../src/backend/db/postgres.js';
import {
  postgresSchemaTest,
  postgresTestConfig,
} from '../../../support/backend/postgres.js';

describe('事务与Schema', () => {
  let state: Awaited<ReturnType<typeof postgresSchemaTest>> | undefined;
  beforeEach(async () => {
    state = await postgresSchemaTest();
  });
  afterEach(async () => {
    await state?.close();
    state = undefined;
  });

  // 测试方法：真实PostgreSQL创建专用表，通过Drizzle事务写两行，由另一连接及relation.db分别查询。
  // 验证点：
  // 1. 情况：事务成功。预期结果：预先借出的另一连接可见两行，公共relation.db普通查询也得到相同结果。
  it('Drizzle事务提交后另一连接及普通查询可见写入', async () => {
    if (state!.config.maxConnections < 2)
      throw new Error('跨连接事务可见性测试需maxConnections至少为2');
    const { postgres } = state!;
    await postgres.pool.query('CREATE TABLE examples (id integer PRIMARY KEY)');
    const relation = createRelation(postgres);
    const observer = await postgres.pool.connect();
    try {
      await relation.transaction(async (transaction) => {
        await transaction.execute(sql`INSERT INTO examples (id) VALUES (1)`);
        await transaction.execute(sql`INSERT INTO examples (id) VALUES (2)`);
      });
      expect(
        (await observer.query('SELECT id FROM examples ORDER BY id')).rows,
      ).toEqual([{ id: 1 }, { id: 2 }]);
    } finally {
      observer.release();
    }
    expect(
      (await relation.db.execute(sql`SELECT id FROM examples ORDER BY id`))
        .rows,
    ).toEqual([{ id: 1 }, { id: 2 }]);
  });

  // 测试方法：每例创建独立表和已有数据，在Drizzle事务写入后制造唯一约束冲突。
  // 验证点：
  // 1. 情况：后续语句违反约束。预期结果：错误cause保留23505，事务之前的写入也回滚，连接仍可查询且原有数据不受影响。
  it('Drizzle事务约束失败时回滚本次全部写入', async () => {
    const { postgres } = state!;
    await postgres.pool.query('CREATE TABLE examples (id integer PRIMARY KEY)');
    await postgres.pool.query('INSERT INTO examples VALUES (1), (2)');
    const relation = createRelation(postgres);
    await expect(
      relation.transaction(async (transaction) => {
        await transaction.execute(sql`INSERT INTO examples (id) VALUES (3)`);
        await transaction.execute(sql`INSERT INTO examples (id) VALUES (1)`);
      }),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
    expect(
      (await postgres.pool.query('SELECT id FROM examples ORDER BY id')).rows,
    ).toEqual([{ id: 1 }, { id: 2 }]);
  });

  // 测试方法：使用配置的默认Schema创建无前缀表，再创建随机其他Schema并通过限定名称读写同名表。
  // 验证点：
  // 1. 情况：未限定Schema的建表和查询。预期结果：落入defaultSchema，读取其中的数据。
  // 2. 情况：显式限定其他Schema。预期结果：按账号权限成功读写其他Schema，两份同名表互不影响，最后删除额外Schema。
  it('默认Schema确定未限定对象的位置且不限制显式跨Schema访问', async () => {
    const { postgres, config } = state!;
    const otherSchema = 'test_pg_other_' + randomUUID().replaceAll('-', '');
    await postgres.pool.query(`CREATE SCHEMA "${otherSchema}"`);
    try {
      await postgres.pool.query(
        'CREATE TABLE examples (id integer PRIMARY KEY)',
      );
      await postgres.pool.query('INSERT INTO examples VALUES (1)');
      await postgres.pool.query(
        `CREATE TABLE "${otherSchema}".examples (id integer PRIMARY KEY)`,
      );
      await postgres.pool.query(
        `INSERT INTO "${otherSchema}".examples VALUES (2)`,
      );
      expect(
        (await postgres.pool.query('SELECT current_schema() AS name')).rows,
      ).toEqual([{ name: config.defaultSchema }]);
      expect(
        (await postgres.pool.query('SELECT id FROM examples')).rows,
      ).toEqual([{ id: 1 }]);
      expect(
        (
          await postgres.pool.query(
            `SELECT id FROM "${config.defaultSchema}".examples`,
          )
        ).rows,
      ).toEqual([{ id: 1 }]);
      expect(
        (await postgres.pool.query(`SELECT id FROM "${otherSchema}".examples`))
          .rows,
      ).toEqual([{ id: 2 }]);
    } finally {
      await postgres.pool.query(`DROP SCHEMA "${otherSchema}" CASCADE`);
    }
  });
});

describe('连接生命周期', () => {
  let config: Awaited<ReturnType<typeof postgresTestConfig>>;
  beforeEach(async () => {
    config = await postgresTestConfig();
  });

  // 测试方法：真实连接池限制为1并借出连接，再排队连接；只创建本例使用的池。
  // 验证点：
  // 1. 情况：连接池耗尽。预期结果：排队请求在连接期限失败，归还后复用同一后端连接，关闭后池内连接数为0。
  it('连接池等待超时后可复用已归还连接', async () => {
    const postgres = createPostgres(
      {
        ...config,
        maxConnections: 1,
        connectionTimeoutMs: 1000,
      },
      () => undefined,
    );
    try {
      const first = await postgres.pool.connect();
      let pid: number;
      try {
        pid = (await first.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await expect(postgres.pool.connect()).rejects.toThrow();
      } finally {
        first.release();
      }
      expect(
        (await postgres.pool.query('SELECT pg_backend_pid() AS pid')).rows[0]
          .pid,
      ).toBe(pid);
    } finally {
      await postgres.close();
    }
    expect(postgres.pool.totalCount).toBe(0);
  });

  // 测试方法：仅创建配置语句期限的真实连接池，执行超过期限的pg_sleep，再查询常量。
  // 验证点：
  // 1. 情况：语句超过期限。预期结果：PostgreSQL返回57014且后续查询仍可成功，关闭后池内连接数为0。
  it('语句超时后连接仍可执行后续查询', async () => {
    const postgres = createPostgres(
      { ...config, statementTimeoutMs: 100 },
      () => undefined,
    );
    try {
      await expect(
        postgres.pool.query('SELECT pg_sleep(1)'),
      ).rejects.toMatchObject({ code: '57014' });
      expect((await postgres.pool.query('SELECT 1 AS value')).rows).toEqual([
        { value: 1 },
      ]);
    } finally {
      await postgres.close();
    }
    expect(postgres.pool.totalCount).toBe(0);
  });

  // 测试方法：借出同池另一连接终止查询，销毁控制连接和断连连接，再申请连接查询。
  // 验证点：
  // 1. 情况：借出连接在查询中断开。预期结果：查询拒绝，错误进入公共错误监听且进程继续运行。
  // 2. 情况：弃用断连及控制连接后再次查询。预期结果：新会话不同于之前两条连接且成功查询，重复关闭后池内连接数为0。
  it('真实数据库断连后释放失效连接并可重新建立会话', async () => {
    if (config.maxConnections < 2)
      throw new Error('同池终止会话测试需maxConnections至少为2');
    const errors: unknown[] = [];
    const postgres = createPostgres(config, (error) => errors.push(error));
    try {
      const client = await postgres.pool.connect();
      let released = false;
      try {
        const pid = (await client.query('SELECT pg_backend_pid() AS pid'))
          .rows[0].pid;
        const terminator = await postgres.pool.connect();
        let terminatorPid: number;
        try {
          terminatorPid = (
            await terminator.query('SELECT pg_backend_pid() AS pid')
          ).rows[0].pid;
          const interrupted = expect(
            client.query('SELECT pg_sleep(10)'),
          ).rejects.toMatchObject({
            code: '57P01',
          });
          expect(
            (
              await terminator.query(
                'SELECT pg_terminate_backend($1) AS stopped',
                [pid],
              )
            ).rows,
          ).toEqual([{ stopped: true }]);
          await interrupted;
        } finally {
          terminator.release(true);
        }
        await expect.poll(() => errors.length).toBeGreaterThan(0);
        client.release(true);
        released = true;
        const replacement = await postgres.pool.connect();
        try {
          const replacementPid = (
            await replacement.query('SELECT pg_backend_pid() AS pid')
          ).rows[0].pid;
          expect(replacementPid).not.toBe(pid);
          expect(replacementPid).not.toBe(terminatorPid);
        } finally {
          replacement.release();
        }
      } finally {
        if (!released) client.release(true);
      }
    } finally {
      await Promise.all([postgres.close(), postgres.close()]);
    }
    expect(postgres.pool.totalCount).toBe(0);
  });
});
