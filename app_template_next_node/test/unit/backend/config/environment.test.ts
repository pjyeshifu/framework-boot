import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadEnvironment } from '../../../../src/backend/config/environment.js';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'environment-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

// 测试方法：分别在环境文件及进程快照提供驱动自行读取的变量。
// 验证点：
// 1. 情况：存在未声明驱动变量。预期结果：加载失败并仅说明变量名，不输出其值。
it.each([
  'PGSSLMODE',
  'PGSSLNEGOTIATION',
  'PGAPPNAME',
  'PGREPLICATION',
  'PGBINARY',
  'PGCLIENT_ENCODING',
  'NODE_PG_FORCE_NATIVE',
])('拒绝隐含驱动环境入口 %s', async (name) => {
  const path = join(directory, '.env');
  await writeFile(path, `${name}=private-driver-value\n`);
  await expect(loadEnvironment(path, {})).rejects.toThrow(name);
  await writeFile(path, '');
  await expect(
    loadEnvironment(path, { [name]: 'private-driver-value' }),
  ).rejects.toThrow(name);
  await expect(
    loadEnvironment(path, { [name]: 'private-driver-value' }),
  ).rejects.not.toThrow('private-driver-value');
});

// 测试方法：在临时.env中设置环境名、带特殊字符密码、重复来源及变量引用，传入独立进程环境快照。
// 验证点：
// 1. 情况：文件补充缺失变量。预期结果：密码和引用文本原样保留，使用文件环境名，未修改传入对象。
// 2. 情况：进程环境提供同名值或空字符串。预期结果：两者均优先，不被文件覆盖。
it('环境文件补充缺失变量，已有环境优先且不递归插值', async () => {
  const path = join(directory, '.env');
  await writeFile(
    path,
    "APP_ENV=test\nPASSWORD='a@:/?#%$ \\\"'\nEXISTING=file\nEMPTY=file\nREFERENCE='${PASSWORD}'\n",
  );
  const env = { EXISTING: 'process', EMPTY: '', PASSWORD: undefined };
  const loaded = await loadEnvironment(path, env);
  expect(loaded).toMatchObject({
    APP_ENV: 'test',
    PASSWORD: 'a@:/?#%$ \\"',
    EXISTING: 'process',
    EMPTY: '',
    REFERENCE: '${PASSWORD}',
  });
  expect(env).toEqual({ EXISTING: 'process', EMPTY: '', PASSWORD: undefined });
});

// 测试方法：指定不存在文件及目录作为.env来源。
// 验证点：
// 1. 情况：文件不存在。预期结果：使用已有环境快照，不报错且不修改原对象。
// 2. 情况：路径是目录。预期结果：明确读取失败，不回显文件内容。
it('只忽略不存在的可选文件，其他读取错误明确失败', async () => {
  const env = { APP_ENV: 'test' };
  const loaded = await loadEnvironment(join(directory, 'missing'), env);
  expect(loaded).toEqual(env);
  expect(loaded).not.toBe(env);
  await expect(loadEnvironment(directory, env)).rejects.toThrow(
    '环境文件读取失败',
  );
});
