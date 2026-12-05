import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../../../src/backend/server/app.js';
import { createLogger } from '../../../../src/backend/logging/logger.js';
import { requestLogging } from '../../../../src/backend/api/middleware/request-log.js';
import { listen } from '../../../support/http.js';

// 测试方法：上限设为 1024 字节，连续写入十条应用事件，关闭 logger 后立即读取全部轮转文件。
// 验证点：
// 1. 情况：日志超过文件上限。预期结果：产生多个大小轮转文件。
// 2. 情况：关闭后立即读取。预期结果：最后一条记录已落盘。
// 3. 情况：事件及字段含 token、Bearer。预期结果：原样保留。
it('按大小轮转应用日志，关闭时写完最后一条记录', async () => {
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
      createApp({ apiDocs: false, requestLog: requestLogging(logger) }),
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
    async function records(type: string) {
      const matching = files.filter(
        (file) => file.startsWith(type + '-') && file.includes('.log'),
      );
      return (
        await Promise.all(
          matching.map((file) => readFile(join(directory, file), 'utf8')),
        )
      )
        .join('\n')
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => line.split(' || '));
    }
    const requests = await records('request');
    const errors = await records('error');
    expect(
      requests.filter((fields) => fields[5] === 'request_started'),
    ).toHaveLength(3);
    const applications = await records('application');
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
