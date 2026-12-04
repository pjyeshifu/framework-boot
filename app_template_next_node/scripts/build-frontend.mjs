import { execFileSync } from 'node:child_process';
import { cp, rm } from 'node:fs/promises';

execFileSync(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'build', 'src/frontend'],
  {
    stdio: 'inherit',
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
  },
);
await rm('dist/frontend', { recursive: true, force: true });
await cp('src/frontend/out', 'dist/frontend', { recursive: true });
