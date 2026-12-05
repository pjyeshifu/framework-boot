import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadConfig } from '../../../../src/backend/config/index.js';

let directory: string;
const yaml = [
  'server:',
  '  host: "${SERVICE_HOST}"',
  '  port: "${HTTP_PORT}"',
  '  shutdownTimeoutMs: 1000',
  'logging:',
  '  directory: logs',
  '  level: info',
  '  maxSizeBytes: 1048576',
  '  retentionDays: 7',
  'apiDocs:',
  '  enabled: "${DOCS_ENABLED}"',
].join('\n');
const env = {
  APP_ENV: 'test',
  SERVICE_HOST: '127.0.0.1',
  HTTP_PORT: '3400',
  DOCS_ENABLED: 'false',
};

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'web-config-'));
  await writeFile(join(directory, 'test.yaml'), yaml);
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

// 测试方法：从临时目录加载 test 配置，传入被引用的变量和未被引用的 LOG_LEVEL。
// 验证点：1. 合法变量转换为指定主机、数字端口和布尔文档开关。2. 未引用的 LOG_LEVEL 不覆盖 info。
// 3. 返回配置含 server 对象，根对象和 server 对象均冻结。
it('按环境加载配置并转换引用值，忽略未声明的覆盖', async () => {
  const config = await loadConfig(directory, { ...env, LOG_LEVEL: 'error' });
  expect(config).toMatchObject({
    server: { host: '127.0.0.1', port: 3400 },
    logging: { level: 'info' },
    apiDocs: { enabled: false },
  });
  expect(config).toEqual(
    expect.objectContaining({ server: expect.any(Object) }),
  );
  expect(Object.isFrozen(config)).toBe(true);
  expect(Object.isFrozen(Reflect.get(Object(config), 'server'))).toBe(true);
});

// 测试方法：将日志目录声明为环境变量，注入包含换行、井号和冒号的文本后加载配置。
// 验证点：1. 多行外部值作为目录文本原样保留。2. 特殊字符不影响端口转换，端口仍为数字 3400。
it('在 YAML 解析后注入多行文本，保持其他配置有效', async () => {
  await writeFile(
    join(directory, 'test.yaml'),
    yaml.replace('directory: logs', 'directory: "${LOG_DIR}"'),
  );
  const config = await loadConfig(directory, {
    ...env,
    LOG_DIR: 'logs # one\nfolder: two',
  });
  expect(config).toMatchObject({
    logging: { directory: 'logs # one\nfolder: two' },
    server: { port: 3400 },
  });
});

// 测试方法：将主机声明为支持环境变量和挂载文件，先仅提供带末尾换行的文件，再同时提供两种来源。
// 验证点：1. 仅文件来源时去除末尾换行，主机为 localhost。2. 两种来源冲突时拒绝加载并指出 server.host。
it('加载挂载文件中的值，拒绝同一字段的来源冲突', async () => {
  const mount = join(directory, 'host.txt');
  await writeFile(mount, 'localhost\n');
  await writeFile(
    join(directory, 'test.yaml'),
    yaml.replace(
      '"${SERVICE_HOST}"',
      '{ env: SERVICE_HOST, fileEnv: SERVICE_HOST_FILE }',
    ),
  );
  const fileEnv = { ...env, SERVICE_HOST: undefined, SERVICE_HOST_FILE: mount };
  await expect(loadConfig(directory, fileEnv)).resolves.toMatchObject({
    server: { host: 'localhost' },
  });
  await expect(
    loadConfig(directory, { ...fileEnv, SERVICE_HOST: 'do-not-print' }),
  ).rejects.toThrow(/server\.host.*冲突/);
});

// 测试方法：分别加载非法及缺失端口、非法主机、未知环境、缺失环境文件和损坏的 YAML。
// 验证点：1. 非法端口拒绝加载，指出 server.port 且不回显输入。2. 缺失端口明确报告字段缺失。
// 3. 非法主机指出 server.host。4. 未知环境指出 APP_ENV。5. 缺失文件指出 production.yaml。
// 6. 损坏的 YAML 指出 test.yaml 及格式问题，以上情况均拒绝加载。
it('拒绝非法或缺失的配置，报告位置并避免回显非法端口', async () => {
  await expect(
    loadConfig(directory, { ...env, HTTP_PORT: 'do-not-print' }),
  ).rejects.toThrow(/^配置无效.*server\.port(?!.*do-not-print)/);
  await expect(
    loadConfig(directory, { ...env, HTTP_PORT: undefined }),
  ).rejects.toThrow(/server\.port.*缺失/);
  await expect(
    loadConfig(directory, { ...env, SERVICE_HOST: 'host/name' }),
  ).rejects.toThrow(/server\.host/);
  await expect(
    loadConfig(directory, { ...env, APP_ENV: 'unknown' }),
  ).rejects.toThrow(/APP_ENV/);
  await expect(
    loadConfig(directory, { ...env, APP_ENV: 'production' }),
  ).rejects.toThrow(/production\.yaml/);
  await writeFile(join(directory, 'test.yaml'), 'port: [do-not-print');
  await expect(loadConfig(directory, env)).rejects.toThrow(/test\.yaml.*YAML/);
});
