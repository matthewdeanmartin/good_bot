import { defineConfig } from 'vitest/config';

/** Unit tests: no network, no processes. Run by `make check`. */
export default defineConfig({
  test: {
    include: ['test/unit/**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Process spawning (mock servers, wrangler dev) is exercised by the integration suite.
      exclude: ['src/mocks.ts', 'src/worker.ts'],
      reporter: ['text-summary', 'json-summary'],
      thresholds: { statements: 95, branches: 90, functions: 95, lines: 95 },
    },
  },
});
