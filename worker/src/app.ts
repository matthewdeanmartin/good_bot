import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { readSchemaVersion } from './health';
import { oauthRoutes } from './mcp/oauth';
import { mcpRoutes } from './mcp/routes';
import type { Deps } from './owner/routes';
import { ownerRoutes } from './owner/routes';

export const SERVICE = 'good_bot';
export const VERSION = '0.3.0';

const defaultDeps: Deps = {
  fetch: (input, init) => fetch(input, init),
  now: () => Math.floor(Date.now() / 1000),
};

/**
 * Builds the good_bot HTTP app. Tests pass their own `fetch` (a fake Mastodon)
 * and clock.
 *
 * Kept out of src/index.ts on purpose: workerd treats every named export of the
 * entry module as an entrypoint and refuses to start if one isn't a handler.
 */
export function createApp(overrides: Partial<Deps> = {}): Hono<{ Bindings: Env }> {
  const deps: Deps = { ...defaultDeps, ...overrides };
  const app = new Hono<{ Bindings: Env }>();

  app.use('*', secureHeaders());

  app.get('/health', async (c) => {
    const schema = await readSchemaVersion(c.env.DB);
    const body = { service: SERVICE, version: VERSION, environment: c.env.ENVIRONMENT, schema };
    if (schema === null) {
      // Reachable but not usable: tell the operator to run `make d1-migrate`.
      return c.json({ status: 'degraded', reason: 'schema_missing', ...body }, 503);
    }
    return c.json({ status: 'ok', ...body });
  });

  app.route('/owner', ownerRoutes(deps));
  app.route('/', oauthRoutes(deps));
  app.route('/', mcpRoutes(deps));

  // Fixed, local error shapes. Never echo the path, the method or an exception
  // message back to the caller (SECURITY.md §3).
  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((_err, c) => c.json({ error: 'internal' }, 500));
  return app;
}

export const app = createApp();
