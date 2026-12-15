import { describe, expect, it } from 'vitest';
import {
  configSchema,
  databaseSchema,
  databasesSchema,
} from '../../../../src/backend/config/schema.js';

const postgres = {
  type: 'postgres',
  host: 'localhost',
  port: '5432',
  database: 'framework-boot-next-node-test',
  user: 'app',
  password: 'secret@:/?#%',
  defaultSchema: 'framework-boot-next-node',
  migration: {
    schema: 'app_migrations',
    table: 'schema_migrations',
    statementTimeoutMs: 5000,
  },
  maxConnections: '10',
  connectionTimeoutMs: '1000',
  idleTimeoutMs: '30000',
  statementTimeoutMs: '5000',
};

describe('数据库配置', () => {
  // 测试方法：直接解析完整指定的迁移登记配置。
  // 验证点：
  // 1. 情况：显式配置。预期结果：保留配置提供的Schema及表名，不补充固定位置。
  it('迁移登记位置完全采用显式配置', () => {
    expect(
      databaseSchema.parse({
        ...postgres,
        migration: {
          schema: 'deploy_meta',
          table: 'versions',
          statementTimeoutMs: 5000,
        },
      }),
    ).toHaveProperty('migration', {
      schema: 'deploy_meta',
      table: 'versions',
      statementTimeoutMs: 5000,
    });
  });

  // 测试方法：仅删除或修改迁移专用语句期限，保留其他迁移与连接字段。
  // 验证点：
  // 1. 情况：缺失、零或越界。预期结果：拒绝且不回填业务期限。
  // 2. 情况：合法数字文本。预期结果：转换为独立迁移期限。
  it('迁移期限必填且独立于业务期限', () => {
    for (const statementTimeoutMs of [undefined, 0, 3_600_001])
      expect(
        databaseSchema.safeParse({
          ...postgres,
          migration: { ...postgres.migration, statementTimeoutMs },
        }).success,
      ).toBe(false);
    expect(
      databaseSchema.parse({
        ...postgres,
        migration: { ...postgres.migration, statementTimeoutMs: '4321' },
      }),
    ).toHaveProperty('migration.statementTimeoutMs', 4321);
  });

  // 测试方法：独立修改迁移配置中的标识符或添加未知字段后解析。
  // 验证点：
  // 1. 情况：对象/字段缺失、空值、越界、非法字符、系统Schema或未知字段。预期结果：配置拒绝且不泄露凭据。
  it.each([
    { label: '缺少migration', migration: undefined },
    { label: '空migration', migration: {} },
    { label: '缺少schema', migration: { table: 'versions' } },
    { label: '缺少table', migration: { schema: 'deploy_meta' } },
    { label: '空Schema', migration: { ...postgres.migration, schema: '' } },
    {
      label: '超长表名',
      migration: { ...postgres.migration, table: 'a'.repeat(64) },
    },
    {
      label: '非法字符',
      migration: { ...postgres.migration, table: 'versions;DROP TABLE' },
    },
    {
      label: '系统Schema',
      migration: { ...postgres.migration, schema: 'pg_catalog' },
    },
    {
      label: '系统前缀',
      migration: { ...postgres.migration, schema: 'pg_custom' },
    },
    {
      label: '信息Schema',
      migration: { ...postgres.migration, schema: 'information_schema' },
    },
    { label: '未知字段', migration: { ...postgres.migration, extra: true } },
  ])('拒绝迁移配置：$label', ({ migration }) => {
    const result = databaseSchema.safeParse({ ...postgres, migration });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.message).not.toContain(postgres.password);
  });

  // 测试方法：解析合法PG连接字段和数字文本，密码包含特殊字符。
  // 验证点：
  // 1. 情况：配置合法。预期结果：连接及超时数值转换，密码原样保留。
  it('转换合法PG配置的数字字段', () => {
    expect(databaseSchema.parse(postgres)).toMatchObject({
      port: 5432,
      maxConnections: 10,
      connectionTimeoutMs: 1000,
      idleTimeoutMs: 30000,
      statementTimeoutMs: 5000,
      password: 'secret@:/?#%',
    });
  });

  // 测试方法：每次仅修改PG配置的一项字段，直接解析。
  // 验证点：
  // 1. 情况：字段缺失、格式/范围非法或混入旧字段。预期结果：校验失败，错误不包含密码。
  it.each([
    ['缺少type', { type: undefined }],
    ['type为空', { type: '' }],
    ['主机包含协议', { host: 'http://localhost' }],
    ['端口低于下界', { port: 0 }],
    ['端口高于上界', { port: 65536 }],
    ['database为空', { database: '' }],
    ['user为空', { user: '' }],
    ['password为空', { password: '' }],
    ['默认Schema非法', { defaultSchema: 'schema;DROP TABLE' }],
    ['连接数为零', { maxConnections: '0' }],
    ['连接超时为零', { connectionTimeoutMs: 0 }],
    ['空闲超时为负', { idleTimeoutMs: -1 }],
    ['语句超时为零', { statementTimeoutMs: 0 }],
    [
      '旧连接串字段',
      { connectionString: 'postgresql://app:secret@localhost/app' },
    ],
    ['旧Schema字段', { schema: 'old_schema' }],
  ])('拒绝非法PG配置：%s', (_label, invalid) => {
    const result = databaseSchema.safeParse({ ...postgres, ...invalid });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.message).not.toContain('secret');
  });

  // 测试方法：解析非PG类型及与对象原型属性同名的类型，不提供PG字段。
  // 验证点：
  // 1. 情况：未知类型含独立uri。预期结果：字段原样保留，不要求PG字段或误用原型属性。
  it.each(['mongodb', 'constructor'])('保留未知类型配置：%s', (type) => {
    const document = { type, uri: 'mongodb://localhost/documents' };
    expect(databaseSchema.parse(document)).toEqual(document);
  });

  // 测试方法：分别解析不完整PG配置及非法类型名。
  // 验证点：
  // 1. 情况：PG缺少字段或类型含路径字符。预期结果：拒绝配置。
  it.each([
    ['PG字段不完整', { type: 'postgres' }],
    ['类型名非法', { type: '../pg' }],
  ])('拒绝无效类型配置：%s', (_label, config) => {
    expect(databaseSchema.safeParse(config).success).toBe(false);
  });

  // 测试方法：直接解析含非法源名或为空的数据源集合。
  // 验证点：
  // 1. 情况：集合不满足名称或非空约束。预期结果：校验失败。
  it.each([
    ['非法源名', { 'invalid/name': postgres }],
    ['空集合', {}],
  ])('拒绝无效数据源集合：%s', (_label, sources) => {
    expect(databasesSchema.safeParse(sources).success).toBe(false);
  });
});

describe('服务配置', () => {
  const schema = configSchema.shape.server;
  const server = { host: '127.0.0.1', port: '3400', shutdownTimeoutMs: '1000' };

  // 测试方法：直接解析服务配置的端口上下界文本。
  // 验证点：
  // 1. 情况：端口为1或65535。预期结果：端口和关闭超时转换为数字，主机保持原值。
  it.each([1, 65535])('接受合法端口边界 %s 并转换数字', (port) => {
    expect(schema.parse({ ...server, port: String(port) })).toEqual({
      host: '127.0.0.1',
      port,
      shutdownTimeoutMs: 1000,
    });
  });

  // 测试方法：解析越界、小数或缺失端口的服务配置。
  // 验证点：
  // 1. 情况：端口无效。预期结果：校验失败且错误指向port。
  it.each([
    ['低于下界', '0'],
    ['高于上界', '65536'],
    ['小数', '3400.5'],
    ['缺失', undefined],
  ])('拒绝非法端口：%s', (_label, port) => {
    const result = schema.safeParse({ ...server, port });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.map((issue) => issue.path)).toContainEqual([
        'port',
      ]);
  });

  // 测试方法：解析非法或缺失主机的服务配置。
  // 验证点：
  // 1. 情况：主机含路径字符或缺失。预期结果：校验失败。
  it.each([
    ['格式非法', 'host/name'],
    ['缺失', undefined],
  ])('拒绝无效主机：%s', (_label, host) => {
    expect(schema.safeParse({ ...server, host }).success).toBe(false);
  });

  // 测试方法：将关闭超时分别设为上下界文本。
  // 验证点：
  // 1. 情况：超时为100或60000。预期结果：接受并转换为对应数字。
  it.each([100, 60_000])('接受关闭超时边界 %s', (timeout) => {
    expect(
      schema.parse({ ...server, shutdownTimeoutMs: String(timeout) })
        .shutdownTimeoutMs,
    ).toBe(timeout);
  });

  // 测试方法：解析关闭超时越界或缺失的配置。
  // 验证点：
  // 1. 情况：超时低于下界、高于上界或缺失。预期结果：校验失败。
  it.each([
    ['低于下界', 99],
    ['高于上界', 60_001],
    ['缺失', undefined],
  ])('拒绝无效关闭超时：%s', (_label, shutdownTimeoutMs) => {
    expect(schema.safeParse({ ...server, shutdownTimeoutMs }).success).toBe(
      false,
    );
  });

  // 测试方法：合法服务配置中加入拼错的hostname字段。
  // 验证点：
  // 1. 情况：存在未知字段。预期结果：拒绝配置，不静默忽略拼写错误。
  it('拒绝未知服务字段', () => {
    expect(schema.safeParse({ ...server, hostname: 'localhost' }).success).toBe(
      false,
    );
  });
});

describe('日志配置', () => {
  const schema = configSchema.shape.logging;
  const logging = {
    directory: 'logs',
    level: 'info',
    maxSizeBytes: '1024',
    retentionDays: '7',
  };

  // 测试方法：分别解析四种合法级别及数字文本。
  // 验证点：
  // 1. 情况：级别合法。预期结果：级别和目录保留，大小及天数转换为数字。
  it.each(['debug', 'info', 'warn', 'error'])(
    '接受日志级别 %s 并转换数字',
    (level) => {
      expect(schema.parse({ ...logging, level })).toEqual({
        directory: 'logs',
        level,
        maxSizeBytes: 1024,
        retentionDays: 7,
      });
    },
  );

  // 测试方法：解析日志大小和保留天数的合法上下界。
  // 验证点：
  // 1. 情况：数值处于合法边界。预期结果：接受并保留对应数值。
  it.each([
    ['下界', 1024, 1],
    ['上界', 1024 * 1024 * 1024, 365],
  ])('接受日志数值%s', (_label, maxSizeBytes, retentionDays) => {
    expect(
      schema.parse({ ...logging, maxSizeBytes, retentionDays }),
    ).toMatchObject({ maxSizeBytes, retentionDays });
  });

  // 测试方法：每次仅修改日志配置的一项字段。
  // 验证点：
  // 1. 情况：目录为空、级别非法、数值缺失/越界或字段拼错。预期结果：拒绝配置。
  it.each([
    ['目录为空', { directory: '' }],
    ['级别非法', { level: 'verbose' }],
    ['大小低于下界', { maxSizeBytes: 1023 }],
    ['大小高于上界', { maxSizeBytes: 1024 * 1024 * 1024 + 1 }],
    ['大小缺失', { maxSizeBytes: undefined }],
    ['天数低于下界', { retentionDays: 0 }],
    ['天数高于上界', { retentionDays: 366 }],
    ['字段拼写错误', { retentionDayz: 7 }],
  ])('拒绝非法日志配置：%s', (_label, invalid) => {
    expect(schema.safeParse({ ...logging, ...invalid }).success).toBe(false);
  });
});

describe('API请求配置', () => {
  // 测试方法：直接解析显式请求体上限，覆盖缺失、零、非法值及合法边界。
  // 验证点：
  // 1. 情况：未提供或不合法。预期结果：拒绝，不补默认值。
  // 2. 情况：合法字节文本。预期结果：转换成数字。
  it('请求体限制必须显式提供有效字节数', () => {
    for (const value of [undefined, 0, -1, 'bad', 1024 * 1024 * 1024 + 1])
      expect(
        configSchema.shape.api.safeParse({ bodyMaxSizeBytes: value }).success,
      ).toBe(false);
    expect(configSchema.shape.api.parse({ bodyMaxSizeBytes: '32' })).toEqual({
      bodyMaxSizeBytes: 32,
    });
  });
});

describe('API文档配置', () => {
  const schema = configSchema.shape.apiDocs;

  // 测试方法：解析原生布尔值及对应文本。
  // 验证点：
  // 1. 情况：enabled为true/false或其文本。预期结果：返回对应布尔值。
  it.each([
    ['布尔true', true, true],
    ['布尔false', false, false],
    ['文本true', 'true', true],
    ['文本false', 'false', false],
  ])('接受开关：%s', (_label, enabled, expected) => {
    expect(schema.parse({ enabled })).toEqual({ enabled: expected });
  });

  // 测试方法：解析非法开关文本或缺失字段。
  // 验证点：
  // 1. 情况：enabled为yes或缺失。预期结果：校验失败。
  it.each([
    ['非法文本', { enabled: 'yes' }],
    ['缺失', {}],
  ])('拒绝无效开关：%s', (_label, config) => {
    expect(schema.safeParse(config).success).toBe(false);
  });
});

describe('完整配置组合', () => {
  const documents = { type: 'mongodb', uri: 'mongodb://localhost/documents' };
  const config = {
    databases: { primary: postgres, documents },
    server: { host: 'localhost', port: 3100, shutdownTimeoutMs: 1000 },
    logging: {
      directory: 'logs',
      level: 'info',
      maxSizeBytes: 1024,
      retentionDays: 7,
    },
    api: { bodyMaxSizeBytes: 65536 },
    apiDocs: { enabled: true },
  };

  // 测试方法：解析含PG和其他类型的完整合法配置。
  // 验证点：
  // 1. 情况：配置组齐全且合法。预期结果：成功解析并保留其他数据库独立字段。
  it('接受完整配置及混合数据库类型', () => {
    expect(configSchema.parse(config).databases.documents).toEqual(documents);
  });

  // 测试方法：分别移除完整配置中的一个必需组。
  // 验证点：
  // 1. 情况：任一必需组缺失。预期结果：校验失败。
  it.each(['databases', 'server', 'logging', 'apiDocs'])(
    '拒绝缺少配置组 %s',
    (group) => {
      expect(
        configSchema.safeParse({ ...config, [group]: undefined }).success,
      ).toBe(false);
    },
  );

  // 测试方法：分别解析空根值及含未知组的配置。
  // 验证点：
  // 1. 情况：根值为null或有未知配置组。预期结果：校验失败。
  it.each([
    ['空根值', null],
    ['未知组', { ...config, unknown: {} }],
  ])('拒绝非法配置组合：%s', (_label, value) => {
    expect(configSchema.safeParse(value).success).toBe(false);
  });
});
