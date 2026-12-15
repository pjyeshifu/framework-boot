import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 20_000 });

const root = process.cwd();
const bash =
  process.platform === 'win32'
    ? 'C:/Program Files/Git/bin/bash.exe'
    : '/bin/bash';
let directory: string;
const hash = 'a'.repeat(40);
const digest = 'b'.repeat(64);
let images: Record<string, string>;
const children = new Set<ChildProcess>();

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'delivery-'));
  await mkdir(join(directory, 'bin'));
  await mkdir(join(directory, 'config'));
  await cp(join(root, 'scripts'), join(directory, 'scripts'), {
    recursive: true,
  });
  await cp(join(root, 'deploy'), join(directory, 'deploy'), {
    recursive: true,
  });
  await cp(join(root, 'package.json'), join(directory, 'package.json'));
  await writeFile(
    join(directory, 'config/test.yaml'),
    'server: { host: 0.0.0.0, port: 3100 }\n',
  );
  await writeFile(
    join(directory, 'config/production.yaml'),
    'server: { host: 0.0.0.0, port: 3100 }\n',
  );
  await writeFile(
    join(directory, '.env'),
    [
      'REGISTRY_HOST=registry.example.com',
      'DEPLOY_TIMEOUT_SECONDS=60',
      'DRAIN_TIMEOUT_SECONDS=120',
      'REGISTRY_NAMESPACE=framework',
      `APP_CONFIG_DIR=${directory.replaceAll('\\', '/')}/config`,
      `LOG_DIR=${directory.replaceAll('\\', '/')}/logs`,
      `DEPLOY_STATE_DIR=${directory.replaceAll('\\', '/')}/state`,
      'PUBLIC_URL=https://test.example.com',
      'POSTGRES_PRIMARY_HOST=pg',
      'POSTGRES_PRIMARY_PORT=5432',
      'POSTGRES_PRIMARY_USER=app',
      'POSTGRES_PRIMARY_PASSWORD=do-not-print',
      'MIGRATION_PRIMARY_USER=migrator',
      'MIGRATION_PRIMARY_PASSWORD=do-not-print',
    ].join('\n'),
  );
  const nodePath = process.execPath.replaceAll('\\', '/');
  const fake = resolve(
    root,
    'test/support/backend/deployment/docker.mjs',
  ).replaceAll('\\', '/');
  await writeFile(
    join(directory, 'bin/docker'),
    `#!/bin/sh\nexec '${nodePath}' '${fake}' "$@"\n`,
    { mode: 0o755 },
  );
  images = Object.fromEntries(
    ['gateway', 'frontend', 'backend'].map((component) => [
      component,
      `registry.example.com/framework/framework-boot-next-node-${component}@sha256:${digest}`,
    ]),
  );
  await writeFile(
    join(directory, 'release.json'),
    JSON.stringify({ commit: hash, version: '0.1.0', images }),
  );
});
afterEach(async () => {
  for (const child of children) {
    const closed = new Promise<void>((done) =>
      child.once('close', () => done()),
    );
    if (process.platform === 'win32')
      await new Promise<void>((done) =>
        execFile(
          'taskkill',
          ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true },
          () => done(),
        ),
      );
    else child.kill('SIGTERM');
    await closed;
  }
  children.clear();
  await rm(directory, { recursive: true, force: true });
});

async function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(bash, [join(directory, 'scripts/deliver.sh'), ...args], {
    cwd: directory,
    env: {
      ...process.env,
      ...env,
      PATH: `${join(directory, 'bin')}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`,
      FAKE_DOCKER_LOG: join(directory, 'commands.jsonl'),
      MSYS_NO_PATHCONV: '1',
    },
    windowsHide: true,
  });
  children.add(child);
  child.once('close', () => children.delete(child));
  let output = '';
  child.stdout.on('data', (data) => {
    output += data;
  });
  child.stderr.on('data', (data) => {
    output += data;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  return { code, output };
}
async function commands(): Promise<string[][]> {
  try {
    return (await readFile(join(directory, 'commands.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

// 测试方法：执行真实交付入口，使用受控 Docker，加载带目录及凭据的 .env 后首次部署。
// 验证点：
// 1. 情况：默认环境输入完整。预期结果：从 package.json 派生命名，绝对挂载路径不重复拼接，先迁移后启动 blue。
// 2. 情况：部署成功。预期结果：持久记录活动槽位和镜像，不泄露凭据。
// 3. 情况：未提供共享入口变量。预期结果：候选及外部 HTTPS 探测均使用实例内部网络，外部探测保留证书校验及版本核对。
it('读取环境文件并完成首次槽位部署', async () => {
  const result = await run([
    'deploy',
    '--env',
    'test',
    '--strategy',
    'blue-green',
    '--commit',
    hash,
    '--release',
    'release.json',
  ]);
  expect(result.code, result.output).toBe(0);
  expect(result.output).not.toContain('do-not-print');
  const calls = await commands();
  const probes = calls.filter((args) => args.includes('--network'));
  expect(probes).toHaveLength(2);
  for (const args of probes) {
    expect(args[args.indexOf('--network') + 1]).toBe(
      'framework-boot-next-node-test-internal',
    );
  }
  const publicProbe = probes.find((args) => args.includes('probe-public'));
  expect(publicProbe?.join(' ')).toContain(
    'https://test.example.com/api/health/live',
  );
  expect(publicProbe?.join(' ')).toContain('deployment-version.json');
  expect(publicProbe?.join(' ')).toContain(hash);
  expect(publicProbe?.join(' ')).not.toMatch(
    /--no-check-certificate|--insecure/,
  );
  expect(
    calls
      .find((args) => args.includes('dist/backend/db/migrations/main.js'))
      ?.join(' '),
  ).toContain('/config');
  expect(
    calls.find((args) => args.includes('up') && args.includes('-d')),
  ).toEqual(expect.arrayContaining(['frontend_blue', 'backend_blue']));
  const migration = calls.findIndex((args) =>
    args.includes('dist/backend/db/migrations/main.js'),
  );
  const startup = calls.findIndex(
    (args) => args.includes('up') && args.includes('-d'),
  );
  expect(migration).toBeLessThan(startup);
  expect(calls[migration].join(' ')).not.toContain('do-not-print');
  const state = JSON.parse(
    await readFile(
      join(directory, 'state/framework-boot-next-node-test/state.json'),
      'utf8',
    ),
  );
  expect(state.active_slot).toBe('blue');
  expect(state.slots.blue.images).toEqual(images);
});

// 测试方法：首次部署后修改候选镜像，再执行第二次发布，并令外部候选检查失败。
// 验证点：
// 1. 情况：第二次发布。预期结果：只更新 green，失败后切回 blue，持久状态仍为 blue。
// 2. 情况：恢复成功。预期结果：失败返回非零且保留原异常记录。
it('切流后检查失败恢复原槽位且保留原版本', async () => {
  const first = await run([
    'deploy',
    '--env',
    'test',
    '--commit',
    hash,
    '--release',
    'release.json',
  ]);
  expect(first.code, first.output).toBe(0);
  const result = await run(
    [
      'deploy',
      '--env',
      'test',
      '--strategy',
      'blue-green',
      '--commit',
      hash,
      '--release',
      'release.json',
    ],
    { FAKE_FAIL_PUBLIC: '1' },
  );
  expect(result.code).not.toBe(0);
  const calls = await commands();
  expect(
    calls.filter((args) => args.includes('switch')).map((args) => args.at(-1)),
  ).toEqual(['green', 'blue']);
  const state = JSON.parse(
    await readFile(
      join(directory, 'state/framework-boot-next-node-test/state.json'),
      'utf8',
    ),
  );
  expect(state.active_slot).toBe('blue');
  expect(state.slots.blue.images).toEqual(images);
});

// 测试方法：注入迁移命令失败，执行蓝绿交付入口。
// 验证点：
// 1. 情况：迁移结果未知或失败。预期结果：非零退出，后续槽位启动和切换均不执行，保留失败阶段。
it('迁移失败阻断容器启动和切流', async () => {
  const result = await run(
    ['deploy', '--env', 'test', '--commit', hash, '--release', 'release.json'],
    { FAKE_FAIL_MIGRATION: '1' },
  );
  expect(result.code).not.toBe(0);
  expect(
    (await commands()).some(
      (args) => args.includes('up') && args.includes('-d'),
    ),
  ).toBe(false);
  const records = await readFile(
    join(directory, 'state/framework-boot-next-node-test/events.jsonl'),
    'utf8',
  );
  expect(records).toContain('migration');
  expect(records).toContain('failed');
});

// 测试方法：提供未通过测试部署的发布记录，发起生产蓝绿部署。
// 验证点：
// 1. 情况：缺少匹配测试验证。预期结果：迁移前失败，容器不变更。
it('生产拒绝缺少测试验收的镜像记录', async () => {
  const result = await run([
    'deploy',
    '--env',
    'production',
    '--strategy',
    'blue-green',
    '--commit',
    hash,
    '--release',
    'release.json',
  ]);
  expect(result.code).not.toBe(0);
  expect(
    (await commands()).some((args) =>
      args.includes('dist/backend/db/migrations/main.js'),
    ),
  ).toBe(false);
});

// 测试方法：环境文件含命令替换文本，进程环境提供另一公开 URL，执行部署入口。
// 验证点：
// 1. 情况：变量同名。预期结果：进程值优先用于外部检查。
// 2. 情况：文件含 Shell 表达式。预期结果：不执行命令，不创建注入文件。
it('进程变量优先且环境文件内容不作为命令执行', async () => {
  const { appendFile, stat } = await import('node:fs/promises');
  await appendFile(join(directory, '.env'), '\nIGNORED=$(touch injected)\n');
  const result = await run(
    ['deploy', '--env', 'test', '--release', 'release.json'],
    { PUBLIC_URL: 'https://override.example.com' },
  );
  expect(result.code, result.output).toBe(0);
  expect(
    (await commands())
      .find((args) => args.includes('probe-public') && !args.includes('record'))
      ?.join(' '),
  ).toContain('https://override.example.com');
  await expect(stat(join(directory, 'injected'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

// 测试方法：修改同一环境文件的等待期限，执行真实交付入口并读取受控Docker参数。
// 验证点：
// 1. 情况：进程提供25/45秒。预期结果：覆盖文件60/120秒并传入健康等待及排空。
it('显式期限贯穿部署等待和排空且进程值优先', async () => {
  const result = await run(
    ['deploy', '--env', 'test', '--release', 'release.json'],
    { DEPLOY_TIMEOUT_SECONDS: '25', DRAIN_TIMEOUT_SECONDS: '45' },
  );
  expect(result.code, result.output).toBe(0);
  const calls = await commands();
  expect(
    calls.some(
      (args) => args.includes('--wait-timeout') && args.includes('25'),
    ),
  ).toBe(true);
  expect(
    calls.some((args) => args.includes('drained') && args.includes('45')),
  ).toBe(true);
});

// 测试方法：将期限设为非法值或提供已取消的工具镜像覆盖，执行状态操作。
// 验证点：
// 1. 情况：配置不受支持。预期结果：预检失败，不运行Compose，不输出变量值。
it.each([
  { DEPLOY_TIMEOUT_SECONDS: '' },
  { DRAIN_TIMEOUT_SECONDS: '601' },
  { DELIVERY_NODE_IMAGE: 'private-image-value' },
  { DELIVERY_TEST_IMAGE: 'private-image-value' },
])('拒绝非法期限或废弃覆盖入口 %j', async (env) => {
  const result = await run(['status', '--env', 'test'], env);
  expect(result.code).not.toBe(0);
  expect(result.output).not.toContain('private-image-value');
  expect(
    (await commands()).some(
      (args) => args[0] === 'compose' && args.includes('ps'),
    ),
  ).toBe(false);
});

// 测试方法：部署 blue 后更新发布记录，再执行 blue-green，最后按持久槽位记录回退。
// 验证点：
// 1. 情况：第二版本成功。预期结果：只启动 green，保持 gateway，排空后停止 blue。
// 2. 情况：回退。预期结果：自动读取 blue 原镜像，验证后切回，版本及活动状态正确。
it('蓝绿发布保持入口并从槽位记录回退原镜像', async () => {
  const first = await run([
    'deploy',
    '--env',
    'test',
    '--release',
    'release.json',
  ]);
  expect(first.code, first.output).toBe(0);
  const nextImages = {
    ...images,
    frontend: images.frontend.replace(digest, 'c'.repeat(64)),
    backend: images.backend.replace(digest, 'c'.repeat(64)),
  };
  await writeFile(
    join(directory, 'release.json'),
    JSON.stringify({ commit: hash, version: '0.1.1', images: nextImages }),
  );
  const next = await run([
    'deploy',
    '--env',
    'test',
    '--strategy',
    'blue-green',
    '--release',
    'release.json',
  ]);
  expect(next.code, next.output).toBe(0);
  const statePath = join(
    directory,
    'state/framework-boot-next-node-test/state.json',
  );
  const published = JSON.parse(await readFile(statePath, 'utf8'));
  expect(published.active_slot).toBe('green');
  expect(published.slots.blue.images).toEqual(images);
  const calls = await commands();
  expect(
    calls.filter((args) => args.includes('up') && args.includes('-d')).at(-1),
  ).toEqual(expect.arrayContaining(['frontend_green', 'backend_green']));
  expect(
    calls.filter(
      (args) =>
        args.includes('up') && args.includes('-d') && args.includes('gateway'),
    ),
  ).toHaveLength(1);
  const rollback = await run([
    'rollback',
    '--env',
    'test',
    '--strategy',
    'blue-green',
  ]);
  expect(rollback.code, rollback.output).toBe(0);
  const reverted = JSON.parse(await readFile(statePath, 'utf8'));
  expect(reverted.active_slot).toBe('blue');
  expect(reverted.slots.blue.images).toEqual(images);
});

// 测试方法：预先创建该实例的发布锁后执行部署。
// 验证点：
// 1. 情况：另一个发布正在执行。预期结果：非零退出，不执行迁移或容器启动，保留已有锁。
it('并发发布被实例锁阻断', async () => {
  const lock = join(directory, 'state/framework-boot-next-node-test/lock');
  await mkdir(lock, { recursive: true });
  const result = await run([
    'deploy',
    '--env',
    'test',
    '--release',
    'release.json',
  ]);
  expect(result.code).not.toBe(0);
  expect(
    (await commands()).some((args) =>
      args.includes('dist/backend/db/migrations/main.js'),
    ),
  ).toBe(false);
  const { stat } = await import('node:fs/promises');
  expect((await stat(lock)).isDirectory()).toBe(true);
});

// 测试方法：让检查工具容器返回失败，通过交付 test 操作触发。
// 验证点：
// 1. 情况：工程检查或测试失败。预期结果：记录 checks 失败、非零退出，不构建或推送镜像。
it('检查失败保留诊断并停止后续阶段', async () => {
  const result = await run(['test', '--env', 'test'], {
    FAKE_FAIL_CHECKS: '1',
  });
  expect(result.code).not.toBe(0);
  const calls = await commands();
  expect(calls.some((args) => args[0] === 'build' || args[0] === 'push')).toBe(
    false,
  );
  const records = await readFile(
    join(directory, 'state/framework-boot-next-node-test/events.jsonl'),
    'utf8',
  );
  expect(records).toContain('checks');
  expect(records).toContain('failed');
});

// 测试方法：准备有效发布记录，改为不带 HTTPS 的访问地址。
// 验证点：
// 1. 情况：公网地址不满足部署约定。预期结果：输入校验失败，不创建迁移或业务容器。
it('非法公开地址在部署操作前失败', async () => {
  const result = await run([
    'deploy',
    '--env',
    'test',
    '--release',
    'release.json',
    '--url',
    'http://example.com',
  ]);
  expect(result.code).not.toBe(0);
  expect(
    (await commands()).some((args) =>
      args.includes('dist/backend/db/migrations/main.js'),
    ),
  ).toBe(false);
});
