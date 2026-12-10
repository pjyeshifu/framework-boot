import { describe, expect, it } from 'vitest';
import { summarizeError } from '../../../../src/backend/logging/error.js';

describe('summarizeError', () => {
  // 测试方法：汇总含两项异常、嵌套聚合、cause共享及循环的异常图。
  // 验证点：
  // 1. 情况：多项清理错误。预期结果：所有异常消息和原堆栈按cause优先、成员声明顺序保留。
  // 2. 情况：成员重复或指回外层。预期结果：有限终止，各异常只出现一次，输入引用不变。
  it('完整汇总聚合异常各项并去除共享和循环引用', () => {
    const first = new Error('first');
    first.stack = 'Error: first\n    at first';
    const second = new Error('second', { cause: first });
    second.stack = 'Error: second\n    at second';
    const nested = new AggregateError([second, 'terminal'], 'nested');
    nested.stack = 'AggregateError: nested';
    const outer = new AggregateError([first, nested], 'outer', {
      cause: first,
    });
    outer.stack = 'AggregateError: outer';
    nested.errors.push(outer);
    expect(summarizeError(outer)).toEqual({
      name: 'AggregateError',
      message: 'outer',
      stack: outer.stack,
      causes: [
        { name: 'Error', message: 'first', stack: first.stack },
        { name: 'AggregateError', message: 'nested', stack: nested.stack },
        { name: 'Error', message: 'second', stack: second.stack },
        { name: 'Error', message: 'terminal', stack: expect.any(String) },
      ],
    });
    expect(outer.cause).toBe(first);
    expect(nested.errors.at(-1)).toBe(outer);
  });
  // 测试方法：直接汇总带固定多行堆栈、无 cause 的 TypeError。
  // 验证点：
  // 1. 情况：普通异常。预期结果：仅返回原始 name、message、完整 stack 和空 causes。
  it('保留异常字段和完整堆栈，无 cause 时返回空数组', () => {
    const error = new TypeError('invalid input');
    error.stack = 'TypeError: invalid input\n    at input (example.ts:1:1)';

    expect(summarizeError(error)).toEqual({
      name: 'TypeError',
      message: 'invalid input',
      stack: 'TypeError: invalid input\n    at input (example.ts:1:1)',
      causes: [],
    });
  });

  // 测试方法：建立三层 Error、TypeError、RangeError 原因链，指定各层堆栈后直接汇总。
  // 验证点：
  // 1. 情况：多级 cause。预期结果：保留外层字段，causes 按由外到内顺序保留每层字段及完整堆栈。
  // 2. 情况：汇总完成。预期结果：输入异常的 cause 引用和堆栈保持不变。
  it('按顺序汇总多级 cause 且不修改原异常', () => {
    const leaf = new RangeError('leaf');
    leaf.stack = 'RangeError: leaf\n    at leaf (example.ts:1:1)';
    const middle = new TypeError('middle', { cause: leaf });
    middle.stack = 'TypeError: middle\n    at middle (example.ts:2:1)';
    const outer = new Error('outer', { cause: middle });
    outer.stack = 'Error: outer\n    at outer (example.ts:3:1)';

    expect(summarizeError(outer)).toEqual({
      name: 'Error',
      message: 'outer',
      stack: 'Error: outer\n    at outer (example.ts:3:1)',
      causes: [
        {
          name: 'TypeError',
          message: 'middle',
          stack: 'TypeError: middle\n    at middle (example.ts:2:1)',
        },
        {
          name: 'RangeError',
          message: 'leaf',
          stack: 'RangeError: leaf\n    at leaf (example.ts:1:1)',
        },
      ],
    });
    expect(outer.cause).toBe(middle);
    expect(middle.cause).toBe(leaf);
    expect(leaf.cause).toBeUndefined();
    expect(outer.stack).toBe('Error: outer\n    at outer (example.ts:3:1)');
    expect(middle.stack).toBe(
      'TypeError: middle\n    at middle (example.ts:2:1)',
    );
    expect(leaf.stack).toBe('RangeError: leaf\n    at leaf (example.ts:1:1)');
  });

  // 测试方法：分别构造自循环和双向循环 cause，再直接调用汇总函数。
  // 验证点：
  // 1. 情况：自循环。预期结果：立即终止，causes 为空，不重复加入外层异常。
  // 2. 情况：双向循环。预期结果：causes 仅包含内层异常一次，保留其字段，并在重复引用前终止。
  // 3. 情况：汇总后。预期结果：原循环引用保持不变。
  it.each(['自循环', '双向循环'] as const)(
    '%s 有限终止且不重复异常',
    (kind) => {
      const outer = new Error('outer');
      const inner = kind === '自循环' ? outer : new Error('inner');
      outer.cause = inner;
      inner.cause = outer;

      expect(summarizeError(outer).causes).toEqual(
        kind === '自循环'
          ? []
          : [{ name: 'Error', message: 'inner', stack: inner.stack }],
      );
      expect(outer.cause).toBe(inner);
      expect(inner.cause).toBe(outer);
    },
  );

  // 测试方法：分别删除外层异常或 cause 的 stack 后直接汇总。
  // 验证点：
  // 1. 情况：外层缺失堆栈。预期结果：保留 name、message，以 '-' 代替 stack，causes 为空。
  // 2. 情况：cause 缺失堆栈。预期结果：外层字段保持，cause 使用相同占位规则且不遗漏。
  it.each(['外层', 'cause'] as const)('%s 缺失堆栈时使用占位符', (position) => {
    const missing = new Error('missing stack');
    delete missing.stack;
    const outer = new Error('outer', { cause: missing });
    outer.stack = 'Error: outer';

    expect(summarizeError(position === '外层' ? missing : outer)).toEqual(
      position === '外层'
        ? { name: 'Error', message: 'missing stack', stack: '-', causes: [] }
        : {
            name: 'Error',
            message: 'outer',
            stack: 'Error: outer',
            causes: [{ name: 'Error', message: 'missing stack', stack: '-' }],
          },
    );
  });

  // 测试方法：直接传入字符串、空字符串、普通对象、null、undefined、数字和布尔值。
  // 验证点：
  // 1. 情况：字符串或空字符串。预期结果：作为 Error 消息原样保留。
  // 2. 情况：其他非 Error 值。预期结果：使用统一消息，不采信普通对象伪装的异常字段。
  // 3. 情况：所有输入。预期结果：返回 Error 名称、非空可用堆栈和空 causes。
  it.each([
    { label: '字符串', value: 'thrown text', message: 'thrown text' },
    { label: '空字符串', value: '', message: '' },
    {
      label: '普通对象',
      value: { name: 'FakeError', message: 'fake', stack: 'fake' },
      message: '非异常对象被抛出',
    },
    { label: 'null', value: null, message: '非异常对象被抛出' },
    { label: 'undefined', value: undefined, message: '非异常对象被抛出' },
    { label: '数字', value: 0, message: '非异常对象被抛出' },
    { label: '布尔值', value: false, message: '非异常对象被抛出' },
  ])('$label 输入生成统一异常摘要', ({ value, message }) => {
    const result = summarizeError(value);

    expect(result).toEqual({
      name: 'Error',
      message,
      stack: expect.any(String),
      causes: [],
    });
    expect(result.stack).toContain('\n    at ');
    if (message) expect(result.stack).toContain(`Error: ${message}\n`);
  });

  // 测试方法：分别以字符串、空字符串、普通对象、null、0 和 false 作为外层 Error 的 cause。
  // 验证点：
  // 1. 情况：非 Error cause，包括假值。预期结果：保留一个终端 cause，字符串作为消息，其余使用统一消息，不因假值丢失原因。
  // 2. 情况：汇总完成。预期结果：外层字段保持，终端 cause 有可用堆栈，原 cause 引用不变。
  it.each([
    { label: '字符串', cause: 'root text', message: 'root text' },
    { label: '空字符串', cause: '', message: '' },
    {
      label: '普通对象',
      cause: { detail: 'root' },
      message: '非异常对象被抛出',
    },
    { label: 'null', cause: null, message: '非异常对象被抛出' },
    { label: '0', cause: 0, message: '非异常对象被抛出' },
    { label: 'false', cause: false, message: '非异常对象被抛出' },
  ])('$label cause 作为终端原因保留', ({ cause, message }) => {
    const error = new Error('outer', { cause });
    error.stack = 'Error: outer';
    const result = summarizeError(error);

    expect(result).toEqual({
      name: 'Error',
      message: 'outer',
      stack: 'Error: outer',
      causes: [{ name: 'Error', message, stack: expect.any(String) }],
    });
    expect(result.causes[0].stack).toContain('\n    at ');
    if (message)
      expect(result.causes[0].stack).toContain(`Error: ${message}\n`);
    expect(error.cause).toBe(cause);
  });
});
