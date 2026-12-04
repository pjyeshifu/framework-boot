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

it('selects only the requested environment and converts referenced values', async () => {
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

it('injects a multiline external value after YAML parsing', async () => {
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

it('loads a declared mounted value and rejects conflicting sources', async () => {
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

it('reports the path for invalid or missing values without echoing them', async () => {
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
