import { people } from './people';
import { manage } from '../courier';
import { Refusal } from '../mcp/format';
import { Hono } from 'hono';
import { consent, connections, resource } from '../mcp/oauth';
import { audit, auditSources, recentAudit } from '../audit';
import { checkScopes } from '../capabilities';
import type { Fetch } from '../mastodon/client';
import { UpstreamError, appScopes, revokeToken, verifyCredentials } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { bool, parseBody, text } from '../util/validate';
import type { Field } from '../util/validate';
import {
  approverHandles,
  credentials,
  defaultAccount,
  findDuplicate,
  replaceCredentials,
  getAccount,
  insertAccount,
  listAccounts,
  makeDefault,
  markRevoked,
  patchAccount,
  purgeAccount,
  setHealth,
} from './accounts';
import type { OwnerConfig } from './config';
import { OWNER_ID, hostOf, readOwnerConfig } from './config';
import type { Session } from './sessions';
import { pollingModes, pollingSettings, pollingState, validTimezone } from '../cron/window';
import { bellStates, requestSync } from '../push';
import { liveSubscriptions, removeSubscription, testSubscription } from '../mcp/events';
import { createSession, deleteSession, loadSession, resumeExpiry } from './sessions';

export interface Deps {
  readonly fetch: Fetch;
  /** Unix seconds. */
  readonly now: () => number;
}

interface OwnerEnv {
  Bindings: Cloudflare.Env;
  Variables: { config: OwnerConfig; session: Session; token: string };
}

const LABEL = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function fail(status: 400 | 401 | 403 | 404 | 409 | 502 | 503, error: string): Response {
  return Response.json({ error }, { status });
}

function upstreamFailure(err: unknown): Response {
  if (err instanceof UpstreamError && err.code === 'unauthorized') {
    return fail(401, 'upstream_unauthorized');
  }
  if (err instanceof UpstreamError) return fail(502, `instance_${err.code}`);
  throw err;
}

async function jsonBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/**
 * The owner API, mounted at `/owner`. Only the owner's localhost UI may call it:
 * CORS and an `Origin` check admit exactly OWNER_UI_ORIGIN, and every route but
 * sign-in needs an owner session (README §7, SECURITY.md §4.10).
 */
export function ownerRoutes(deps: Deps): Hono<OwnerEnv> {
  const r = new Hono<OwnerEnv>();

  r.use('*', async (c, next) => {
    const config = await readOwnerConfig(c.env);
    if (config === null) return fail(503, 'owner_unconfigured');
    c.set('config', config);
    await next();
    return undefined;
  });

  // Only local development accepts the direct HTTPS loopback fallback.
  r.use('*', async (c, next) => {
    const origin =
      c.var.config.allowHttpLoopback &&
      c.var.config.uiOrigin === 'https://goodbot.local' &&
      c.req.header('Origin') === 'https://127.0.0.2'
        ? 'https://127.0.0.2'
        : c.var.config.uiOrigin;
    if (c.req.header('Origin') !== origin) return fail(403, 'bad_origin');
    if (c.req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '600',
          Vary: 'Origin',
        },
      });
    }
    await next();
    c.res.headers.set('Access-Control-Allow-Origin', origin);
    c.res.headers.append('Vary', 'Origin');
    return undefined;
  });

  r.use('*', async (c, next) => {
    if (c.req.method === 'POST' && c.req.path === '/owner/session') {
      await next();
      return undefined;
    }
    const auth = c.req.header('Authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const session = token === '' ? null : await loadSession(c.env.DB, token, deps.now());
    if (session === null) return fail(401, 'no_session');
    if (
      !c.var.config.ownerHandles.has(session.handle) &&
      !(await approverHandles(c.env.DB, session.owner)).some((a) => a.handle === session.handle)
    ) {
      await deleteSession(c.env.DB, token);
      return fail(401, 'no_session');
    }
    c.set('session', session);
    c.set('token', token);
    await next();
    return undefined;
  });

  // --- sessions ------------------------------------------------------------

  r.post('/session', async (c) => {
    const body = parseBody(
      {
        instance: { field: text(1, 260), required: true },
        access_token: { field: text(1, 2048), required: true },
      },
      await jsonBody(c.req.raw),
    );
    if (!body.ok) return fail(400, body.error);
    const cfg = c.var.config;
    const instance = parseInstance(body.value.instance, cfg.allowHttpLoopback);
    if (instance === null) return fail(400, 'invalid_instance');

    // Only instances that host an owner identity are ever contacted, so a fake
    // instance can't vouch for a fake actor (SECURITY.md §4.10).
    const approvers = await approverHandles(c.env.DB, OWNER_ID);
    const knownHosts = new Set([
      ...[...cfg.ownerHandles].map(hostOf),
      ...approvers.map((a) => a.instance),
    ]);
    const now = deps.now();
    if (!knownHosts.has(instance.host)) {
      await audit(c.env.DB, now, {
        owner: OWNER_ID,
        actor: 'anonymous',
        action: 'session.create',
        target: instance.host,
        outcome: 'denied',
        detail: 'unknown_instance',
      });
      return fail(403, 'not_owner');
    }

    let account;
    try {
      account = await verifyCredentials(
        deps.fetch,
        instance.baseUrl,
        body.value.access_token ?? '',
      );
    } catch (err) {
      return upstreamFailure(err);
    }
    const handle = `${account.username}@${instance.host}`.toLowerCase();
    const isLocal = account.acct.toLowerCase() === account.username.toLowerCase();
    const isOwner =
      isLocal &&
      (cfg.ownerHandles.has(handle) ||
        approvers.some((a) => a.handle === handle && a.accountId === account.id));
    if (!isOwner) {
      await audit(c.env.DB, now, {
        owner: OWNER_ID,
        actor: 'anonymous',
        action: 'session.create',
        target: handle,
        outcome: 'denied',
        detail: 'not_owner',
      });
      return fail(403, 'not_owner');
    }
    // The Mastodon token proved identity; it is not kept.
    await manage(c.env, deps);
    const session = await createSession(c.env.DB, OWNER_ID, handle, now);
    await audit(c.env.DB, now, {
      owner: OWNER_ID,
      actor: `owner:${handle}`,
      action: 'session.create',
      outcome: 'ok',
    });
    return c.json({ session: session.token, expires_at: session.expiresAt, owner: handle }, 201);
  });

  r.delete('/session', async (c) => {
    await deleteSession(c.env.DB, c.var.token);
    return c.body(null, 204);
  });

  r.get('/session', async (c) =>
    c.json({
      owner: c.var.session.handle,
      expires_at: await resumeExpiry(c.env.DB, c.var.token, c.var.session, deps.now()),
    }),
  );

  // --- accounts ------------------------------------------------------------

  r.get('/accounts', async (c) => {
    const accounts = await listAccounts(c.env.DB, OWNER_ID);
    // Show the account that is really used, chosen or not.
    const main = defaultAccount(accounts, c.var.config.ownerHandles)?.id;
    return c.json({ accounts: accounts.map((a) => ({ ...a, is_default: a.id === main })) });
  });
  r.post('/accounts/:id/default', async (c) => {
    const id = c.req.param('id');
    if ((await getAccount(c.env.DB, OWNER_ID, id))?.status !== 'active')
      return fail(404, 'not_found');
    await makeDefault(c.env.DB, OWNER_ID, id);
    await audit(c.env.DB, deps.now(), {
      owner: OWNER_ID,
      actor: `owner:${c.var.session.handle}`,
      action: 'account.update',
      target: id,
      outcome: 'ok',
      detail: 'is_default',
    });
    return c.body(null, 204);
  });

  r.post('/accounts', async (c) => {
    const body = parseBody(
      {
        instance: { field: text(1, 260), required: true },
        access_token: { field: text(1, 2048), required: true },
        label: { field: text(1, 32, LABEL), required: true },
        purpose: { field: text(0, 500), required: false },
        courier_ok: { field: bool, required: false },
        client_id: { field: text(1, 256), required: false },
        client_secret: { field: text(1, 256), required: false },
        reconnect: { field: text(1, 64), required: false },
      },
      await jsonBody(c.req.raw),
    );
    if (!body.ok) return fail(400, body.error);
    const v = body.value;
    const instance = parseInstance(v.instance, c.var.config.allowHttpLoopback);
    if (instance === null) return fail(400, 'invalid_instance');
    if ((v.client_id === undefined) !== (v.client_secret === undefined)) {
      return fail(400, 'client_id_and_secret_go_together');
    }
    const token = v.access_token ?? '';

    let account;
    try {
      account = await verifyCredentials(deps.fetch, instance.baseUrl, token);
    } catch (err) {
      return upstreamFailure(err);
    }
    if (account.acct.toLowerCase() !== account.username.toLowerCase()) {
      return fail(400, 'not_a_local_account');
    }

    // Mastodon 4.3+ and 5.x report an app's scopes; good_bot supports nothing older.
    // A token whose reach can't be checked is refused (fail closed).
    const scopes = await appScopes(deps.fetch, instance.baseUrl, token);
    if (scopes === null) return fail(400, 'scopes_unverifiable');
    const check = checkScopes(scopes);
    if (!check.ok) return c.json({ error: check.reason, scopes: check.scopes }, 400);

    const identity = {
      owner: OWNER_ID,
      instance: instance.host,
      accountId: account.id,
      handle: `${account.username}@${instance.host}`.toLowerCase(),
      actorUri: account.uri,
      scopesGranted: [...scopes].sort(),
      token,
      client:
        v.client_id !== undefined && v.client_secret !== undefined
          ? { clientId: v.client_id, clientSecret: v.client_secret }
          : null,
    };
    if (v.reconnect !== undefined) {
      const master = c.var.config.masterKey;
      const old = await credentials(c.env.DB, master, OWNER_ID, v.reconnect);
      const at = deps.now();
      const updated = await replaceCredentials(c.env.DB, master, v.reconnect, identity, at);
      if (updated === null) return fail(409, 'different_account');
      // Mastodon can hand back the same token. Never revoke the one now in use.
      if (old?.client && old.token !== token)
        await revokeToken(deps.fetch, instance.baseUrl, old.client, old.token);
      await audit(c.env.DB, at, {
        owner: OWNER_ID,
        actor: `owner:${c.var.session.handle}`,
        action: 'account.reconnect',
        target: updated.id,
        outcome: 'ok',
      });
      await requestSync(c.env, deps);
      return c.json({ account: updated });
    }

    const label = v.label ?? '';
    const dup = await findDuplicate(c.env.DB, OWNER_ID, instance.host, account.id, label);
    if (dup !== null) return fail(409, dup);

    const now = deps.now();
    const created = await insertAccount(
      c.env.DB,
      c.var.config.masterKey,
      {
        ...identity,
        label,
        purpose: v.purpose ?? '',
        courierOk: v.courier_ok === true,
      },
      now,
    );
    await audit(c.env.DB, now, {
      owner: OWNER_ID,
      actor: `owner:${c.var.session.handle}`,
      action: 'account.connect',
      target: created.id,
      outcome: 'ok',
      detail: created.courier_ok ? 'owner_dm_allowed' : created.health,
    });
    return c.json({ account: created }, 201);
  });

  r.patch('/accounts/:id', async (c) => {
    const body = parseBody(
      {
        label: { field: text(1, 32, LABEL), required: false },
        purpose: { field: text(0, 500), required: false },
        approver: { field: bool, required: false },
        courier_ok: { field: bool, required: false },
        secondary_attention: { field: bool, required: false },
        reading_history: { field: bool, required: false },
        discovery: { field: bool, required: false },
      },
      await jsonBody(c.req.raw),
    );
    if (!body.ok) return fail(400, body.error);
    const id = c.req.param('id');
    const existing = await getAccount(c.env.DB, OWNER_ID, id);
    if (existing === null) return fail(404, 'not_found');
    if (body.value.label !== undefined && body.value.label !== existing.label) {
      const taken = await findDuplicate(c.env.DB, OWNER_ID, '', '', body.value.label);
      if (taken !== null) return fail(409, 'label_taken');
    }
    if (body.value.secondary_attention === true && c.var.config.ownerHandles.has(existing.handle))
      return fail(409, 'primary_account');
    if (body.value.approver === true && existing.status !== 'active') {
      return fail(409, 'account_revoked');
    }
    const now = deps.now();
    const updated = await patchAccount(c.env.DB, OWNER_ID, id, body.value, now);
    await audit(c.env.DB, now, {
      owner: OWNER_ID,
      actor: `owner:${c.var.session.handle}`,
      action: 'account.update',
      target: id,
      outcome: 'ok',
      detail: Object.keys(body.value)
        .sort()
        .map((key) =>
          key === 'courier_ok'
            ? updated?.courier_ok
              ? 'owner_dm_allowed'
              : 'owner_dm_disabled'
            : key,
        )
        .join(','),
    });
    return c.json({ account: updated });
  });

  r.post('/accounts/:id/verify', async (c) => {
    const id = c.req.param('id');
    const creds = await credentials(c.env.DB, c.var.config.masterKey, OWNER_ID, id);
    if (creds === null) return fail(404, 'not_found');
    const instance = parseInstance(creds.row.instance, c.var.config.allowHttpLoopback);
    if (instance === null) return fail(400, 'invalid_instance');
    let health = 'ok';
    try {
      const account = await verifyCredentials(deps.fetch, instance.baseUrl, creds.token);
      if (`${account.username}@${instance.host}`.toLowerCase() !== creds.row.handle)
        health = 'identity_changed';
    } catch (err) {
      health = err instanceof UpstreamError ? err.code : 'unavailable';
    }
    const now = deps.now();
    await setHealth(c.env.DB, OWNER_ID, id, health, now);
    return c.json({ account: await getAccount(c.env.DB, OWNER_ID, id) });
  });

  r.post('/accounts/:id/revoke', async (c) => {
    const id = c.req.param('id');
    const existing = await getAccount(c.env.DB, OWNER_ID, id);
    if (existing === null) return fail(404, 'not_found');
    let revokedUpstream = false;
    const creds = await credentials(c.env.DB, c.var.config.masterKey, OWNER_ID, id);
    const instance = parseInstance(existing.instance, c.var.config.allowHttpLoopback);
    if (creds?.client != null && instance !== null) {
      revokedUpstream = await revokeToken(deps.fetch, instance.baseUrl, creds.client, creds.token);
    }
    const now = deps.now();
    await markRevoked(c.env.DB, OWNER_ID, id, now);
    await audit(c.env.DB, now, {
      owner: OWNER_ID,
      actor: `owner:${c.var.session.handle}`,
      action: 'account.revoke',
      target: id,
      outcome: 'ok',
      detail: revokedUpstream ? 'upstream_revoked' : 'local_only',
    });
    return c.json({
      account: await getAccount(c.env.DB, OWNER_ID, id),
      revoked_upstream: revokedUpstream,
    });
  });

  r.delete('/accounts/:id', async (c) => {
    const id = c.req.param('id');
    if (!(await purgeAccount(c.env.DB, OWNER_ID, id))) return fail(404, 'not_found');
    await audit(c.env.DB, deps.now(), {
      owner: OWNER_ID,
      actor: `owner:${c.var.session.handle}`,
      action: 'account.purge',
      target: id,
      outcome: 'ok',
    });
    return c.body(null, 204);
  });

  r.post('/mcp/consent', async (c) => {
    const body = parseBody(
      { query: { field: text(1, 4096), required: true } },
      await jsonBody(c.req.raw),
    );
    if (!body.ok) return fail(400, 'invalid_request');
    return consent(c.env, c.req.url, body.value.query ?? '', c.var.session.owner, deps.now());
  });
  r.get('/mcp/grants', async (c) =>
    c.json({
      grants: (
        await c.env.DB.prepare(
          'SELECT id,client_id,audience,role,created_at,calls FROM mcp_grants WHERE owner=? AND access_hash IS NOT NULL AND expires_at>? ORDER BY created_at DESC',
        )
          .bind(c.var.session.owner, deps.now())
          .all()
      ).results,
    }),
  );
  r.patch('/mcp/grants/:id', async (c) => {
    const body = parseBody(
      { role: { field: text(1, 16), required: true } },
      await jsonBody(c.req.raw),
    );
    const role = body.ok && connections.find((value) => value === body.value.role);
    if (!role) return fail(400, 'invalid_role');
    const id = c.req.param('id');
    const now = deps.now();
    const changed = await c.env.DB.prepare(
      'UPDATE mcp_grants SET role=? WHERE id=? AND owner=? AND audience=? AND access_hash IS NOT NULL AND expires_at>? RETURNING id',
    )
      .bind(role, id, c.var.session.owner, resource(c.req.url, 'look'), now)
      .first();
    if (!changed) return fail(404, 'not_found');
    await audit(c.env.DB, now, {
      owner: c.var.session.owner,
      actor: 'owner:' + c.var.session.handle,
      action: 'connection.role',
      target: id,
      outcome: 'ok',
      detail: role,
    });
    return c.body(null, 204);
  });
  r.delete('/mcp/grants/:id', async (c) => {
    await c.env.DB.prepare('DELETE FROM mcp_grants WHERE owner=? AND id=?')
      .bind(c.var.session.owner, c.req.param('id'))
      .run();
    return c.body(null, 204);
  });
  // --- audit ---------------------------------------------------------------

  r.post('/people', async (c) => {
    const result = await people(
      c.env.DB,
      OWNER_ID,
      c.var.session.handle,
      deps.now(),
      await jsonBody(c.req.raw),
    );
    return result ? c.json(result) : fail(400, 'invalid_request');
  });
  r.get('/audit', async (c) => {
    const limit = Math.min(Math.max(Math.trunc(Number(c.req.query('limit')) || 50), 1), 200);
    const requested = c.req.query('source') ?? 'all';
    const source = auditSources.find((value) => value === requested);
    const before = Number(c.req.query('before') ?? Number.MAX_SAFE_INTEGER);
    if (!source || !Number.isSafeInteger(before) || before < 1) return fail(400, 'invalid_request');
    return c.json(await recentAudit(c.env.DB, c.var.session.owner, limit, source, before));
  });

  // --- polling hours and callbacks -----------------------------------------

  const polling = async (env: Env) => {
    const now = deps.now();
    return {
      ...(await pollingSettings(env.DB, OWNER_ID)),
      state: await pollingState(env, now),
      push: await bellStates(env, now),
      callbacks: (await liveSubscriptions(env, now)).map((s) => ({
        id: s.id,
        client_id: s.client_id,
        event: s.name,
        poll: !!s.poll,
        host: new URL(s.url).host,
        created_at: s.created_at,
        expires_at: s.expires_at,
        last_at: s.last_at,
        last_result: s.last_result,
      })),
    };
  };
  r.get('/polling', async (c) => c.json(await polling(c.env)));
  r.patch('/polling', async (c) => {
    const hour =
      (min: number, max: number): Field<number> =>
      (v) =>
        typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
          ? { ok: true, value: v }
          : { ok: false };
    const body = parseBody(
      {
        mode: { field: text(1, 8), required: true },
        timezone: { field: text(1, 64), required: true },
        start_hour: { field: hour(0, 23), required: true },
        end_hour: { field: hour(1, 24), required: true },
      },
      await jsonBody(c.req.raw),
    );
    if (!body.ok) return fail(400, body.error);
    const { timezone = '', start_hour: start, end_hour: end } = body.value;
    const mode = pollingModes.find((m) => m === body.value.mode);
    if (!mode) return fail(400, 'invalid_field:mode');
    if (!validTimezone(timezone)) return fail(400, 'invalid_timezone');
    if (start === end) return fail(400, 'empty_hours');
    const now = deps.now();
    await c.env.DB.prepare(
      'INSERT OR REPLACE INTO polling_settings(owner,timezone,start_hour,end_hour,mode) VALUES(?,?,?,?,?)',
    )
      .bind(OWNER_ID, timezone, start, end, mode)
      .run();
    await audit(c.env.DB, now, {
      owner: OWNER_ID,
      actor: `owner:${c.var.session.handle}`,
      action: 'polling.update',
      outcome: 'ok',
      detail: mode,
    });
    return c.json(await polling(c.env));
  });
  r.post('/polling/callbacks/:id/test', async (c) => {
    const result = await testSubscription(c.env, deps, c.req.param('id'));
    return result === null ? fail(404, 'not_found') : c.json({ result });
  });
  r.delete('/polling/callbacks/:id', async (c) => {
    if (!(await removeSubscription(c.env.DB, c.req.param('id')))) return fail(404, 'not_found');
    await requestSync(c.env, deps);
    await audit(c.env.DB, deps.now(), {
      owner: OWNER_ID,
      actor: `owner:${c.var.session.handle}`,
      action: 'event.unsubscribe',
      outcome: 'ok',
    });
    return c.body(null, 204);
  });

  r.get('/courier', async (c) => c.json(await manage(c.env, deps, undefined, true)));
  r.post('/courier', async (c) => {
    try {
      const state = await manage(c.env, deps, await jsonBody(c.req.raw));
      await requestSync(c.env, deps);
      return c.json(state);
    } catch (err) {
      return fail(400, err instanceof Refusal ? err.message : 'verification_failed');
    }
  });
  return r;
}
