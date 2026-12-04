import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const app = JSON.parse(await readFile('package.json', 'utf8'));
const commit =
  process.env.BUILD_COMMIT ??
  execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40,64}$/i.test(commit))
  throw new Error('BUILD_COMMIT must be a Git commit hash');

await build({
  entryPoints: ['src/backend/server/main.ts'],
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
          ].includes(name),
        ),
      ),
    },
    null,
    2,
  ) + '\n',
);
