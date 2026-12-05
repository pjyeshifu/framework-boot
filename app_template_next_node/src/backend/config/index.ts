import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { configSchema, environmentSchema, referenceSchema } from './schema.js';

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

  if ('env' in value || 'fileEnv' in value) {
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

  const name = `${environment.data}.yaml`;
  const content = await read(resolve(directory, name), name);
  let yaml: unknown;
  try {
    yaml = parse(content, { maxAliasCount: 0 });
  } catch {
    throw new Error(`${name}：YAML 格式无效`);
  }

  const result = configSchema.safeParse(await resolveValues(yaml, '', env));
  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '根配置'} (${issue.code})`,
    );
    throw new Error(`配置无效 ${name}：${issues.join('，')}`);
  }
  return Object.freeze({
    server: Object.freeze(result.data.server),
    logging: Object.freeze(result.data.logging),
    apiDocs: Object.freeze(result.data.apiDocs),
  });
}

export type Config = Awaited<ReturnType<typeof loadConfig>>;
