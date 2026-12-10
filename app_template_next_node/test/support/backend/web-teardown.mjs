import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';

export default async function teardown() {
  const directory = process.env.TEST_WEB_WORKSPACE;
  if (!directory) return;
  const target = resolve(directory);
  if (
    dirname(target) !== resolve(tmpdir()) ||
    !basename(target).startsWith('web-test-')
  )
    throw new Error('浏览器测试临时目录无效');
  await rm(target, { recursive: true, force: true, maxRetries: 3 });
}
