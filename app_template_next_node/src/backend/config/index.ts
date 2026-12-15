import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { parse } from 'yaml';
import { assertDriverEnvironment } from './driver-environment.js';
import {
  configSchema,
  environmentSchema,
  referenceSchema,
  isPostgresConfig,
} from './schema.js';

async function read(path: string, label: string) {
  try {
    return await readFile(path, 'utf8');
  } catch {
    throw new Error(`${label}：无法读取文件`);
  }
}

async function resolveValues(
  value: unknown,
  path: string,
  env: NodeJS.ProcessEnv,
): Promise<unknown> {
  if (typeof value === 'string') {
    const name = /^\$\{([A-Z][A-Z0-9_]*)\}$/.exec(value)?.[1];
    if (!name) return value;
    if (env[name] === undefined) throw new Error(`${path}：环境变量缺失`);
    return env[name];
  }
  if (Array.isArray(value)) {
    return Promise.all(
      value.map((item, index) => resolveValues(item, `${path}.${index}`, env)),
    );
  }
  if (!value || typeof value !== 'object') return value;

  // 数据源集合的键是源名，env也可以是合法源名。
  if (path !== 'databases' && ('env' in value || 'fileEnv' in value)) {
    const reference = referenceSchema.safeParse(value);
    if (!reference.success) throw new Error(`${path}：外部值声明无效`);
    const direct = env[reference.data.env];
    const file = env[reference.data.fileEnv];
    if (direct !== undefined && file !== undefined)
      throw new Error(`${path}：环境和文件来源冲突`);
    if (direct !== undefined) return direct;
    if (!file) throw new Error(`${path}：外部值缺失`);
    return (await read(resolve(file), path)).replace(/\r?\n$/, '');
  }

  const entries = await Promise.all(
    Object.entries(value).map(async ([key, item]) => [
      key,
      await resolveValues(item, path ? `${path}.${key}` : key, env),
    ]),
  );
  return Object.fromEntries(entries);
}

export async function loadConfig(directory: string, env = process.env) {
  const environment = environmentSchema.safeParse(env.APP_ENV);
  if (!environment.success)
    throw new Error(
      '运行环境（--env / APP_ENV）必须是 development、test 或 production',
    );
  if (!directory) throw new Error('配置目录不能为空');
  return loadConfigFile(
    resolve(directory, `${environment.data}.yaml`),
    undefined,
    env,
  );
}

export type Config = Readonly<z.infer<typeof configSchema>>;
export type ConfigGroup = keyof Config;

export function loadConfigFile<K extends ConfigGroup = ConfigGroup>(
  path: string,
  groups?: readonly K[],
  env?: NodeJS.ProcessEnv,
  sources?: readonly string[],
): Promise<Readonly<Pick<Config, K>>>;
export async function loadConfigFile(
  path: string,
  groups?: readonly ConfigGroup[],
  env = process.env,
  sources?: readonly string[],
): Promise<Partial<Config>> {
  assertDriverEnvironment(env);
  const name = path;
  const content = await read(resolve(path), name);
  let yaml: unknown;
  try {
    yaml = parse(content, { maxAliasCount: 0 });
  } catch {
    throw new Error(`${name}：YAML 格式无效`);
  }

  const selected: Partial<Record<ConfigGroup, true>> | undefined =
    groups === undefined ? undefined : {};
  if (selected && groups) for (const group of groups) selected[group] = true;
  const schema =
    selected === undefined ? configSchema : configSchema.pick(selected);
  const values =
    groups === undefined ||
    !yaml ||
    typeof yaml !== 'object' ||
    Array.isArray(yaml)
      ? yaml
      : Object.fromEntries(
          Object.entries(yaml).filter(([key]) =>
            groups.some((group) => group === key),
          ),
        );
  let input = values;
  if (sources && (!groups || groups.includes('databases'))) {
    const root = z.record(z.string(), z.unknown()).parse(values);
    const databases = z
      .record(z.string(), z.unknown())
      .safeParse(root.databases);
    if (!databases.success) throw new Error('databases：数据源配置无效');
    const selectedSources: Record<string, unknown> = {};
    for (const source of sources) {
      if (!Object.hasOwn(databases.data, source))
        throw new Error('databases：数据源不存在');
      selectedSources[source] = databases.data[source];
    }
    input = { ...root, databases: selectedSources };
  }
  const result = schema.safeParse(await resolveValues(input, '', env));
  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '根配置'} (${issue.code})`,
    );
    throw new Error(`配置无效 ${name}：${issues.join('，')}`);
  }
  if ('databases' in result.data)
    for (const value of Object.values(result.data.databases)) {
      if (isPostgresConfig(value)) Object.freeze(value.migration);
      Object.freeze(value);
    }
  for (const value of Object.values(result.data)) Object.freeze(value);
  return Object.freeze(result.data);
}
