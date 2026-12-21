import { z } from 'zod';
import { audit } from '../audit';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { OWNER_ID } from '../owner/config';
import type { Deps } from '../owner/routes';
import { randomToken, sha256Hex, toB64u } from '../util/b64';

export const connections = ['look', 'secretary', 'courier'] as const;
const registered = z
  .array(
    z.strictObject({
      id: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/),
      callback: z.string().max(1024),
    }),
  )
  .max(32);
export function clients(env: Env) {
  const list = registered.parse(JSON.parse(env.MCP_CLIENTS || '[]'));
  if (env.MCP_REDIRECT_URI) list.push({ id: 'good_bot_dot', callback: env.MCP_REDIRECT_URI });
  return list;
}
// Recheck the pair even on issued grants so removing a registration
// disables its active tokens without affecting other clients.
export const activeClient = `EXISTS (SELECT 1 FROM json_each(?) WHERE value->>'id'=mcp_grants.client_id AND value->>'callback'=mcp_grants.redirect_uri)`;

const ttl = 900;
const month = 30 * 86400;
const originOf = (url: string) => new URL(url).origin;

export function resource(url: string, connection: string): string | null {
  return connections.some((c) => c === connection) ? originOf(url) + '/mcp/' + connection : null;
}

function validRequest(env: Env, url: string, p: URLSearchParams): boolean {
  const callback = p.get('redirect_uri');
  return (
    !!callback &&
    clients(env).some((c) => c.callback === callback && c.id === p.get('client_id')) &&
    URL.canParse(callback) &&
    (new URL(callback).protocol === 'https:' ||
      (env.ALLOW_HTTP_LOOPBACK === 'true' &&
        new URL(callback).protocol === 'http:' &&
        new URL(callback).hostname === '127.0.0.1')) &&
    !new URL(callback).hash &&
    !new URL(callback).username &&
    !new URL(callback).password &&
    p.get('response_type') === 'code' &&
    p.get('code_challenge_method') === 'S256' &&
    /^[A-Za-z0-9_-]{43}$/.test(p.get('code_challenge') ?? '') &&
    connections.some((c) => resource(url, c) === p.get('resource')) &&
    [...p.keys()].every((key) => p.getAll(key).length === 1)
  );
}

export async function consent(
  env: Env,
  url: string,
  query: string,
  owner: string,
  now: number,
): Promise<Response> {
  const p = new URLSearchParams(query);
  if (!validRequest(env, url, p))
    return Response.json({ error: 'invalid_request' }, { status: 400 });
  const code = randomToken();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM mcp_grants WHERE expires_at <= ?').bind(now),
    env.DB.prepare(
      'INSERT INTO mcp_grants (id,owner,audience,redirect_uri,code_hash,challenge,expires_at,created_at,client_id) VALUES (?,?,?,?,?,?,?,?,?)',
    ).bind(
      randomToken(),
      owner,
      p.get('resource'),
      p.get('redirect_uri'),
      await sha256Hex(code),
      p.get('code_challenge'),
      now + 300,
      now,
      p.get('client_id'),
    ),
  ]);
  const callback = new URL(p.get('redirect_uri') ?? '');
  callback.searchParams.set('code', code);
  if (p.has('state')) callback.searchParams.set('state', p.get('state') ?? '');
  return Response.json({ redirect: callback.href }, { headers: { 'Cache-Control': 'no-store' } });
}

export function oauthRoutes(deps: Deps) {
  const r = new Hono<{ Bindings: Env }>();
  r.get('/.well-known/oauth-protected-resource/mcp/:connection', (c) => {
    const audience = resource(c.req.url, c.req.param('connection'));
    return audience
      ? c.json({
          resource: audience,
          authorization_servers: [originOf(c.req.url)],
          bearer_methods_supported: ['header'],
        })
      : c.json({ error: 'not_found' }, 404);
  });
  r.get('/.well-known/oauth-authorization-server', (c) => {
    const issuer = originOf(c.req.url);
    return c.json({
      issuer,
      authorization_endpoint: issuer + '/oauth/authorize',
      token_endpoint: issuer + '/oauth/token',
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  });
  r.use('/oauth/*', async (c, next) => {
    await next();
    const action = c.req.path === '/oauth/token' ? 'oauth.token' : 'oauth.authorize';
    if (c.res.status >= 400)
      await audit(c.env.DB, deps.now(), {
        owner: OWNER_ID,
        actor: 'oauth',
        action,
        outcome: 'denied',
        detail: 'http_' + String(c.res.status),
      });
  });
  r.get('/oauth/authorize', (c) => {
    const url = new URL(c.req.url);
    if (!validRequest(c.env, url.href, url.searchParams))
      return c.json({ error: 'invalid_request' }, 400);
    return c.redirect(c.env.OWNER_UI_ORIGIN + '/authorize' + url.search);
  });
  r.use('/oauth/token', bodyLimit({ maxSize: 8192 }));
  r.post('/oauth/token', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (c.req.header('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded')
      return c.json({ error: 'invalid_request' }, 400);
    const p = new URLSearchParams(new TextDecoder().decode(await c.req.arrayBuffer()));
    const audience = p.get('resource');
    if (
      !clients(c.env).some((c) => c.id === p.get('client_id')) ||
      !connections.some((k) => resource(c.req.url, k) === audience) ||
      [...p.keys()].some((k) => p.getAll(k).length !== 1)
    )
      return c.json({ error: 'invalid_request' }, 400);
    const access = randomToken(),
      refresh = randomToken(),
      now = deps.now();
    const values = [
      await sha256Hex(access),
      now + ttl,
      await sha256Hex(refresh),
      now + month,
      OWNER_ID,
      audience,
      now,
      p.get('client_id'),
      JSON.stringify(clients(c.env)),
    ];
    let match: string;
    if (p.get('grant_type') === 'authorization_code') {
      const verifier = p.get('code_verifier') ?? '';
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
        return c.json({ error: 'invalid_grant' }, 400);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      match = 'code_hash=? AND challenge=? AND redirect_uri=?';
      values.push(
        await sha256Hex(p.get('code') ?? ''),
        toB64u(new Uint8Array(digest)),
        p.get('redirect_uri'),
      );
    } else if (p.get('grant_type') === 'refresh_token') {
      match = 'refresh_hash=?';
      values.push(await sha256Hex(p.get('refresh_token') ?? ''));
    } else return c.json({ error: 'unsupported_grant_type' }, 400);
    const result = await c.env.DB.prepare(
      'UPDATE mcp_grants SET code_hash=NULL,access_hash=?,access_until=?,refresh_hash=?,expires_at=? WHERE owner=? AND audience=? AND expires_at>? AND client_id=? AND ' +
        activeClient +
        ' AND ' +
        match,
    )
      .bind(...values)
      .run();
    if (!result.meta.changes) return c.json({ error: 'invalid_grant' }, 400);
    const connection = connections.find((k) => resource(c.req.url, k) === audience);
    await audit(c.env.DB, now, {
      owner: OWNER_ID,
      actor: 'mcp:' + String(connection),
      action: 'oauth.token',
      outcome: 'ok',
      detail: p.get('grant_type') === 'refresh_token' ? 'refresh' : 'authorized',
    });
    return c.json({
      access_token: access,
      refresh_token: refresh,
      token_type: 'Bearer',
      expires_in: ttl,
    });
  });
  return r;
}
