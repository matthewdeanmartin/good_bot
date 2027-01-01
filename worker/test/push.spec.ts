import { env } from 'cloudflare:workers';
import { createMessageBatch, createScheduledController } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { READ_SCOPES } from '../src/capabilities';
import worker from '../src/index';
import { importMasterKey } from '../src/crypto/vault';
import { insertAccount, replaceCredentials } from '../src/owner/accounts';
import { createSession } from '../src/owner/sessions';
import { answerBell, bellStates, requestSync, syncBells } from '../src/push';
import { sha256Hex, toB64u } from '../src/util/b64';

const origin = 'https://good-bot.test';
const redirect = 'https://dot.example/callback';
const hook = 'https://agent.example/hook';
const config = { ...env, MCP_REDIRECT_URI: redirect };
const db = env.DB;
const start = 1_900_000_000;
const access = 'a'.repeat(43);
const secret = 'whsec_' + btoa('k'.repeat(32));
type Json = Record<string, unknown>;
interface Registered {
  subscription: { endpoint: string; standard: boolean; keys: { p256dh: string; auth: string } };
  data: { alerts: Json; policy: string };
}
let now = start;
let session = '';
let server: CryptoKeyPair, other: CryptoKeyPair;
let serverKey = '';
let bells: Record<string, Registered | undefined> = {};
let removed: string[] = [];
let calls: string[] = [];
let events: Json[] = [];
let notes: Record<string, unknown[]> = {};
let refuse: (u: URL) => number | undefined;
let scopes = '';
let queued: { body: Json; delay: number }[] = [];
const courierScopes =
  'push read:accounts read:follows read:notifications read:statuses write:statuses';
const me = { id: '1', acct: 'a1', uri: 'https://a.example/users/a1' };
const bot = {
  id: '8',
  acct: 'bot',
  uri: 'https://a.example/users/bot',
  bot: true,
  locked: true,
  discoverable: false,
  indexable: false,
  hide_collections: true,
  source: { privacy: 'private' },
};
function mastodon(u: URL, init: RequestInit | undefined): unknown {
  const token = new Headers(init?.headers).get('Authorization')!.slice(7);
  const courier = token.startsWith('bot');
  switch (u.pathname) {
    case '/api/v1/push/subscription':
      if (init?.method === 'DELETE') {
        removed.push(token);
        bells[token] = undefined;
        return {};
      }
      bells[token] = JSON.parse(init?.body as string) as Registered;
      return { id: '1', server_key: serverKey };
    case '/api/v1/apps/verify_credentials':
      return { scopes };
    case '/api/v1/accounts/verify_credentials':
      return courier ? bot : me;
    case '/api/v2/notifications/policy':
      return { for_not_following: 'drop' };
    case '/api/v1/accounts/8/following':
      return [me];
    case '/api/v1/notifications':
      return notes[token] ?? [];
    case '/api/v1/accounts/lookup':
      return me;
    case '/api/v1/statuses':
      return { id: '900', visibility: 'direct', mentions: [{ id: '1' }] };
    default:
      return [];
  }
}
const deps = {
  now: () => now,
  fetch: (url: string, init?: RequestInit) => {
    if (url === hook) {
      const body = JSON.parse(init?.body as string) as Json;
      if (!body['type']) events.push(body);
      return Promise.resolve(Response.json({ challenge: body['challenge'] }));
    }
    const u = new URL(url);
    calls.push((init?.method ?? 'GET') + ' ' + u.host + u.pathname);
    const status = refuse(u);
    return Promise.resolve(
      status ? new Response(null, { status }) : Response.json(mastodon(u, init)),
    );
  },
};
const app = createApp(deps);
const subscribe = async (name: string, method = 'subscribe', poll?: boolean) =>
  (
    await app.request(
      origin + '/mcp/look',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + access,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'events/' + method,
          params: {
            name,
            arguments: poll === undefined ? {} : { poll },
            delivery: { mode: 'webhook', url: hook, secret },
          },
        }),
      },
      config,
    )
  ).json<{ result?: Json; error?: Json }>();
const owner = (path: string, body: object) =>
  app.request(
    origin + '/owner' + path,
    {
      method: 'POST',
      headers: {
        Origin: env.OWNER_UI_ORIGIN,
        Authorization: 'Bearer ' + session,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    config,
  );
const b64 = (value: object) => toB64u(new TextEncoder().encode(JSON.stringify(value)));
async function jwt(claims: object = {}, key = server.privateKey, alg = 'ES256') {
  const content =
    b64({ typ: 'JWT', alg }) +
    '.' +
    b64({ aud: origin, exp: now + 86400, sub: 'mailto:admin@a.example', ...claims });
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(content),
  );
  return content + '.' + toB64u(new Uint8Array(signature));
}
/** What a Mastodon server sends. The body is ciphertext nobody can open. */
const press = async (endpoint: string, authorization?: string) =>
  (
    await app.request(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          Authorization: authorization ?? 'vapid t=' + (await jwt()) + ',k=' + serverKey,
        },
        body: new Uint8Array(300),
      },
      config,
    )
  ).status;
const endpoint = (token: string) => bells[token]!.subscription.endpoint;
/** Run queued work until nothing is left, skipping the delays. */
async function drain() {
  for (let i = 0; queued.length && i < 20; i++) {
    const { body } = queued.shift()!;
    if ('sync' in body) await syncBells(config, deps);
    else await answerBell(config, deps, body as unknown as { ring: string });
  }
  expect(queued).toHaveLength(0);
}
const iso = () => new Date(now * 1000).toISOString();
const answer = (id: string, content = 'Yes, do it') => ({
  status: {
    id,
    visibility: 'direct',
    in_reply_to_id: '100',
    account: me,
    content: '<p>@bot ' + content + '</p>',
    created_at: iso(),
    mentions: [{ id: '8' }],
  },
});
const dm = (id: string) => ({
  id,
  type: 'mention',
  created_at: iso(),
  account: { id: '9', acct: 'alice', bot: false },
  status: {
    id,
    visibility: 'direct',
    account: { id: '9', acct: 'alice', bot: false },
    content: 'private words',
    created_at: iso(),
  },
});
async function connectCourier() {
  await db
    .prepare("UPDATE owned_accounts SET actor_uri=?,courier_ok=1,approver=1 WHERE label='a1'")
    .bind(me.uri)
    .run();
  const res = await owner('/courier', { instance: 'a.example', access_token: 'bot_1' });
  const { pins, push } = await res.json<{ pins: string; push: boolean }>();
  expect((await owner('/courier', { pins, primary: '1' })).status).toBe(200);
  await db
    .prepare(
      "INSERT INTO deliveries(owner,account,request,digest,at,recipient,external,status) VALUES('owner','8@a.example','request','digest',?,'1',0,'100')",
    )
    .bind(now)
    .run();
  return push;
}

beforeEach(async () => {
  await db.batch(
    [
      'push_bells',
      'courier_mail',
      'courier_stops',
      'deliveries',
      'couriers',
      'polling_settings',
      'mcp_grants',
      'owned_accounts',
      'owner_sessions',
      'owner_control',
      'poll_hosts',
      'audit_log',
    ].map((t) => db.prepare('DELETE FROM ' + t)),
  );
  now = start;
  bells = {};
  removed = [];
  calls = [];
  events = [];
  notes = {};
  queued = [];
  refuse = () => undefined;
  scopes = courierScopes;
  vi.spyOn(env.PREP_QUEUE, 'send').mockImplementation((body, options) => {
    queued.push({ body: body as Json, delay: options?.delaySeconds ?? 0 });
    return Promise.resolve({ metadata: { metrics: { backlogCount: 1, backlogBytes: 0 } } });
  });
  const pair = async () =>
    (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
  server = await pair();
  other = await pair();
  serverKey = toB64u(
    new Uint8Array((await crypto.subtle.exportKey('raw', server.publicKey)) as ArrayBuffer),
  );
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
        // Connected before push existed.
        scopesGranted: [...READ_SCOPES].filter((s) => s !== 'push' || label !== 'a2'),
        token: 't_' + label,
        client: null,
      },
      now,
    );
  await db
    .prepare(
      "INSERT INTO mcp_grants(id,owner,audience,redirect_uri,challenge,expires_at,access_hash,access_until,created_at,role) VALUES('g','owner',?,?,'c',?,?,?,0,'courier')",
    )
    .bind(origin + '/mcp/look', redirect, now + 9e6, await sha256Hex(access), now + 9e6)
    .run();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('a conversation through the courier', () => {
  it('wakes the agent when the owner answers, with one connected account', async () => {
    expect(await connectCourier()).toBe(true);
    expect(queued).toHaveLength(0);
    expect((await subscribe('courier.reply')).result).toBeDefined();
    expect(queued).toEqual([{ body: { sync: true }, delay: 0 }]);
    await drain();
    // Only the courier registers. The owner's own accounts are left alone.
    expect(Object.keys(bells)).toEqual(['bot_1']);
    expect(bells['bot_1']).toMatchObject({
      subscription: { standard: true },
      data: { alerts: { mention: true }, policy: 'all' },
    });
    expect(endpoint('bot_1')).toMatch(/^https:\/\/good-bot\.test\/push\/[\w-]{43}$/);
    const stored = JSON.stringify((await db.prepare('SELECT * FROM push_bells').all()).results);
    expect(stored).not.toContain(endpoint('bot_1').split('/').at(-1));
    expect(events).toEqual([]);

    now += 60;
    notes['bot_1'] = [answer('201')];
    expect(await press(endpoint('bot_1'))).toBe(201);
    expect(await press(endpoint('bot_1'))).toBe(201);
    expect(queued).toEqual([{ body: { ring: 'courier' }, delay: 2 }]);
    await drain();
    expect(events).toMatchObject([{ name: 'courier.reply', data: { replies: 1 } }]);
    expect(JSON.stringify(events)).not.toContain('Yes, do it');
    // The same answer is not news twice. The next one is.
    await press(endpoint('bot_1'));
    await drain();
    expect(events).toHaveLength(1);
    notes['bot_1'] = [answer('202'), answer('201')];
    await press(endpoint('bot_1'));
    await drain();
    expect(events).toHaveLength(2);
    // "stop" works at once and wakes nobody.
    notes['bot_1'] = [answer('203', 'stop'), answer('202')];
    await press(endpoint('bot_1'));
    await drain();
    expect(events).toHaveLength(2);
    expect(await db.prepare('SELECT paused FROM owner_control').first('paused')).toBe(1);
  });
  it('lets only the owner start one, reads long messages and keeps going past five replies', async () => {
    await connectCourier();
    const call = async (name: string, args: object = {}) =>
      (
        await (
          await app.request(
            origin + '/mcp/look',
            {
              method: 'POST',
              headers: {
                Accept: 'application/json, text/event-stream',
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + access,
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name, arguments: args },
              }),
            },
            config,
          )
        ).json<{
          result: { structuredContent: { rows: Json[]; truncated: boolean; error?: string } };
        }>()
      ).result.structuredContent;
    const fresh = (id: string, content: string, account: object = me) => ({
      status: { ...answer(id, content).status, in_reply_to_id: null, account },
    });
    const long = 'A sentence I would like you to read in full. '.repeat(60).trim();
    const stranger = { id: '66', acct: 'who@far.example', uri: 'https://far.example/users/who' };
    notes['bot_1'] = [
      fresh('305', 'Short'),
      fresh('304', long),
      fresh('303', long),
      fresh('302', 'Buy my coins', stranger),
    ];
    const first = await call('inbox');
    expect(first.rows.map((r) => (r['text'] as Json)['untrusted'])).toEqual(['Short', long]);
    expect(first.truncated).toBe(true);
    const second = await call('inbox', { offset: 2 });
    expect(second.rows).toHaveLength(1);
    expect(second.truncated).toBe(false);
    const ref = first.rows[0]!['ref'];
    for (let i = 0; i < 60; i++)
      await db
        .prepare(
          "INSERT INTO deliveries(owner,account,request,digest,at,recipient,external) VALUES('owner','8@a.example',?,'d',?,'1',0)",
        )
        .bind('earlier' + String(i), now - (i < 30 ? 60 : 4000))
        .run();
    const reply = (request: string) => call('reply', { ref, text: 'Yes: 10:30.', request });
    expect((await reply('reply-number-1')).rows).toEqual([{ sent: '900' }]);
    expect((await call('inbox')).rows[0]).toMatchObject({ ref, answered: true });
    // Only a runaway loop meets this limit.
    await db.prepare('UPDATE deliveries SET at=?').bind(now).run();
    expect((await reply('reply-number-2')).error).toBe('rate_limited');
  });
  it('asks for a reconnect without the permission, and upgrades in place', async () => {
    scopes = courierScopes.replace('push ', '');
    expect(await connectCourier()).toBe(false);
    await subscribe('courier.reply');
    await drain();
    expect(bells).toEqual({});
    expect((await bellStates(config, now)).courier).toEqual({
      state: 'needs_reconnect',
      last_ring: null,
    });
    const upgrade = { instance: 'a.example', access_token: 'bot_2', upgrade: true };
    expect((await owner('/courier', upgrade)).status).toBe(400);
    scopes = courierScopes;
    expect(await (await owner('/courier', upgrade)).json()).toMatchObject({
      ready: true,
      push: true,
      approvals: false,
      moderation: false,
    });
    await drain();
    expect(Object.keys(bells)).toEqual(['bot_2']);
    expect((await bellStates(config, now)).courier?.state).toBe('on');
  });
  it('tries again when the courier inbox cannot be read', async () => {
    await connectCourier();
    await subscribe('courier.reply');
    await drain();
    notes['bot_1'] = [answer('201')];
    refuse = (u) => (u.pathname === '/api/v1/notifications' ? 503 : undefined);
    await answerBell(config, deps, { ring: 'courier' });
    expect(queued).toEqual([{ body: { ring: 'courier', attempt: 1 }, delay: 60 }]);
    queued = [];
    await answerBell(config, deps, { ring: 'courier', attempt: 5 });
    expect(queued).toEqual([]);
    refuse = () => undefined;
    await answerBell(config, deps, { ring: 'courier', attempt: 1 });
    expect(events).toHaveLength(1);
  });
});

describe('doorbells', () => {
  it('follows what the agent subscribed to, without polling', async () => {
    await requestSync(config, deps);
    expect(queued).toHaveLength(0);
    await subscribe('dm.received');
    await drain();
    expect(Object.keys(bells).sort()).toEqual(['t_a1', 't_b1']);
    expect(await bellStates(config, now)).toMatchObject({
      courier: null,
      accounts: [
        { label: 'a1', state: 'on' },
        { label: 'a2', state: 'needs_reconnect' },
        { label: 'b1', state: 'on' },
      ],
    });
    await subscribe('inbox.updated');
    await drain();
    expect(bells['t_a1']!.data.alerts).toEqual({ mention: true, follow_request: true });
    calls = [];
    now += 60;
    notes['t_b1'] = [dm('301')];
    await press(endpoint('t_b1'));
    await drain();
    expect(calls).toEqual([
      'GET b.example/api/v1/notifications',
      'GET b.example/api/v1/conversations',
    ]);
    events.sort((a, b) => String(a['name']).localeCompare(String(b['name'])));
    expect(events).toMatchObject([
      { name: 'dm.received', data: { messages: 1, accounts: ['b1'] } },
      { name: 'inbox.updated', data: { needs_you: 1, watch_hits: 0, accounts: ['b1'] } },
    ]);
    await subscribe('inbox.updated', 'unsubscribe');
    await subscribe('dm.received', 'unsubscribe');
    const old = endpoint('t_b1');
    await drain();
    expect(removed.sort()).toEqual(['t_a1', 't_b1']);
    expect(await press(old)).toBe(404);
    expect((await bellStates(config, now)).accounts[0]?.state).toBe('idle');
  });
  it('accepts rings signed by the right server only', async () => {
    await subscribe('dm.received');
    await drain();
    const url = endpoint('t_a1');
    for (const bad of [
      '',
      'Bearer x',
      'vapid t=a.b.c,k=' + serverKey,
      'vapid t=' + (await jwt({}, other.privateKey)) + ',k=' + serverKey,
      'vapid t=' + (await jwt({ aud: 'https://elsewhere.example' })),
      'vapid t=' + (await jwt({ exp: now })),
      'vapid t=' + (await jwt({ exp: now + 9e6 })),
      'vapid t=' + (await jwt({}, server.privateKey, 'none')),
    ])
      expect(await press(url, bad)).toBe(401);
    expect(queued).toHaveLength(0);
    expect(await press(origin + '/push/' + 'x'.repeat(43))).toBe(404);
    // Mastodon 4.3, and the other order of the newer header.
    expect(await press(url, 'WebPush ' + (await jwt()))).toBe(201);
    await drain();
    expect(await press(url, 'vapid k=' + serverKey + ', t=' + (await jwt()))).toBe(201);
    await drain();
    await db.prepare('UPDATE push_bells SET server_key=NULL').run();
    expect(await press(url)).toBe(503);
  });
  it('hands the ring back to Mastodon when it cannot be queued, and recovers a lost job', async () => {
    await subscribe('dm.received');
    await drain();
    const url = endpoint('t_a1');
    vi.spyOn(env.PREP_QUEUE, 'send').mockRejectedValueOnce(new Error('down'));
    expect(await press(url)).toBe(500);
    expect(await press(url)).toBe(201);
    queued = [];
    now += 300;
    expect(await press(url)).toBe(201);
    expect(queued).toHaveLength(0);
    now += 301;
    expect(await press(url)).toBe(201);
    expect(queued).toHaveLength(1);
  });
  it('renews daily, follows a reconnect and backs off when refused', async () => {
    await subscribe('dm.received');
    await drain();
    calls = [];
    now += 3600;
    await syncBells(config, deps);
    expect(calls).toEqual([]);
    const before = endpoint('t_a1');
    now += 86400;
    await db
      .prepare('UPDATE event_subscriptions SET expires_at=?')
      .bind(now + 9e6)
      .run();
    await syncBells(config, deps);
    expect(endpoint('t_a1')).not.toBe(before);
    // Registering rings once, for whatever came while no bell worked.
    expect(queued.map((q) => q.body)).toHaveLength(2);
    await drain();
    const id = await db
      .prepare("SELECT id FROM owned_accounts WHERE label='a1'")
      .first<string>('id');
    await replaceCredentials(
      db,
      await importMasterKey(env.TOKEN_MASTER_KEY),
      id!,
      {
        owner: 'owner',
        instance: 'a.example',
        accountId: '1',
        handle: 'a1@a.example',
        actorUri: null,
        scopesGranted: [...READ_SCOPES],
        token: 't_new',
        client: null,
      },
      now,
    );
    refuse = (u) => (u.pathname.includes('/push/') ? 403 : undefined);
    await syncBells(config, deps);
    expect((await bellStates(config, now)).accounts[0]?.state).toBe('failed');
    calls = [];
    now += 7200;
    await syncBells(config, deps);
    expect(calls).toEqual([]);
    refuse = () => undefined;
    now += 86400;
    await syncBells(config, deps);
    expect(bells['t_new']).toBeDefined();
    expect((await bellStates(config, now)).accounts[0]?.state).toBe('on');
  });
  it('does nothing while paused or when nobody is subscribed', async () => {
    calls = [];
    await answerBell(config, deps, { ring: 'courier' });
    await db.prepare("INSERT INTO owner_control VALUES('owner',1)").run();
    await answerBell(config, deps, { ring: 'courier' });
    expect(calls).toEqual([]);
  });
  it('runs syncs, rings and owed callbacks from the Worker entry', async () => {
    await subscribe('dm.received');
    queued = [];
    const real = Math.floor(Date.now() / 1000);
    await db.batch([
      db.prepare('UPDATE mcp_grants SET expires_at=?').bind(real + 9e6),
      db.prepare('UPDATE event_subscriptions SET expires_at=?').bind(real + 9e6),
    ]);
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((url, init) => deps.fetch(url as string, init));
    const batch = (body: object) =>
      createMessageBatch('prep', [{ id: '1', timestamp: new Date(), body, attempts: 1 }]);
    await worker.queue(batch({ sync: true }) as never, config);
    expect(Object.keys(bells).sort()).toEqual(['t_a1', 't_b1']);
    const id = await db.prepare("SELECT id FROM owned_accounts WHERE label='a1'").first('id');
    await worker.queue(batch({ ring: id }) as never, config);
    expect(calls).toContain('GET a.example/api/v1/notifications');
    queued = [];
    await db.prepare("UPDATE event_subscriptions SET pending='{}'").run();
    await worker.scheduled(createScheduledController({ scheduledTime: real * 1000 }), config);
    expect(queued).toEqual([{ body: { notify: real }, delay: 0 }]);
    network.mockClear();
    await db.prepare("INSERT INTO owner_control VALUES('owner',1)").run();
    await worker.scheduled(createScheduledController({ scheduledTime: real * 1000 }), config);
    expect(network).not.toHaveBeenCalled();
  });
});
