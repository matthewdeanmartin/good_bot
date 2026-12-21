import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { SERVICE, VERSION } from '../src/version';
import { readSchemaVersion } from '../src/health';

async function call(path: string, overrides: Partial<Env> = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`https://good-bot.test${path}`),
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

describe('/health', () => {
  it('reports ok with the migrated schema version', async () => {
    const res = await call('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: 'ok',
      service: SERVICE,
      version: VERSION,
      build_id: env.WORKER_VERSION.id,
      built_at: env.WORKER_VERSION.timestamp,
      environment: 'production',
      schema: 12,
    });
  });

  it('sends security headers', async () => {
    const res = await call('/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
  });

  it('reports degraded when the schema is missing', async () => {
    const empty = {
      prepare: () => ({
        first: () => Promise.reject(new Error('D1_ERROR: no such table: schema_version')),
      }),
    } as unknown as D1Database;
    const res = await call('/health', { DB: empty });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: 'degraded', reason: 'schema_missing' });
  });

  it('hides internal errors behind a fixed code', async () => {
    const broken = {
      prepare: () => ({ first: () => Promise.reject(new Error('secret upstream detail')) }),
    } as unknown as D1Database;
    const res = await call('/health', { DB: broken });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'internal' });
    expect(text).not.toContain('secret upstream detail');
  });
});

describe('unknown routes', () => {
  it('return a fixed not_found body without echoing the path', async () => {
    const res = await call('/<script>alert(1)</script>');
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'not_found' });
    expect(text).not.toContain('script');
  });
});

describe('readSchemaVersion', () => {
  it('reads the latest applied version', async () => {
    expect(await readSchemaVersion(env.DB)).toBe(12);
  });

  it('returns null for an empty bookkeeping table', async () => {
    const emptyRow = {
      prepare: () => ({ first: () => Promise.resolve({ version: null }) }),
    } as unknown as D1Database;
    expect(await readSchemaVersion(emptyRow)).toBeNull();
  });

  it('rethrows other database errors', async () => {
    const broken = {
      prepare: () => ({ first: () => Promise.reject(new Error('boom')) }),
    } as unknown as D1Database;
    await expect(readSchemaVersion(broken)).rejects.toThrow('boom');
  });

  it('rethrows non-Error rejections unchanged', async () => {
    const weird = {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test
      prepare: () => ({ first: () => Promise.reject('no such table: but a string') }),
    } as unknown as D1Database;
    await expect(readSchemaVersion(weird)).rejects.toBe('no such table: but a string');
  });
});
