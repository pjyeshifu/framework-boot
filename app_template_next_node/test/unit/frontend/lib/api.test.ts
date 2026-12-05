import { afterEach, expect, it, vi } from 'vitest';
import { checkService } from '../../../../src/frontend/lib/api.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// 测试方法：模拟合法健康响应及缺少字段的响应，通过 checkService 依次检查。
// 验证点：
// 1. 情况：响应符合健康契约。预期结果：返回 true。
// 2. 情况：客户端发起请求。预期结果：使用同源健康路径和 no-store。
// 3. 情况：响应缺少必需字段。预期结果：返回 false。
it('通过同源接口检查服务，拒绝不符合契约的响应', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        code: 'OK',
        message: '成功',
        data: { status: 'live' },
        trace_id: null,
      }),
    )
    .mockResolvedValueOnce(Response.json({ code: 'OK' }));
  vi.stubGlobal('fetch', fetcher);
  await expect(checkService(new AbortController().signal)).resolves.toBe(true);
  expect(fetcher).toHaveBeenCalledWith(
    '/api/health/live',
    expect.objectContaining({ cache: 'no-store' }),
  );
  await expect(checkService(new AbortController().signal)).resolves.toBe(false);
});

// 测试方法：模拟收到取消信号即拒绝的请求，使用可控时钟，分别主动取消及推进十毫秒触发超时。
// 验证点：
// 1. 情况：调用方主动取消。预期结果：抛出 AbortError。
// 2. 情况：检查达到超时。预期结果：返回 false。
it('区分主动取消和检查超时，分别抛错及返回不可用', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    (_url: string, { signal }: RequestInit) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  const caller = new AbortController();
  const cancelled = expect(checkService(caller.signal)).rejects.toHaveProperty(
    'name',
    'AbortError',
  );
  caller.abort();
  await cancelled;

  const timedOut = expect(
    checkService(new AbortController().signal, 10),
  ).resolves.toBe(false);
  await vi.advanceTimersByTimeAsync(10);
  await timedOut;
});
