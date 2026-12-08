import { defineConfig } from 'vitest/config';

/** Integration tests: real mastodon_mock servers via uvx. Run by `make test-integration`. */
export default defineConfig({
  test: {
    include: ['test/integration/**/*.spec.ts'],
    globalSetup: ['./test/integration/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
