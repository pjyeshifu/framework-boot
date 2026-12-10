import { fileURLToPath } from 'node:url';
import { loadConfigFile } from '../../src/backend/config/index.js';
import type { ConfigGroup } from '../../src/backend/config/index.js';
import { loadEnvironment } from '../../src/backend/config/environment.js';

const path = fileURLToPath(new URL('../config.yaml', import.meta.url));

export async function loadTestConfig<K extends ConfigGroup>(
  groups: readonly K[],
  sources?: readonly string[],
) {
  const env = await loadEnvironment(
    fileURLToPath(new URL('../../.env', import.meta.url)),
  );
  return loadConfigFile(path, groups, env, sources);
}
