import { defineConfig, devices } from '@playwright/test';
import { loadConfig } from './src/backend/config/index.js';

const { server } = await loadConfig('config', {
  ...process.env,
  APP_ENV: 'test',
});
const backendOrigin = new URL(`http://localhost:${server.port}`);
backendOrigin.hostname = server.host.includes(':')
  ? `[${server.host}]`
  : server.host;
const frontendOrigin = 'http://127.0.0.1:3310';
const staticFrontend = process.env.TEST_WEB_MODE === 'static';

export default defineConfig({
  testDir: './test/e2e',
  testMatch: '**/*.test.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  outputDir: 'test-result/artifacts',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'test-result/report', open: 'never' }],
  ],
  use: {
    baseURL: frontendOrigin,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'node dist/backend/server/main.js --config config',
      env: { APP_ENV: 'test' },
      url: new URL('/api/health/live', backendOrigin).href,
    },
    {
      command: staticFrontend
        ? 'node test/support/static-web.mjs'
        : 'npm run dev:frontend -- --port 3310',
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
