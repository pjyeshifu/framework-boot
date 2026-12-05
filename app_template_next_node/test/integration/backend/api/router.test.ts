import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../../../src/backend/server/app.js';
import { listen } from '../../../support/http.js';

let http: Awaited<ReturnType<typeof listen>>;
const handle = vi.fn(async () => ({ name: 'example' }));
const routes = [
  {
    method: 'post',
    path: '/api/v1/examples',
    anonymous: true,
    successStatus: 201,
    location: () => '/api/v1/examples/example',
    input: { body: z.strictObject({ name: z.string().min(1) }) },
    output: z.object({ name: z.string() }),
    handle,
  },
  {
    method: 'delete',
    path: '/api/v1/examples',
    anonymous: true,
    successStatus: 204,
    output: z.void(),
    handle: () => undefined,
  },
  {
    method: 'get',
    path: '/api/v1/broken',
    anonymous: true,
    output: z.string(),
    handle: () => 123,
  },
  {
    method: 'get',
    path: '/api/v1/throws',
    anonymous: true,
    output: z.string(),
    handle: async () => {
      throw new Error('private diagnostic');
    },
  },
] as const;

beforeEach(async () => {
  handle.mockClear();
  http = await listen(createApp({ apiDocs: true, routes }));
});
afterEach(async () => {
  await http?.close();
});

// 向真实 HTTP 服务提交合法创建请求并执行删除，验证创建返回 201、正确的 Location 和完整成功信封，
// 删除返回 204 且响应体为空。
it('validates JSON and emits the shared success envelope', async () => {
  const reply = await fetch(http.origin + '/api/v1/examples', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"name":"example"}',
  });
  expect(reply.status).toBe(201);
  expect(reply.headers.get('location')).toBe('/api/v1/examples/example');
  expect(await reply.json()).toEqual({
    code: 'OK',
    message: '成功',
    data: { name: 'example' },
    trace_id: null,
  });
  const empty = await fetch(http.origin + '/api/v1/examples', {
    method: 'DELETE',
  });
  expect(empty.status).toBe(204);
  expect(await empty.text()).toBe('');
});

// 分别提交空名称及语法损坏的 JSON，验证均返回 400 和 VALIDATION_ERROR，详情指向名称或请求体，
// trace_id 为 null，且业务处理器始终未被调用。
it('rejects invalid fields and malformed input before the handler', async () => {
  for (const body of ['{"name":""}', '{']) {
    const reply = await fetch(http.origin + '/api/v1/examples', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(reply.status).toBe(400);
    expect(await reply.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      data: { details: [{ path: body === '{' ? ['body'] : ['body', 'name'] }] },
      trace_id: null,
    });
  }
  expect(handle).not.toHaveBeenCalled();
});

// 参数化提交纯文本、不支持的 JSON 字符集和超大 JSON，验证前两项返回 415 及 UNSUPPORTED_MEDIA_TYPE，
// 超大请求返回 413 及 PAYLOAD_TOO_LARGE，错误数据均为 null，业务处理器均未被调用。
it.each([
  ['text/plain', 'example', 415, 'UNSUPPORTED_MEDIA_TYPE'],
  [
    'application/json; charset=unsupported',
    '{}',
    415,
    'UNSUPPORTED_MEDIA_TYPE',
  ],
  [
    'application/json',
    JSON.stringify({ name: 'x'.repeat(65_536) }),
    413,
    'PAYLOAD_TOO_LARGE',
  ],
])(
  'rejects an unsupported or oversized request body (%s)',
  async (mediaType, body, status, code) => {
    const response = await fetch(http.origin + '/api/v1/examples', {
      method: 'POST',
      headers: { 'Content-Type': mediaType },
      body,
    });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code, data: null });
    expect(handle).not.toHaveBeenCalled();
  },
);

// 分别访问未知路由、出参非法的路由和异步抛错路由，验证依次返回 404/NOT_FOUND、500/INTERNAL_ERROR、
// 500/INTERNAL_ERROR，错误信封中的 data 和 trace_id 均为 null，响应中不包含内部异常消息。
it('uses the same error boundary for 404, invalid outputs and async errors', async () => {
  for (const [path, status, code] of [
    ['missing', 404, 'NOT_FOUND'],
    ['broken', 500, 'INTERNAL_ERROR'],
    ['throws', 500, 'INTERNAL_ERROR'],
  ] as const) {
    const reply = await fetch(http.origin + '/api/v1/' + path);
    expect(reply.status).toBe(status);
    const body: unknown = await reply.json();
    expect(body).toMatchObject({ code, data: null, trace_id: null });
    expect(JSON.stringify(body)).not.toContain('private diagnostic');
  }
});

// 启用文档后通过 HTTP 读取 OpenAPI、Swagger 页面及初始化脚本，验证均返回 200，契约包含创建请求体、
// 201 的 Location、400 及删除的 204，页面和脚本分别包含 Swagger UI 与契约地址。
// 另启动关闭文档的服务，验证 OpenAPI、文档页面及静态样式三个入口均返回 404。
it('generates OpenAPI from the registered contracts and gates both docs routes', async () => {
  const spec = await fetch(http.origin + '/api/openapi.json');
  expect(spec.status).toBe(200);
  expect(await spec.json()).toMatchObject({
    paths: {
      '/api/v1/examples': {
        post: {
          requestBody: expect.any(Object),
          responses: {
            '201': { headers: { Location: { schema: { type: 'string' } } } },
            '400': expect.any(Object),
          },
        },
        delete: { responses: { '204': { description: '成功' } } },
      },
    },
  });
  const ui = await fetch(http.origin + '/api/docs');
  expect(ui.status).toBe(200);
  expect(await ui.text()).toContain('Swagger UI');
  const initializer = await fetch(http.origin + '/api/docs/swagger-ui-init.js');
  expect(initializer.status).toBe(200);
  expect(await initializer.text()).toContain('/api/openapi.json');
  const disabled = await listen(createApp({ apiDocs: false, routes }));
  try {
    for (const path of [
      '/api/openapi.json',
      '/api/docs',
      '/api/docs/swagger-ui.css',
    ]) {
      const response = await fetch(disabled.origin + path);
      expect(response.status).toBe(404);
      await response.body?.cancel();
    }
  } finally {
    await disabled.close();
  }
});

// 移除路由的显式匿名访问声明后创建应用，验证初始化立即失败且错误指出 anonymous 配置。
it('rejects a route without explicit anonymous access', () => {
  const unconfigured = { ...routes[0], anonymous: undefined };
  expect(() => createApp({ apiDocs: false, routes: [unconfigured] })).toThrow(
    /anonymous/,
  );
});
