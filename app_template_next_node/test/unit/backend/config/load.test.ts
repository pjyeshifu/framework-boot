import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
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
const mountedHostYaml = yaml.replace(
  '"${SERVICE_HOST}"',
  '{ env: SERVICE_HOST, fileEnv: SERVICE_HOST_FILE }',
);

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'web-config-'));
  await writeFile(join(directory, 'test.yaml'), yaml);
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

// 测试方法：从临时目录加载 test 配置，传入被引用的变量和未被引用的 LOG_LEVEL。
// 验证点：
// 1. 情况：引用合法变量。预期结果：主机取指定值，端口为数字，文档开关为布尔值。
// 2. 情况：传入未引用的 LOG_LEVEL。预期结果：日志级别仍为 info。
// 3. 情况：加载成功。预期结果：配置含 server 对象，根对象和 server 对象均冻结。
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
// 验证点：
// 1. 情况：目录变量含多行及特殊字符。预期结果：作为文本原样保留。
// 2. 情况：同一配置包含端口变量。预期结果：端口仍转换为数字 3400。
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
// 验证点：
// 1. 情况：仅提供文件来源。预期结果：去除末尾换行，主机为 localhost。
// 2. 情况：两种来源同时提供。预期结果：拒绝加载并指出 server.host 冲突。
it('加载挂载文件中的值，拒绝同一字段的来源冲突', async () => {
  const mount = join(directory, 'host.txt');
  await writeFile(mount, 'localhost\n');
  await writeFile(join(directory, 'test.yaml'), mountedHostYaml);
  const fileEnv = { ...env, SERVICE_HOST: undefined, SERVICE_HOST_FILE: mount };
  await expect(loadConfig(directory, fileEnv)).resolves.toMatchObject({
    server: { host: 'localhost' },
  });
  await expect(
    loadConfig(directory, { ...fileEnv, SERVICE_HOST: 'do-not-print' }),
  ).rejects.toThrow(/server\.host.*冲突/);
});

// 测试方法：分别加载非法及缺失端口、非法主机、未知环境、缺失环境文件和损坏的 YAML。
// 验证点：
// 1. 情况：端口非法。预期结果：拒绝加载，指出 server.port 且不回显输入。
// 2. 情况：端口缺失。预期结果：拒绝加载并报告字段缺失。
// 3. 情况：主机非法。预期结果：拒绝加载并指出 server.host。
// 4. 情况：环境未知。预期结果：拒绝加载并指出 APP_ENV。
// 5. 情况：环境文件缺失。预期结果：拒绝加载并指出 production.yaml。
// 6. 情况：YAML 损坏。预期结果：拒绝加载并指出 test.yaml 及 YAML 格式问题。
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

// 测试方法：通过 loadConfig 加载引用端口变量的临时配置，参数化传入端口上下界文本。
// 验证点：
// 1. 情况：端口为合法下界 1 或上界 65535。预期结果：加载成功并转换为对应数字。
it.each([
  ['1', 1],
  ['65535', 65535],
] as const)('接受合法端口边界 %s 并转换为数字', async (port, expected) => {
  await expect(
    loadConfig(directory, { ...env, HTTP_PORT: port }),
  ).resolves.toMatchObject({ server: { port: expected } });
});

// 测试方法：通过 loadConfig 参数化加载低于下界、高于上界及小数端口的临时配置。
// 验证点：
// 1. 情况：端口为 0、65536 或 3400.5。预期结果：拒绝加载并指出 server.port。
it.each(['0', '65536', '3400.5'])('拒绝越界或小数端口 %s', async (port) => {
  await expect(
    loadConfig(directory, { ...env, HTTP_PORT: port }),
  ).rejects.toThrow(/配置无效.*server\.port/);
});

// 测试方法：通过 loadConfig 加载文档开关引用环境变量的临时配置，传入文本 true。
// 验证点：
// 1. 情况：开关变量为 true 文本。预期结果：加载成功，enabled 转换为布尔值 true。
it('将 true 文本转换为布尔开关', async () => {
  await expect(
    loadConfig(directory, { ...env, DOCS_ENABLED: 'true' }),
  ).resolves.toMatchObject({ apiDocs: { enabled: true } });
});

// 测试方法：通过 loadConfig 加载文档开关引用环境变量的临时配置，传入非法文本 yes。
// 验证点：
// 1. 情况：开关使用不受支持的文本。预期结果：拒绝加载并指出 apiDocs.enabled。
it('拒绝将 yes 等非法文本作为布尔开关', async () => {
  await expect(
    loadConfig(directory, { ...env, DOCS_ENABLED: 'yes' }),
  ).rejects.toThrow(/配置无效.*apiDocs\.enabled/);
});

// 测试方法：将主机声明为支持环境变量和挂载文件，通过 loadConfig 仅提供环境变量来源。
// 验证点：
// 1. 情况：只提供声明的环境值。预期结果：加载成功，主机使用该值且不要求挂载文件。
it('外部值声明仅提供环境来源时加载成功', async () => {
  await writeFile(join(directory, 'test.yaml'), mountedHostYaml);
  await expect(
    loadConfig(directory, {
      ...env,
      SERVICE_HOST: 'direct-host.example',
      SERVICE_HOST_FILE: undefined,
    }),
  ).resolves.toMatchObject({ server: { host: 'direct-host.example' } });
});

// 测试方法：主机声明支持两种外部来源，参数化通过 loadConfig 测试都未提供及挂载文件不存在。
// 验证点：
// 1. 情况：两种来源均缺失。预期结果：拒绝加载，错误仅包含 server.host 和外部值缺失原因。
// 2. 情况：仅提供不存在的挂载文件路径。预期结果：拒绝加载，错误仅包含 server.host 和无法读取原因，不回显路径。
it.each([
  ['未提供任何来源', undefined, /^server\.host：外部值缺失$/],
  ['挂载文件不存在', 'missing-secret-file', /^server\.host：无法读取文件$/],
] as const)('拒绝无效的外部值来源：%s', async (_label, filename, expected) => {
  await writeFile(join(directory, 'test.yaml'), mountedHostYaml);
  await expect(
    loadConfig(directory, {
      ...env,
      SERVICE_HOST: undefined,
      SERVICE_HOST_FILE: filename ? join(directory, filename) : undefined,
    }),
  ).rejects.toThrow(expected);
});

// 测试方法：通过 YAML 文档接口移除必需分组或加入拼错的字段，连同空 YAML 一起交给 loadConfig。
// 验证点：
// 1. 情况：YAML 为空。预期结果：拒绝加载，指出根配置。
// 2. 情况：缺少 apiDocs 分组。预期结果：拒绝加载，指出 apiDocs。
// 3. 情况：logging 中出现 retentionDayz 拼写。预期结果：拒绝未知字段，指出 logging，避免忽略错误配置。
it('拒绝空配置、必需分组缺失和字段拼写错误', async () => {
  const missing = parseDocument(yaml);
  missing.delete('apiDocs');
  const misspelled = parseDocument(yaml);
  misspelled.setIn(['logging', 'retentionDayz'], 7);
  const cases = [
    ['', /配置无效.*根配置/],
    [missing.toString(), /配置无效.*apiDocs/],
    [misspelled.toString(), /配置无效.*logging \(unrecognized_keys\)/],
  ] as const;
  for (const [content, expected] of cases) {
    await writeFile(join(directory, 'test.yaml'), content);
    await expect(loadConfig(directory, env)).rejects.toThrow(expected);
  }
});
