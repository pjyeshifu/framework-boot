import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    pool: 'threads',
    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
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
