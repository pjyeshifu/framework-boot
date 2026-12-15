import type { PoolClient } from 'pg';
import { assertDriverEnvironment } from '../config/driver-environment.js';
import type { z } from 'zod';
import type { postgresSchema } from '../config/schema.js';
import { summarizeError } from '../logging/error.js';

export type DatabaseConfig = z.infer<typeof postgresSchema>;

// pg 在模块加载时选择驱动，必须先阻断未声明的环境入口。
assertDriverEnvironment(process.env);
const { default: pg } = await import('pg');
const Pool = pg.Pool;

export function createPostgres(
  config: DatabaseConfig,
  reportError: (error: unknown) => void,
) {
  assertDriverEnvironment(process.env);
  const pool = new Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    max: config.maxConnections,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
    statement_timeout: config.statementTimeoutMs,
    ssl: false,
    // 未限定对象名按默认Schema、public查找；显式Schema不受影响，迁移历史不使用此路径。
    options: `-c search_path="${config.defaultSchema}",public`,
  });
  const reported = new WeakSet<Error>();
  const reportConnectionError = (error: Error) => {
    if (reported.has(error)) return;
    reported.add(error);
    reportError(error);
  };
  // 借出客户端不由池转发 error；空闲时两者会收到同一错误，只报告一次。
  pool.on('connect', (client) => client.on('error', reportConnectionError));
  pool.on('error', reportConnectionError);
  let closing: Promise<void> | undefined;
  return {
    pool,
    async transaction<T>(run: (client: PoolClient) => Promise<T>) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query('BEGIN');
        const result = await run(client);
        const committed = await client.query('COMMIT');
        if (committed?.command === 'ROLLBACK')
          throw new Error('事务已回滚，未提交任何写入');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          discard = true;
          try {
            reportError(rollbackError);
          } catch (reportingError) {
            // 诊断通道失败不能覆盖原事务异常；备用输出也不可用时仍保留主异常。
            try {
              process.stderr.write(
                JSON.stringify({
                  event: 'database_error_report_failed',
                  error: summarizeError(
                    new AggregateError(
                      [rollbackError, reportingError],
                      '回滚错误报告失败',
                    ),
                  ),
                }) + '\n',
              );
            } catch {
              // 原异常由下面的throw继续传播。
            }
          }
        }
        throw error;
      } finally {
        client.release(discard);
      }
    },
    close() {
      return (closing ??= pool.end());
    },
  };
}
