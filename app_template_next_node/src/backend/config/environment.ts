import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { assertDriverEnvironment } from './driver-environment.js';

export async function loadEnvironment(
  path = '.env',
  env = process.env,
): Promise<NodeJS.ProcessEnv> {
  assertDriverEnvironment(env);
  let content: string;
  try {
    content = await readFile(path, 'utf8');
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    )
      return { ...env };
    throw new Error('环境文件读取失败');
  }
  const values = parseEnv(content);
  assertDriverEnvironment(values);
  for (const [name, value] of Object.entries(env))
    if (value !== undefined) values[name] = value;
  return values;
}
