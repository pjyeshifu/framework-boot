import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import {
  loadConfig,
  loadConfigFile,
} from '../../../../src/backend/config/index.js';

let directory: string;
const source = {
  type: 'postgres',
  host: '127.0.0.1',
  port: 5432,
  database: 'example',
  user: 'test',
  password: 'unused',
  defaultSchema: 'example',
  migration: {
    schema: 'app_migrations',
    table: 'schema_migrations',
    statementTimeoutMs: 5000,
  },
  maxConnections: 2,
  connectionTimeoutMs: 500,
  idleTimeoutMs: 1000,
  statementTimeoutMs: 1000,
};
const logging = {
  directory: 'logs',
  level: 'info',
  maxSizeBytes: 1048576,
  retentionDays: 7,
};
const document = {
  databases: { primary: source },
  server: {
    host: '${SERVICE_HOST}',
    port: '${HTTP_PORT}',
    shutdownTimeoutMs: 1000,
  },
  logging,
  api: { bodyMaxSizeBytes: 65536 },
  apiDocs: { enabled: '${DOCS_ENABLED}' },
};
const env = {
  APP_ENV: 'test',
  SERVICE_HOST: '127.0.0.1',
  HTTP_PORT: '3400',
  DOCS_ENABLED: 'false',
};

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'web-config-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('按环境加载', () => {
  beforeEach(async () => {
    await writeFile(join(directory, 'test.yaml'), stringify(document));
  });

  // 测试方法：加载test环境配置，提供被引用变量及未引用的LOG_LEVEL。
  // 验证点：
  // 1. 情况：引用值合法。预期结果：主机取指定值，端口和开关转换为数字与布尔值。
  // 2. 情况：存在未引用变量。预期结果：日志级别保持info，返回配置及server组冻结。
  it('转换引用值且忽略未声明的覆盖', async () => {
    const config = await loadConfig(directory, { ...env, LOG_LEVEL: 'error' });
    expect(config).toMatchObject({
      server: { host: '127.0.0.1', port: 3400 },
      logging: { level: 'info' },
      api: { bodyMaxSizeBytes: 65536 },
      apiDocs: { enabled: false },
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.server)).toBe(true);
  });

  // 测试方法：对合法环境文件分别提供非法端口、缺失端口变量和非法主机。
  // 验证点：
  // 1. 情况：字段或外部引用无效。预期结果：加载失败并指出字段及原因，不回显非法端口值。
  it.each([
    [
      '非法端口',
      { ...env, HTTP_PORT: 'do-not-print' },
      /^配置无效.*server\.port(?!.*do-not-print)/,
    ],
    ['缺失端口变量', { ...env, HTTP_PORT: undefined }, /server\.port.*缺失/],
    ['非法主机', { ...env, SERVICE_HOST: 'host/name' }, /server\.host/],
  ])('报告字段错误：%s', async (_label, variables, expected) => {
    await expect(loadConfig(directory, variables)).rejects.toThrow(expected);
  });

  // 测试方法：保留有效test.yaml，将APP_ENV指定为未知环境。
  // 验证点：
  // 1. 情况：环境无效。预期结果：报告APP_ENV错误，不读取有效test配置。
  it('拒绝未知环境且不回退', async () => {
    await expect(
      loadConfig(directory, { ...env, APP_ENV: 'unknown' }),
    ).rejects.toThrow(/APP_ENV/);
  });

  // 测试方法：只准备test.yaml，显式选择production。
  // 验证点：
  // 1. 情况：所选环境文件不存在。预期结果：报告production.yaml读取失败，不回退test文件。
  it('拒绝缺失环境文件且不回退', async () => {
    await expect(
      loadConfig(directory, { ...env, APP_ENV: 'production' }),
    ).rejects.toThrow(/production\.yaml/);
  });

  // 测试方法：将test.yaml改为无法解析的YAML后加载。
  // 验证点：
  // 1. 情况：文件语法损坏。预期结果：报告test.yaml及YAML格式错误。
  it('报告环境文件的YAML语法错误', async () => {
    await writeFile(join(directory, 'test.yaml'), 'port: [do-not-print');
    await expect(loadConfig(directory, env)).rejects.toThrow(
      /test\.yaml.*YAML/,
    );
  });
});

describe('外部值解析', () => {
  // 测试方法：仅日志目录引用变量，在解析后的配置中注入多行特殊字符文本。
  // 验证点：
  // 1. 情况：变量包含换行、井号和冒号。预期结果：目录原样保留，不破坏YAML结构。
  it('在YAML解析后注入特殊字符', async () => {
    const path = join(directory, 'logging.yaml');
    await writeFile(
      path,
      stringify({
        logging: { ...logging, directory: '${LOG_DIR}' },
      }),
    );
    const config = await loadConfigFile(path, ['logging'], {
      LOG_DIR: 'logs # one\nfolder: two',
    });
    expect(config.logging.directory).toBe('logs # one\nfolder: two');
  });

  describe('环境或文件来源声明', () => {
    beforeEach(async () => {
      await writeFile(
        join(directory, 'reference.yaml'),
        stringify({
          logging: {
            ...logging,
            directory: { env: 'VALUE', fileEnv: 'VALUE_FILE' },
          },
        }),
      );
    });

    // 测试方法：仅提供直接值，加载声明支持环境和文件来源的字段。
    // 验证点：
    // 1. 情况：只有VALUE。预期结果：目录使用直接值，不要求密钥文件。
    it('读取直接环境值', async () => {
      const config = await loadConfigFile(
        join(directory, 'reference.yaml'),
        ['logging'],
        { VALUE: 'direct-folder' },
      );
      expect(config.logging.directory).toBe('direct-folder');
    });

    // 测试方法：写入带末尾换行的临时文件，仅提供文件路径变量。
    // 验证点：
    // 1. 情况：只有VALUE_FILE。预期结果：读取文件内容并去掉末尾换行。
    it('读取文件值并去掉末尾换行', async () => {
      const mount = join(directory, 'value.txt');
      await writeFile(mount, 'mounted-folder\n');
      const config = await loadConfigFile(
        join(directory, 'reference.yaml'),
        ['logging'],
        { VALUE_FILE: mount },
      );
      expect(config.logging.directory).toBe('mounted-folder');
    });

    // 测试方法：分别提供冲突来源、无来源和不存在的文件路径。
    // 验证点：
    // 1. 情况：来源无效。预期结果：精确报告logging.directory及原因，不回显变量值或文件路径。
    it.each([
      [
        '来源冲突',
        { VALUE: 'do-not-print', VALUE_FILE: 'missing-secret-file' },
        /^logging\.directory：环境和文件来源冲突$/,
      ],
      ['未提供来源', {}, /^logging\.directory：外部值缺失$/],
      [
        '文件不存在',
        { VALUE_FILE: 'missing-secret-file' },
        /^logging\.directory：无法读取文件$/,
      ],
    ])('拒绝无效来源：%s', async (_label, variables, expected) => {
      await expect(
        loadConfigFile(
          join(directory, 'reference.yaml'),
          ['logging'],
          variables,
        ),
      ).rejects.toThrow(expected);
    });
  });

  // 测试方法：外部引用声明分别缺少env或fileEnv，通过加载入口解析。
  // 验证点：
  // 1. 情况：声明不完整。预期结果：精确报告apiDocs.enabled声明无效，不误报变量缺失。
  it.each([
    ['缺少fileEnv', { env: 'VALUE' }],
    ['缺少env', { fileEnv: 'VALUE_FILE' }],
  ])('拒绝不完整声明：%s', async (_label, reference) => {
    const path = join(directory, 'invalid-reference.yaml');
    await writeFile(
      path,
      stringify({
        api: { bodyMaxSizeBytes: 65536 },
        apiDocs: { enabled: reference },
      }),
    );
    await expect(loadConfigFile(path, ['apiDocs'], {})).rejects.toThrow(
      /^apiDocs\.enabled：外部值声明无效$/,
    );
  });
});

describe('指定文件及配置范围', () => {
  // 测试方法：任意文件含日志及缺失数据库密钥，仅选择日志组，不依赖APP_ENV。
  // 验证点：
  // 1. 情况：只选日志。预期结果：仅返回日志并冻结，不要求数据库凭据。
  // 2. 情况：选择数据库组。预期结果：报告缺失环境变量。
  it('按组筛选后才解析外部引用', async () => {
    const path = join(directory, 'custom.yaml');
    await writeFile(
      path,
      stringify({
        logging,
        databases: { primary: { password: '${MISSING_PASSWORD}' } },
      }),
    );
    const config = await loadConfigFile(path, ['logging'], {
      APP_ENV: 'production',
    });
    expect(config).toEqual({ logging });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.logging)).toBe(true);
    await expect(loadConfigFile(path, ['databases'], {})).rejects.toThrow(
      '环境变量缺失',
    );
  });

  // 测试方法：指定不存在的文件，临时目录中不准备其他配置。
  // 验证点：
  // 1. 情况：文件不存在。预期结果：明确读取失败，不查找环境配置作为替代。
  it('指定文件不存在时明确失败', async () => {
    await expect(
      loadConfigFile(join(directory, 'missing.yaml'), ['logging'], {}),
    ).rejects.toThrow('无法读取文件');
  });

  describe('按源选择', () => {
    beforeEach(async () => {
      await writeFile(
        join(directory, 'sources.yaml'),
        stringify({
          databases: {
            primary: {
              ...source,
              password: '${PRIMARY_PASSWORD}',
              port: '${PRIMARY_PORT}',
              migration: {
                schema: 'deploy_meta',
                table: 'versions',
                statementTimeoutMs: 5000,
              },
            },
            reporting: { ...source, password: '${MISSING_PASSWORD}' },
          },
        }),
      );
    });
    const variables = {
      PRIMARY_PASSWORD: 'primary@:/?#%',
      PRIMARY_PORT: '5433',
    };

    // 测试方法：仅primary引用值可用，选择该源加载。
    // 验证点：
    // 1. 情况：选择primary。预期结果：只返回该源并冻结源及嵌套迁移配置，端口转换、特殊字符密码正确，未读reporting密钥。
    it('只解析所选源的引用', async () => {
      const config = await loadConfigFile(
        join(directory, 'sources.yaml'),
        ['databases'],
        variables,
        ['primary'],
      );
      expect(Object.keys(config.databases)).toEqual(['primary']);
      expect(config.databases.primary).toMatchObject({
        ...source,
        port: 5433,
        password: 'primary@:/?#%',
        migration: {
          schema: 'deploy_meta',
          table: 'versions',
          statementTimeoutMs: 5000,
        },
      });
      expect(Object.isFrozen(config.databases.primary)).toBe(true);
      expect(Object.isFrozen(config.databases.primary.migration)).toBe(true);
    });

    // 测试方法：相同双源文件分别加载全部源或选择未知源。
    // 验证点：
    // 1. 情况：全部源缺少reporting密钥或指定源不存在。预期结果：分别报告精确引用路径或源不存在。
    it.each([
      [
        '全部源缺密钥',
        undefined,
        /^databases\.reporting\.password：环境变量缺失$/,
      ],
      ['未知源', ['missing'], /^databases：数据源不存在$/],
    ])('拒绝无效源选择：%s', async (_label, sources, expected) => {
      await expect(
        loadConfigFile(
          join(directory, 'sources.yaml'),
          ['databases'],
          variables,
          sources,
        ),
      ).rejects.toThrow(expected);
    });
  });

  // 测试方法：将合法源命名为env，分别进行完整数据源组加载和选源加载。
  // 验证点：
  // 1. 情况：源名与引用属性同名。预期结果：正确返回配置，不误判外部值声明。
  it.each([
    ['完整数据源组', undefined],
    ['指定env源', ['env']],
  ])('接受env源名：%s', async (_label, sources) => {
    const path = join(directory, 'env-source.yaml');
    await writeFile(path, stringify({ databases: { env: source } }));
    await expect(
      loadConfigFile(path, ['databases'], {}, sources),
    ).resolves.toEqual({ databases: { env: source } });
  });

  // 测试方法：databases分别缺失、为数组、null或字符串，显式选择primary。
  // 验证点：
  // 1. 情况：集合结构无效。预期结果：精确报告集合无效，不误报源不存在。
  it.each([
    ['缺失', {}],
    ['数组', { databases: [] }],
    ['null', { databases: null }],
    ['字符串', { databases: 'invalid' }],
  ])('选源前拒绝无效集合：%s', async (_label, config) => {
    const path = join(directory, 'invalid-databases.yaml');
    await writeFile(path, stringify(config));
    await expect(
      loadConfigFile(path, ['databases'], {}, ['primary']),
    ).rejects.toThrow(/^databases：数据源配置无效$/);
  });

  // 测试方法：指定文件分别提供空内容、缺组、非法字段及未知字段，读取相应范围。
  // 验证点：
  // 1. 情况：根、组或字段无效。预期结果：报告对应位置和原因，非法字段值不回显。
  it.each([
    ['空根配置', '', undefined, /根配置/],
    ['缺少所选组', '{}', ['logging'], /logging/],
    [
      '字段值非法',
      'apiDocs:\n  enabled: secret-invalid',
      ['apiDocs'],
      /apiDocs\.enabled(?!.*secret-invalid)/,
    ],
    [
      '未知字段',
      stringify({ logging: { ...logging, retentionDayz: 7 } }),
      ['logging'],
      /logging \(unrecognized_keys\)/,
    ],
  ] as const)(
    '选择范围后仍校验配置：%s',
    async (_label, content, groups, expected) => {
      const path = join(directory, 'invalid.yaml');
      await writeFile(path, content);
      await expect(loadConfigFile(path, groups, {})).rejects.toThrow(expected);
    },
  );
});
