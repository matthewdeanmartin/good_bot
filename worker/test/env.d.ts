/**
 * Test-only bindings, merged into the generated `Cloudflare.Env`.
 *
 * `TEST_MIGRATIONS` is injected by vitest.config.ts (read from ./migrations)
 * so that test/setup.ts can apply the real migration files to the per-worker
 * local D1 instance. Production code never sees it.
 */
import type { D1Migration } from '@cloudflare/vitest-pool-workers';

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
