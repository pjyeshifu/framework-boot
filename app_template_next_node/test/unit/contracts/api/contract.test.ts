import { expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { defineApiContract } from '../../../../src/contracts/api/contract.js';

// 测试方法：通过公共函数声明无入参接口，使用返回的 output 及自动生成的 responseSchema 解析数据。
// 验证点：
// 1. 情况：省略 input。预期结果：契约保持无入参，路径字面量类型和业务输出类型准确。
// 2. 情况：响应含合法数据或非法业务字段。预期结果：复用同一 output 约束，合法值通过，非法值拒绝。
// 3. 情况：应用码错误或包装字段缺失。预期结果：完整响应校验失败。
it('省略入参时保留业务输出类型并自动生成成功响应契约', () => {
  const api = defineApiContract({
    path: '/api/v1/result',
    output: z.object({ count: z.number().int().min(0) }),
  });
  expect(api).not.toHaveProperty('input');
  expectTypeOf(api.path).toEqualTypeOf<'/api/v1/result'>();
  expectTypeOf<z.output<typeof api.output>>().toEqualTypeOf<{
    count: number;
  }>();
  expectTypeOf<z.output<typeof api.responseSchema>>().toEqualTypeOf<{
    code: 'OK';
    message: string;
    data: { count: number };
    trace_id: string | null;
  }>();
  const response = {
    code: 'OK',
    message: '成功',
    data: { count: 2 },
    trace_id: null,
  };
  expect(api.output.parse(response.data)).toEqual({ count: 2 });
  expect(api.responseSchema.parse(response)).toEqual(response);
  expect(
    api.responseSchema.safeParse({ ...response, data: { count: -1 } }).success,
  ).toBe(false);
  expect(
    api.responseSchema.safeParse({ ...response, code: 'ERROR' }).success,
  ).toBe(false);
  expect(
    api.responseSchema.safeParse({ code: 'OK', data: { count: 2 } }).success,
  ).toBe(false);
});

// 测试方法：集中声明带转换的三类入参及数字业务输出，解析入参后用公开输出和完整响应 Schema 验证结果。
// 验证点：
// 1. 情况：body、params、query 均有声明。预期结果：具体 Schema 和字段类型保留，各自按声明完成转换。
// 2. 情况：业务输出为公开数字。预期结果：output 与完整 responseSchema 均接受实际发送的数据，推导类型为数字。
it('保留三类入参的具体类型并从公开业务输出派生响应', () => {
  const api = defineApiContract({
    path: '/api/v1/examples/:id',
    input: {
      body: z.strictObject({ name: z.string().trim() }),
      params: z.strictObject({
        id: z.string().regex(/^\d+$/).transform(Number),
      }),
      query: z.strictObject({
        enabled: z
          .enum(['true', 'false'])
          .transform((value) => value === 'true'),
      }),
    },
    output: z.number().int(),
  });
  expectTypeOf<z.output<typeof api.input.body>>().toEqualTypeOf<{
    name: string;
  }>();
  expectTypeOf<z.output<typeof api.input.params>>().toEqualTypeOf<{
    id: number;
  }>();
  expectTypeOf<z.output<typeof api.input.query>>().toEqualTypeOf<{
    enabled: boolean;
  }>();
  expectTypeOf<z.input<typeof api.output>>().toEqualTypeOf<number>();
  expectTypeOf<z.output<typeof api.output>>().toEqualTypeOf<number>();
  expectTypeOf<
    z.input<typeof api.responseSchema>['data']
  >().toEqualTypeOf<number>();
  expectTypeOf<
    z.output<typeof api.responseSchema>['data']
  >().toEqualTypeOf<number>();
  expect(api.input.body.parse({ name: ' example ' })).toEqual({
    name: 'example',
  });
  expect(api.input.params.parse({ id: '42' })).toEqual({ id: 42 });
  expect(api.input.query.parse({ enabled: 'false' })).toEqual({
    enabled: false,
  });
  expect(api.output.parse(42)).toBe(42);
  expect(
    api.responseSchema.parse({
      code: 'OK',
      message: '成功',
      data: 42,
      trace_id: null,
    }).data,
  ).toBe(42);
});

// 测试方法：在公共契约声明中使用字符串转数字的出参 Schema，由 TypeScript 校验声明约束。
// 验证点：
// 1. 情况：出参转换改变传输数据类型。预期结果：类型检查拒绝声明，避免前后端重复解析使用不兼容类型。
it('拒绝改变公开数据类型的出参转换', () => {
  defineApiContract({
    path: '/api/v1/invalid-output',
    // @ts-expect-error 出参必须描述处理器实际返回并在线上传输的数据类型。
    output: z.string().transform(Number),
  });
});
