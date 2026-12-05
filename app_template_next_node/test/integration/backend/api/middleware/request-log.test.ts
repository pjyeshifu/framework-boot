import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { errorBoundary } from '../../../../../src/backend/api/errors.js';
import { requestLogging } from '../../../../../src/backend/api/middleware/request-log.js';
import { createLogger } from '../../../../../src/backend/logging/logger.js';
import { logRecords } from '../../../../support/backend/logging.js';
import { listen } from '../../../../support/http.js';

let directory: string;
let logger: Awaited<ReturnType<typeof createLogger>>;
let http: Awaited<ReturnType<typeof listen>> | undefined;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'web-request-logs-'));
  logger = await createLogger({
    directory,
    level: 'info',
    maxSizeBytes: 1_048_576,
    retentionDays: 7,
  });
});

afterEach(async () => {
  await http?.close();
  http = undefined;
  await logger.close(1000);
  await rm(directory, { recursive: true, force: true });
});

// 测试方法：真实 HTTP 并发发起三个请求，以屏障确保均进入等待后逆序放行，其中一个异步抛错。
// 验证点：
// 1. 情况：三个请求并发执行。预期结果：均进入等待，分别返回 200、200、500。
// 2. 情况：读取各请求。预期结果：标识唯一且符合 UUID 格式，各有一次进入和结束。
// 3. 情况：等待前后记录应用事件。预期结果：六条事件按各请求顺序记录并携带正确标识，调用方无法覆盖。
// 4. 情况：其中一个请求抛错。预期结果：唯一异常的消息及标识对应失败请求。
it('并发请求交错执行时隔离应用和异常日志上下文', async () => {
  const app = express();
  const releases = new Map<string, () => void>();
  app.use(requestLogging(logger));
  app.get('/work/:id', async (incoming, response) => {
    const id = incoming.params.id;
    logger.application('before_wait', { id, request_id: 'caller-supplied' });
    await new Promise<void>((resolve) => releases.set(id, resolve));
    logger.application('after_wait', { id });
    if (id === 'failed') throw new Error('failure-for-' + id);
    response.send(id);
  });
  app.use(errorBoundary(logger.error));
  http = await listen(app);
  const ids = ['first', 'second', 'failed'];
  const replies = ids.map((id) =>
    fetch(http!.origin + '/work/' + id).then(async (reply) => {
      await reply.text();
      return reply.status;
    }),
  );
  try {
    await expect.poll(() => releases.size).toBe(3);
    for (const index of [2, 1, 0]) {
      releases.get(ids[index])!();
      expect(await replies[index]).toBe(index === 2 ? 500 : 200);
    }
  } finally {
    for (const release of releases.values()) release();
    await Promise.allSettled(replies);
  }
  await logger.close(1000);
  const requests = await logRecords(directory, 'request');
  const applications = await logRecords(directory, 'application');
  const errors = await logRecords(directory, 'error');
  const starts = requests.filter((fields) => fields[5] === 'request_started');
  expect(starts).toHaveLength(3);
  expect(requests).toHaveLength(6);
  expect(new Set(starts.map((fields) => fields[6])).size).toBe(3);
  expect(applications).toHaveLength(6);
  for (const id of ids) {
    const start = starts.find((fields) => fields[8] === '/work/' + id)!;
    expect(start[6]).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      requests
        .filter((fields) => fields[6] === start[6])
        .map((fields) => fields[5]),
    ).toEqual(['request_started', 'request_finished']);
    const events = applications.filter(
      (fields) => JSON.parse(fields[8]).id === id,
    );
    expect(events.map((fields) => fields[6])).toEqual([
      'before_wait',
      'after_wait',
    ]);
    for (const event of events) {
      expect(JSON.parse(event[8])).toEqual({ id, request_id: start[6] });
    }
  }
  expect(errors).toHaveLength(1);
  expect(errors[0][8]).toBe('Error: failure-for-failed');
  expect(JSON.parse(errors[0][10]).request_id).toBe(
    starts.find((fields) => fields[8] === '/work/failed')![6],
  );
});

// 测试方法：通过真实 HTTP 分别完成 200、204、302、400、503 响应，关闭重定向跟随后读取日志。
// 验证点：
// 1. 情况：五类响应完成。预期结果：客户端收到指定状态，每个请求各有两条日志。
// 2. 情况：读取请求级别。预期结果：进入为 info，结束依次为 info/info/info/warn/error。
// 3. 情况：读取结束字段。预期结果：事件、标识、方法、路由模板、实际状态及业务码正确，结果均为 completed。
// 4. 情况：尚无追踪及用户上下文。预期结果：对应字段均为占位符。
it('按成功、重定向和错误响应记录实际状态及日志级别', async () => {
  const app = express();
  app.use(requestLogging(logger));
  app.get('/status/:status', (incoming, response) => {
    const status = Number(incoming.params.status);
    if (status === 302) {
      response.redirect('/target');
      return;
    }
    if (status !== 204) response.locals.businessCode = 'STATUS_' + status;
    response.status(status).end();
  });
  http = await listen(app);
  const cases = [
    [200, 'info', 'STATUS_200'],
    [204, 'info', '-'],
    [302, 'info', '-'],
    [400, 'warn', 'STATUS_400'],
    [503, 'error', 'STATUS_503'],
  ] as const;
  for (const [status] of cases) {
    const reply = await fetch(http.origin + '/status/' + status, {
      redirect: 'manual',
    });
    expect(reply.status).toBe(status);
    await reply.text();
  }
  await logger.close(1000);
  const records = await logRecords(directory, 'request');
  expect(records).toHaveLength(10);
  for (const [status, level, code] of cases) {
    const start = records.find(
      (fields) =>
        fields[5] === 'request_started' && fields[8] === '/status/' + status,
    )!;
    const pair = records.filter((fields) => fields[6] === start[6]);
    expect(pair).toHaveLength(2);
    expect(start[0]).toBe('info');
    expect(pair[1].slice(5, 12)).toEqual([
      'request_finished',
      start[6],
      'GET',
      '/status/:status',
      String(status),
      code,
      'completed',
    ]);
    expect(pair[1][0]).toBe(level);
  }
  for (const fields of records)
    expect(fields.slice(2, 5)).toEqual(['-', '-', '-']);
});

// 测试方法：发送 202 响应头及首段内容后，分别触发服务端异步抛错和客户端主动断连，通过真实文件读取结果。
// 验证点：
// 1. 情况：响应头发出后中断。预期结果：两次客户端均收到 202。
// 2. 情况：两种中断结束。预期结果：各有一对进入及结束日志，结束保留 202，级别及结果为 warn/aborted。
// 3. 情况：服务端抛错及客户端断连。预期结果：仅前者产生一条异常日志，消息、堆栈及 request_id 对应失败请求。
it('响应头发送后异常或断连时保留状态且仅记录一次中断', async () => {
  const app = express();
  app.set('env', 'test');
  app.use(requestLogging(logger));
  let fail!: () => void;
  app.get('/stream/:mode', async (incoming, response) => {
    response.status(202).write('partial');
    if (incoming.params.mode === 'error') {
      await new Promise<void>((resolve) => {
        fail = resolve;
      });
      throw new Error('stream failed');
    }
  });
  app.use(errorBoundary(logger.error));
  http = await listen(app);
  for (const mode of ['error', 'disconnect']) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const outgoing = request(http!.origin + '/stream/' + mode, (incoming) => {
        incoming.on('error', () => undefined);
        incoming.once('aborted', () => resolve(incoming.statusCode));
        incoming.once('data', () => {
          if (mode === 'error') fail();
          else outgoing.destroy();
        });
      });
      outgoing.on('error', reject);
      outgoing.end();
    });
    expect(status).toBe(202);
  }
  await expect
    .poll(
      async () =>
        (await logRecords(directory, 'request')).filter(
          (fields) => fields[5] === 'request_finished',
        ).length,
    )
    .toBe(2);
  await logger.close(1000);
  const records = await logRecords(directory, 'request');
  expect(records).toHaveLength(4);
  for (const mode of ['error', 'disconnect']) {
    const start = records.find((fields) => fields[8] === '/stream/' + mode)!;
    const pair = records.filter((fields) => fields[6] === start[6]);
    expect(pair).toHaveLength(2);
    expect(pair.map((fields) => fields[5])).toEqual([
      'request_started',
      'request_finished',
    ]);
    expect(pair[1][0]).toBe('warn');
    expect(pair[1].slice(9, 12)).toEqual(['202', '-', 'aborted']);
  }
  const errors = await logRecords(directory, 'error');
  expect(errors).toHaveLength(1);
  expect(errors[0][8]).toBe('Error: stream failed');
  expect(errors[0][9]).toContain('Error: stream failed');
  expect(JSON.parse(errors[0][10]).request_id).toBe(
    records.find((fields) => fields[8] === '/stream/error')![6],
  );
});

// 测试方法：通过真实 HTTP 发送带独立标记的请求头、查询和 JSON 体，响应返回另一标记，另记应用及异常事件。
// 验证点：
// 1. 情况：带内容的请求正常处理。预期结果：响应返回 200 及指定内容。
// 2. 情况：读取请求日志。预期结果：恰有一对固定字段，方法为 POST，原始及模板路径正确。
// 3. 情况：检查头、查询、请求体和响应体标记。预期结果：四种标记均不进入请求日志。
// 4. 情况：读取应用及异常文件。预期结果：各有一条、字段数量及事件正确，无类型串写且关联同一请求。
it('省略请求和响应内容，并隔离各类日志文件', async () => {
  const app = express();
  app.use(requestLogging(logger));
  app.use(express.json());
  app.post('/payload/:id', (_incoming, response) => {
    logger.application('payload_handled', { result: 'accepted' });
    logger.error(new Error('recovered diagnostic'));
    response.send('response-marker-708');
  });
  http = await listen(app);
  const reply = await fetch(
    http.origin + '/payload/42?token=query-marker-710',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Test': 'header-marker-711',
      },
      body: JSON.stringify({ value: 'body-marker-709' }),
    },
  );
  expect(reply.status).toBe(200);
  expect(await reply.text()).toBe('response-marker-708');
  await logger.close(1000);
  const requests = await logRecords(directory, 'request');
  const applications = await logRecords(directory, 'application');
  const errors = await logRecords(directory, 'error');
  expect(requests).toHaveLength(2);
  expect(requests.map((fields) => fields[5])).toEqual([
    'request_started',
    'request_finished',
  ]);
  expect(requests.map((fields) => fields[7])).toEqual(['POST', 'POST']);
  expect(requests.map((fields) => fields[8])).toEqual([
    '/payload/42',
    '/payload/:id',
  ]);
  for (const fields of requests) expect(fields).toHaveLength(13);
  const text = JSON.stringify(requests);
  for (const marker of [
    'header-marker-711',
    'query-marker-710',
    'body-marker-709',
    'response-marker-708',
  ]) {
    expect(text).not.toContain(marker);
  }
  expect(applications).toHaveLength(1);
  expect(applications[0]).toHaveLength(9);
  expect(applications[0][6]).toBe('payload_handled');
  expect(JSON.parse(applications[0][8])).toEqual({
    result: 'accepted',
    request_id: requests[0][6],
  });
  expect(errors).toHaveLength(1);
  expect(errors[0]).toHaveLength(11);
  expect(errors[0][8]).toBe('Error: recovered diagnostic');
  expect(JSON.parse(errors[0][10])).toEqual({
    request_id: requests[0][6],
    causes: [],
  });
});

// 测试方法：同一真实 TCP 连接连续提交 12 条请求，等待全部进入处理器但不发送响应，再断开连接。
// 验证点：
// 1. 情况：连接上有活动及排队响应。预期结果：12 个请求均有且仅有一条开始与结束日志，各自标识不同且成对一致。
// 2. 情况：响应头发送前连接关闭。预期结果：结束日志均为 warn、状态和业务码为 -、结果为 aborted，路径使用路由模板。
// 3. 情况：同连接未完成请求超过默认监听器阈值。预期结果：不触发 MaxListenersExceededWarning 等进程警告。
it('同连接流水线请求断连时分别记录唯一的结束日志', async () => {
  const app = express();
  const warning = vi.spyOn(process, 'emitWarning');
  let count = 0;
  let ready!: () => void;
  const received = new Promise<void>((resolve) => {
    ready = resolve;
  });
  app.use(requestLogging(logger));
  app.get('/pending/:id', () => {
    if (++count === 12) ready();
  });
  http = await listen(app);
  const address = new URL(http.origin);
  const socket = connect(Number(address.port), address.hostname);
  const disconnected = new Promise<void>((resolve) =>
    socket.once('close', () => resolve()),
  );
  socket.on('error', () => undefined);
  try {
    await once(socket, 'connect');
    socket.write(
      Array.from(
        { length: 12 },
        (_, index) =>
          `GET /pending/${index} HTTP/1.1\r\nHost: localhost\r\n\r\n`,
      ).join(''),
    );
    await received;
    socket.destroy();
    await disconnected;
    await expect
      .poll(
        async () =>
          (await logRecords(directory, 'request')).filter(
            (entry) => entry[5] === 'request_finished',
          ).length,
      )
      .toBe(12);
    await logger.close(1000);
    const records = await logRecords(directory, 'request');
    expect(records).toHaveLength(24);
    const starts = records.filter((entry) => entry[5] === 'request_started');
    expect(new Set(starts.map((entry) => entry[6])).size).toBe(12);
    for (const start of starts) {
      const pair = records.filter((entry) => entry[6] === start[6]);
      expect(pair.map((entry) => entry[5])).toEqual([
        'request_started',
        'request_finished',
      ]);
      expect(pair[1][0]).toBe('warn');
      expect(pair[1].slice(8, 12)).toEqual([
        '/pending/:id',
        '-',
        '-',
        'aborted',
      ]);
    }
    expect(warning).not.toHaveBeenCalled();
  } finally {
    socket.destroy();
    await disconnected;
  }
});
