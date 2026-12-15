// 后端开发启动预加载脚本（在应用根目录执行）
// 用法：npm run dev:backend -- [--env development|test|production] [--config <目录>]
// 参数交由后端 main.ts 解析，--env 优先于进程及 .env 中的 APP_ENV。
// --config 默认为 config，配置目录相对当前工作目录解析。
// BUILD_COMMIT 可指定完整 Git 哈希，缺省时读取当前 HEAD；应用版本来自 package.json。
// 本文件通过 node --import 加载，负责注入版本信息，随后由 Node 启动并监听后端源码。

import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

// 1. 读取应用版本和 commit，校验 commit 格式。
const app = JSON.parse(await readFile('package.json', 'utf8'));
const commit =
  process.env.BUILD_COMMIT ??
  execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40,64}$/i.test(commit))
  throw new Error('BUILD_COMMIT must be a Git commit hash');

// 2. 注入源码入口使用的版本常量，与构建产物的标识保持一致。
globalThis.BUILD_VERSION = app.version;
globalThis.BUILD_COMMIT = commit;
