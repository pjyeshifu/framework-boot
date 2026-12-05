import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function logRecords(
  directory: string,
  type: 'request' | 'application' | 'error',
) {
  const files = (await readdir(directory)).filter((name) =>
    new RegExp('^' + type + '-.*\\.log(?:\\.\\d+)?$').test(name),
  );
  const content = await Promise.all(
    files.map((name) => readFile(join(directory, name), 'utf8')),
  );
  return content
    .join('\n')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split(' || '));
}
