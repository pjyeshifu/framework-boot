import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';

let directory: string;
const script = join(process.cwd(), 'deploy/gateway-entrypoint.sh');
const shell =
  process.platform === 'win32'
    ? 'C:/Program Files/Git/bin/bash.exe'
    : '/bin/sh';
const original = 'upstream active_backend { server backend_blue:3100; }\n';
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gateway-'));
  await mkdir(join(directory, 'bin'));
  await writeFile(join(directory, 'upstreams.conf'), original);
  await writeFile(join(directory, 'active-slot'), 'blue\n');
  await writeFile(
    join(directory, 'bin/nginx'),
    '#!/bin/sh\nif [ "$1" = -t ] && [ "${FAIL_TEST:-}" = 1 ]; then exit 1; fi\nif [ "$1" = -s ] && [ "${FAIL_RELOAD:-}" = 1 ]; then exit 1; fi\n',
    { mode: 0o755 },
  );
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return new Promise<number | null>((resolve, reject) => {
    const child = spawn(shell, [script, ...args], {
      cwd: directory,
      windowsHide: true,
      env: {
        ...process.env,
        ...env,
        PATH:
          join(directory, 'bin') +
          (process.platform === 'win32' ? ';' : ':') +
          process.env.PATH,
      },
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('close', resolve);
  });
}

// 测试方法：执行真实 gateway 脚本，以受控 Nginx 分别返回配置校验和 reload 失败。
// 验证点：
// 1. 情况：配置校验或 reload 失败。预期结果：非零退出，恢复原 upstream，活动槽位仍为 blue。
it.each(['FAIL_TEST', 'FAIL_RELOAD'])('切换失败恢复路由：%s', async (name) => {
  expect(await run(['switch', 'green'], { [name]: '1' })).not.toBe(0);
  expect(await readFile(join(directory, 'upstreams.conf'), 'utf8')).toBe(
    original,
  );
  expect((await readFile(join(directory, 'active-slot'), 'utf8')).trim()).toBe(
    'blue',
  );
});

// 测试方法：执行有效 green 切换，再通过脚本切回 blue。
// 验证点：
// 1. 情况：候选配置有效。预期结果：新 upstream 和活动标记一致，回切后恢复 blue。
it('有效候选路由和活动槽位同步更新', async () => {
  expect(await run(['switch', 'green'])).toBe(0);
  expect(await readFile(join(directory, 'upstreams.conf'), 'utf8')).toContain(
    'backend_green:3100',
  );
  expect((await readFile(join(directory, 'active-slot'), 'utf8')).trim()).toBe(
    'green',
  );
  expect(await run(['switch', 'blue'])).toBe(0);
  expect((await readFile(join(directory, 'active-slot'), 'utf8')).trim()).toBe(
    'blue',
  );
});
