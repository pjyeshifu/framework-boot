import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { BusinessError } from '../../../../src/backend/api/errors.js';
import { createApp } from '../../../../src/backend/server/app.js';
import { defineApiContract } from '../../../../src/contracts/api/contract.js';
import { listen } from '../../../support/backend/http.js';

let http: Awaited<ReturnType<typeof listen>>;
const handle = vi.fn(async () => ({ name: 'example' }));
const parsedHandle = vi.fn((input: unknown) => input);
const batchHandle = vi.fn(() => null);
const exampleApi = defineApiContract({
  path: '/api/v1/examples/:id',
  input: {
    body: z.strictObject({ name: z.string().trim().min(1) }),
    params: z.strictObject({
      id: z
        .string()
        .regex(/^[1-9]\d*$/)
        .transform(Number),
    }),
    query: z.strictObject({
      page: z
        .string()
        .regex(/^[1-9]\d*$/)
        .transform(Number),
      enabled: z.enum(['true', 'false']).transform((value) => value === 'true'),
    }),
  },
  output: z.object({
    body: z.object({ name: z.string() }),
    params: z.object({ id: z.number().int() }),
    query: z.object({ page: z.number().int(), enabled: z.boolean() }),
  }),
});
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
    ...exampleApi,
    method: 'post',
    anonymous: true,
    handle: parsedHandle,
  },
  {
    method: 'post',
    path: '/api/v1/batches',
    anonymous: true,
    input: {
      body: z.strictObject({
        items: z.array(z.strictObject({ quantity: z.number().int().min(1) })),
      }),
    },
    output: z.null(),
    handle: batchHandle,
  },
  {
    method: 'post',
    path: '/api/v1/accepted',
    anonymous: true,
    successStatus: 202,
    output: z.object({ accepted: z.boolean() }),
    handle: () => ({ accepted: true }),
  },
  {
    method: 'get',
    path: '/api/v1/invalid-error-details',
    anonymous: true,
    output: z.null(),
    handle: () => {
      throw new BusinessError('VALIDATION_ERROR', {
        details: [{ path: ['body', 'name'], message: 123 }],
        privateValue: 'private-error-value',
      });
    },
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
  handle.mockReset().mockResolvedValue({ name: 'example' });
  parsedHandle.mockReset().mockImplementation((input: unknown) => input);
  batchHandle.mockReset().mockReturnValue(null);
  http = await listen(
    createApp({ bodyMaxSizeBytes: 65536, apiDocs: true, routes }),
  );
});
afterEach(async () => {
  await http?.close();
});

// 测试方法：通过真实 HTTP 向显式配置 32 字节上限的应用发送合法及超限 JSON。
// 验证点：
// 1. 情况：请求未超限。预期结果：正常创建。
// 2. 情况：请求超限。预期结果：返回 HTTP 413 及 PAYLOAD_TOO_LARGE，不调用处理器。
it('请求体限制采用传入配置而非固定阈值', async () => {
  await http.close();
  http = await listen(
    createApp({ apiDocs: false, bodyMaxSizeBytes: 32, routes }),
  );
  const accepted = await fetch(http.origin + '/api/v1/examples', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'ok' }),
  });
  expect(accepted.status).toBe(201);
  handle.mockClear();
  const rejected = await fetch(http.origin + '/api/v1/examples', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'a'.repeat(40) }),
  });
  expect(rejected.status).toBe(413);
  expect(await rejected.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  expect(handle).not.toHaveBeenCalled();
});

// 测试方法：向真实应用发送伪造代理头，由处理器读取 Express 的连接属性。
// 验证点：
// 1. 情况：直接HTTP请求声明另一客户端IP和HTTPS。预期结果：仍识别直连地址及HTTP，代理信任关闭。
it('不信任未经声明的代理转发头', async () => {
  const app = createApp({
    bodyMaxSizeBytes: 65536,
    apiDocs: false,
    requestLog: (request, response) =>
      response.json({ ip: request.ip, protocol: request.protocol }),
  });
  expect(app.get('trust proxy')).toBe(false);
  await http.close();
  http = await listen(app);
  const response = await fetch(http.origin, {
    headers: {
      'x-forwarded-for': '203.0.113.10',
      'x-forwarded-proto': 'https',
    },
  });
  expect(await response.json()).toEqual({ ip: '127.0.0.1', protocol: 'http' });
});

// 测试方法：向真实 HTTP 服务提交符合契约的创建请求，再执行删除请求。
// 验证点：
// 1. 情况：合法创建。预期结果：返回 201 和新资源的 Location。
// 2. 情况：创建成功响应。预期结果：信封包含 OK、成功文案、数据和 null trace_id。
// 3. 情况：删除成功。预期结果：返回 204 且响应体为空。
// 4. 情况：处理器返回额外内部字段。预期结果：最终响应仅包含出参契约字段，处理器收到已校验的 body。
// 5. 情况：应用返回 HTTP 响应。预期结果：不包含 X-Powered-By 响应头。
it('按共享契约返回创建成功信封和空删除响应', async () => {
  const internalData = { name: 'example', privateValue: 'private-output' };
  handle.mockResolvedValueOnce(internalData);
  const reply = await fetch(http.origin + '/api/v1/examples', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"name":"example"}',
  });
  expect(reply.status).toBe(201);
  expect(reply.headers.has('x-powered-by')).toBe(false);
  expect(reply.headers.get('location')).toBe('/api/v1/examples/example');
  expect(await reply.json()).toEqual({
    code: 'OK',
    message: '成功',
    data: { name: 'example' },
    trace_id: null,
  });
  expect(handle).toHaveBeenCalledExactlyOnceWith({ body: { name: 'example' } });
  const empty = await fetch(http.origin + '/api/v1/examples', {
    method: 'DELETE',
  });
  expect(empty.status).toBe(204);
  expect(await empty.text()).toBe('');
});

// 测试方法：通过真实 HTTP 提交带空白的名称、数字路径参数及数字和布尔查询参数，处理器原样返回解析输入。
// 验证点：
// 1. 情况：enabled 分别为 true 和 false 文本。预期结果：200 成功信封中的值为对应布尔值，数字和名称也已转换。
// 2. 情况：所有来源校验成功。预期结果：处理器恰执行一次，收到包含 body、params 和 query 的完整解析结果。
it.each([
  ['true', true],
  ['false', false],
] as const)(
  '将已解析的三类输入交给处理器，正确转换布尔值 %s',
  async (text, enabled) => {
    const response = await fetch(
      http.origin + '/api/v1/examples/42?page=2&enabled=' + text,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '  example  ' }),
      },
    );
    const expected = {
      body: { name: 'example' },
      params: { id: 42 },
      query: { page: 2, enabled },
    };
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      code: 'OK',
      message: '成功',
      data: expected,
      trace_id: null,
    });
    expect(parsedHandle).toHaveBeenCalledExactlyOnceWith(expected);
  },
);

// 测试方法：通过真实 HTTP 参数化发送非法路径值、数字查询值、布尔查询值、重复查询值及未知查询字段。
// 验证点：
// 1. 情况：任一参数不符合声明。预期结果：返回 400/VALIDATION_ERROR，详情仅含对应来源路径和公开消息，trace_id 为 null。
// 2. 情况：请求在参数校验处被拒绝。预期结果：处理器不执行，响应不回显非法输入或原始查询。
it.each([
  [
    '/api/v1/examples/private-path?page=2&enabled=true',
    ['params', 'id'],
    '字段值不符合要求',
  ],
  [
    '/api/v1/examples/42?page=private-page&enabled=true',
    ['query', 'page'],
    '字段值不符合要求',
  ],
  [
    '/api/v1/examples/42?page=2&enabled=private-flag',
    ['query', 'enabled'],
    '字段值不符合要求',
  ],
  [
    '/api/v1/examples/42?page=2&page=3&enabled=true',
    ['query', 'page'],
    '字段类型不符或缺失',
  ],
  [
    '/api/v1/examples/42?page=2&enabled=true&private-extra=value',
    ['query'],
    '字段值不符合要求',
  ],
] as const)('拒绝无效路径或查询参数：%s', async (path, fieldPath, message) => {
  const response = await fetch(http.origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'example' }),
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    code: 'VALIDATION_ERROR',
    message: '请求参数无效',
    data: { details: [{ path: fieldPath, message }] },
    trace_id: null,
  });
  expect(parsedHandle).not.toHaveBeenCalled();
});

// 测试方法：通过真实 HTTP 参数化提交名称为空、缺失、类型错误、未知字段及语法损坏的 JSON 请求。
// 验证点：
// 1. 情况：五种非法输入。预期结果：均返回完整的 400/VALIDATION_ERROR 信封，trace_id 为 null，不回显输入。
// 2. 情况：名称为空、缺失或类型错误。预期结果：详情定位 body.name，区分字段值和字段类型的公开消息。
// 3. 情况：未知字段或 JSON 语法错误。预期结果：详情定位 body，分别说明字段值要求或 JSON 格式错误。
// 4. 情况：上述无效请求。预期结果：业务处理器不执行。
it.each([
  ['空名称', '{"name":""}', ['body', 'name'], '字段值不符合要求'],
  ['缺少名称', '{}', ['body', 'name'], '字段类型不符或缺失'],
  ['名称类型错误', '{"name":42}', ['body', 'name'], '字段类型不符或缺失'],
  [
    '未知字段',
    '{"name":"example","private":"private-input"}',
    ['body'],
    '字段值不符合要求',
  ],
  ['损坏 JSON', '{', ['body'], 'JSON 格式无效'],
] as const)(
  '在业务处理前拒绝%s并返回公开详情',
  async (_label, body, path, message) => {
    const reply = await fetch(http.origin + '/api/v1/examples', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(reply.status).toBe(400);
    expect(await reply.json()).toEqual({
      code: 'VALIDATION_ERROR',
      message: '请求参数无效',
      data: { details: [{ path, message }] },
      trace_id: null,
    });
    expect(handle).not.toHaveBeenCalled();
  },
);

// 测试方法：向声明嵌套数组契约的真实 HTTP 路由提交数量为零或字符串的第一项。
// 验证点：
// 1. 情况：数组内字段值或类型错误。预期结果：返回 400/VALIDATION_ERROR，路径包含 body、items、数字索引和 quantity。
// 2. 情况：错误详情返回客户端。预期结果：仅包含公开消息和路径，信封字段完整，处理器不执行且不回显非法值。
it.each([
  [0, '字段值不符合要求'],
  ['private-quantity', '字段类型不符或缺失'],
] as const)(
  '嵌套数组数量为 %s 时保留数字索引的错误路径',
  async (quantity, message) => {
    const response = await fetch(http.origin + '/api/v1/batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ quantity }] }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      code: 'VALIDATION_ERROR',
      message: '请求参数无效',
      data: { details: [{ path: ['body', 'items', 0, 'quantity'], message }] },
      trace_id: null,
    });
    expect(batchHandle).not.toHaveBeenCalled();
  },
);

// 测试方法：通过真实 HTTP 调用声明 successStatus 为 202 的路由。
// 验证点：
// 1. 情况：处理器接受请求。预期结果：返回 HTTP 202，媒体类型为 JSON，信封含 OK、成功、accepted 数据及 null trace_id。
it('按路由声明返回 202 和完整成功信封', async () => {
  const response = await fetch(http.origin + '/api/v1/accepted', {
    method: 'POST',
  });
  expect(response.status).toBe(202);
  expect(response.headers.get('content-type')).toMatch(/^application\/json\b/);
  expect(await response.json()).toEqual({
    code: 'OK',
    message: '成功',
    data: { accepted: true },
    trace_id: null,
  });
});

// 测试方法：真实 HTTP 路由抛出携带非法校验详情及内部字段的 BusinessError，由统一错误边界生成响应。
// 验证点：
// 1. 情况：校验详情不符合公开契约。预期结果：仍返回 400/VALIDATION_ERROR，以空 details 兜底。
// 2. 情况：异常附带内部内容。预期结果：完整响应只含约定字段和通用文案，非法详情及内部内容不公开。
it('非法业务校验详情使用空列表兜底且不泄漏内部内容', async () => {
  const response = await fetch(http.origin + '/api/v1/invalid-error-details');
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    code: 'VALIDATION_ERROR',
    message: '请求参数无效',
    data: { details: [] },
    trace_id: null,
  });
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
// 2. 情况：读取生成的契约。预期结果：包含动态路径、path/query 参数及请求体，类型按传输输入声明。
// 3. 情况：读取成功响应定义。预期结果：200/201/202 的 JSON 包装及数据结构对应运行响应，201 含 Location，204 无 content。
// 4. 情况：读取失败响应定义。预期结果：400 含 details 契约，413/415/500 含统一包装且 data 允许 null。
// 5. 情况：读取页面及脚本。预期结果：页面含 Swagger UI，初始化脚本引用同一契约地址。
// 6. 情况：文档关闭。预期结果：契约、页面及静态样式均返回 404。
it('从路由生成一致的 OpenAPI，并统一控制文档入口开关', async () => {
  const spec = await fetch(http.origin + '/api/openapi.json');
  expect(spec.status).toBe(200);
  const document: unknown = await spec.json();
  expect(document).toMatchObject({
    openapi: '3.0.3',
    paths: {
      '/api/v1/examples': {
        post: {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  additionalProperties: false,
                  properties: { name: { type: 'string', minLength: 1 } },
                },
              },
            },
          },
          responses: {
            '201': { headers: { Location: { schema: { type: 'string' } } } },
          },
        },
        delete: { responses: { '204': { description: '成功' } } },
      },
      '/api/v1/examples/{id}': {
        post: {
          parameters: expect.arrayContaining([
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[1-9]\\d*$' },
            },
            {
              name: 'page',
              in: 'query',
              required: true,
              schema: { type: 'string', pattern: '^[1-9]\\d*$' },
            },
            {
              name: 'enabled',
              in: 'query',
              required: true,
              schema: { type: 'string', enum: ['true', 'false'] },
            },
          ]),
        },
      },
    },
  });
  expect(document).not.toHaveProperty(['paths', '/api/v1/examples/:id']);
  expect(document).not.toHaveProperty([
    'paths',
    '/api/v1/examples',
    'delete',
    'responses',
    '204',
    'content',
  ]);
  const responseCases = [
    [
      '/api/v1/examples',
      '201',
      {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' } },
      },
    ],
    [
      '/api/v1/examples/{id}',
      '200',
      {
        type: 'object',
        required: ['body', 'params', 'query'],
        properties: {
          body: { properties: { name: { type: 'string' } } },
          params: { properties: { id: { type: 'integer' } } },
          query: {
            properties: {
              page: { type: 'integer' },
              enabled: { type: 'boolean' },
            },
          },
        },
      },
    ],
    [
      '/api/v1/accepted',
      '202',
      {
        type: 'object',
        required: ['accepted'],
        properties: { accepted: { type: 'boolean' } },
      },
    ],
    [
      '/api/v1/examples',
      '400',
      {
        type: 'object',
        required: ['details'],
        properties: {
          details: {
            type: 'array',
            items: {
              required: ['path', 'message'],
              properties: {
                path: { type: 'array' },
                message: { type: 'string' },
              },
            },
          },
        },
      },
    ],
    ...['413', '415', '500'].map(
      (status) => ['/api/v1/examples', status, { nullable: true }] as const,
    ),
  ] as const;
  for (const [path, status, data] of responseCases) {
    expect(document).toMatchObject({
      paths: {
        [path]: {
          post: {
            responses: {
              [status]: {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['code', 'message', 'data', 'trace_id'],
                      properties: {
                        code: { type: 'string' },
                        message: { type: 'string' },
                        trace_id: { type: 'string', nullable: true },
                        data,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
  }
  const ui = await fetch(http.origin + '/api/docs');
  expect(ui.status).toBe(200);
  expect(await ui.text()).toContain('Swagger UI');
  const initializer = await fetch(http.origin + '/api/docs/swagger-ui-init.js');
  expect(initializer.status).toBe(200);
  expect(await initializer.text()).toContain('/api/openapi.json');
  const disabled = await listen(
    createApp({ bodyMaxSizeBytes: 65536, apiDocs: false, routes }),
  );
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
  expect(() =>
    createApp({
      bodyMaxSizeBytes: 65536,
      apiDocs: false,
      routes: [unconfigured],
    }),
  ).toThrow(/anonymous/);
});
