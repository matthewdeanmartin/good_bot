import path from 'node:path';
import { readFileSync } from 'node:fs';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      name: 'worker-skill-text',
      load(id) {
        if (id.endsWith('/SKILL.md'))
          return 'export default ' + JSON.stringify(readFileSync(id, 'utf8'));
        return null;
      },
    },
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.toml' },
      // The D1 id in wrangler.toml is a placeholder; the pool provisions a
      // local SQLite database per test worker, so tests touch no network.
      miniflare: {
        d1Databases: { DB: 'good-bot-test' },
        bindings: {
          // Test-only owner config. The key is a fixed dummy; never reuse it.
          OWNER_UI_ORIGIN: 'http://127.0.0.1:4280',
          OWNER_ACTORS: 'me@social.example, alt@other.example',
          TOKEN_MASTER_KEY: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, 'migrations')),
        },
      },
    })),
  ],
  test: {
    include: ['test/**/*.spec.ts'],
    setupFiles: ['./test/setup.ts'],
    coverage: {
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'json-summary'],
      // A new project starts strict. Lower a number only with a reason in the
      // commit message, never to make a red build green.
      thresholds: {
        statements: 95,
        branches: 90,
        functions: 95,
        lines: 95,
      },
    },
  },
});
