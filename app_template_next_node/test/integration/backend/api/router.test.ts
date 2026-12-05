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

// 测试方法：向真实 HTTP 服务提交符合契约的创建请求，再执行删除请求。
// 验证点：
// 1. 情况：合法创建。预期结果：返回 201 和新资源的 Location。
// 2. 情况：创建成功响应。预期结果：信封包含 OK、成功文案、数据和 null trace_id。
// 3. 情况：删除成功。预期结果：返回 204 且响应体为空。
it('按共享契约返回创建成功信封和空删除响应', async () => {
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

// 测试方法：通过真实 HTTP 分别提交名称为空及语法损坏的 JSON 请求。
// 验证点：
// 1. 情况：空名称或 JSON 损坏。预期结果：均返回 400、VALIDATION_ERROR 和 null trace_id。
// 2. 情况：名称为空。预期结果：错误详情定位 body.name。
// 3. 情况：JSON 语法错误。预期结果：错误详情定位 body。
// 4. 情况：上述无效请求。预期结果：均不调用业务处理器。
it('在业务处理前拒绝非法字段和损坏的 JSON', async () => {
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

// 测试方法：参数化通过真实 HTTP 提交纯文本、不支持的 JSON 字符集和超大 JSON。
// 验证点：
// 1. 情况：纯文本或不支持的字符集。预期结果：返回 415/UNSUPPORTED_MEDIA_TYPE。
// 2. 情况：超大 JSON。预期结果：返回 413/PAYLOAD_TOO_LARGE。
// 3. 情况：上述三种错误。预期结果：data 均为 null，业务处理器均不执行。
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
  '拒绝不支持的媒体类型或超大请求体（%s）',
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

// 测试方法：通过真实 HTTP 分别访问未知路由、出参非法路由和异步抛错路由。
// 验证点：
// 1. 情况：未知路由。预期结果：返回 404/NOT_FOUND。
// 2. 情况：非法出参或异步异常。预期结果：均返回 500/INTERNAL_ERROR。
// 3. 情况：上述三类错误。预期结果：data、trace_id 均为 null。
// 4. 情况：读取公开错误响应。预期结果：不包含内部异常消息。
it('统一处理未知路由、非法出参和异步异常', async () => {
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

// 测试方法：通过真实 HTTP 读取已启用的 OpenAPI、Swagger 页面及初始化脚本，再启动关闭文档的服务访问入口。
// 验证点：
// 1. 情况：文档启用。预期结果：契约、页面及初始化脚本均返回 200。
// 2. 情况：读取生成的契约。预期结果：包含创建请求体、201 的 Location、400 及删除的 204。
// 3. 情况：读取页面及脚本。预期结果：页面含 Swagger UI，初始化脚本引用同一契约地址。
// 4. 情况：文档关闭。预期结果：契约、页面及静态样式均返回 404。
it('从路由生成一致的 OpenAPI，并统一控制文档入口开关', async () => {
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

// 测试方法：移除路由的显式匿名访问声明后创建应用。
// 验证点：
// 1. 情况：未配置 anonymous。预期结果：初始化立即失败，错误指出 anonymous。
it('拒绝注册未显式声明匿名访问的路由', () => {
  const unconfigured = { ...routes[0], anonymous: undefined };
  expect(() => createApp({ apiDocs: false, routes: [unconfigured] })).toThrow(
    /anonymous/,
  );
});
