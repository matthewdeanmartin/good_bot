import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { audit } from '../src/audit';
import { createApp } from '../src/app';
import { scopesFor } from '../src/capabilities';
import { MAX_SECONDS } from '../src/owner/sessions';
import { FakeMastodon } from './fake-mastodon';

const UI = 'http://127.0.0.1:4280';
const T0 = 1_900_000_000;

// OWNER_ACTORS in vitest.config.ts: me@social.example, alt@other.example
const READ_ONLY = scopesFor([]);
const ALL = scopesFor(['mutes_blocks', 'favourites', 'follows', 'lists']);

function fake(): FakeMastodon {
  return new FakeMastodon(
    new Map([
      ['tok_me', { instance: 'social.example', id: '101', username: 'me', scopes: READ_ONLY }],
      ['tok_proj', { instance: 'social.example', id: '102', username: 'proj', scopes: ALL }],
      ['tok_alt', { instance: 'other.example', id: '9001', username: 'alt', scopes: READ_ONLY }],
      ['tok_side', { instance: 'third.example', id: '7', username: 'side', scopes: READ_ONLY }],
      // An instance that can't report app scopes (pre-4.3): refused, fail closed.
      ['tok_old', { instance: 'old.example', id: '8', username: 'old', scopes: null }],
      [
        'tok_stranger',
        { instance: 'social.example', id: '666', username: 'stranger', scopes: READ_ONLY },
      ],
      [
        'tok_remote',
        {
          instance: 'social.example',
          id: '667',
          username: 'me',
          acct: 'me@elsewhere.example',
          scopes: null,
        },
      ],
      [
        'tok_greedy',
        {
          instance: 'social.example',
          id: '103',
          username: 'greedy',
          scopes: [...READ_ONLY, 'write:statuses'],
        },
      ],
      [
        'tok_umbrella',
        { instance: 'social.example', id: '104', username: 'umbrella', scopes: ['read', 'write'] },
      ],
      [
        'tok_short',
        { instance: 'social.example', id: '105', username: 'short', scopes: ['read:accounts'] },
      ],
    ]),
  );
}

class Client {
  clock = T0;
  session = '';
  readonly mastodon = fake();
  private readonly app = createApp({ fetch: this.mastodon.fetch, now: () => this.clock });

  async call(
    method: string,
    path: string,
    body?: unknown,
    opts: { origin?: string | null; session?: string; env?: Partial<Env> } = {},
  ): Promise<{ status: number; json: Record<string, unknown>; headers: Headers; raw: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const origin = opts.origin === undefined ? UI : opts.origin;
    if (origin !== null) headers['Origin'] = origin;
    const session = opts.session ?? this.session;
    if (session !== '') headers['Authorization'] = `Bearer ${session}`;
    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
    const ctx = createExecutionContext();
    const res = await this.app.fetch(
      new Request(`https://good-bot.test${path}`, init),
      { ...env, ...opts.env },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    const raw = await res.text();
    return {
      status: res.status,
      json: raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>),
      headers: res.headers,
      raw,
    };
  }

  async signIn(token = 'tok_me', instance = 'social.example'): Promise<void> {
    const res = await this.call('POST', '/owner/session', { instance, access_token: token });
    expect(res.status).toBe(201);
    this.session = res.json['session'] as string;
  }

  async connect(
    token: string,
    instance: string,
    label: string,
    capabilities: string[] = [],
    extra: object = {},
  ) {
    return this.call('POST', '/owner/accounts', {
      instance,
      access_token: token,
      label,
      capabilities,
      ...extra,
    });
  }
}

async function wipe(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM owner_sessions'),
    env.DB.prepare('DELETE FROM owned_accounts'),
    env.DB.prepare('DELETE FROM audit_log'),
  ]);
}

let c: Client;
beforeEach(async () => {
  await wipe();
  c = new Client();
});

describe('owner API gatekeeping', () => {
  it('answers 503 when the owner secrets are not configured', async () => {
    const res = await c.call('GET', '/owner/accounts', undefined, { env: { OWNER_ACTORS: '' } });
    expect(res).toMatchObject({ status: 503, json: { error: 'owner_unconfigured' } });
    const badKey = await c.call('GET', '/owner/accounts', undefined, {
      env: { TOKEN_MASTER_KEY: 'short' },
    });
    expect(badKey.status).toBe(503);
  });

  it.each([[null], ['https://evil.example'], ['http://127.0.0.1:4281']])(
    'refuses origin %s',
    async (origin) => {
      const res = await c.call(
        'POST',
        '/owner/session',
        { instance: 'social.example', access_token: 'tok_me' },
        { origin },
      );
      expect(res).toMatchObject({ status: 403, json: { error: 'bad_origin' } });
      expect(c.mastodon.calls).toEqual([]);
    },
  );

  it('answers CORS preflight for the UI origin only', async () => {
    const res = await c.call('OPTIONS', '/owner/accounts');
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(UI);
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
  });

  it('requires a session for everything but sign-in', async () => {
    expect((await c.call('GET', '/owner/accounts')).status).toBe(401);
    expect((await c.call('GET', '/owner/accounts', undefined, { session: 'made-up' })).status).toBe(
      401,
    );
  });
});

describe('POST /owner/session', () => {
  it('signs in an OWNER_ACTORS handle and discards the Mastodon token', async () => {
    const res = await c.call('POST', '/owner/session', {
      instance: 'social.example',
      access_token: 'tok_me',
    });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ owner: 'me@social.example', expires_at: T0 + MAX_SECONDS });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(UI);
    c.session = res.json['session'] as string;
    expect((await c.call('GET', '/owner/session')).json).toEqual({
      owner: 'me@social.example',
      expires_at: T0 + MAX_SECONDS,
    });
    const dump = JSON.stringify(await env.DB.prepare('SELECT * FROM owner_sessions').all());
    expect(dump).not.toContain('tok_me');
    expect(dump).not.toContain(c.session);
  });

  it('never contacts an instance that hosts no owner identity', async () => {
    const res = await c.call('POST', '/owner/session', {
      instance: 'evil.example',
      access_token: 'tok_me',
    });
    expect(res).toMatchObject({ status: 403, json: { error: 'not_owner' } });
    expect(c.mastodon.calls).toEqual([]);
  });

  it('refuses a non-owner account on an owner instance', async () => {
    const res = await c.call('POST', '/owner/session', {
      instance: 'social.example',
      access_token: 'tok_stranger',
    });
    expect(res).toMatchObject({ status: 403, json: { error: 'not_owner' } });
  });

  it('refuses a remote account that happens to share the username', async () => {
    const res = await c.call('POST', '/owner/session', {
      instance: 'social.example',
      access_token: 'tok_remote',
    });
    expect(res.status).toBe(403);
  });

  it.each([
    [{ instance: 'https://social.example', access_token: 't' }, 'invalid_instance'],
    [{ instance: '10.0.0.1', access_token: 't' }, 'invalid_instance'],
    [{ instance: 'social.example' }, 'missing_field:access_token'],
    [{ instance: 'social.example', access_token: 't', admin: true }, 'unknown_field:admin'],
    ['not json', 'body_not_object'],
  ])('rejects bad input %j', async (body, error) => {
    expect((await c.call('POST', '/owner/session', body)).json).toEqual({ error });
  });

  it('maps upstream failures to fixed codes without upstream text', async () => {
    const bad = await c.call('POST', '/owner/session', {
      instance: 'social.example',
      access_token: 'nope',
    });
    expect(bad).toMatchObject({ status: 401, json: { error: 'upstream_unauthorized' } });
    c.mastodon.failures.set('social.example', 500);
    const down = await c.call('POST', '/owner/session', {
      instance: 'social.example',
      access_token: 'tok_me',
    });
    expect(down).toMatchObject({ status: 502, json: { error: 'instance_unavailable' } });
    expect(down.raw).not.toContain('secret upstream text');
    c.mastodon.failures.set('social.example', 429);
    const limited = await c.call('POST', '/owner/session', {
      instance: 'social.example',
      access_token: 'tok_me',
    });
    expect(limited.json).toEqual({ error: 'instance_rate_limited' });
  });

  it('upgrades a live 30-day login once from its original start and leaves expired cookies rejected', async () => {
    await c.signIn();
    const old = () =>
      env.DB.prepare('UPDATE owner_sessions SET expires_at=created_at+2592000').run();
    await old();
    c.clock += 29 * 86400;
    expect((await c.call('GET', '/owner/session')).json).toEqual({
      owner: 'me@social.example',
      expires_at: T0 + MAX_SECONDS,
    });
    c.clock += 2 * 86400;
    expect((await c.call('GET', '/owner/session')).status).toBe(200);
    await old();
    expect((await c.call('GET', '/owner/session')).status).toBe(401);
  });
  it('keeps an idle login for 365 days without extending it on use', async () => {
    await c.signIn();
    c.clock += 365 * 86400 - 1;
    expect((await c.call('GET', '/owner/session')).status).toBe(200);
    c.clock += 1;
    expect((await c.call('GET', '/owner/session')).status).toBe(401);
  });

  it('logs out', async () => {
    await c.signIn();
    expect((await c.call('DELETE', '/owner/session')).status).toBe(204);
    expect((await c.call('GET', '/owner/session')).status).toBe(401);
  });

  it('lets an enrolled approver account sign in, until it is revoked', async () => {
    await c.signIn();
    const side = await c.connect('tok_side', 'third.example', 'side');
    const id = (side.json['account'] as { id: string }).id;
    const viaSide = new Client();
    expect(
      (
        await viaSide.call('POST', '/owner/session', {
          instance: 'third.example',
          access_token: 'tok_side',
        })
      ).status,
    ).toBe(403);
    await c.call('PATCH', `/owner/accounts/${id}`, { approver: true });
    await viaSide.signIn('tok_side', 'third.example');
    await c.call('POST', `/owner/accounts/${id}/revoke`);
    expect((await viaSide.call('GET', '/owner/session')).status).toBe(401);
    const after = new Client();
    expect(
      (
        await after.call('POST', '/owner/session', {
          instance: 'third.example',
          access_token: 'tok_side',
        })
      ).status,
    ).toBe(403);
  });
});

describe('accounts', () => {
  beforeEach(async () => {
    await c.signIn();
  });

  it('connects 3 accounts across 2 instances with exactly the scopes their capabilities need', async () => {
    const me = await c.connect('tok_me', 'social.example', 'me', [], { purpose: 'personal' });
    const proj = await c.connect(
      'tok_proj',
      'social.example',
      'proj',
      ['lists', 'follows', 'favourites', 'mutes_blocks'],
      {
        client_id: 'cid',
        client_secret: 'csecret_proj',
      },
    );
    const alt = await c.connect('tok_alt', 'other.example', 'alt');
    expect([me.status, proj.status, alt.status]).toEqual([201, 201, 201]);
    expect(proj.json['account']).toMatchObject({
      handle: 'proj@social.example',
      scopes_granted: [...ALL].sort(),
      health: 'ok',
      approver: false,
      courier_ok: false,
      status: 'active',
    });
    const list = await c.call('GET', '/owner/accounts');
    expect((list.json['accounts'] as { label: string }[]).map((a) => a.label)).toEqual([
      'alt',
      'me',
      'proj',
    ]);
    expect(list.raw).not.toMatch(/tok_|csecret|sealed/);
  });

  it('stores no plaintext token or client secret anywhere in D1', async () => {
    await c.connect('tok_me', 'social.example', 'me');
    await c.connect(
      'tok_proj',
      'social.example',
      'proj',
      ['lists', 'follows', 'favourites', 'mutes_blocks'],
      {
        client_id: 'cid',
        client_secret: 'csecret_proj',
      },
    );
    await c.connect('tok_alt', 'other.example', 'alt');
    const tables = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`,
    ).all<{ name: string }>();
    let dump = '';
    for (const { name } of tables.results) {
      dump += JSON.stringify((await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results);
    }
    for (const secret of ['tok_me', 'tok_proj', 'tok_alt', 'csecret_proj', c.session]) {
      expect(dump).not.toContain(secret);
    }
  });

  it.each([
    ['tok_greedy', 'excess_scopes', ['write:statuses']],
    ['tok_umbrella', 'excess_scopes', ['read', 'write']],
    [
      'tok_short',
      'missing_scopes',
      READ_ONLY.filter((s) => !['read:accounts', 'read:favourites', 'push'].includes(s)),
    ],
  ])('refuses %s (%s)', async (token, error, scopes) => {
    const res = await c.connect(token, 'social.example', 'x');
    expect(res).toMatchObject({ status: 400, json: { error, scopes } });
  });

  it('refuses a token whose scopes the instance cannot report', async () => {
    const res = await c.connect('tok_old', 'old.example', 'old');
    expect(res).toMatchObject({ status: 400, json: { error: 'scopes_unverifiable' } });
    expect((await c.call('GET', '/owner/accounts')).json['accounts']).toEqual([]);
  });

  it('refuses duplicates, label clashes and bad input', async () => {
    await c.connect('tok_me', 'social.example', 'me');
    expect((await c.connect('tok_me', 'social.example', 'again')).json).toEqual({
      error: 'already_connected',
    });
    expect((await c.connect('tok_alt', 'other.example', 'me')).json).toEqual({
      error: 'label_taken',
    });
    expect((await c.connect('tok_alt', 'other.example', 'Bad Label')).json).toEqual({
      error: 'invalid_field:label',
    });
    expect((await c.connect('tok_alt', 'other.example', 'a', ['post_statuses'])).json).toEqual({
      error: 'invalid_field:capabilities',
    });
    expect((await c.connect('tok_alt', 'other.example', 'a', ['lists', 'lists'])).json).toEqual({
      error: 'invalid_field:capabilities',
    });
    expect((await c.connect('tok_alt', 'other.example', 'a', [], { client_id: 'x' })).json).toEqual(
      {
        error: 'client_id_and_secret_go_together',
      },
    );
    expect((await c.connect('tok_remote', 'social.example', 'r')).json).toEqual({
      error: 'not_a_local_account',
    });
    expect((await c.connect('tok_alt', 'nope', 'a')).json).toEqual({ error: 'invalid_instance' });
    expect((await c.connect('bogus', 'other.example', 'a')).json).toEqual({
      error: 'upstream_unauthorized',
    });
    expect((await c.call('POST', '/owner/accounts', [])).json).toEqual({
      error: 'body_not_object',
    });
  });

  it('reconnects in place, keeping history, and only as the same account', async () => {
    const set = (token: string, id: string, username: string, scopes: string[]) =>
      c.mastodon.tokens.set(token, { instance: 'social.example', id, username, scopes });
    const older = READ_ONLY.filter((s) => s !== 'read:favourites');
    set('tok_before', '101', 'me', older);
    const client = { client_id: 'cid', client_secret: 'csecret' };
    const first = await c.connect('tok_before', 'social.example', 'me', [], client);
    // Accounts from before the favourites scope still connect and work.
    expect(first).toMatchObject({ status: 201, json: { account: { health: 'ok' } } });
    const id = (first.json['account'] as { id: string }).id;
    await c.call('PATCH', `/owner/accounts/${id}`, { discovery: true, purpose: 'kept' });
    await env.DB.prepare(
      'INSERT INTO account_health(owner,account,retry_at) SELECT owner,id,9999999999 FROM owned_accounts WHERE id=?',
    )
      .bind(id)
      .run();
    set('tok_after', '101', 'me', ALL);
    const all = ['lists', 'follows', 'favourites', 'mutes_blocks'];
    const again = await c.connect('tok_after', 'social.example', 'ignored', all, {
      ...client,
      reconnect: id,
    });
    expect(again).toMatchObject({
      status: 200,
      json: {
        account: {
          id,
          label: 'me',
          purpose: 'kept',
          discovery: true,
          scopes_granted: [...ALL].sort(),
        },
      },
    });
    expect([...c.mastodon.revoked]).toEqual(['tok_before']);
    expect(await env.DB.prepare('SELECT count(*) AS n FROM account_health').first('n')).toBe(0);
    // The same token coming back must stay usable.
    await c.connect('tok_after', 'social.example', 'me', all, { ...client, reconnect: id });
    expect(c.mastodon.revoked.has('tok_after')).toBe(false);
    for (const [token, target] of [
      ['tok_stranger', id],
      ['tok_me', 'acct_missing'],
    ] as const)
      expect(
        (await c.connect(token, 'social.example', 'me', [], { reconnect: target })).json,
      ).toEqual({ error: 'different_account' });
    expect((await c.call('POST', `/owner/accounts/${id}/verify`)).json['account']).toMatchObject({
      health: 'ok',
    });
    // It also restores an account whose access was revoked.
    await c.call('POST', `/owner/accounts/${id}/revoke`);
    expect(
      (await c.connect('tok_me', 'social.example', 'me', [], { reconnect: id })).json['account'],
    ).toMatchObject({ id, status: 'active' });
  });

  it('updates settings, but capabilities need a reconnect', async () => {
    const id = (
      (await c.connect('tok_me', 'social.example', 'me')).json['account'] as { id: string }
    ).id;
    await c.connect('tok_alt', 'other.example', 'alt');
    const res = await c.call('PATCH', `/owner/accounts/${id}`, {
      label: 'personal',
      purpose: 'family and hobbies',
      approver: true,
      courier_ok: true,
    });
    expect(res.json['account']).toMatchObject({
      label: 'personal',
      purpose: 'family and hobbies',
      approver: true,
      courier_ok: true,
    });
    expect(
      (await c.call('PATCH', `/owner/accounts/${id}`, { capabilities: ['lists'] })).json,
    ).toEqual({
      error: 'reconnect_to_change_capabilities',
    });
    expect((await c.call('PATCH', `/owner/accounts/${id}`, { label: 'alt' })).json).toEqual({
      error: 'label_taken',
    });
    expect((await c.call('PATCH', `/owner/accounts/${id}`, { approver: 'yes' })).json).toEqual({
      error: 'invalid_field:approver',
    });
    expect((await c.call('PATCH', '/owner/accounts/acct_missing', { purpose: 'x' })).status).toBe(
      404,
    );
  });

  it('re-verifies an account and records its health', async () => {
    const id = (
      (await c.connect('tok_me', 'social.example', 'me')).json['account'] as { id: string }
    ).id;
    c.clock += 60;
    expect((await c.call('POST', `/owner/accounts/${id}/verify`)).json['account']).toMatchObject({
      health: 'ok',
      last_verified_at: T0 + 60,
    });
    c.mastodon.revoked.add('tok_me');
    expect((await c.call('POST', `/owner/accounts/${id}/verify`)).json['account']).toMatchObject({
      health: 'unauthorized',
    });
    c.mastodon.revoked.clear();
    c.mastodon.tokens.set('tok_me', {
      instance: 'social.example',
      id: '101',
      username: 'renamed',
      scopes: READ_ONLY,
    });
    expect((await c.call('POST', `/owner/accounts/${id}/verify`)).json['account']).toMatchObject({
      health: 'identity_changed',
    });
    expect((await c.call('POST', '/owner/accounts/acct_missing/verify')).status).toBe(404);
  });

  it('revokes upstream when client credentials are known, and forgets the token', async () => {
    const withClient = (
      await c.connect('tok_alt', 'other.example', 'alt', [], {
        client_id: 'cid',
        client_secret: 'csec',
      })
    ).json['account'] as { id: string };
    const res = await c.call('POST', `/owner/accounts/${withClient.id}/revoke`);
    expect(res.json).toMatchObject({
      revoked_upstream: true,
      account: { status: 'revoked', health: 'revoked' },
    });
    expect(c.mastodon.revoked.has('tok_alt')).toBe(true);
    const row = await env.DB.prepare(
      'SELECT token_sealed, client_secret_sealed FROM owned_accounts WHERE id = ?1',
    )
      .bind(withClient.id)
      .first();
    expect(row).toEqual({ token_sealed: null, client_secret_sealed: null });
    expect((await c.call('POST', `/owner/accounts/${withClient.id}/verify`)).status).toBe(404);
    expect(
      (await c.call('PATCH', `/owner/accounts/${withClient.id}`, { approver: true })).json,
    ).toEqual({
      error: 'account_revoked',
    });

    const local = (await c.connect('tok_me', 'social.example', 'me')).json['account'] as {
      id: string;
    };
    expect((await c.call('POST', `/owner/accounts/${local.id}/revoke`)).json).toMatchObject({
      revoked_upstream: false,
    });
    expect((await c.call('POST', '/owner/accounts/acct_missing/revoke')).status).toBe(404);
  });

  it('purges every row for an account', async () => {
    const id = (
      (await c.connect('tok_me', 'social.example', 'me')).json['account'] as { id: string }
    ).id;
    expect((await c.call('DELETE', `/owner/accounts/${id}`)).status).toBe(204);
    expect((await c.call('DELETE', `/owner/accounts/${id}`)).status).toBe(404);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM owned_accounts').first<{
      n: number;
    }>();
    expect(count?.n).toBe(0);
  });

  it('filters by initiator before limiting, including historical rows and excluding probes', async () => {
    const record = (actor: string, action: string, detail = 'ok', owner = 'owner') =>
      audit(env.DB, T0, { owner, actor, action, target: 'read', detail, outcome: 'ok' });
    await record('mcp:look', 'mcp.tools.call', 'authenticated');
    await record('mcp:secretary', 'shift.served');
    await record('mcp:courier', 'courier.reply');
    await record('mcp:look', 'mcp.refusal', 'discovery_disabled');
    await record('mcp:look', 'mcp.refusal', 'authentication_required');
    await record('mcp:look', 'mcp.refusal', 'invalid_token');
    await record('mcp:look', 'mcp.tools.list', 'anonymous');
    await record('mcp:look', 'oauth.token', 'refresh');
    await record('anonymous', 'session.create');
    await record('owner', 'courier.resume');
    await record('courier:123', 'courier.pause');
    await record('cron', 'poll.notifications');
    await record('system', 'courier.check');
    await record('mcp:look', 'mcp.tools.call', 'authenticated', 'other-owner');
    const page = async (source: string) =>
      (await c.call('GET', '/owner/audit?source=' + source)).json as {
        entries: { action: string; source: string }[];
        nextBefore: number | null;
      };
    const first = await page('agent&limit=2');
    expect(first.entries.map((e) => e.action)).toEqual(['mcp.refusal', 'courier.reply']);
    expect(first.entries.every((e) => e.source === 'agent')).toBe(true);
    await record('mcp:look', 'mcp.tools.call', 'authenticated');
    const second = await page('agent&limit=2&before=' + String(first.nextBefore));
    expect(second.entries.map((e) => e.action)).toEqual(['shift.served', 'mcp.tools.call']);
    expect(second.nextBefore).toBeNull();
    expect((await page('owner')).entries.map((e) => e.action)).toEqual([
      'courier.pause',
      'courier.resume',
      'session.create',
    ]);
    expect((await page('background')).entries.map((e) => e.action)).toEqual([
      'courier.check',
      'poll.notifications',
    ]);
    expect((await page('other')).entries).toHaveLength(5);
    for (const query of ['source=bogus', 'before=-1', 'before=1.5']) {
      expect((await c.call('GET', '/owner/audit?' + query)).status).toBe(400);
    }
  });

  it('keeps an audit trail without secrets', async () => {
    await c.connect(
      'tok_proj',
      'social.example',
      'proj',
      ['lists', 'follows', 'favourites', 'mutes_blocks'],
      {
        client_id: 'cid',
        client_secret: 'csecret_proj',
      },
    );
    await c.call(
      'POST',
      '/owner/session',
      { instance: 'evil.example', access_token: 'tok_x' },
      { session: '' },
    );
    const res = await c.call('GET', '/owner/audit?limit=500');
    const actions = (res.json['entries'] as { action: string; outcome: string }[]).map(
      (e) => `${e.action}:${e.outcome}`,
    );
    expect(actions).toEqual(['session.create:denied', 'account.connect:ok', 'session.create:ok']);
    expect(res.raw).not.toMatch(/tok_|csecret/);
  });
});

it('limits discovery settings and exceptions to the owner and active opted-in account', async () => {
  const run = (body: object) => c.call('POST', '/owner/people', body);
  expect((await run({ action: 'view' })).status).toBe(401);
  await c.signIn();
  const res = await c.connect('tok_me', 'social.example', 'personal');
  const account = (res.json['account'] as { id: string }).id;
  await c.call('PATCH', '/owner/accounts/' + account, { discovery: true });
  expect((await run({ action: 'view', account: 'wrong' })).status).toBe(400);
  expect((await run({ action: 'defaults', rules: { daily: 11 } })).status).toBe(400);
  expect((await run({ action: 'defaults', rules: { daily: 2, days: 7 } })).json).toMatchObject({
    daily: 2,
    rules: { days: 7 },
  });
  await env.DB.prepare(
    `WITH RECURSIVE t(n) AS (SELECT 200 UNION ALL SELECT n+1 FROM t WHERE n<220)
 INSERT INTO follow_candidates(owner,account,remote_id,handle,kind,last_touch,strength,metrics)
 SELECT owner,id,CAST(n AS TEXT),'user'||n,'reply',?,6,'{"boosts":2}' FROM t,owned_accounts WHERE label='personal'`,
  )
    .bind(T0 - 8 * 86400)
    .run();
  const view = await run({ action: 'view', account });
  expect(view.json).toMatchObject({ inherited: true, stats: { raw: 21, reasons: { stale: 21 } } });
  const rows = view.json['rows'] as { seq: number }[];
  expect(rows).toHaveLength(20);
  expect(
    (await run({ action: 'view', account, before: view.json['before'] })).json['rows'],
  ).toHaveLength(1);
  const update = { action: 'settings', account, rubric: 'Prefer original writing' };
  expect((await run({ ...update, rules: { days: 14 } })).json).toMatchObject({
    inherited: false,
    daily: 2,
    rubric: update.rubric,
    stats: { awaiting_screening: 21 },
  });
  const hide = { action: 'preference', account, seq: rows[0]?.seq, preference: 'exclude' };
  expect((await run(hide)).json).toMatchObject({ stats: { reasons: { owner_excluded: 1 } } });
  expect((await run({ ...hide, seq: 999999 })).status).toBe(400);
  expect((await run({ ...hide, preference: null })).json).toMatchObject({
    stats: { awaiting_screening: 21 },
  });
  expect((await run({ ...update, rules: null })).json).toMatchObject({
    inherited: true,
    rules: { days: 7 },
  });
  await env.DB.prepare('DELETE FROM discovery_settings').run();
});
