// 后端构建脚本（在应用根目录执行）
// 用法：npm run build:backend，或 node scripts/build-backend.mjs。
// 无命令行参数。BUILD_COMMIT 可指定完整 Git 哈希，缺省时读取当前 HEAD。
// 输入：package.json、后端源码及 db/migrations/。
// 输出：dist/backend/，包含服务入口、迁移入口、SQL 及后端运行依赖清单。
// 构建会清空已有 dist/backend/，运行环境由启动产物时的 --env / APP_ENV 选择。

import { execFileSync } from 'node:child_process';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

// 1. 读取应用版本和 commit，校验后供构建注入。
const app = JSON.parse(await readFile('package.json', 'utf8'));
const commit =
  process.env.BUILD_COMMIT ??
  execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40,64}$/i.test(commit))
  throw new Error('BUILD_COMMIT must be a Git commit hash');

// 2. 清理后端自身的全部产物，避免入口更名或 SQL 删除后残留旧文件。
await rm('dist/backend', { recursive: true, force: true });
// 3. 打包服务及迁移入口，保持相对路径，并注入版本常量；第三方依赖保留为外部依赖。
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
// 4. 将迁移 SQL 复制到迁移入口默认读取的位置。
await cp('db/migrations', 'dist/backend/db/migrations/sql', {
  recursive: true,
});
// 5. 从根依赖清单筛选后端运行依赖，生成产物的 ESM 包信息。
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
