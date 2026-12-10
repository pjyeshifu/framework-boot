import type { Config } from '../config/index.js';
import { createPostgres } from './postgres.js';
import { isPostgresConfig } from '../config/schema.js';

export async function createSources(
  config: Config['databases'],
  reportError: (error: unknown) => void,
) {
  const sources = new Map<string, ReturnType<typeof createPostgres>>();
  try {
    for (const [name, database] of Object.entries(config))
      if (isPostgresConfig(database))
        sources.set(name, createPostgres(database, reportError));
  } catch (error) {
    await Promise.allSettled(
      [...sources.values()].map((source) => source.close()),
    );
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    get(name: string) {
      const source = sources.get(name);
      if (!source) throw new Error('数据源不存在');
      return source;
    },
    close() {
      return (closing ??= Promise.allSettled(
        [...sources.values()].map((source) => source.close()),
      ).then((results) => {
        const failures = results.filter(
          (result) => result.status === 'rejected',
        );
        if (failures.length)
          throw new AggregateError(
            failures.map((result) => result.reason),
            '关闭数据源失败',
          );
      }));
    },
  };
}
