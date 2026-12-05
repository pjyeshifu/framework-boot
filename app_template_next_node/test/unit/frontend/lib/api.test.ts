import { afterEach, expect, it, vi } from 'vitest';
import { checkService } from '../../../../src/frontend/lib/api.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// 依次模拟合法健康响应和缺少字段的响应，通过客户端发起检查，验证请求使用同源路径且禁用缓存，
// 合法响应返回 true，不符合共享契约的响应返回 false。
it('checks the same-origin health route and validates its response', async () => {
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

// 使用响应随取消信号拒绝的模拟请求和可控时钟，分别由调用方取消及触发十毫秒超时，
// 验证主动取消抛出 AbortError，超时则返回 false。
it('distinguishes caller cancellation from an expired check', async () => {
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
