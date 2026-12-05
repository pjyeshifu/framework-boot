import { afterEach, expect, it, vi } from 'vitest';
import { checkService } from '../../../../src/frontend/lib/api.js';

const healthyBody = {
  code: 'OK',
  message: '成功',
  data: { status: 'live' },
  trace_id: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// 测试方法：模拟合法健康响应，通过 checkService 检查。
// 验证点：
// 1. 情况：响应符合健康契约。预期结果：返回 true。
// 2. 情况：客户端发起请求。预期结果：使用同源健康路径和 no-store。
it('通过同源接口检查服务，接受符合契约的健康响应', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json(healthyBody));
  vi.stubGlobal('fetch', fetcher);
  await expect(checkService(new AbortController().signal)).resolves.toBe(true);
  expect(fetcher).toHaveBeenCalledWith(
    '/api/health/live',
    expect.objectContaining({ cache: 'no-store' }),
  );
});

// 测试方法：HTTP 200 下参数化返回缺少字段、应用码非 OK 或状态非 live 的 JSON，通过 checkService 检查。
// 验证点：
// 1. 情况：缺少响应必需字段。预期结果：返回 false。
// 2. 情况：结构完整但应用码不是 OK。预期结果：返回 false。
// 3. 情况：结构完整但健康状态不是 live。预期结果：返回 false。
it.each([
  ['缺少必需字段', { code: 'OK' }],
  ['应用响应码错误', { ...healthyBody, code: 'INTERNAL_ERROR' }],
  ['健康状态错误', { ...healthyBody, data: { status: 'down' } }],
])('成功 HTTP 响应%s时判定不可用', async (_label, body) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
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

// 测试方法：模拟返回 400 和 503 的真实 Response，响应体使用非法 JSON，通过 checkService 发起检查。
// 验证点：
// 1. 情况：HTTP 非成功。预期结果：返回 false，不尝试解析响应体。
// 2. 情况：检查已完成。预期结果：超时定时器已清理。
it.each([400, 503])('HTTP 返回 %s 时直接判定不可用', async (status) => {
  vi.useFakeTimers();
  const response = new Response('not-json', { status });
  const readJson = vi.spyOn(response, 'json');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  await expect(checkService(new AbortController().signal)).resolves.toBe(false);
  expect(readJson).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

// 测试方法：模拟 Fetch 因连接失败拒绝，通过 checkService 发起检查。
// 验证点：
// 1. 情况：网络失败且调用方未取消。预期结果：返回 false，不向调用方抛出网络异常。
// 2. 情况：失败处理结束。预期结果：超时定时器已清理。
it('网络请求失败时返回不可用并释放定时器', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
  );
  await expect(checkService(new AbortController().signal)).resolves.toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

// 测试方法：模拟 HTTP 200 但正文为损坏 JSON 的真实 Response，通过 checkService 发起检查。
// 验证点：
// 1. 情况：读取成功响应。预期结果：执行一次 JSON 解析。
// 2. 情况：JSON 解析失败。预期结果：返回 false，超时定时器已清理。
it('成功响应的 JSON 损坏时返回不可用', async () => {
  vi.useFakeTimers();
  const response = new Response('{', {
    headers: { 'Content-Type': 'application/json' },
  });
  const readJson = vi.spyOn(response, 'json');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  await expect(checkService(new AbortController().signal)).resolves.toBe(false);
  expect(readJson).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

// 测试方法：先取消调用方信号，再调用 checkService，同时监测 Fetch 和可控时钟。
// 验证点：
// 1. 情况：调用前已取消。预期结果：直接抛出原始取消原因，不发送请求。
// 2. 情况：提前拒绝。预期结果：不遗留超时定时器。
it('调用前已取消时直接抛出取消原因且不发送请求', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const caller = new AbortController();
  caller.abort();
  await expect(checkService(caller.signal)).rejects.toBe(caller.signal.reason);
  expect(fetcher).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

// 测试方法：模拟已收到 HTTP 200 响应头、JSON 正文仅到达首段的真实 Response 流，收到取消信号时令流失败。
// 验证点：
// 1. 情况：正文读取中且未达超时。预期结果：已开始 JSON 解析，检查保持等待，取消信号尚未触发。
// 2. 情况：读取期间调用方取消。预期结果：Fetch 合成信号取消，检查抛出调用方原始原因。
// 3. 情况：正文未完成而总时限到期。预期结果：Fetch 合成信号取消，检查返回 false，调用方信号仍有效。
// 4. 情况：两种中断处理完成。预期结果：超时定时器均已清理。
it.each(['主动取消', '读取超时'] as const)(
  '读取响应体期间%s时中止检查并清理资源',
  async (mode) => {
    vi.useFakeTimers();
    let bodyController!: ReadableStreamDefaultController<Uint8Array>;
    let reading!: () => void;
    const bodyReading = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        bodyController = controller;
        controller.enqueue(new TextEncoder().encode('{"code":"OK",'));
      },
      pull() {
        reading();
      },
    });
    const response = new Response(body, {
      headers: { 'Content-Type': 'application/json' },
    });
    const readJson = vi.spyOn(response, 'json');
    let requestSignal: AbortSignal | undefined;
    const abortBody = () => bodyController.error(requestSignal?.reason);
    vi.stubGlobal('fetch', (_url: string, options: RequestInit) => {
      requestSignal = options.signal ?? undefined;
      requestSignal?.addEventListener('abort', abortBody, { once: true });
      return Promise.resolve(response);
    });
    const caller = new AbortController();
    const pending = checkService(caller.signal, 50);
    const settled = vi.fn();
    void pending.then(settled, settled);
    try {
      await bodyReading;
      expect(readJson).toHaveBeenCalledOnce();
      expect(response.bodyUsed).toBe(true);
      await vi.advanceTimersByTimeAsync(49);
      expect(settled).not.toHaveBeenCalled();
      expect(requestSignal?.aborted).toBe(false);
      if (mode === '主动取消') {
        caller.abort();
        await expect(pending).rejects.toBe(caller.signal.reason);
      } else {
        await vi.advanceTimersByTimeAsync(1);
        await expect(pending).resolves.toBe(false);
        expect(caller.signal.aborted).toBe(false);
      }
      expect(requestSignal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      caller.abort();
      bodyController.error(new Error('测试清理中断响应体'));
      requestSignal?.removeEventListener('abort', abortBody);
      await pending.catch(() => undefined);
    }
  },
);
