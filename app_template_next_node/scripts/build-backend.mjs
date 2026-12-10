import { execFileSync } from 'node:child_process';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const app = JSON.parse(await readFile('package.json', 'utf8'));
const commit =
  process.env.BUILD_COMMIT ??
  execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40,64}$/i.test(commit))
  throw new Error('BUILD_COMMIT must be a Git commit hash');

// 清理迁移专用产物，避免入口更名或SQL版本删除后残留旧文件。
await rm('dist/backend/db', { recursive: true, force: true });
await build({
  entryPoints: [
    'src/backend/server/main.ts',
    'src/backend/db/migrations/main.ts',
  ],
  outbase: 'src/backend',
  outdir: 'dist/backend',
  platform: 'node',
  target: 'node22',
  format: 'esm',
  bundle: true,
  packages: 'external',
  define: {
    BUILD_VERSION: JSON.stringify(app.version),
    BUILD_COMMIT: JSON.stringify(commit),
  },
});
await cp('db/migrations', 'dist/backend/db/migrations/sql', {
  recursive: true,
});
await writeFile(
  'dist/backend/package.json',
  JSON.stringify(
    {
      name: app.name,
      version: app.version,
      private: true,
      type: 'module',
      dependencies: Object.fromEntries(
        Object.entries(app.dependencies).filter(([name]) =>
          [
            'express',
            'zod',
            '@asteasolutions/zod-to-openapi',
            'swagger-ui-express',
            'winston',
            'winston-daily-rotate-file',
            'yaml',
            'pg',
            'drizzle-orm',
            'libpg-query',
          ].includes(name),
        ),
      ),
    },
    null,
    2,
  ) + '\n',
);
