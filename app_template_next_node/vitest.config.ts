import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      enabled: false,
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.tsx'],
      exclude: ['src/**/*.d.ts'],
      reportsDirectory: 'test-result/coverage',
      reporter: ['text', 'html', 'lcov'],
    },
  },
});
