import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { createPostgres } from '../postgres.js';

export function createRelation(postgres: ReturnType<typeof createPostgres>) {
  return {
    db: drizzle(postgres.pool),
    transaction<T>(run: (db: NodePgDatabase) => Promise<T>) {
      return postgres.transaction((client) => run(drizzle(client)));
    },
  };
}
