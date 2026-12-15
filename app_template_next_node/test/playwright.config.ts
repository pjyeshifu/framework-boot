import { defineConfig, devices } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTestConfig } from './support/config.js';
import { loadEnvironment } from '../src/backend/config/environment.js';

const root = fileURLToPath(new URL('../', import.meta.url));
Object.assign(
  process.env,
  await loadEnvironment(fileURLToPath(new URL('../.env', import.meta.url))),
);
const config = await loadTestConfig([
  'api',
  'server',
  'logging',
  'apiDocs',
  'databases',
]);
const { server } = config;
const backendOrigin = new URL(`http://localhost:${server.port}`);
backendOrigin.hostname = server.host.includes(':')
  ? `[${server.host}]`
  : server.host;
const frontendOrigin = 'http://127.0.0.1:3310';
const staticFrontend = process.env.TEST_WEB_MODE === 'static';
process.env.TEST_WEB_WORKSPACE ??= join(tmpdir(), 'web-test-' + randomUUID());

export default defineConfig({
  testDir: './e2e',
  globalTeardown: './support/backend/web-teardown.mjs',
  testMatch: '**/*.test.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  outputDir: join(root, 'test-result/artifacts'),
  reporter: [
    ['list'],
    ['html', { outputFolder: join(root, 'test-result/report'), open: 'never' }],
  ],
  use: {
    baseURL: frontendOrigin,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'node test/support/backend/web-server.mjs',
      cwd: root,
      env: { TEST_APP_CONFIG: JSON.stringify(config) },
      url: new URL('/api/health/live', backendOrigin).href,
    },
    {
      command: staticFrontend
        ? 'node test/support/static-web.mjs'
        : 'npm run dev:frontend -- --port 3310',
      cwd: root,
      env: {
        BACKEND_ORIGIN: backendOrigin.origin,
        NEXT_TELEMETRY_DISABLED: '1',
      },
      url: frontendOrigin,
      timeout: 90_000,
    },
  ],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
