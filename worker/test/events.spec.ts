import { env } from 'cloudflare:workers';
import { createMessageBatch } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { createApp } from '../src/app';
import { READ_SCOPES } from '../src/capabilities';
import { pollingState, withinHours } from '../src/cron/window';
import { importMasterKey } from '../src/crypto/vault';
import { callbackUrl, notify } from '../src/mcp/events';
import { insertAccount } from '../src/owner/accounts';
import { createSession } from '../src/owner/sessions';
import { fromB64, sha256Hex } from '../src/util/b64';

const origin = 'https://good-bot.test';
const redirect = 'https://dot.example/callback';
const hook = 'https://agent.example/webhooks/good-bot';
const config = { ...env, MCP_REDIRECT_URI: redirect };
const db = env.DB;
const start = 1_900_000_000; // 13:46 in New York
const secretOf = (n: number) => 'whsec_' + btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
const secret = secretOf(7);
const access = 'a'.repeat(43);
interface Delivery {
  headers: Headers;
  body: string;
  init: RequestInit;
}
let now = start;
let session = '';
let deliveries: Delivery[] = [];
let mastodon: URL[] = [];
let feed: unknown[] = [];
let answer: (body: Record<string, unknown>) => Response;
const echo = (body: Record<string, unknown>) =>
  Response.json(body['type'] === 'verification' ? { challenge: body['challenge'] } : {});
const deps = {
  now: () => now,
  fetch: (url: string, init?: RequestInit) => {
    if (url !== hook) {
      const u = new URL(url);
      mastodon.push(u);
      return Promise.resolve(Response.json(u.pathname.endsWith('/notifications') ? feed : []));
    }
    const body = init?.body as string;
    deliveries.push({ headers: new Headers(init?.headers), body, init: init! });
    return Promise.resolve().then(() => answer(JSON.parse(body) as Record<string, unknown>));
  },
};
const app = createApp(deps);
async function rpc(method: string, params: unknown = {}, token: string | null = access) {
  const res = await app.request(
    origin + '/mcp/look',
    {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    },
    config,
  );
  return res.json<{
    result?: Record<string, unknown>;
    error?: { code: number; data?: Record<string, unknown> };
  }>();
}
const args = (extra: object = {}, delivery: object = {}) => ({
  name: 'inbox.updated',
  arguments: {},
  delivery: { mode: 'webhook', url: hook, secret, ...delivery },
  ...extra,
});
const subscribe = (extra: object = {}, delivery: object = {}) =>
  rpc('events/subscribe', args(extra, delivery));
const polled = { arguments: { poll: true } };
const owner = (path: string, method = 'GET', body?: unknown) =>
  app.request(
    origin + '/owner/polling' + path,
    {
      method,
      headers: {
        Origin: env.OWNER_UI_ORIGIN,
        Authorization: 'Bearer ' + session,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    config,
  );
/** Checks a request the way a Standard Webhooks receiver does. */
async function signedBy(d: Delivery, key: string) {
  const id = d.headers.get('webhook-id')!,
    at = d.headers.get('webhook-timestamp')!;
  const hmac = await crypto.subtle.importKey(
    'raw',
    fromB64(key.slice(6)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const checks = d.headers
    .get('webhook-signature')!
    .split(' ')
    .map((s) =>
      crypto.subtle.verify(
        'HMAC',
        hmac,
        fromB64(s.slice(3)),
        new TextEncoder().encode(id + '.' + at + '.' + d.body),
      ),
    );
  return (await Promise.all(checks)).includes(true);
}
let serial = 0;
const add = (label: string, bucket = 'needs_you', at = now) =>
  db
    .prepare(
      `INSERT INTO items(owner,account,event_key,ref,bucket,kind,sender_id,status_id,body,received_at,rule_version)
      SELECT owner,id,?1,'i_'||?1,?2,'dm','8','9','private words',?3,1 FROM owned_accounts WHERE label=?4`,
    )
    .bind(String(++serial).padStart(16, '0'), bucket, at, label)
    .run();
const row = () => db.prepare('SELECT * FROM event_subscriptions').first();
const events = () =>
  deliveries
    .map((d) => JSON.parse(d.body) as Record<string, unknown>)
    .filter((b) => !('type' in b));

beforeEach(async () => {
  await db.batch(
    [
      'polling_settings',
      'shift_packets',
      'mcp_grants',
      'owned_accounts',
      'owner_sessions',
      'owner_control',
      'poll_hosts',
      'audit_log',
    ].map((t) => db.prepare('DELETE FROM ' + t)),
  );
  now = start;
  deliveries = [];
  mastodon = [];
  feed = [];
  answer = echo;
  session = (await createSession(db, 'owner', 'me@social.example', now)).token;
  const key = await importMasterKey(env.TOKEN_MASTER_KEY);
  for (const [i, label] of ['a1', 'a2', 'b1'].entries())
    await insertAccount(
      db,
      key,
      {
        owner: 'owner',
        instance: label.charAt(0) + '.example',
        accountId: String(i + 1),
        handle: label + '@' + label.charAt(0) + '.example',
        actorUri: null,
        label,
        purpose: '',
        scopesGranted: [...READ_SCOPES],
        token: 't_' + label,
        client: null,
      },
      now,
    );
  await db
    .prepare(
      "INSERT INTO mcp_grants(id,owner,audience,redirect_uri,challenge,expires_at,access_hash,access_until,created_at,role) VALUES('g','owner',?,?,'c',?,?,?,0,'secretary')",
    )
    .bind(origin + '/mcp/look', redirect, now + 9e6, await sha256Hex(access), now + 9e6)
    .run();
});

describe('polling hours', () => {
  it('follows local time, daylight saving and overnight windows', () => {
    const at = (iso: string) => Date.parse(iso) / 1000;
    const day = { timezone: 'America/New_York', start_hour: 8, end_hour: 23 };
    expect(withinHours(day, at('2026-01-05T12:59:00Z'))).toBe(false);
    expect(withinHours(day, at('2026-01-05T13:00:00Z'))).toBe(true);
    expect(withinHours(day, at('2026-07-05T12:00:00Z'))).toBe(true);
    expect(withinHours(day, at('2026-01-06T03:59:00Z'))).toBe(true);
    expect(withinHours(day, at('2026-01-06T04:00:00Z'))).toBe(false);
    const night = { timezone: 'UTC', start_hour: 22, end_hour: 6 };
    expect(withinHours(night, at('2026-01-05T23:00:00Z'))).toBe(true);
    expect(withinHours(night, at('2026-01-05T05:59:00Z'))).toBe(true);
    expect(withinHours(night, at('2026-01-05T06:00:00Z'))).toBe(false);
    expect(withinHours({ ...day, end_hour: 24 }, at('2026-01-06T04:59:00Z'))).toBe(true);
  });
  it('needs a live callback, and lets the owner change the hours', async () => {
    expect(await (await owner('')).json()).toMatchObject({
      mode: 'agent',
      timezone: 'America/New_York',
      start_hour: 8,
      end_hour: 23,
      state: 'no_callback',
      callbacks: [],
    });
    await subscribe();
    expect(await pollingState(config, now)).toBe('not_requested');
    const hours = { mode: 'always', timezone: 'Europe/Paris', start_hour: 8, end_hour: 18 };
    expect(await (await owner('', 'PATCH', hours)).json()).toMatchObject({
      ...hours,
      state: 'quiet_hours',
      callbacks: [
        {
          client_id: 'good_bot_dot',
          event: 'inbox.updated',
          poll: false,
          host: 'agent.example',
          last_result: null,
        },
      ],
    });
    for (const bad of [
      { ...hours, timezone: 'Mars/Olympus' },
      { ...hours, mode: 'sometimes' },
      { ...hours, end_hour: 8 },
      { ...hours, start_hour: 24 },
      { ...hours, start_hour: 1.5 },
      { timezone: 'UTC' },
    ])
      expect((await owner('', 'PATCH', bad)).status).toBe(400);
    await owner('', 'PATCH', { ...hours, end_hour: 23 });
    expect(await pollingState(config, now)).toBe('on');
    await owner('', 'PATCH', { ...hours, end_hour: 23, mode: 'never' });
    expect(await pollingState(config, now)).toBe('off');
    // The agent turns polling on and off with its own subscription.
    await owner('', 'PATCH', { ...hours, end_hour: 23, mode: 'agent' });
    await subscribe(polled);
    expect(await pollingState(config, now)).toBe('on');
    await rpc('events/unsubscribe', args(polled));
    expect(await pollingState(config, now)).toBe('not_requested');
    await subscribe(polled);
    await db.prepare("INSERT INTO owner_control VALUES('owner',1)").run();
    expect(await pollingState(config, now)).toBe('paused');
    await db.prepare('DELETE FROM owner_control').run();
    // Lower access, a removed client registration and expiry each end it.
    await db.prepare("UPDATE mcp_grants SET role='look'").run();
    expect(await pollingState(config, now)).toBe('no_callback');
    await db.prepare("UPDATE mcp_grants SET role='courier'").run();
    expect(await pollingState(env, now)).toBe('no_callback');
    expect(await pollingState(config, now + 86400)).toBe('no_callback');
    expect(await pollingState(config, now)).toBe('on');
    await db.prepare('DELETE FROM mcp_grants').run();
    expect(await row()).toBeNull();
  });
});

describe('MCP Events', () => {
  it('advertises its events and verifies a callback before trusting it', async () => {
    const init = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'agent', version: '1' },
    });
    expect(init.result).toMatchObject({ capabilities: { events: {} } });
    expect((await rpc('events/list', {}, null)).result).toMatchObject({
      events: [
        { name: 'courier.reply', delivery: ['webhook'] },
        { name: 'dm.received' },
        { name: 'inbox.updated' },
      ],
    });
    const { result } = await subscribe();
    expect(result).toEqual({
      id: expect.stringMatching(/^sub_[0-9a-f]{32}$/) as string,
      refreshBefore: new Date((now + 86400) * 1000).toISOString(),
      cursor: null,
      truncated: false,
    });
    const [challenge] = deliveries;
    expect(JSON.parse(challenge!.body)).toMatchObject({ type: 'verification' });
    expect(challenge!.init.redirect).toBe('manual');
    expect(challenge!.headers.get('X-MCP-Subscription-Id')).toBe(result!['id']);
    expect(await signedBy(challenge!, secret)).toBe(true);
    expect(await signedBy(challenge!, secretOf(8))).toBe(false);
    expect(JSON.stringify(await row())).not.toContain(secret.slice(6, 20));
    // A refresh keeps the ID and place, without another challenge that day.
    now += 3600;
    const again = await subscribe({ ttlMs: null, cursor: null });
    expect(again.result).toMatchObject({
      id: result!['id'],
      refreshBefore: new Date((now + 7 * 86400) * 1000).toISOString(),
    });
    expect(deliveries).toHaveLength(1);
    expect((await subscribe({ ttlMs: 1 })).result).toMatchObject({
      refreshBefore: new Date((now + 300) * 1000).toISOString(),
    });
    // Moving to a newer protocol must not cost an agent its subscription.
    const modern = await app.request(
      origin + '/mcp/look',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + access,
          'MCP-Protocol-Version': '2026-07-28',
          'Mcp-Method': 'events/subscribe',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'events/subscribe',
          params: {
            ...args(),
            _meta: {
              'io.modelcontextprotocol/protocolVersion': '2026-07-28',
              'io.modelcontextprotocol/clientInfo': { name: 'agent', version: '1' },
              'io.modelcontextprotocol/clientCapabilities': {},
            },
          },
        }),
      },
      config,
    );
    expect(await modern.json()).toMatchObject({ result: { id: result!['id'] } });
    expect(deliveries).toHaveLength(1);
    const { mode: _, secret: __, ...delivery } = args().delivery;
    for (let i = 0; i < 2; i++)
      expect((await rpc('events/unsubscribe', { ...args(), delivery })).result).toEqual({});
    expect(await row()).toBeNull();
  });
  it('refuses unsafe callbacks, failed challenges and callers without inbox access', async () => {
    for (const url of [
      'http://agent.example/x',
      'https://127.0.0.1/x',
      'https://2130706433/x',
      'https://[::1]/x',
      'https://localhost/x',
      'https://printer.local/x',
      'https://db.internal./x',
      'https://user:pw@agent.example/x',
      'https://agent.example:22/x',
      'nonsense',
    ]) {
      expect(callbackUrl(url)).toBeNull();
      expect((await subscribe({}, { url })).error).toMatchObject({
        code: -32015,
        data: { reason: 'invalid_url' },
      });
    }
    expect(callbackUrl('https://box.tail1234.ts.net:8443/x')).toBeTruthy();
    expect(deliveries).toHaveLength(0);
    for (const bad of ['plain', 'whsec_', 'whsec_!!', 'whsec_' + btoa('short')])
      expect((await subscribe({}, { secret: bad })).error?.code).toBe(-32602);
    expect((await subscribe({ name: 'other' })).error?.code).toBe(-32023);
    expect((await subscribe({ arguments: { a: 1 } })).error?.code).toBe(-32602);
    expect((await rpc('events/subscribe', {})).error?.code).toBe(-32602);
    expect((await rpc('events/unsubscribe', {})).error?.code).toBe(-32602);
    const failures: [typeof answer, string][] = [
      [() => Response.json({ challenge: 'guess' }), 'challenge_failed'],
      [() => new Response('not json'), 'challenge_failed'],
      [() => new Response(null), 'challenge_failed'],
      [() => new Response('x'.repeat(9000)), 'challenge_failed'],
      [() => new Response('no', { status: 404 }), 'http_404'],
      [
        () => {
          throw new Error('offline');
        },
        'unreachable',
      ],
      [
        () => {
          throw new DOMException('slow', 'TimeoutError');
        },
        'timeout',
      ],
    ];
    for (const [reply, reason] of failures) {
      answer = reply;
      expect((await subscribe()).error).toMatchObject({ code: -32015, data: { reason } });
    }
    answer = echo;
    expect(await row()).toBeNull();
    for (const method of ['events/subscribe', 'events/unsubscribe'])
      expect((await rpc(method, args(), null)).error).toMatchObject({
        code: -32024,
        data: { reason: 'authentication_required' },
      });
    await db.prepare("UPDATE mcp_grants SET role='look'").run();
    expect((await subscribe()).error).toMatchObject({
      code: -32024,
      data: { reason: 'role_required' },
    });
    await db.prepare("UPDATE mcp_grants SET role='secretary'").run();
    expect((await subscribe({ name: 'courier.reply' })).error).toMatchObject({
      code: -32024,
      data: { reason: 'role_required', required_role: 'courier' },
    });
    await subscribe();
    await db.batch(
      Array.from({ length: 5 }, (_, i) =>
        db
          .prepare(
            "INSERT INTO event_subscriptions(id,owner,grant_id,name,url,secret,created_at,verified_at,expires_at,item_seen,hit_seen) SELECT ?,owner,grant_id,name,url,secret,created_at,verified_at,expires_at,item_seen,hit_seen FROM event_subscriptions WHERE id LIKE 'sub%'",
          )
          .bind('extra' + String(i)),
      ),
    );
    expect((await subscribe()).error?.data).toEqual({ reason: 'too_many_subscriptions' });
  });
  it('wakes the agent once for new items that need it, without their text', async () => {
    await add('a1');
    await subscribe();
    deliveries = [];
    await notify(config, deps);
    await add('a1', 'routine');
    await add('a1', 'needs_you', now - 3 * 86400);
    await notify(config, deps);
    expect(deliveries).toHaveLength(0);
    await add('b1');
    await add('a1');
    await add('a1');
    await notify(config, deps);
    await notify(config, deps);
    expect(events()).toEqual([
      {
        eventId: expect.stringMatching(/^evt_/) as string,
        name: 'inbox.updated',
        timestamp: new Date(now * 1000).toISOString(),
        data: { needs_you: 3, watch_hits: 0, accounts: ['a1', 'b1'] },
        cursor: null,
      },
    ]);
    expect(deliveries[0]!.headers.get('webhook-id')).toBe(events()[0]!['eventId']);
    expect(await signedBy(deliveries[0]!, secret)).toBe(true);
    expect(deliveries[0]!.body).not.toContain('private words');
    expect(await row()).toMatchObject({ pending: null, last_result: 'ok' });
  });
  it('retries the same event with growing gaps, then gives up on it', async () => {
    await subscribe();
    await add('a1');
    deliveries = [];
    answer = () => new Response(null, { status: 500 });
    const sent = [];
    for (let i = 0; i < 80; i++) {
      const before = deliveries.length;
      await notify(config, deps);
      if (deliveries.length > before) sent.push((now - start) / 900);
      now += 900;
    }
    expect(sent).toEqual([0, 1, 3, 7, 15, 31]);
    expect(new Set(events().map((e) => e['eventId'])).size).toBe(1);
    expect(new Set(deliveries.map((d) => d.headers.get('webhook-timestamp'))).size).toBe(6);
    expect(await row()).toMatchObject({ pending: null, attempts: 0, last_result: 'http_500' });
    answer = () => new Response(null, { status: 413 });
    await add('a1');
    await notify(config, deps);
    await notify(config, deps);
    expect(deliveries).toHaveLength(7);
    answer = () => new Response(null, { status: 410 });
    await add('a1');
    await notify(config, deps);
    expect(await row()).toBeNull();
  });
  it('signs with both secrets while one replaces the other', async () => {
    await subscribe();
    await subscribe({}, { secret: secretOf(9) });
    await add('a1');
    await notify(config, deps);
    const during = deliveries.at(-1)!;
    expect(await signedBy(during, secret)).toBe(true);
    expect(await signedBy(during, secretOf(9))).toBe(true);
    now += 3601;
    await add('a1');
    await notify(config, deps);
    expect(await signedBy(deliveries.at(-1)!, secret)).toBe(false);
    expect(await signedBy(deliveries.at(-1)!, secretOf(9))).toBe(true);
  });
  it('lets the owner test and remove a callback', async () => {
    const id = String((await subscribe()).result!['id']);
    deliveries = [];
    const path = '/callbacks/' + id;
    expect(await (await owner(path + '/test', 'POST')).json()).toEqual({ result: 'ok' });
    expect(events()[0]).toMatchObject({ data: { test: true, needs_you: 0 } });
    answer = () => {
      throw new Error('offline');
    };
    expect(await (await owner(path + '/test', 'POST')).json()).toEqual({ result: 'network' });
    expect((await owner(path, 'DELETE')).status).toBe(204);
    expect((await owner(path, 'DELETE')).status).toBe(404);
    expect((await owner(path + '/test', 'POST')).status).toBe(404);
  });
  it('announces from the queue unless the owner paused everything', async () => {
    const network = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
    try {
      const batch = createMessageBatch<{ notify: number }>('prep', [
        { id: '1', timestamp: new Date(), body: { notify: now }, attempts: 1 },
      ]);
      const real = Math.floor(Date.now() / 1000);
      await owner('', 'PATCH', { mode: 'never', timezone: 'UTC', start_hour: 0, end_hour: 24 });
      now = real;
      await db
        .prepare('UPDATE mcp_grants SET expires_at=?,access_until=?')
        .bind(real + 9e6, real + 9e6)
        .run();
      await subscribe();
      await add('a1');
      await db.prepare("INSERT INTO owner_control VALUES('owner',1)").run();
      await worker.queue(batch, config);
      expect(network).not.toHaveBeenCalled();
      await db.prepare('DELETE FROM owner_control').run();
      await worker.queue(batch, config);
      expect(network).toHaveBeenCalledTimes(1);
    } finally {
      network.mockRestore();
    }
  });
});

it('fetches the inbox when shift is called, and at most every five minutes', async () => {
  const call = async (input = {}) =>
    (await rpc('tools/call', { name: 'shift', arguments: input })).result![
      'structuredContent'
    ] as Record<string, unknown>;
  const mention = (id: string, days = 0) => ({
    id,
    type: 'follow_request',
    created_at: new Date((now - days * 86400) * 1000).toISOString(),
    account: { id: '9', acct: 'alice', bot: false },
  });
  feed = [mention('2'), mention('1', 20)];
  const first = await call();
  // Three accounts got one recent request each. The old ones are history.
  expect(first['items']).toHaveLength(3);
  expect(first).not.toHaveProperty('accounts_not_refreshed');
  expect(mastodon).toHaveLength(6);
  await call({ ack: first['packet_id'] });
  expect(mastodon).toHaveLength(6);
  now += 301;
  feed = [{ broken: true }];
  expect(await call()).toMatchObject({ accounts_not_refreshed: 3 });
  expect(mastodon.length).toBeGreaterThan(6);
});
