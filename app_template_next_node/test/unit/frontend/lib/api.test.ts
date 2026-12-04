import { afterEach, expect, it, vi } from 'vitest';
import { checkService } from '../../../../src/frontend/lib/api.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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
