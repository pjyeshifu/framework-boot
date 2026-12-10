import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const app = JSON.parse(await readFile('package.json', 'utf8'));
const commit =
  process.env.BUILD_COMMIT ??
  execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40,64}$/i.test(commit))
  throw new Error('BUILD_COMMIT must be a Git commit hash');

// 开发时运行真实源码入口，提供与构建产物一致的版本标识。
globalThis.BUILD_VERSION = app.version;
globalThis.BUILD_COMMIT = commit;
