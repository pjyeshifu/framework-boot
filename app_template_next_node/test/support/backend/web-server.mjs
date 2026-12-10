import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

const directory = process.env.TEST_WEB_WORKSPACE;
await mkdir(directory, { recursive: true });
const config = JSON.parse(process.env.TEST_APP_CONFIG);
config.logging.directory = join(directory, 'logs');
await writeFile(join(directory, 'test.yaml'), stringify(config));
const child = spawn(
  process.execPath,
  [
    fileURLToPath(
      new URL('../../../dist/backend/server/main.js', import.meta.url),
    ),
    '--config',
    directory,
    '--env',
    'test',
  ],
  {
    // 与运行器共用根.env；固定工作目录避免Windows锁住待清理临时目录。
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    stdio: 'inherit',
    windowsHide: true,
  },
);
const stop = () => child.kill();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
} finally {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
}
