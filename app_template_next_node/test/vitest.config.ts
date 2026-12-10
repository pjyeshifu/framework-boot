import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { loadEnvironment } from '../src/backend/config/environment.js';

const root = fileURLToPath(new URL('../', import.meta.url));
Object.assign(
  process.env,
  await loadEnvironment(fileURLToPath(new URL('../.env', import.meta.url))),
);
export default defineConfig({
  root,
  test: {
    environment: 'node',
    pool: 'threads',
    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
    testTimeout: 15_000,
    hookTimeout: 15_000,
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      enabled: false,
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.tsx'],
      exclude: [
        'src/**/*.d.ts',
        'src/frontend/.next/**',
        'src/frontend/out/**',
      ],
      reportsDirectory: 'test-result/coverage',
      reporter: ['text', 'html', 'lcov'],
    },
  },
});
