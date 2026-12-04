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

export const configSchema = z.strictObject({
  server: z.strictObject({
    host: z
      .string()
      .refine(
        (value) =>
          isIP(value) !== 0 ||
          /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.?$/i.test(
            value,
          ),
      ),
    port: integer(1, 65535),
    shutdownTimeoutMs: integer(100, 60_000),
  }),
  logging: z.strictObject({
    directory: z.string().min(1),
    level: z.enum(['debug', 'info', 'warn', 'error']),
    maxSizeBytes: integer(1024, 1024 * 1024 * 1024),
    retentionDays: integer(1, 365),
  }),
  apiDocs: z.strictObject({
    enabled: z.union([
      z.boolean(),
      z.enum(['true', 'false']).transform((value) => value === 'true'),
    ]),
  }),
});
