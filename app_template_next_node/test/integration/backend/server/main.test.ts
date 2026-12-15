import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { on, once } from 'node:events';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { stringify } from 'yaml';
import type { Config } from '../../../../src/backend/config/index.js';
import { loadTestConfig } from '../../../support/config.js';
import { logRecords } from '../../../support/backend/logging.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const preload = pathToFileURL(
  join(root, 'test/support/backend/server-process.mjs'),
).href;
const commit = '1234567890123456789012345678901234567890';
let workspace: string;
let directory: string;
let version: string;
let config: Config;
let reservation: Server;
let child: ChildProcess | undefined;
let closed: Promise<{ code: number | null; signal: string | null }>;
let stderr: string;

beforeAll(async () => {
  await mkdir(join(root, 'test-result'), { recursive: true });
  workspace = await mkdtemp(join(root, 'test-result/server-'));
  version = JSON.parse(
    await readFile(join(root, 'package.json'), 'utf8'),
  ).version;
  await build({
    entryPoints: [join(root, 'src/backend/server/main.ts')],
    outfile: join(workspace, 'main.mjs'),
    platform: 'node',
    target: 'node22',
    format: 'esm',
    bundle: true,
    packages: 'external',
    define: {
      BUILD_VERSION: JSON.stringify(version),
      BUILD_COMMIT: JSON.stringify(commit),
    },
  });
}, 10_000);

beforeEach(async () => {
  child = undefined;
  stderr = '';
  directory = await mkdtemp(join(workspace, 'case-'));
  reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing TCP address');
  config = {
    ...(await loadTestConfig(['databases'])),
    server: { host: '127.0.0.1', port: address.port, shutdownTimeoutMs: 500 },
    logging: {
      directory: join(directory, 'logs'),
      level: 'info',
      maxSizeBytes: 1048576,
      retentionDays: 1,
    },
    api: { bodyMaxSizeBytes: 65536 },
    apiDocs: { enabled: false },
  };
});

afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null)
    child.kill('SIGKILL');
  if (child) await closed;
  if (reservation.listening)
    await new Promise<void>((resolve, reject) =>
      reservation.close((error) => (error ? reject(error) : resolve())),
    );
  await rm(directory, { recursive: true, force: true });
});

afterAll(async () => {
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

async function start(
  options: {
    occupied?: boolean;
    closeFailure?: boolean;
    environment?: string | null;
    args?: string[];
    configEnvironment?: string;
  } = {},
) {
  await writeFile(
    join(directory, `${options.configEnvironment ?? 'test'}.yaml`),
    stringify(config),
  );
  if (!options.occupied)
    await new Promise<void>((resolve, reject) =>
      reservation.close((error) => (error ? reject(error) : resolve())),
    );
  child = spawn(
    process.execPath,
    [
      '--import',
      preload,
      join(workspace, 'main.mjs'),
      ...(options.args ?? ['--config', directory]),
    ],
    {
      cwd: directory,
      env: {
        ...process.env,
        TEST_POOL_CLOSE_FAILURE: String(options.closeFailure ?? false),
        APP_ENV:
          options.environment === null
            ? undefined
            : (options.environment ?? 'test'),
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    },
  );
  child.stdout?.resume();
  child.stderr?.setEncoding('utf8').on('data', (data: string) => {
    stderr += data;
  });
  closed = once(child, 'close').then(([code, signal]) => ({ code, signal }));
  return `http://${config.server.host}:${config.server.port}`;
}

async function message(type: string) {
  if (!child) throw new Error('Backend process not started');
  for await (const args of on(child, 'message', {
    signal: AbortSignal.timeout(5000),
    close: ['close'],
  })) {
    const value: unknown = args[0];
    if (
      value &&
      typeof value === 'object' &&
      'type' in value &&
      value.type === type
    )
      return value;
  }
  throw new Error(`Backend closed before ${type}: ${stderr}`);
}

// 测试方法：在子进程工作目录的 config/ 创建测试配置，不传 --config，仅通过 APP_ENV 选择环境后启动真实入口。
// 验证点：
// 1. 情况：未提供配置目录参数。预期结果：读取工作目录下 config/test.yaml，健康接口返回 200 和 live 数据。
// 2. 情况：检查HTTP接收/连接策略。预期结果：请求300秒、请求头60秒、keep-alive5秒、socket无额外空闲期限。
// 3. 情况：检查结束后派发 SIGTERM。预期结果：进程以 0 退出且标准错误为空。
it('未指定配置目录时读取工作目录下的 config', async () => {
  await mkdir(join(directory, 'config'));
  await writeFile(join(directory, 'config/test.yaml'), stringify(config));
  const origin = await start({ args: [], configEnvironment: 'unused' });
  expect(await message('ready')).toMatchObject({
    requestTimeout: 300000,
    headersTimeout: 60000,
    keepAliveTimeout: 5000,
    timeout: 0,
  });
  const reply = await fetch(origin + '/api/health/live');
  expect(reply.status).toBe(200);
  expect(await reply.json()).toMatchObject({
    code: 'OK',
    data: { status: 'live' },
  });
  child?.send({ type: 'signal', signal: 'SIGTERM' });
  await expect(closed).resolves.toEqual({ code: 0, signal: null });
  expect(stderr).toBe('');
}, 10_000);

// 测试方法：在服务工作目录创建.env，分别让文件提供环境名或与进程及命令行产生冲突，启动真实入口。
// 验证点：
// 1. 情况：仅文件、进程覆盖文件、命令行覆盖前两者。预期结果：分别选择test、development、production配置，健康接口成功。
// 2. 情况：正常退出。预期结果：进程退出0且没有标准错误。
it.each([
  [null, undefined, 'test'],
  ['development', undefined, 'development'],
  ['development', 'production', 'production'],
] as const)(
  '服务环境选择遵循命令行、进程、文件顺序：%s/%s',
  async (environment, cli, expected) => {
    await writeFile(join(directory, '.env'), 'APP_ENV=test\n');
    const origin = await start({
      environment,
      configEnvironment: expected,
      args: ['--config', directory, ...(cli ? ['--env', cli] : [])],
    });
    await message('ready');
    expect((await fetch(origin + '/api/health/live')).status).toBe(200);
    child?.send({ type: 'signal', signal: 'SIGTERM' });
    await expect(closed).resolves.toEqual({ code: 0, signal: null });
    expect(stderr).toBe('');
  },
  10_000,
);

// 测试方法：只创建 development.yaml，通过 --env development 启动真实入口，分别不提供 APP_ENV 或提供 test/非法值。
// 验证点：
// 1. 情况：APP_ENV 缺失、不同或非法。预期结果：命令行环境始终优先，读取 development.yaml，健康接口成功。
// 2. 情况：通过 SIGTERM 结束服务。预期结果：自行以 0 退出，标准错误为空。
it.each([null, 'test', 'invalid'])(
  '命令行环境优先于 APP_ENV 并可独立使用：%s',
  async (environment) => {
    const origin = await start({
      environment,
      configEnvironment: 'development',
      args: ['--config', directory, '--env', 'development'],
    });
    await message('ready');
    const reply = await fetch(origin + '/api/health/live');
    expect(reply.status).toBe(200);
    expect(await reply.json()).toMatchObject({
      code: 'OK',
      data: { status: 'live' },
    });
    child?.send({ type: 'signal', signal: 'SIGTERM' });
    await expect(closed).resolves.toEqual({ code: 0, signal: null });
    expect(stderr).toBe('');
  },
  10_000,
);

// 测试方法：准备无效的默认 config/test.yaml，再分别使用相对、绝对 --config 指向有效配置并启动真实入口。
// 验证点：
// 1. 情况：指定配置目录。预期结果：优先读取指定目录，忽略无效默认配置，健康接口返回 200 和 live 数据。
// 2. 情况：检查后派发 SIGTERM。预期结果：进程以 0 退出且标准错误为空。
it.each(['相对路径', '绝对路径'])(
  '显式配置目录覆盖默认目录：%s',
  async (kind) => {
    await mkdir(join(directory, 'config'));
    await writeFile(join(directory, 'config/test.yaml'), '{}');
    const origin = await start({
      args: ['--config', kind === '相对路径' ? '.' : directory],
    });
    await message('ready');
    const reply = await fetch(origin + '/api/health/live');
    expect(reply.status).toBe(200);
    expect(await reply.json()).toMatchObject({
      code: 'OK',
      data: { status: 'live' },
    });
    child?.send({ type: 'signal', signal: 'SIGTERM' });
    await expect(closed).resolves.toEqual({ code: 0, signal: null });
    expect(stderr).toBe('');
  },
  10_000,
);

// 测试方法：准备有效根配置及默认 config/，分别启动缺失环境、非法或空命令行参数、缺失指定目录或环境文件的入口进程。
// 验证点：
// 1. 情况：最终环境或目录无效。预期结果：自行以 1 退出且错误指出环境、目录或配置文件，不回退到有效配置。
// 2. 情况：启动失败。预期结果：未创建日志目录，所分配端口拒绝新连接。
it.each([
  ['环境均缺失', null, 'missing-env', /运行环境.*--env.*APP_ENV/],
  ['命令行环境非法', 'test', 'invalid-env', /运行环境.*--env.*APP_ENV/],
  ['命令行环境为空', 'test', 'empty-env', /运行环境.*--env.*APP_ENV/],
  ['指定目录不存在', 'test', 'missing-directory', /test\.yaml.*无法读取文件/],
  ['指定目录为空', 'test', 'empty-directory', /配置目录不能为空/],
  ['默认目录不存在', 'test', 'missing-default', /test\.yaml.*无法读取文件/],
  [
    '指定环境文件不存在',
    'test',
    'missing-file',
    /production\.yaml.*无法读取文件/,
  ],
] as const)(
  '拒绝无效启动选择且不回退：%s',
  async (_label, environment, scenario, expected) => {
    if (scenario !== 'missing-default') {
      await mkdir(join(directory, 'config'));
      await writeFile(join(directory, 'config/test.yaml'), stringify(config));
    }
    const args: Record<string, string[]> = {
      'missing-env': ['--config', directory],
      'invalid-env': ['--config', directory, '--env', 'preview'],
      'empty-env': ['--config', directory, '--env='],
      'missing-directory': ['--config', 'missing'],
      'empty-directory': ['--config='],
      'missing-default': [],
      'missing-file': ['--config', directory, '--env', 'production'],
    };
    const origin = await start({ environment, args: args[scenario] });
    await expect(closed).resolves.toEqual({ code: 1, signal: null });
    expect(stderr).toMatch(expected);
    await expect(stat(config.logging.directory)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(
      fetch(origin, { signal: AbortSignal.timeout(1000) }),
    ).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
  },
  10_000,
);

// 测试方法：以真实编译入口启动子进程，分别注入非法环境和越界端口，等待进程自行退出。
// 验证点：
// 1. 情况：环境或配置非法。预期结果：退出码为 1，未被信号强杀，标准错误指出对应问题。
// 2. 情况：启动校验失败。预期结果：未创建日志目录，也未监听所分配的端口。
it.each(['环境无效', '端口无效'])(
  '启动校验失败时退出且不初始化资源：%s',
  async (scenario) => {
    const port = config.server.port;
    if (scenario === '端口无效')
      config = { ...config, server: { ...config.server, port: 0 } };
    await start({ environment: scenario === '环境无效' ? 'invalid' : 'test' });
    await expect(closed).resolves.toEqual({ code: 1, signal: null });
    expect(stderr).toContain(
      scenario === '环境无效' ? 'APP_ENV' : 'server.port',
    );
    await expect(stat(config.logging.directory)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(
      fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) }),
    ).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
  },
  10_000,
);

// 测试方法：保留临时端口的监听服务，再以相同地址启动真实后端子进程。
// 验证点：
// 1. 情况：端口已占用。预期结果：进程自行以 1 退出，报告无法监听配置地址，未被信号强杀。
// 2. 情况：监听失败但 logger 已创建。预期结果：只记录之前完成的步骤，无监听/启动成功事件，error记录监听失败后清理退出。
it('端口占用时报告启动失败并关闭已初始化的日志资源', async () => {
  await start({ occupied: true });
  await expect(closed).resolves.toEqual({ code: 1, signal: null });
  expect(stderr).toContain('无法监听配置的 HTTP 地址');
  expect(
    (await logRecords(config.logging.directory, 'application')).map(
      (entry) => entry[6],
    ),
  ).toEqual([
    'arguments_parsed',
    'environment_loaded',
    'configuration_loaded',
    'logger_initialized',
    'database_pools_created',
    'application_created',
  ]);
  expect(
    (await logRecords(config.logging.directory, 'error')).flat().join(' '),
  ).toContain('无法监听配置的 HTTP 地址');
}, 10_000);

// 测试方法：在真实子进程中注入池关闭失败，分别触发启动失败与正常服务退出。
// 验证点：
// 1. 情况：池关闭失败。预期结果：进程自行退出1，日志保留聚合标题及每个池的底层消息/堆栈，未发生未处理拒绝。
// 2. 情况：同时监听失败。预期结果：保留原监听错误；正常退出场景标准错误为空。
it.each([true, false])(
  '关池失败时仍完成日志清理，监听失败：%s',
  async (occupied) => {
    await start({ occupied, closeFailure: true });
    if (!occupied) {
      await message('ready');
      child!.send({ type: 'signal', signal: 'SIGTERM' });
    }
    await expect(closed).resolves.toEqual({ code: 1, signal: null });
    expect(
      (await logRecords(config.logging.directory, 'error')).flat().join(' '),
    ).toContain('关闭数据源失败');
    const records = await logRecords(config.logging.directory, 'error');
    const aggregate = records.find((entry) =>
      entry[8].includes('关闭数据源失败'),
    )!;
    expect(JSON.parse(aggregate[10]).causes).toEqual(
      Object.keys(config.databases).map(() =>
        expect.objectContaining({
          name: 'Error',
          message: 'test pool close failed',
          stack: expect.stringContaining(
            'Error: test pool close failed\n    at ',
          ),
        }),
      ),
    );
    if (occupied) expect(stderr).toBe('无法监听配置的 HTTP 地址\n');
    else expect(stderr).toBe('');
  },
  10_000,
);

// 测试方法：运行真实入口，暂缓健康响应，通过 IPC 在子进程中分别派发 SIGINT/SIGTERM，再放行响应并读取退出后的日志。
// 验证点：
// 1. 情况：收到退出事件且仍有在途请求。预期结果：退出处理器已注册，新连接被拒绝，子进程继续等待已有请求。
// 2. 情况：期限内放行响应。预期结果：健康响应完整，子进程自行以 0 退出，标准错误为空。
// 3. 情况：退出后读取日志。预期结果：步骤各一次且按顺序、info级别、完成时间/耗时有效，无密码；启动含构建标识/监听地址，请求日志唯一且对应。
it.each(['SIGINT', 'SIGTERM'])(
  '退出时等待在途请求并写完日志：%s',
  async (signal) => {
    config = {
      ...config,
      server: { ...config.server, shutdownTimeoutMs: 5000 },
    };
    const origin = await start();
    await message('ready');
    const [response] = await Promise.all([
      fetch(origin + '/api/health/live', {
        headers: { 'x-test-hold-response': 'true', Connection: 'close' },
        signal: AbortSignal.timeout(8000),
      }),
      message('response-held'),
    ]);
    const body = response.text().then(
      (text) => ({ text, error: undefined }),
      (error: unknown) => ({ text: '', error }),
    );
    const stopping = message('shutdown-started');
    child?.send({ type: 'signal', signal });
    expect(await stopping).toMatchObject({ handled: true });
    await expect(
      fetch(origin, {
        headers: { Connection: 'close' },
        signal: AbortSignal.timeout(1000),
      }),
    ).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
    expect(child?.exitCode).toBeNull();
    child?.send({ type: 'release-response' });
    expect(response.status).toBe(200);
    const result = await body;
    expect(result.error).toBeUndefined();
    expect(JSON.parse(result.text)).toMatchObject({
      code: 'OK',
      data: { status: 'live' },
    });
    await expect(closed).resolves.toEqual({ code: 0, signal: null });
    expect(stderr).toBe('');
    const application = await logRecords(
      config.logging.directory,
      'application',
    );
    expect(application.map((entry) => entry[6])).toEqual([
      'arguments_parsed',
      'environment_loaded',
      'configuration_loaded',
      'logger_initialized',
      'database_pools_created',
      'application_created',
      'http_listening',
      'shutdown_handlers_registered',
      'server_started',
    ]);
    for (const entry of application.slice(0, -1)) {
      expect(entry[0]).toBe('info');
      const context = JSON.parse(entry[8]);
      expect(Number.isFinite(Date.parse(context.finished_at))).toBe(true);
      expect(context.elapsed_ms).toBeGreaterThanOrEqual(0);
    }
    expect(application.flat().join(' ')).not.toContain(
      config.databases.primary.password,
    );
    expect(JSON.parse(application[4][8])).toMatchObject({
      sources: Object.keys(config.databases),
    });
    expect(JSON.parse(application.at(-1)![8])).toMatchObject({
      version,
      commit,
      host: config.server.host,
      port: config.server.port,
    });
    const request = await logRecords(config.logging.directory, 'request');
    expect(request).toHaveLength(2);
    expect(request[0][5]).toBe('request_started');
    expect(request[1][5]).toBe('request_finished');
    expect(request[1][6]).toBe(request[0][6]);
    expect(request[1].slice(9, 12)).toEqual(['200', 'OK', 'completed']);
  },
  10_000,
);

// 测试方法：保持真实健康响应未结束，派发 SIGTERM 后不放行，观察连接断开及进程退出。
// 验证点：
// 1. 情况：请求持续未完成。预期结果：期限到达后响应体读取失败，进程自行以 0 退出且标准错误为空。
// 2. 情况：测量退出耗时。预期结果：不早于配置期限（容许 25ms 计时误差），且额外 3 秒内完成退出。
// 3. 情况：强制断开后读取日志。预期结果：请求开始与结束各一次，结束保留 200/OK 并记录 aborted。
it('关闭超时后强制断开在途连接并完成日志写出', async () => {
  const origin = await start();
  await message('ready');
  const [response] = await Promise.all([
    fetch(origin + '/api/health/live', {
      headers: { 'x-test-hold-response': 'true', Connection: 'close' },
      signal: AbortSignal.timeout(8000),
    }),
    message('response-held'),
  ]);
  const body = response.text().then(
    () => 'completed',
    () => 'aborted',
  );
  const stopping = message('shutdown-started');
  const started = performance.now();
  child?.send({ type: 'signal', signal: 'SIGTERM' });
  expect(await stopping).toMatchObject({ handled: true });
  expect(await body).toBe('aborted');
  await expect(closed).resolves.toEqual({ code: 0, signal: null });
  const elapsed = performance.now() - started;
  expect(elapsed).toBeGreaterThanOrEqual(config.server.shutdownTimeoutMs - 25);
  expect(elapsed).toBeLessThan(config.server.shutdownTimeoutMs + 3000);
  expect(stderr).toBe('');
  const request = await logRecords(config.logging.directory, 'request');
  expect(request).toHaveLength(2);
  expect(request.map((entry) => entry[5])).toEqual([
    'request_started',
    'request_finished',
  ]);
  expect(request[1][6]).toBe(request[0][6]);
  expect(request[1].slice(9, 12)).toEqual(['200', 'OK', 'aborted']);
}, 10_000);
