import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { on, once } from 'node:events';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import type { Server } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { stringify } from 'yaml';
import type { Config } from '../../../../src/backend/config/index.js';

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
    server: { host: '127.0.0.1', port: address.port, shutdownTimeoutMs: 500 },
    logging: {
      directory: join(directory, 'logs'),
      level: 'info',
      maxSizeBytes: 1048576,
      retentionDays: 1,
    },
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
  options: { occupied?: boolean; environment?: string } = {},
) {
  await writeFile(join(directory, 'test.yaml'), stringify(config));
  if (!options.occupied)
    await new Promise<void>((resolve, reject) =>
      reservation.close((error) => (error ? reject(error) : resolve())),
    );
  child = spawn(
    process.execPath,
    ['--import', preload, join(workspace, 'main.mjs'), '--config', directory],
    {
      cwd: directory,
      env: { ...process.env, APP_ENV: options.environment ?? 'test' },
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

async function logs(type: 'application' | 'request') {
  const files = (await readdir(config.logging.directory)).filter(
    (name) => name.startsWith(type + '-') && name.endsWith('.log'),
  );
  const contents = await Promise.all(
    files.map((name) => readFile(join(config.logging.directory, name), 'utf8')),
  );
  return contents.flatMap((text) =>
    text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split(' || ')),
  );
}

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
// 2. 情况：监听失败但 logger 已创建。预期结果：不记录 server_started，清理日志资源后退出，不挂住进程。
it('端口占用时报告启动失败并关闭已初始化的日志资源', async () => {
  await start({ occupied: true });
  await expect(closed).resolves.toEqual({ code: 1, signal: null });
  expect(stderr).toContain('无法监听配置的 HTTP 地址');
  expect(await logs('application')).toEqual([]);
}, 10_000);

// 测试方法：运行真实入口，暂缓健康响应，通过 IPC 在子进程中分别派发 SIGINT/SIGTERM，再放行响应并读取退出后的日志。
// 验证点：
// 1. 情况：收到退出事件且仍有在途请求。预期结果：退出处理器已注册，新连接被拒绝，子进程继续等待已有请求。
// 2. 情况：期限内放行响应。预期结果：健康响应完整，子进程自行以 0 退出，标准错误为空。
// 3. 情况：退出后读取日志。预期结果：启动事件唯一且含构建版本、commit 和端口，请求开始和 completed 结束各一次且标识一致。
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
    const application = await logs('application');
    expect(application).toHaveLength(1);
    expect(application[0][6]).toBe('server_started');
    expect(JSON.parse(application[0][8])).toEqual({
      version,
      commit,
      port: config.server.port,
    });
    const request = await logs('request');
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
  const request = await logs('request');
  expect(request).toHaveLength(2);
  expect(request.map((entry) => entry[5])).toEqual([
    'request_started',
    'request_finished',
  ]);
  expect(request[1][6]).toBe(request[0][6]);
  expect(request[1].slice(9, 12)).toEqual(['200', 'OK', 'aborted']);
}, 10_000);

// 测试方法：在同一真实 TCP 连接连续发送两条健康请求，保持首个响应未结束，再派发 SIGTERM。
// 验证点：
// 1. 情况：HTTP 流水线中仍有排队响应。预期结果：超时关闭连接，不无限等待无法触发 close 的排队响应。
// 2. 情况：关闭请求完成。预期结果：三类日志文件实际关闭，进程自行以 0 退出且标准错误为空。
// 3. 情况：连接上的两个请求均中断。预期结果：开始、结束各两条且按请求标识成对，结束结果均为 aborted。
it('关闭超时时不因同连接排队响应阻塞日志资源关闭', async () => {
  await start();
  await message('ready');
  const socket = connect(config.server.port, config.server.host);
  socket.on('error', () => undefined);
  const disconnected = new Promise<void>((resolve) =>
    socket.once('close', () => resolve()),
  );
  try {
    await once(socket, 'connect');
    socket.resume();
    const queued = message('queued-request');
    socket.write(
      'GET /api/health/live HTTP/1.1\r\nHost: localhost\r\nX-Test-Hold-Response: true\r\n\r\n' +
        'GET /api/health/live HTTP/1.1\r\nHost: localhost\r\nX-Test-Queued-Request: true\r\n\r\n',
    );
    await queued;
    const filesClosed = message('log-files-closed');
    child?.send({ type: 'signal', signal: 'SIGTERM' });
    await Promise.all([disconnected, filesClosed]);
    await expect(closed).resolves.toEqual({ code: 0, signal: null });
    expect(stderr).toBe('');
    const request = await logs('request');
    expect(request).toHaveLength(4);
    const starts = request.filter((entry) => entry[5] === 'request_started');
    expect(starts).toHaveLength(2);
    expect(new Set(starts.map((entry) => entry[6])).size).toBe(2);
    for (const start of starts) {
      const pair = request.filter((entry) => entry[6] === start[6]);
      expect(pair.map((entry) => entry[5])).toEqual([
        'request_started',
        'request_finished',
      ]);
      expect(pair[1][11]).toBe('aborted');
    }
  } finally {
    socket.destroy();
    await disconnected;
  }
}, 10_000);
