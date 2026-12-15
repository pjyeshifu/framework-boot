import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../../../src/backend/server/app.js';
import { createLogger } from '../../../../src/backend/logging/logger.js';
import { requestLogging } from '../../../../src/backend/api/middleware/request-log.js';
import { logRecords } from '../../../support/backend/logging.js';
import { listen } from '../../../support/backend/http.js';

// 测试方法：上限设为 1024 字节，交错写入三类日志各十条，关闭 logger 后立即读取全部轮转文件。
// 验证点：
// 1. 情况：三类日志超过文件上限。预期结果：均产生多个大小轮转文件。
// 2. 情况：关闭后读取各类记录。预期结果：每类恰好十条、编号完整且不重复，最后一条已落盘。
// 3. 情况：按类型读取。预期结果：字段数量和事件正确，无类型串写。
// 4. 情况：事件及字段含 token、Bearer。预期结果：原样保留。
it('按大小轮转并写完三类日志，每条记录完整且唯一', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'web-logs-roll-'));
  const logger = await createLogger({
    directory,
    level: 'info',
    maxSizeBytes: 1024,
    retentionDays: 7,
  });
  try {
    for (let id = 0; id < 10; id += 1) {
      logger.application('token=roll-event', {
        id,
        payload: 'x'.repeat(300),
        credential_text: 'Bearer diagnostic-value',
      });
      logger.request(
        'info',
        'request_started',
        String(id),
        'GET',
        '/' + 'x'.repeat(300),
        '-',
        '-',
        '-',
        '请求开始',
      );
      logger.withRequest(String(id), () => {
        const error = new Error('rotation-' + id);
        error.stack = 'Error: rotation-' + id + '\n    at ' + 'x'.repeat(300);
        logger.error(error);
      });
    }
    await logger.close(1000);
    const files = (await readdir(directory)).filter((name) =>
      /^application-.*\.log(?:\.\d+)?$/.test(name),
    );
    expect(files.length).toBeGreaterThan(1);
    const content = await Promise.all(
      files.map((name) => readFile(join(directory, name), 'utf8')),
    );
    expect(content.join('\n')).toContain('"id":9');
    expect(content.join('\n')).toContain('token=roll-event');
    expect(content.join('\n')).toContain(
      '"credential_text":"Bearer diagnostic-value"',
    );
    const expected = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    for (const type of ['application', 'request', 'error'] as const) {
      expect(
        (await readdir(directory)).filter(
          (file) => file.startsWith(type + '-') && file.includes('.log'),
        ).length,
      ).toBeGreaterThan(1);
      const records = await logRecords(directory, type);
      expect(records).toHaveLength(10);
      const ids = records.map((fields) => {
        if (type === 'application') {
          expect(fields).toHaveLength(9);
          expect(fields[6]).toBe('token=roll-event');
          return Number(JSON.parse(fields[8]).id);
        }
        if (type === 'request') {
          expect(fields).toHaveLength(13);
          expect(fields[5]).toBe('request_started');
          return Number(fields[6]);
        }
        expect(fields).toHaveLength(11);
        expect(fields[6]).toBe('request_failed');
        return Number(JSON.parse(fields[10]).request_id);
      });
      expect(ids.sort((left, right) => left - right)).toEqual(expected);
    }
  } finally {
    await logger.close(1000);
    await rm(directory, { recursive: true, force: true });
  }
});

// 测试方法：将当天请求日志文件位置预先建为目录，触发写入失败，再通过真实 HTTP 访问存活接口。
// 验证点：
// 1. 情况：日志写入失败。预期结果：接口仍返回 200。
// 2. 情况：检查故障输出。预期结果：stderr 恰好收到一次日志写入失败提示。
it('日志文件写入失败时报告故障并继续提供服务', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'web-logs-fault-'));
  const day = new Date().toISOString().slice(0, 10);
  await mkdir(join(directory, 'request-' + day + '.log'));
  const stderr = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation(() => true);
  try {
    const logger = await createLogger({
      directory,
      level: 'info',
      maxSizeBytes: 1024,
      retentionDays: 7,
    });
    const http = await listen(
      createApp({
        bodyMaxSizeBytes: 65536,
        apiDocs: false,
        requestLog: requestLogging(logger),
      }),
    );
    try {
      const response = await fetch(http.origin + '/api/health/live');
      expect(response.status).toBe(200);
      await response.text();
      await expect
        .poll(
          () =>
            stderr.mock.calls.filter(([line]) =>
              String(line).includes('日志写入失败'),
            ).length,
        )
        .toBe(1);
    } finally {
      await http.close();
      await logger.close(100);
    }
  } finally {
    stderr.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});

// 测试方法：warn 阈值下通过真实 HTTP 触发带 cause 的异常、未知路由和响应前断连，另记启动事件后读取文件。
// 验证点：
// 1. 情况：异常及未知路由。预期结果：分别返回 500、404。
// 2. 情况：三个请求结束。预期结果：均恰有一次进入和结束。
// 3. 情况：异常请求前后。预期结果：共享标识，进入保留原始路径、结束使用模板，业务码及结果为 INTERNAL_ERROR/completed。
// 4. 情况：404 及响应前断连。预期结果：404 两条日志保留原始路径，断连状态为占位符。
// 5. 情况：warn 阈值记录启动。预期结果：唯一启动事件保留 token_count 和嵌套字段。
// 6. 情况：记录未知异常。预期结果：唯一异常日志关联失败请求，cause 保留名称、消息和堆栈。
// 7. 情况：读取请求及异常文本。预期结果：查询值被省略，分隔符及换行被转义，文件名含日期。
it('关联请求和异常日志，响应前断连仅记录一次结束', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'web-logs-'));
  const logger = await createLogger({
    directory,
    level: 'warn',
    maxSizeBytes: 1024,
    retentionDays: 7,
  });
  let onStart: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    onStart = resolve;
  });
  const http = await listen(
    createApp({
      bodyMaxSizeBytes: 65536,
      apiDocs: false,
      requestLog: requestLogging(logger),
      logError: logger.error,
      routes: [
        {
          method: 'get',
          path: '/api/v1/throws/:token',
          anonymous: true,
          output: z.string(),
          handle: () => {
            throw new Error('outer || line\nnext', {
              cause: new Error('token=diagnostic-value'),
            });
          },
        },
        {
          method: 'get',
          path: '/api/v1/slow',
          anonymous: true,
          output: z.string(),
          handle: () => {
            onStart?.();
            return new Promise((resolve) =>
              setTimeout(() => resolve('done'), 40),
            );
          },
        },
      ],
    }),
  );
  try {
    const reply = await fetch(
      http.origin + '/api/v1/throws/diagnostic-key?ignored=query-value',
    );
    expect(reply.status).toBe(500);
    await reply.text();
    logger.application('server_started', {
      version: '0.1.0',
      commit: 'test',
      token_count: 42,
      nested: { authorization_state: 'disabled' },
    });
    const missing = await fetch(
      http.origin + '/api/v1/missing/item-99?ignored=query-value',
    );
    expect(missing.status).toBe(404);
    await missing.text();
    const blocked = request(http.origin + '/api/v1/slow');
    blocked.on('error', () => undefined);
    blocked.end();
    await started;
    blocked.destroy();
    await new Promise((resolve) => setTimeout(resolve, 60));
    await http.close();
    await logger.close(1000);
    const files = await readdir(directory);
    const requests = await logRecords(directory, 'request');
    const errors = await logRecords(directory, 'error');
    expect(
      requests.filter((fields) => fields[5] === 'request_started'),
    ).toHaveLength(3);
    const applications = await logRecords(directory, 'application');
    expect(applications).toHaveLength(1);
    expect(JSON.parse(applications[0].at(-1) ?? '{}')).toMatchObject({
      token_count: 42,
      nested: { authorization_state: 'disabled' },
    });
    expect(
      requests.filter((fields) => fields[5] === 'request_finished'),
    ).toHaveLength(3);
    const requestId = requests.find((fields) => fields[9] === '500')?.[6];
    const failedRequest = requests.filter((fields) => fields[6] === requestId);
    expect(failedRequest.map((fields) => [fields[5], fields[8]])).toEqual([
      ['request_started', '/api/v1/throws/diagnostic-key'],
      ['request_finished', '/api/v1/throws/:token'],
    ]);
    expect(
      requests.filter((fields) => fields[8] === '/api/v1/missing/item-99'),
    ).toHaveLength(2);
    expect(
      requests.find((fields) => fields[9] === '500')?.slice(10, 12),
    ).toEqual(['INTERNAL_ERROR', 'completed']);
    expect(requests.find((fields) => fields[11] === 'aborted')?.[9]).toBe('-');
    expect(errors).toHaveLength(1);
    const context: unknown = JSON.parse(errors[0].at(-1) ?? '{}');
    expect(context).toMatchObject({
      request_id: requests.find((fields) => fields[9] === '500')?.[6],
      causes: [
        {
          name: 'Error',
          message: 'token=diagnostic-value',
          stack: expect.any(String),
        },
      ],
    });
    expect(JSON.stringify(requests)).not.toContain('query-value');
    expect(errors[0][8]).toContain('outer \\u007c\\u007c line\\nnext');
    expect(
      files.some(
        (file) => file.startsWith('request-') && /\d{4}-\d{2}-\d{2}/.test(file),
      ),
    ).toBe(true);
  } finally {
    await http.close().catch(() => undefined);
    await logger.close(1000);
    await rm(directory, { recursive: true, force: true });
  }
});

// 测试方法：通过公共 logger 记录多级、双向循环、自循环 cause、无堆栈 Error、字符串、普通对象和 null。
// 验证点：
// 1. 情况：读取七种异常。预期结果：均为固定字段的 error/server/request_failed/INTERNAL_ERROR 单行日志。
// 2. 情况：多级 cause。预期结果：保留外层消息及全部堆栈帧，cause 按由外到内排序。
// 3. 情况：双向循环及自循环。预期结果：均有限终止。
// 4. 情况：堆栈缺失。预期结果：使用占位符，cause 为空。
// 5. 情况：字符串、对象和 null。预期结果：字符串作为消息，其余使用统一消息，均生成可用堆栈且 cause 为空。
it('完整序列化复杂异常，终止循环并兼容缺失堆栈和非异常值', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'web-errors-'));
  const logger = await createLogger({
    directory,
    level: 'info',
    maxSizeBytes: 1_048_576,
    retentionDays: 7,
  });
  try {
    const leaf = new RangeError('leaf');
    leaf.stack =
      'RangeError: leaf\n    at leaf (example.ts:1:1)\n    at caller (example.ts:2:1)';
    const middle = new TypeError('middle', { cause: leaf });
    middle.stack = 'TypeError: middle\n    at middle (example.ts:3:1)';
    const outer = new Error('outer', { cause: middle });
    outer.stack = 'Error: outer\n    at outer (example.ts:4:1)';
    const inner = new Error('cycle inner');
    const cycle = new Error('cycle outer', { cause: inner });
    inner.cause = cycle;
    const self = new Error('self');
    self.cause = self;
    const noStack = new Error('missing stack');
    delete noStack.stack;
    for (const value of [
      outer,
      cycle,
      self,
      noStack,
      'thrown text',
      { detail: 'object' },
      null,
    ]) {
      logger.error(value);
    }
    await logger.close(1000);
    const records = await logRecords(directory, 'error');
    expect(records).toHaveLength(7);
    for (const fields of records) {
      expect(fields).toHaveLength(11);
      expect(fields[0]).toBe('error');
      expect(fields.slice(5, 8)).toEqual([
        'server',
        'request_failed',
        'INTERNAL_ERROR',
      ]);
    }
    expect(records[0][8]).toBe('Error: outer');
    expect(records[0][9]).toBe('Error: outer\\n    at outer (example.ts:4:1)');
    expect(JSON.parse(records[0][10])).toEqual({
      causes: [
        { name: 'TypeError', message: 'middle', stack: middle.stack },
        { name: 'RangeError', message: 'leaf', stack: leaf.stack },
      ],
    });
    expect(JSON.parse(records[1][10])).toEqual({
      causes: [{ name: 'Error', message: 'cycle inner', stack: inner.stack }],
    });
    expect(JSON.parse(records[2][10])).toEqual({ causes: [] });
    expect(records[3].slice(8, 10)).toEqual(['Error: missing stack', '-']);
    expect(JSON.parse(records[3][10])).toEqual({ causes: [] });
    expect(records[4][8]).toBe('Error: thrown text');
    for (const index of [5, 6])
      expect(records[index][8]).toBe('Error: 非异常对象被抛出');
    for (const fields of records.slice(4)) {
      expect(fields[9]).toContain(fields[8] + '\\n');
      expect(JSON.parse(fields[10])).toEqual({ causes: [] });
    }
  } finally {
    await logger.close(1000);
    await rm(directory, { recursive: true, force: true });
  }
});

// 测试方法：参数化采用 info、warn 和 error 阈值，写入普通应用事件、启动、请求进入和结束及异常。
// 验证点：
// 1. 情况：普通 info 应用事件。预期结果：仅在 info 阈值保留。
// 2. 情况：服务启动。预期结果：在所有阈值保留。
// 3. 情况：info 请求进入及结束。预期结果：在所有阈值均保留两条且顺序正确。
// 4. 情况：error 异常。预期结果：在所有阈值均恰有一条且消息完整。
it.each(['info', 'warn', 'error'] as const)(
  '在 %s 阈值过滤普通应用事件并保留必要日志',
  async (level) => {
    const directory = await mkdtemp(join(tmpdir(), 'web-log-level-'));
    const logger = await createLogger({
      directory,
      level,
      maxSizeBytes: 1_048_576,
      retentionDays: 7,
    });
    try {
      logger.application('ordinary_event', { value: 1 });
      logger.application('server_started', { version: 'test', commit: 'test' });
      logger.request(
        'info',
        'request_started',
        'level-request',
        'GET',
        '/health',
        '-',
        '-',
        '-',
        '请求开始',
      );
      logger.request(
        'info',
        'request_finished',
        'level-request',
        'GET',
        '/health',
        200,
        'OK',
        'completed',
        '请求结束',
      );
      logger.error(new Error('required error'));
      await logger.close(1000);
      const applications = await logRecords(directory, 'application');
      expect(applications.map((fields) => fields[6])).toEqual(
        level === 'info'
          ? ['ordinary_event', 'server_started']
          : ['server_started'],
      );
      const requests = await logRecords(directory, 'request');
      expect(requests.map((fields) => [fields[0], fields[5]])).toEqual([
        ['info', 'request_started'],
        ['info', 'request_finished'],
      ]);
      const errors = await logRecords(directory, 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0][0]).toBe('error');
      expect(errors[0][8]).toBe('Error: required error');
    } finally {
      await logger.close(1000);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

// 测试方法：仅控制 Date，在 UTC 午夜前后写入三类日志，再推进至两天保留期之外轮转，保持真实文件写入。
// 验证点：
// 1. 情况：UTC 午夜前后写入。预期结果：三类记录均落盘，时间精确对应，文件按 UTC 日期切换。
// 2. 情况：超过两天保留期再次轮转。预期结果：第一天文件清理，第二天及第三天文件保留。
// 3. 情况：读取保留的各类日志。预期结果：均恰有两条，时间字段完整正确。
it('使用 UTC 时间跨日轮转并清理保留期外的日志', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'web-log-days-'));
  let logger: Awaited<ReturnType<typeof createLogger>> | undefined;
  try {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T23:59:59.999Z'));
    const activeLogger = await createLogger({
      directory,
      level: 'info',
      maxSizeBytes: 1_048_576,
      retentionDays: 2,
    });
    logger = activeLogger;
    const write = (label: string) => {
      activeLogger.application(label, {});
      activeLogger.request('info', label);
      activeLogger.error(new Error(label));
    };
    write('before_midnight');
    await expect
      .poll(async () => (await logRecords(directory, 'application')).length)
      .toBe(1);
    vi.setSystemTime(new Date('2026-01-02T00:00:00.000Z'));
    write('after_midnight');
    for (const type of ['request', 'application', 'error'] as const) {
      await expect
        .poll(async () => (await logRecords(directory, type)).length)
        .toBe(2);
      const records = await logRecords(directory, type);
      expect(records.map((fields) => fields[1])).toEqual([
        '2026-01-01T23:59:59.999Z',
        '2026-01-02T00:00:00.000Z',
      ]);
      expect(await readdir(directory)).toContain(type + '-2026-01-01.log');
      expect(await readdir(directory)).toContain(type + '-2026-01-02.log');
    }
    vi.setSystemTime(new Date('2026-01-03T23:59:59.999Z'));
    write('after_retention');
    await logger.close(1000);
    const files = await readdir(directory);
    for (const type of ['request', 'application', 'error'] as const) {
      expect(files).not.toContain(type + '-2026-01-01.log');
      expect(files).toContain(type + '-2026-01-02.log');
      expect(files).toContain(type + '-2026-01-03.log');
      const records = await logRecords(directory, type);
      expect(records).toHaveLength(2);
      expect(records.map((fields) => fields[1])).toEqual([
        '2026-01-02T00:00:00.000Z',
        '2026-01-03T23:59:59.999Z',
      ]);
    }
  } finally {
    await logger?.close(1000);
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  }
});
