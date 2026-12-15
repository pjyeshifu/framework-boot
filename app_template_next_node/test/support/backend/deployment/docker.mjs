import { appendFile, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
await appendFile(process.env.FAKE_DOCKER_LOG, JSON.stringify(args) + '\n');
const helper = args.indexOf('scripts/delivery-config.mjs');
if (helper !== -1) {
  const child = spawnSync(process.execPath, args.slice(helper), {
    stdio: 'inherit',
    env: process.env,
  });
  process.exit(child.status ?? 1);
}
if (
  args.includes('org.opencontainers.image.revision') ||
  args.some((arg) => arg.includes('org.opencontainers.image.revision'))
) {
  process.stdout.write('a'.repeat(40));
  process.exit(0);
}
if (
  args.includes('dist/backend/db/migrations/main.js') &&
  process.env.FAKE_FAIL_MIGRATION
)
  process.exit(1);
if (
  args.some((arg) => arg.includes('npm ci && npm run check')) &&
  process.env.FAKE_FAIL_CHECKS
)
  process.exit(1);
if (args.includes('probe-public') && process.env.FAKE_FAIL_PUBLIC)
  process.exit(1);
if (args.includes('ps')) process.stdout.write('[]');
if (args.includes('inspect'))
  process.stdout.write(
    JSON.stringify([
      { State: { Status: 'running', Health: { Status: 'healthy' } } },
    ]),
  );
if (args.includes('drained')) process.stdout.write('true');
if (args.includes('printenv') && args.includes('DRAIN_TIMEOUT_SECONDS'))
  process.stdout.write(process.env.DRAIN_TIMEOUT_SECONDS);
if (args.includes('read-slot')) {
  const state = JSON.parse(
    await readFile('state/framework-boot-next-node-test/state.json', 'utf8'),
  );
  process.stdout.write(state.active_slot);
}
