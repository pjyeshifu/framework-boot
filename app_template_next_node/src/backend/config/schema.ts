import { isIP } from 'node:net';
import { z } from 'zod';

export const environmentSchema = z.enum(['development', 'test', 'production']);
const variableName = z.string().regex(/^[A-Z][A-Z0-9_]*$/);
export const referenceSchema = z.strictObject({
  env: variableName,
  fileEnv: variableName,
});

function integer(min: number, max: number) {
  return z.preprocess(
    (value) =>
      typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value,
    z.number().int().min(min).max(max),
  );
}

const host = z
  .string()
  .refine(
    (value) =>
      isIP(value) !== 0 ||
      /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.?$/i.test(
        value,
      ),
  );
const port = integer(1, 65535);
const boolean = z.union([
  z.boolean(),
  z.enum(['true', 'false']).transform((value) => value === 'true'),
]);

const migrationIdentifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
export const migrationSchema = z.strictObject({
  schema: migrationIdentifier.refine(
    (value) => !value.startsWith('pg_') && value !== 'information_schema',
  ),
  table: migrationIdentifier,
});

export const postgresSchema = z.strictObject({
  type: z.literal('postgres'),
  host,
  port,
  database: z.string().min(1).max(63),
  user: z.string().min(1).max(63),
  password: z.string().min(1),
  defaultSchema: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
  maxConnections: integer(1, 1000),
  connectionTimeoutMs: integer(1, 60_000),
  idleTimeoutMs: integer(1, 3_600_000),
  statementTimeoutMs: integer(1, 3_600_000),
  migration: migrationSchema.extend({
    statementTimeoutMs: integer(1, 3_600_000),
  }),
});

const databaseTypes = {
  postgres: postgresSchema,
} satisfies Record<string, z.ZodType>;

export const databaseSchema = z
  .looseObject({ type: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/) })
  .transform((value, context) => {
    const schema = Object.hasOwn(databaseTypes, value.type)
      ? databaseTypes[value.type as keyof typeof databaseTypes]
      : undefined;
    if (!schema) return value;
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    for (const issue of result.error.issues) context.addIssue({ ...issue });
    return z.NEVER;
  });

export function isPostgresConfig(
  value: z.infer<typeof databaseSchema>,
): value is z.infer<typeof postgresSchema> {
  return value.type === 'postgres';
}

export const sourceNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
export const databasesSchema = z
  .record(sourceNameSchema, databaseSchema)
  .refine((sources) => Object.keys(sources).length > 0);

const serverSchema = z.strictObject({
  host,
  port,
  shutdownTimeoutMs: integer(100, 60_000),
});

const loggingSchema = z.strictObject({
  directory: z.string().min(1),
  level: z.enum(['debug', 'info', 'warn', 'error']),
  maxSizeBytes: integer(1024, 1024 * 1024 * 1024),
  retentionDays: integer(1, 365),
});

const apiDocsSchema = z.strictObject({
  enabled: boolean,
});

export const configSchema = z.strictObject({
  api: z.strictObject({ bodyMaxSizeBytes: integer(1, 1024 * 1024 * 1024) }),
  databases: databasesSchema,
  server: serverSchema,
  logging: loggingSchema,
  apiDocs: apiDocsSchema,
});
