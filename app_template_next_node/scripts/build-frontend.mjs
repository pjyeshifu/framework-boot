// 前端静态构建脚本（在应用根目录执行）
// 用法：npm run build:frontend，或 node scripts/build-frontend.mjs。
// 无命令行参数，不读取后端的 config/<环境>.yaml。
// 输入：src/frontend/ 及 Next.js 构建配置。
// 输出：dist/frontend/，构建前清空该目录；Next.js 中间输出位于 src/frontend/out/。
// 构建进程继承当前环境变量，并禁用 Next.js 遥测。

import { execFileSync } from 'node:child_process';
import { cp, rm } from 'node:fs/promises';

// 1. 清理上次交付产物，避免删除或重命名的资源继续残留。
await rm('dist/frontend', { recursive: true, force: true });
// 2. 调用项目安装的 Next.js 执行静态构建，输出沿用构建进程的终端。
execFileSync(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'build', 'src/frontend'],
  {
    stdio: 'inherit',
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
  },
);
// 3. 将静态导出文件整理到统一的前端交付目录。
await cp('src/frontend/out', 'dist/frontend', { recursive: true });
