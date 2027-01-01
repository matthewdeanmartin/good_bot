import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { encode } from 'gpt-tokenizer/encoding/o200k_base';
import { commitPage, loadCursor } from '../src/cron/pages';
import { createApp } from '../src/app';
import { READ_SCOPES } from '../src/capabilities';
import { importMasterKey } from '../src/crypto/vault';
import { insertAccount } from '../src/owner/accounts';
import { createSession } from '../src/owner/sessions';
import { sha256Hex, toB64u } from '../src/util/b64';
import reader from '../../.agents/skills/good-bot-reader/SKILL.md';
import { visible } from '../src/mcp/format';
import corpus from '../../harness/corpus/injection.json';

const origin = 'https://good-bot.test',
  callback = 'https://dot.example/callback',
  client = 'good_bot_dot';
const config = { ...env, MCP_REDIRECT_URI: callback };
const verifier = 'x'.repeat(64);
let now = 1000,
  session = '',
  token = '';
const outgoing: string[] = [];
const calls: { url: URL; method: string; auth: string }[] = [];
const profile = {
  id: '1',
  acct: 'a1',
  display_name: '<b>Reader</b>',
  note: '#nobot',
  fields: [{ name: 'URL', value: '<script>hidden</script>visible' }],
};
const post = {
  id: '27',
  visibility: 'public',
  content: '<p>Hello 🙂</p>',
  spoiler_text: '',
  account: profile,
  poll: { options: [{ title: 'A' }] },
  media_attachments: [{ description: 'Alt' }],
};
let reply: (u: URL) => unknown;
const app = createApp({
  now: () => now,
  fetch: (url, init) => {
    if (typeof init?.body === 'string') outgoing.push(init.body);
    const u = new URL(url);
    calls.push({
      url: u,
      method: init?.method ?? 'GET',
      auth: new Headers(init?.headers).get('Authorization') ?? '',
    });
    const value = reply(u);
    return Promise.resolve(value instanceof Response ? value : Response.json(value));
  },
});
const request = (path: string, init: RequestInit = {}) => app.request(origin + path, init, config);
const owner = (path: string, method = 'GET', body?: unknown, auth = session) =>
  request('/owner' + path, {
    method,
    headers: {
      Origin: env.OWNER_UI_ORIGIN,
      Authorization: 'Bearer ' + auth,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const audience = (connection: string) => origin + '/mcp/' + connection;
async function query(connection: string) {
  const challenge = toB64u(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  );
  return new URLSearchParams({
    client_id: client,
    response_type: 'code',
    redirect_uri: callback,
    resource: audience(connection),
    state: 'preserve',
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
}
const exchange = (fields: Record<string, string>) =>
  request('/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: client, resource: audience('look'), ...fields }),
  });
async function code(connection = 'look') {
  const params = await query(connection);
  const start = await request('/oauth/authorize?' + params.toString());
  expect(start.headers.get('location')).toBe(
    env.OWNER_UI_ORIGIN + '/authorize?' + params.toString(),
  );
  const result = await owner('/mcp/consent', 'POST', { query: params.toString() });
  const redirect = new URL((await result.json<{ redirect: string }>()).redirect);
  expect(redirect.origin + redirect.pathname).toBe(callback);
  expect(redirect.searchParams.get('state')).toBe('preserve');
  return {
    grant_type: 'authorization_code',
    code: redirect.searchParams.get('code')!,
    redirect_uri: callback,
    code_verifier: verifier,
    resource: audience(connection),
  };
}
async function authenticate(connection = 'look') {
  const res = await exchange(await code(connection));
  expect(res.status).toBe(200);
  return res.json<{ access_token: string; refresh_token: string }>();
}
interface Result {
  tools?: { name: string }[];
  structuredContent: {
    rows: Record<string, unknown>[];
    error?: string;
    truncated: boolean;
    cursor?: string;
  };
  content: { text: string }[];
  isError?: boolean;
}
async function rpcEnvelope(
  method: string,
  params: unknown = {},
  connection = 'look',
  access = token,
) {
  const response = await request('/mcp/' + connection, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...(access ? { Authorization: 'Bearer ' + access } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  expect(response.status).toBe(200);
  return response.json<{ result: Result }>();
}
async function rpc(method: string, params: unknown = {}, connection = 'look', access = token) {
  const json = await rpcEnvelope(method, params, connection, access);
  expect(json).toHaveProperty('result');
  return json.result;
}
async function tool(name: string, args: Record<string, unknown> = {}) {
  const result = await rpc('tools/call', { name, arguments: args });
  const cap = name === 'thread' && args['mode'] === 'self' ? 8192 : 4096;
  expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThanOrEqual(cap);
  expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
  return result.structuredContent;
}
beforeEach(async () => {
  await env.DB.batch(
    [
      'couriers',
      'deliveries',
      'courier_stops',
      'mcp_refs',
      'mcp_grants',
      'owned_accounts',
      'owner_sessions',
      'owner_control',
    ].map((table) => env.DB.prepare('DELETE FROM ' + table)),
  );
  now = 1000;
  calls.length = 0;
  session = (await createSession(env.DB, 'owner', 'me@social.example', now)).token;
  const key = await importMasterKey(env.TOKEN_MASTER_KEY);
  for (const [i, label] of ['a1', 'a2', 'b1'].entries()) {
    const instance = i === 2 ? 'other.example' : 'social.example';
    await insertAccount(
      env.DB,
      key,
      {
        owner: 'owner',
        instance,
        accountId: String(i + 1),
        handle: label + '@' + instance,
        actorUri: null,
        label,
        purpose: 'Test',
        scopesGranted: [...READ_SCOPES],
        token: 'up_' + label,
        client: null,
      },
      now,
    );
  }
  reply = (u) => {
    if (u.pathname.endsWith('/context'))
      return {
        ancestors: [{ ...post, id: '26' }],
        descendants: [{ ...post, id: '28', in_reply_to_id: '27', in_reply_to_account_id: '1' }],
      };
    if (u.pathname.includes('/statuses/'))
      return { ...post, in_reply_to_id: '26', in_reply_to_account_id: '1' };
    if (u.pathname.endsWith('/relationships')) return [{ following: true }];
    if (u.pathname === '/api/v1/lists') return [{ id: '8', title: 'Friends' }];
    if (u.pathname.includes('/accounts/') && !u.pathname.endsWith('/statuses')) return profile;
    if (u.pathname.endsWith('/search'))
      return { accounts: [profile], statuses: [post], hashtags: [{ name: 'tag' }] };
    return [post];
  };
  token = (await authenticate()).access_token;
});
const filtered = (filter_action: string, context: string) => [
  { filter: { title: 'Politics', context: [context], filter_action } },
];
it('tracks new thread branches per connection and only acknowledges returned replies', async () => {
  const root = { ...post, in_reply_to_id: null };
  const children: Record<string, unknown>[] = [];
  reply = (u) =>
    u.pathname.endsWith('/context')
      ? { ancestors: [], descendants: children }
      : u.pathname.includes('/statuses/')
        ? root
        : [root];
  const ref = (await tool('read', { source: 'home', via: 'b1' })).rows[0]?.['ref'];
  const watch = { ref, mode: 'watch' };
  expect((await tool('thread', watch)).rows[0]).toMatchObject({ watching: true, via: 'b1' });
  expect((await tool('thread', { ...watch, via: 'a1' })).error).toBe('forbidden_by_policy');
  expect((await tool('read', { source: 'watched_threads' })).rows).toMatchObject([
    { ref, via: 'b1' },
  ]);
  children.push(
    ...Array.from({ length: 12 }, (_, i) => ({
      ...post,
      id: String(80 + i),
      content: 'reply ' + String(i),
      in_reply_to_id: '27',
    })),
  );
  children.unshift({
    ...post,
    id: '70',
    in_reply_to_id: '27',
    filtered: filtered('hide', 'thread'),
  });
  await tool('thread', watch);
  const updates = { ref, mode: 'updates' };
  const first = await tool('thread', updates);
  expect(first.rows.length).toBeGreaterThan(0);
  expect(first.cursor).toBeTruthy();
  expect((await tool('thread', updates)).rows).toEqual(first.rows);
  const received = [...first.rows];
  let page = first;
  while (page.cursor) {
    page = await tool('thread', { ...updates, cursor: page.cursor });
    received.push(...page.rows);
  }
  expect(new Set(received.map((r) => r['ref'])).size).toBe(12);
  const ack = (page as unknown as { coverage: { ack: string } }).coverage.ack;
  await tool('thread', { ...updates, ack });
  await tool('thread', { ...updates, ack });
  const other = (await authenticate()).access_token;
  expect(
    (await rpc('tools/call', { name: 'thread', arguments: updates }, 'look', other))
      .structuredContent.error,
  ).toBe('thread_not_watched');
  children.unshift({ ...post, id: '29', content: 'late federated reply', in_reply_to_id: '27' });
  expect((await tool('thread', updates)).rows).toMatchObject([
    { text: { untrusted: 'late federated reply' } },
  ]);
  await tool('thread', { ref, mode: 'unwatch' });
  expect((await tool('read', { source: 'watched_threads' })).rows).toEqual([]);
});
it('watches the root from a reply and remembers branches opened through the watched ref', async () => {
  const root = { ...post, id: '21', in_reply_to_id: null };
  const child = { ...post, id: '27', in_reply_to_id: '21' };
  const branch = { ...post, id: '31', in_reply_to_id: '27', content: 'opened branch' };
  const sibling = { ...post, id: '32', in_reply_to_id: '21', content: 'sibling' };
  const descendants = [child];
  reply = (u) => {
    if (u.pathname.endsWith('/21/context')) return { ancestors: [], descendants };
    if (u.pathname.endsWith('/27/context'))
      return {
        ancestors: [root],
        descendants: descendants.filter((p) => p.in_reply_to_id === '27'),
      };
    if (u.pathname.endsWith('/21')) return root;
    if (u.pathname.endsWith('/27')) return child;
    return [child];
  };
  const ref = (await tool('read', { source: 'home', via: 'b1' })).rows[0]?.['ref'];
  await tool('thread', { ref, mode: 'watch', label: 'Release planning' });
  expect((await tool('read', { source: 'watched_threads' })).rows).toMatchObject([
    { ref, via: 'b1', label: { untrusted: 'Release planning' } },
  ]);
  descendants.push(branch, sibling);
  const opened = await tool('thread', { ref });
  expect(opened.rows.some((row) => JSON.stringify(row).includes('opened branch'))).toBe(true);
  expect((await tool('thread', { ref, mode: 'updates' })).rows).toMatchObject([
    { text: { untrusted: 'sibling' } },
  ]);
});
it('searches only opted-in surfaced posts, rechecks them live, and forgets disabled history', async () => {
  const statuses: Record<string, unknown>[] = [{ ...post, content: 'SQLite migration notes' }];
  reply = (u) =>
    u.pathname === '/api/v1/statuses'
      ? statuses.filter((p) => u.searchParams.getAll('id[]').includes(String(p['id'])))
      : statuses;
  const search = { q: 'sqlite migration', kind: 'history' };
  await tool('read', { source: 'home', via: 'a1' });
  expect((await tool('search', search)).rows).toEqual([]);
  const account = await env.DB.prepare(
    "SELECT id FROM owned_accounts WHERE label='b1'",
  ).first<string>('id');
  if (!account) throw new Error('missing account fixture');
  expect((await owner('/accounts/' + account, 'PATCH', { reading_history: true })).status).toBe(
    200,
  );
  await tool('read', { source: 'home', via: 'a1' });
  const shown = await tool('read', { source: 'home', via: 'b1' });
  expect((await tool('search', search)).rows).toMatchObject([
    { via: 'b1', ref: shown.rows[0]?.['ref'], surfaced_at: new Date(now * 1000).toISOString() },
  ]);
  expect((await tool('search', { ...search, via: 'a1' })).rows).toEqual([]);
  const other = (await authenticate()).access_token;
  expect(
    (await rpc('tools/call', { name: 'search', arguments: search }, 'look', other))
      .structuredContent.rows,
  ).toEqual([]);
  statuses[0] = { ...statuses[0], filtered: filtered('hide', 'home') };
  expect((await tool('search', search)).rows).toEqual([]);
  statuses.length = 0;
  expect((await tool('search', search)).rows).toEqual([]);
  await owner('/accounts/' + account, 'PATCH', { reading_history: false });
  expect(
    await env.DB.prepare('SELECT COUNT(*) n FROM surfaced_posts WHERE account=?')
      .bind(account)
      .first('n'),
  ).toBe(0);
});
describe('incremental reading', () => {
  const recent = (id: string, author: string, extra: Record<string, unknown> = {}) => ({
    ...post,
    id,
    account: { id: author, acct: 'a' + author },
    created_at: new Date((now - 10) * 1000).toISOString(),
    ...extra,
  });
  const source = 'my_posts';
  const receipt = (page: unknown) => (page as { coverage: { ack: string } }).coverage.ack;
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM reading_budget').run();
  });
  it('reads all owned identities, skips boosts, DMs and other replies, and acknowledges exactly a page', async () => {
    const statuses = [
      recent('39', '1', { visibility: 'direct' }),
      recent('38', '1', { reblog: post }),
      recent('37', '1', { in_reply_to_id: '5', in_reply_to_account_id: '9' }),
      recent('36', '1', { in_reply_to_id: '35', in_reply_to_account_id: '1' }),
      recent('35', '1', { url: 'https://social.example/@a1/35', content: 'thread'.repeat(100) }),
      recent('33', '2', { spoiler_text: 'hidden', content: 'secret' }),
      recent('32', '3', { visibility: 'private', content: 'x'.repeat(600) }),
      recent('31', '3', { filtered: filtered('hide', 'account') }),
    ];
    reply = (u) =>
      u.pathname === '/api/v1/statuses'
        ? statuses.filter((s) => u.searchParams.getAll('id[]').includes(s.id))
        : statuses.filter((s) => u.pathname === '/api/v1/accounts/' + s.account.id + '/statuses');
    const page = await tool('read', { source });
    expect(calls).toHaveLength(3);
    expect(page.cursor, JSON.stringify(page)).toBeTruthy();
    expect((await tool('read', { source })).rows).toEqual(page.rows);
    expect((await tool('read', { source, via: 'a1', ack: receipt(page) })).error).toBe(
      'invalid_cursor',
    );
    expect((await tool('read', { source: 'catch_up', ack: receipt(page) })).error).toBe(
      'invalid_cursor',
    );
    const rows = [...page.rows];
    let current = page;
    while (current.cursor && rows.length < 10) {
      current = await tool('read', { source, cursor: current.cursor });
      rows.push(...current.rows);
    }
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((row) => row['via']))).toEqual(new Set(['a1', 'a2', 'b1']));
    expect(rows).toContainEqual(
      expect.objectContaining({ reply_kind: 'self', parent_ref: expect.any(String) as unknown }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({ permalink: 'https://social.example/@a1/35' }),
    );
    expect(JSON.stringify(rows)).not.toContain('secret');
    const count = calls.length;
    const ack = receipt(current);
    await tool('read', { source, ack });
    await tool('read', { source, ack });
    expect((await tool('read', { source })).rows).toEqual([]);
    expect(calls).toHaveLength(count);
    token = (await authenticate()).access_token;
    expect((await tool('read', { source, ack })).error).toBe('invalid_cursor');
    expect((await tool('read', { source })).rows.length).toBeGreaterThan(0);
  });
  it('uses actual inbound poll targets, batched mutuals, a Mawkingbird list and one missing author', async () => {
    const account = (await env.DB.prepare(
      "SELECT id FROM owned_accounts WHERE label='a1'",
    ).first<string>('id'))!;
    const j = { owner: 'owner', account, tick: now };
    const state = (await loadCursor(env.DB, j, 'notifications'))!;
    const incoming = ['5', '6', '7', '8', '9'].map((id) => ({
      type: id === '8' ? 'favourite' : 'mention',
      id,
      account: { id, acct: 'a' + id },
      created_at: new Date(now * 1000).toISOString(),
      status: recent('10' + id, id, {
        in_reply_to_id: '12',
        in_reply_to_account_id: id === '7' ? '2' : '1',
      }),
    }));
    await commitPage(env.DB, j, 'notifications', state, incoming, '', '1', now);
    const writes = incoming.map(({ id }) =>
      recent('20' + id, '1', { in_reply_to_id: '23', in_reply_to_account_id: id }),
    );
    const listed = [recent('305', '5'), recent('304', '5'), recent('303', '9'), recent('302', '8')];
    const quiet = recent('400', '6');
    reply = (u) => {
      if (u.pathname === '/api/v1/accounts/1/statuses') return writes;
      if (u.pathname === '/api/v1/notifications') return incoming;
      if (u.pathname.endsWith('/relationships'))
        return u.searchParams
          .getAll('id[]')
          .map((id) => ({ id, following: true, followed_by: id !== '9' }));
      if (u.pathname === '/api/v1/lists') return [{ id: '12', title: 'Mawkingbird: Mutuals' }];
      if (u.pathname.endsWith('/list/12')) return listed;
      if (u.pathname === '/api/v1/accounts/6/statuses') return [quiet];
      return [];
    };
    const args = { source: 'catch_up', via: 'a1' };
    const page = await tool('read', args);
    expect(page.rows).toHaveLength(2);
    for (const row of page.rows)
      expect(row).toMatchObject({
        replies_sent: 1,
        replies_received: 1,
        last_interaction: new Date((now - 10) * 1000).toISOString(),
      });
    expect(
      calls
        .find((c) => c.url.pathname.endsWith('/relationships'))
        ?.url.searchParams.getAll('id[]')
        .sort(),
    ).toEqual(['5', '6', '9']);
    expect(calls).toHaveLength(6);
    await tool('read', { ...args, ack: receipt(page) });
    expect((await tool('read', args)).rows).toEqual([]);
    expect(calls).toHaveLength(6);
  });
  it('advances the Mastodon cursor independently of unread pages and recovers after failed live reads', async () => {
    const args = { source, via: 'a1' };
    const history = Array.from({ length: 40 }, (_, i) =>
      recent(String(100 - i), '1', { in_reply_to_id: '2', in_reply_to_account_id: '4' }),
    );
    const older = recent('60', '1');
    reply = (u) => (u.searchParams.has('max_id') ? [older] : history);
    const page = await tool('read', args);
    expect(page.rows).toHaveLength(1);
    expect(calls[1]?.url.searchParams.get('max_id')).toBe('61');
    reply = () => new Response(null, { status: 503 });
    expect(await tool('read', args)).toMatchObject({ coverage: { gaps: ['unavailable'] } });
    await env.DB.prepare(
      "UPDATE reading_sync SET state=json_set(state,'$.own.checked',-4000)",
    ).run();
    reply = (u) => (u.pathname === '/api/v1/statuses' ? [older] : [recent('101', '1')]);
    const next = await tool('read', args);
    expect(calls.at(-2)?.url.searchParams.get('min_id')).toBe('100');
    expect(next.rows).toHaveLength(2);
    await tool('read', { ...args, ack: receipt(page) });
    reply = () => [recent('101', '1')];
    expect((await tool('read', args)).rows).toHaveLength(1);
    await env.DB.prepare('UPDATE reading_pages SET issued=-1000000').run();
    expect((await tool('read', { ...args, ack: receipt(next) })).error).toBe('cursor_expired');
    reply = () => [];
    expect((await tool('read', args)).rows).toEqual([]);
    expect(
      await env.DB.prepare("SELECT count(*) n FROM reading_posts WHERE status_id='101'").first('n'),
    ).toBe(0);
  });
  it('groups the same federated author across alts, respects expiry and rotates over 800 reciprocal peers', async () => {
    await env.DB.prepare(
      `WITH RECURSIVE people(n) AS (SELECT 10 UNION ALL SELECT n+1 FROM people WHERE n<809)
      INSERT INTO reply_events(owner,account,status_id,peer,incoming,at)
      SELECT owner,owned_accounts.id,n||'-'||value,n,value,CASE WHEN n=10 THEN -9000000 ELSE 900 END
      FROM owned_accounts,people,json_each('[0,1]') WHERE label IN ('a1','b1')`,
    ).run();
    reply = (u) => {
      if (u.pathname.endsWith('/relationships'))
        return u.searchParams
          .getAll('id[]')
          .map((id) => ({ id, following: true, followed_by: true }));
      if (u.pathname.endsWith('/home')) {
        const peer = calls
          .find((c) => c.url.host === u.host && c.url.pathname.endsWith('/relationships'))!
          .url.searchParams.get('id[]')!;
        return [
          recent('511', peer, {
            account: { id: peer, acct: 'reader@friend.example' },
            uri: 'https://friend.example/posts/7',
          }),
        ];
      }
      return [];
    };
    const args = { source: 'catch_up' };
    const page = await tool('read', args);
    expect(page.rows).toHaveLength(1);
    expect(page).toMatchObject({
      coverage: { gaps: expect.arrayContaining(['rotation', 'relationships']) as unknown },
    });
    const checks = calls.filter((c) => c.url.pathname.endsWith('/relationships'));
    expect(checks).toHaveLength(2);
    for (const c of checks) {
      expect(c.url.searchParams.getAll('id[]')).toHaveLength(40);
      expect(c.url.searchParams.getAll('id[]')).not.toContain('10');
    }
    expect(calls).toHaveLength(14);
    await tool('read', { ...args, ack: receipt(page) });
    expect((await tool('read', args)).rows).toEqual([]);
    expect(calls).toHaveLength(14);
  });

  it('limits collection even after failures and rejects unrelated options', async () => {
    expect((await tool('read', { source, replies: 'all' })).error).toBe('invalid_arguments');
    expect((await tool('read', { source: 'home', ack: '1.' + 'a'.repeat(43) })).error).toBe(
      'invalid_arguments',
    );
    await env.DB.prepare("INSERT INTO reading_budget VALUES('owner',0,49,0)").run();
    reply = () => new Response(null, { status: 429 });
    expect(await tool('read', { source })).toMatchObject({
      coverage: { gaps: expect.arrayContaining(['daily_budget', 'rate_limited']) as unknown },
    });
    expect(calls).toHaveLength(1);
  });
});

it('lists the readable lists of every account and reads one by ref', async () => {
  reply = (u) => {
    if (u.pathname !== '/api/v1/lists') return [post];
    if (calls.at(-1)?.auth === 'Bearer up_a2') return new Response(null, { status: 500 });
    return Array.from({ length: 12 }, (_, i) => ({
      id: String(i + 1),
      title: 'Same name',
      replies_policy: i ? 'list' : 'surprise',
      exclusive: i === 1,
    }));
  };
  const pages = [await tool('read', { source: 'lists' })];
  while (pages.at(-1)!.cursor)
    pages.push(await tool('read', { source: 'lists', cursor: pages.at(-1)!.cursor }));
  const rows = pages.flatMap((p) => p.rows);
  expect(rows).toHaveLength(25);
  expect(rows[1]).toMatchObject({
    via: 'a1',
    title: { untrusted: 'Same name' },
    replies_policy: 'list',
    hidden_from_home: true,
  });
  expect(rows[0]).not.toHaveProperty('replies_policy');
  expect(rows.filter((r) => r['error'])).toEqual([{ via: 'a2', error: 'unavailable' }]);
  // Finished accounts are not asked again on later pages.
  expect(calls.length).toBeLessThanOrEqual(pages.length + 2);
  const last = rows.at(-1)!;
  expect(last['via']).toBe('b1');
  calls.length = 0;
  // The ref carries its account, so no label is needed.
  for (const [name, args] of [
    ['read', { source: last['source'] }],
    ['digest', { sources: [last['source']] }],
  ] as const) {
    expect((await tool(name, args)).rows).toHaveLength(1);
    expect(calls.at(-1)?.url.href).toContain('other.example/api/v1/timelines/list/12?');
  }
  const count = calls.length;
  expect((await tool('read', { source: last['source'], via: 'a1' })).error).toBe(
    'forbidden_by_policy',
  );
  expect((await tool('read', { source: 'lists', replies: 'none' })).error).toBe(
    'invalid_arguments',
  );
  expect(calls).toHaveLength(count);
  expect((await tool('read', { source: 'lists', via: 'a2' })).error).toBe('instance_unavailable');
  await env.DB.prepare(
    "UPDATE owned_accounts SET scopes_granted='read:statuses' WHERE label='b1'",
  ).run();
  expect((await tool('read', { source: 'lists', via: 'b1' })).error).toBe('insufficient_scope');
  reply = () => [];
  expect((await tool('read', { source: 'lists' })).rows).toEqual([
    { via: 'b1', error: 'insufficient_scope' },
  ]);
});
it('sweeps through the endpoint in one text copy and rejects unsuitable sources', async () => {
  const mine = { ...post, id: '31', content: 'MINE' };
  const other = {
    ...post,
    id: '30',
    favourites_count: 4,
    account: { ...profile, id: '9', acct: 'z' },
  };
  reply = (u) => (u.pathname.endsWith('/lists') ? [{ id: '8', title: 'Friends' }] : [mine, other]);
  const run = async (args: object) => {
    const result = await rpc('tools/call', { name: 'sweep', arguments: args });
    return { ...result, page: JSON.parse(result.content[0]!.text) as Result['structuredContent'] };
  };
  const { page, structuredContent } = await run({ sources: ['home', 'list:Friends'], mode: 'top' });
  expect(structuredContent).toBeUndefined();
  expect(page.rows).toMatchObject([{ author: { untrusted: 'z' }, from: [0, 1] }]);
  expect(JSON.stringify(page)).not.toContain('MINE');
  expect((await tool('read', { source: 'post:' + String(page.rows[0]!['ref']) })).error).toBe(
    'instance_unavailable',
  );
  for (const sources of [['home', 'home'], ['thread:r_0000000000000000'], []])
    expect((await run({ sources })).isError).toBe(true);
  other.spoiler_text = 'food';
  expect((await run({ mode: 'top', exclude_withheld: true })).page).toMatchObject({
    rows: [],
    coverage: { withheld_excluded: 1 },
  });
  other.spoiler_text = '';
  expect((await run({ sources: ['follows'] })).page.error).toBe('invalid_arguments');
  expect((await run({})).page.rows.length).toBeGreaterThan(0);
});
it('applies the owner filters and content warnings in feeds, searches and threads', async () => {
  const make = (id: string, extra: object) => ({ ...post, id, content: 'SECRET' + id, ...extra });
  const rows = (context: string) => [
    make('40', { filtered: filtered('hide', context) }),
    make('41', { filtered: filtered('warn', context) }),
    make('42', { spoiler_text: 'food' }),
    make('43', {
      content: 'Look',
      quote: { quoted_status: make('44', { filtered: filtered('hide', context) }) },
    }),
    make('45', { reblog: make('46', { filtered: filtered('warn', context) }) }),
  ];
  reply = () => rows('home');
  const feed = await tool('read', { source: 'home' });
  expect(JSON.stringify(feed)).not.toContain('SECRET');
  expect(feed).toMatchObject({
    coverage: { hidden_by_filter: 1 },
    rows: [
      { withheld: 'filter', filters: [{ untrusted: 'Politics' }] },
      { withheld: 'cw', cw: { untrusted: 'food' } },
      { text: { untrusted: 'Look' }, quote: { withheld: 'filter' } },
    ],
  });
  reply = () => rows('home').slice(4);
  expect((await tool('read', { source: 'home' })).rows).toMatchObject([
    { withheld: 'filter', boost: { withheld: 'filter' } },
  ]);
  reply = () => rows('home');
  expect(JSON.stringify(await tool('digest'))).not.toContain('SECRET');
  // A match on the boost alone must survive unwrapping, in a digest and discovery.
  const bare = make('47', { account: { ...profile, id: '9', acct: 'z', note: '' } });
  reply = (u) =>
    u.pathname.endsWith('/relationships')
      ? [{ id: '9' }]
      : [make('48', { reblog: bare, filtered: filtered('warn', 'home') })];
  await env.DB.prepare('UPDATE owned_accounts SET discovery=1').run();
  const carried = [await tool('digest'), await tool('discover', { seed: 'home' })];
  expect(carried.map((p) => p.rows.length)).toEqual([1, 1]);
  expect(JSON.stringify(carried)).not.toContain('SECRET');
  expect(JSON.stringify(carried).match(/"withheld":"filter"/g)).toHaveLength(2);
  reply = () => rows('home');
  // The same filter does not reach places the owner did not choose.
  expect(JSON.stringify(await tool('read', { source: 'local' }))).toContain('SECRET40');
  reply = () => ({ statuses: rows('public') });
  const found = await tool('search', { q: 'x', kind: 'statuses' });
  expect(JSON.stringify(found)).not.toContain('SECRET');
  expect(found).toMatchObject({ coverage: { hidden_by_filter: 1 } });
  // Opening a post by ref is the deliberate "show anyway".
  const ref = feed.rows[1]!['ref'];
  const opened = make('42', { spoiler_text: 'food', filtered: filtered('warn', 'thread') });
  reply = (u) =>
    u.pathname.endsWith('/context')
      ? { ancestors: [], descendants: rows('thread').map((s) => ({ ...s, in_reply_to_id: '42' })) }
      : opened;
  expect((await tool('read', { source: 'post:' + String(ref) })).rows[0]).toMatchObject({
    text: { untrusted: 'SECRET42' },
  });
  const thread = JSON.stringify(await tool('thread', { ref }));
  expect(thread).toContain('SECRET42');
  expect(thread).not.toMatch(/SECRET4[0146]/);
});
it('reads trending posts and links, and who is discussing a link', async () => {
  const url = 'https://news.example/' + 'long/'.repeat(40);
  const link = (n: number, extra: object = {}) => ({
    url: url + String(n),
    title: 'Story <b>' + String(n) + '</b>',
    provider_name: 'News',
    description: 'What happened',
    history: [
      { uses: '3', accounts: '2' },
      { uses: '4', accounts: '4' },
      { uses: '900', accounts: '900' },
    ],
    ...extra,
  });
  reply = (u) => {
    const offset = Number(u.searchParams.get('offset'));
    const all = u.pathname.endsWith('/trends/links')
      ? [link(0, { url: 'javascript:x' }), ...Array.from({ length: 9 }, (_, i) => link(i + 1))]
      : [
          ...Array.from({ length: 9 }, (_, i) => ({ ...post, id: String(60 + i) })),
          { ...post, id: '70', content: 'SECRET', filtered: filtered('hide', 'public') },
        ];
    if (u.pathname.includes('/trends/')) return all.slice(offset, offset + 10);
    return [post];
  };
  for (const source of ['trending', 'trending_links']) {
    const pages = [await tool('read', { source, via: 'b1' })];
    while (pages.at(-1)!.cursor)
      pages.push(await tool('read', { source, via: 'b1', cursor: pages.at(-1)!.cursor }));
    const rows = pages.flatMap((p) => p.rows);
    expect(rows).toHaveLength(9);
    expect(JSON.stringify(pages)).not.toMatch(/SECRET|javascript/);
    if (source === 'trending') continue;
    expect(rows[0]).toMatchObject({ title: { untrusted: 'Story 1' }, posts: 7, people: 6 });
    // The ref carries the address and account, however long the URL is.
    const about = rows[0]!['source'];
    expect((await tool('read', { source: about })).rows).toHaveLength(1);
    expect(calls.at(-1)!.url.pathname).toBe('/api/v1/timelines/link');
    expect(calls.at(-1)!.url.searchParams.get('url')).toBe(url + '1');
    expect(calls.at(-1)!.auth).toBe('Bearer up_b1');
    expect((await tool('digest', { sources: [about] })).rows).toHaveLength(1);
  }
  expect((await tool('read', { source: 'trending_links', replies: 'none' })).error).toBe(
    'invalid_arguments',
  );
  // Trending stays out of anything built from the owner's own choices.
  expect((await tool('digest', { sources: ['trending'] })).error).toBe('invalid_arguments');
});
it('reads favourites, quotes of a post and list members', async () => {
  const quoted = { ...post, id: '80', content: 'QUOTED' };
  const page = (rows: unknown[], next = '') =>
    Response.json(
      rows,
      next ? { headers: { Link: `<https://x.example/?max_id=${next}>; rel="next"` } } : {},
    );
  reply = (u) => {
    const max = u.searchParams.get('max_id');
    if (u.pathname.endsWith('/quotes'))
      // The first quote is hidden from the owner. More follow it.
      return !max
        ? page([], '900')
        : max === '900'
          ? page(
              [{ ...post, id: '81', content: 'Disagree', quote: { quoted_status: quoted } }],
              '899',
            )
          : page([]);
    if (u.pathname.endsWith('/favourites'))
      return page([{ ...post, filtered: filtered('hide', 'home') }]);
    if (u.pathname.endsWith('/lists')) return [{ id: '8', title: 'Friends' }];
    if (u.pathname.endsWith('/lists/8/accounts'))
      return max ? [] : Array.from({ length: 10 }, (_, i) => ({ ...profile, id: String(50 - i) }));
    return [quoted];
  };
  const ref = (await tool('read', { source: 'home' })).rows[0]!['ref'];
  const quotes = await tool('read', { source: 'quotes:' + String(ref) });
  expect(quotes.rows).toMatchObject([{ text: { untrusted: 'Disagree' } }]);
  expect(JSON.stringify(quotes)).not.toContain('QUOTED');
  expect(quotes.cursor).toBeUndefined();
  // The owner liked it on purpose, so a later filter does not hide it.
  expect((await tool('read', { source: 'favourites' })).rows).toHaveLength(1);
  const list = String((await tool('read', { source: 'lists', via: 'a1' })).rows[0]!['source']);
  const members = [await tool('read', { source: list.replace('list:', 'members:') })];
  while (members.at(-1)!.cursor)
    members.push(
      await tool('read', {
        source: list.replace('list:', 'members:'),
        cursor: members.at(-1)!.cursor,
      }),
    );
  expect(members.flatMap((m) => m.rows)).toHaveLength(10);
  expect(Object.keys(members[0]!.rows[0]!)).toEqual(['ref', 'handle', 'name']);
  expect(
    (await tool('read', { source: list.replace('list:', 'members:'), boosts: 'exclude' })).error,
  ).toBe('invalid_arguments');
  await env.DB.prepare(
    "UPDATE owned_accounts SET scopes_granted=replace(scopes_granted,' read:favourites','')",
  ).run();
  expect((await tool('read', { source: 'favourites' })).error).toBe('insufficient_scope');
  expect((await tool('read', { source: 'home' })).rows).toHaveLength(1);
});
it('adds counts, previews, edits and poll votes only when asked', async () => {
  const rich = {
    ...post,
    favourites_count: 3,
    quotes_count: 2,
    edited_at: '2026-12-01T00:00:00Z',
    card: { url: 'https://news.example/a', title: 'A <i>story</i>', provider_name: 'News' },
    poll: { id: '1', expired: true, options: [{ title: 'Yes', votes_count: 5 }, { title: 'No' }] },
  };
  const extra = {
    counts: [3, 0, 0, 2],
    edited_at: '2026-12-01T00:00:00.000Z',
    card: { title: { untrusted: 'A story' }, url: { untrusted: 'https://news.example/a' } },
    poll_votes: [5, null],
    poll_closed: true,
  };
  reply = (u) =>
    u.pathname.endsWith('/context')
      ? {}
      : u.pathname.includes('/statuses/')
        ? rich
        : [
            rich,
            { ...rich, id: '28', spoiler_text: 'covered' },
            { ...post, id: '29', reblog: rich },
          ];
  const plain = await tool('read', { source: 'home' });
  for (const key of Object.keys(extra)) expect(plain.rows[0]).not.toHaveProperty(key);
  const full = await tool('read', { source: 'home', verbose: true });
  expect(full.rows[0]).toMatchObject(extra);
  expect(full.rows[1]).toMatchObject({ withheld: 'cw', counts: [3, 0, 0, 2] });
  for (const key of ['card', 'poll_votes']) expect(full.rows[1]).not.toHaveProperty(key);
  const ref = plain.rows[0]!['ref'];
  expect(
    (await tool('read', { source: 'post:' + String(ref), verbose: true })).rows[0],
  ).toMatchObject(extra);
  expect((await tool('thread', { ref, verbose: true })).rows[0]).toMatchObject(extra);
});
it('saves the refs of a page together and reuses them exactly', async () => {
  const quoted = { ...post, id: '900', account: { ...profile, id: '901' } };
  reply = () =>
    Array.from({ length: 5 }, (_, i) => ({
      ...post,
      id: String(50 - i),
      in_reply_to_id: '7',
      in_reply_to_account_id: '8',
      ...(i ? {} : { quote: { quoted_status: quoted } }),
    }));
  let writes = 0;
  const prepare = env.DB.prepare.bind(env.DB);
  config.DB = new Proxy(env.DB, {
    get: (db, key) => {
      if (key === 'prepare')
        return (sql: string) => {
          if (sql.includes('INTO mcp_refs')) writes++;
          return prepare(sql);
        };
      const value: unknown = Reflect.get(db, key);
      return typeof value === 'function' ? (value.bind(db) as unknown) : value;
    },
  });
  try {
    const first = await tool('read', { source: 'home' });
    expect(writes).toBe(1);
    expect(first.rows.length).toBeGreaterThan(1);
    // Refs are stable, distinct per kind and usable.
    expect((await tool('read', { source: 'home' })).rows).toEqual(first.rows);
    const row = first.rows[0]!;
    expect(
      new Set([row['ref'], row['author_ref'], row['parent_ref'], row['parent_author_ref']]).size,
    ).toBe(4);
    reply = () => ({ ...post, id: '50' });
    expect((await tool('read', { source: 'post:' + String(row['ref']) })).rows).toHaveLength(1);
  } finally {
    config.DB = env.DB;
  }
});
it('continues a digest from its saved order with one lookup', async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ...post, id: String(400 - i) }));
  reply = (u) =>
    u.pathname === '/api/v1/statuses'
      ? many.filter((s) => u.searchParams.getAll('id[]').includes(s.id)).slice(1)
      : many;
  const first = await tool('digest');
  calls.length = 0;
  reply = ((before) => (u: URL) => {
    if (u.pathname !== '/api/v1/statuses') throw Error('scanned the feed again');
    return before(u);
  })(reply);
  const second = await tool('digest', { cursor: first.cursor });
  expect(calls).toHaveLength(1);
  expect(second.rows.length).toBeGreaterThan(0);
  const seen = new Set(first.rows.map((r) => r['ref']));
  expect(second.rows.some((r) => seen.has(r['ref']))).toBe(false);
});
it('shows pending relationships from the linked account perspective', async () => {
  const previous = reply;
  reply = (u) =>
    u.pathname.endsWith('/relationships')
      ? [{ following: false, requested: true, requested_by: false }]
      : previous(u);
  expect((await tool('who', { via: 'a1', ref_or_handle: '@a1' })).rows[1]).toMatchObject({
    via: 'a1',
    requested: true,
    requested_by: false,
  });
});
it('accepts only a pending request from the verified owned subset of pinned courier contacts', async () => {
  const primary = { id: '1', acct: 'a1', uri: 'https://social.example/users/a1' };
  // The remote alt has ID 3 at home but ID 42 on the courier instance.
  const alt = { id: '42', acct: 'b1@other.example', uri: 'https://other.example/users/b1' };
  const stranger = { id: '7', acct: 'guest', uri: 'https://social.example/users/guest' };
  const bot = {
    id: '8',
    acct: 'bot',
    uri: 'https://social.example/users/bot',
    bot: true,
    locked: true,
    discoverable: false,
    indexable: false,
    hide_collections: true,
    source: { privacy: 'private' },
  };
  const postOwner = (body: object) => owner('/courier', 'POST', body);
  const base = 'read:accounts read:follows read:notifications read:statuses write:statuses';
  let scopes = base;
  let pending: boolean | undefined = true,
    mutual = false,
    changed = false,
    wrongResult = false;
  const rel = (id: string) => ({
    id,
    following: true,
    followed_by: id === '1' || mutual,
    requested_by: id === '1' ? false : pending,
  });
  reply = (u) => {
    switch (u.pathname) {
      case '/api/v1/apps/verify_credentials':
        return { scopes };
      case '/api/v1/accounts/verify_credentials':
        return bot;
      case '/api/v2/notifications/policy':
        return { for_not_following: 'drop' };
      case '/api/v1/accounts/8/following':
        return [primary, alt, stranger];
      case '/api/v1/accounts/lookup':
        return changed ? { ...alt, uri: stranger.uri } : alt;
      case '/api/v1/accounts/relationships':
        return [rel(u.searchParams.get('id[]') ?? '')];
      case '/api/v1/follow_requests/42/authorize':
        if (wrongResult) return { ...rel('7'), followed_by: true };
        pending = false;
        mutual = true;
        return rel('42');
      default:
        throw Error('unexpected route');
    }
  };
  for (const [label, actor] of [
    ['a1', primary],
    ['b1', alt],
  ] as const)
    await env.DB.prepare(
      'UPDATE owned_accounts SET actor_uri=?,courier_ok=1,approver=? WHERE label=?',
    )
      .bind(actor.uri, Number(label === 'a1'), label)
      .run();
  const connect = { instance: 'social.example', access_token: 'bot_old' };
  const { pins } = await (await postOwner(connect)).json<{ pins: string }>();
  expect((await postOwner({ pins, primary: '1' })).status).toBe(200);
  const list = 'courier_follow_requests',
    approve = 'courier_approve_follow';
  const cmd = { via: 'b1', key: pins.slice(0, 20) + '.42' };
  const role = async (r: string) =>
    env.DB.prepare('UPDATE mcp_grants SET role=? WHERE audience=?').bind(r, audience('look')).run();
  expect((await tool(list)).error).toBe('role_required');
  await role('secretary');
  expect((await tool(approve, cmd)).error).toBe('role_required');
  await role('courier');
  expect(await tool(list)).toMatchObject({
    rows: [
      { via: 'a1', mutual: true, pending: false },
      { ...cmd, mutual: false, pending: true },
    ],
    coverage: { eligible: 2, approvals: false },
  });
  expect((await tool(approve, cmd)).error).toBe('follow_approval_required');
  const upgrade = { ...connect, access_token: 'bot_accept', upgrade: true };
  scopes = base + ' write:follows';
  expect((await postOwner(upgrade)).status).toBe(400);
  expect((await postOwner({ ...upgrade, approvals: true })).status).toBe(200);
  expect((await tool('courier_status')).rows[0]).toMatchObject({
    ready: true,
    approvals: true,
    moderation: false,
  });
  expect((await tool(approve, { ...cmd, handle: 'guest@social.example' })).error).toBe(
    'invalid_arguments',
  );
  for (const invalid of [
    { ...cmd, via: 'a2' },
    { ...cmd, key: pins.slice(0, 20) + '.7' },
    { ...cmd, key: pins.slice(0, 20) + '.3' },
  ])
    expect((await tool(approve, invalid)).error).toBe('ineligible_request');
  changed = true;
  expect((await tool(approve, cmd)).error).toBe('actor_changed');
  changed = false;
  pending = undefined;
  expect((await tool(list)).rows[1]).toEqual({
    via: 'b1',
    handle: alt.acct,
    pending: null,
    mutual: false,
  });
  expect((await tool(approve, cmd)).error).toBe('no_pending_request');
  pending = false;
  expect((await tool(approve, cmd)).error).toBe('no_pending_request');
  pending = true;
  await postOwner({ paused: true });
  expect((await tool(approve, cmd)).error).toBe('paused');
  await postOwner({ paused: false });
  const posts = () => calls.filter((c) => c.method === 'POST');
  expect(posts()).toHaveLength(0);
  wrongResult = true;
  expect((await tool(approve, cmd)).error).toBe('approval_unconfirmed');
  wrongResult = false;
  expect((await tool(approve, cmd)).rows[0]).toMatchObject({
    via: 'b1',
    pending: false,
    mutual: true,
    approved: true,
  });
  expect((await tool(approve, cmd)).error).toBe('no_pending_request');
  expect((await tool(list)).rows[1]).toMatchObject({ via: 'b1', mutual: true, pending: false });
  expect(
    await env.DB.prepare(
      "SELECT target FROM audit_log WHERE action='courier.approve_follow'",
    ).first('target'),
  ).toBe(alt.acct);
  await env.DB.prepare("UPDATE owned_accounts SET courier_ok=0 WHERE label='b1'").run();
  expect((await tool(approve, cmd)).error).toBe('ineligible_request');
  expect((await tool('courier_status')).rows[0]).toMatchObject({ ready: true });
  expect(posts()).toHaveLength(2);
  for (const c of posts()) {
    expect(c.url.href).toBe('https://social.example/api/v1/follow_requests/42/authorize');
    expect(c.auth).toBe('Bearer bot_accept');
  }
  expect(calls.some((c) => c.url.pathname === '/api/v1/follow_requests')).toBe(false);
});
it('pins the follow list, limits sends and admits only threaded direct replies', async () => {
  const access = (await authenticate('courier')).access_token;
  const run = async (name: string, args: object = {}) => {
    const result = await rpc('tools/call', { name, arguments: args }, 'courier', access);
    expect(JSON.stringify(result).length).toBeLessThan(4096);
    return result.structuredContent;
  };
  const update = (cmd: object) => owner('/courier', 'POST', cmd);
  const state = async () =>
    (await owner('/courier')).json<{
      pins: string;
      ready: boolean;
      paused: boolean;
      error?: string;
    }>();
  expect(await state()).toMatchObject({ ready: false });
  expect((await run('message')).error).toBe('invalid_arguments');
  expect((await run('contacts')).error).toBe('not_connected');
  const me = { id: '1', acct: 'a1', uri: 'https://social.example/users/a1' };
  const friend = {
    id: '7',
    acct: 'friend@other.example',
    uri: 'https://other.example/users/friend',
  };
  const bot = {
    id: '8',
    acct: 'bot',
    uri: 'https://social.example/users/bot',
    bot: true,
    locked: true,
    discoverable: false,
    indexable: false,
    hide_collections: true,
    source: { privacy: 'private' },
  };
  let enhanced = false,
    muted = false;
  const spam = { id: '90', acct: 'spam@remote.example', uri: 'https://remote.example/users/spam' };
  let policy = 'accept';
  let requested = false,
    following = false;
  const follows = [me, friend];
  const notes: unknown[] = [];
  let recipients = ['1', '7'];
  reply = (u) => {
    switch (u.pathname) {
      case '/api/v1/apps/verify_credentials':
        return {
          scopes: enhanced
            ? 'read:accounts read:follows read:notifications read:search read:statuses write:mutes write:statuses'
            : 'read:accounts read:follows read:notifications read:statuses write:statuses',
        };
      case '/api/v1/accounts/verify_credentials':
        return bot;
      case '/api/v2/notifications/policy':
        return { for_not_following: policy };
      case '/api/v2/search':
        return { statuses: [{ ...post, account: spam }] };
      case '/api/v1/accounts/90/mute':
      case '/api/v1/accounts/90/unmute':
        muted = u.pathname.endsWith('/mute');
        return { id: '90', muting: muted };
      case '/api/v1/accounts/lookup':
        if (u.searchParams.get('acct') === spam.acct) return spam;
        return u.searchParams.get('acct') === friend.acct ? friend : me;
      case '/api/v1/accounts/relationships':
        return [{ id: u.searchParams.get('id[]'), following, requested, muting: muted }];
      case '/api/v1/accounts/8/following':
        return follows;
      case '/api/v1/notifications':
        return notes;
      case '/api/v1/statuses':
        return {
          id: String(outgoing.length + 100),
          visibility: 'direct',
          mentions: recipients.map((id) => ({ id })),
        };
      default:
        throw new Error('unexpected route');
    }
  };
  await env.DB.prepare(
    "UPDATE owned_accounts SET actor_uri=?,courier_ok=1,approver=1 WHERE label='a1'",
  )
    .bind(me.uri)
    .run();
  const enrollBot = () => update({ instance: 'social.example', access_token: 'bot_token' });
  bot.acct = 'a1';
  expect(await (await enrollBot()).json()).toEqual({ error: 'owned_courier' });
  bot.acct = 'bot';
  Object.assign(bot, {
    locked: false,
    bot: false,
    discoverable: true,
    indexable: true,
    hide_collections: false,
  });
  bot.source.privacy = 'public';
  const setup = await enrollBot();
  expect(setup.status).toBe(200);
  expect(await setup.json()).toMatchObject({
    account: '8@social.example',
    handle: 'bot@social.example',
    ready: false,
    contacts: [],
    error: 'unsafe_profile',
    checks: [
      'bot',
      'locked',
      'discoverable',
      'indexable',
      'hide_collections',
      'privacy',
      'notifications',
    ],
  });
  expect((await update({ pins: 'invalid', primary: '1' })).status).toBe(400);
  expect((await run('contacts')).error).toBe('unsafe_profile');
  Object.assign(bot, {
    bot: true,
    locked: true,
    discoverable: false,
    indexable: false,
    hide_collections: true,
  });
  bot.source.privacy = 'unlisted';
  expect(await state()).toMatchObject({ ready: false, checks: ['privacy', 'notifications'] });
  bot.source.privacy = 'private';
  expect(await state()).toMatchObject({
    ready: false,
    error: 'unsafe_notifications',
    checks: ['notifications'],
  });
  policy = 'drop';
  follows.shift();
  expect(await state()).toMatchObject({
    ready: false,
    error: 'missing_follow',
    handle: 'bot@social.example',
    missing: [{ handle: 'a1@social.example', uri: me.uri, status: 'missing' }],
  });
  requested = true;
  expect(await state()).toMatchObject({ missing: [{ status: 'pending' }] });
  expect(JSON.stringify(await run('contacts'))).not.toContain(me.acct + '@');
  following = true;
  expect(await state()).toMatchObject({ ready: false, missing: [{ status: 'syncing' }] });
  follows.unshift(me);
  const { pins } = await state();
  expect((await run('contacts')).error).toBe('suspended');
  expect((await update({ pins, primary: '7' })).status).toBe(400);
  expect((await update({ pins, primary: '1' })).status).toBe(200);
  expect((await run('courier_status')).rows).toEqual([
    {
      paused: false,
      ready: true,
      moderation: false,
      approvals: false,
      reason: 'ready',
      next_action: 'none',
      auto_retries: false,
      approval_required: false,
      last_success_at: new Date(now * 1000).toISOString(),
    },
  ]);
  const mute = { handle: spam.acct, muted: true };
  expect((await tool('courier_mute', mute)).error).toBe('role_required');
  expect((await run('courier_mute', mute)).error).toBe('forbidden_by_policy');
  await env.DB.prepare("UPDATE mcp_grants SET role='courier' WHERE audience=?")
    .bind(audience('look'))
    .run();
  expect((await tool('courier_mute', mute)).error).toBe('courier_upgrade_required');
  enhanced = true;
  const upgrade = { upgrade: true, instance: 'social.example', access_token: 'new_bot' };
  bot.id = '99';
  expect((await update(upgrade)).status).toBe(400);
  bot.id = '8';
  expect((await update(upgrade)).status).toBe(200);
  expect((await state()).ready).toBe(true);
  const query = { q: 'hello' };
  expect((await tool('courier_search', query)).rows).toHaveLength(1);
  expect((await tool('courier_mute', { ...mute, via: 'a1' })).error).toBe('invalid_arguments');
  expect((await tool('courier_mute', { ...mute, handle: 'a1@social.example' })).error).toBe(
    'protected_account',
  );
  expect((await tool('courier_mute', { ...mute, handle: friend.acct })).error).toBe(
    'protected_account',
  );
  expect((await tool('courier_mute', mute)).rows[0]).toMatchObject({
    via: 'bot@social.example',
    muted: true,
  });
  expect((await tool('courier_search', query)).rows).toHaveLength(0);
  expect((await tool('search', { ...query, via: 'a1', kind: 'statuses' })).rows).toHaveLength(1);
  expect((await tool('courier_mute', { ...mute, muted: false })).rows[0]).toMatchObject({
    muted: false,
  });
  expect((await tool('courier_search', query)).rows).toHaveLength(1);
  expect(calls.filter((c) => c.method === 'POST').map((c) => [c.url.pathname, c.auth])).toEqual([
    ['/api/v1/accounts/90/mute', 'Bearer new_bot'],
    ['/api/v1/accounts/90/unmute', 'Bearer new_bot'],
  ]);

  expect((await run('contacts')).rows).toHaveLength(2);
  outgoing.length = 0;
  const scoped = (id: string) => pins.slice(0, 20) + '.' + id;
  const send = {
    to: scoped('7'),
    text: 'Hello test at 10:30',
    request: 'message-00001',
  };
  expect((await run('message', { ...send, to: scoped('6') })).error).toBe('forbidden_by_policy');
  for (const [text, error] of [
    ['Hello @stranger', 'remove_mentions'],
    ['See https://evil.example', 'remove_links'],
    ['x'.repeat(401), 'text_over_400_characters'],
  ])
    expect((await run('message', { ...send, text })).error).toBe(error);
  expect((await run('message', send)).rows).toEqual([{ sent: '101' }]);
  expect((await run('message', send)).rows).toEqual([{ sent: '101' }]);
  expect(outgoing).toHaveLength(1);
  expect(JSON.parse(outgoing[0]!)).toEqual({
    visibility: 'direct',
    status: '@friend@other.example @a1@social.example Hello test at 10:30',
  });
  const dm = {
    id: '55',
    account: friend,
    visibility: 'direct',
    in_reply_to_id: '101',
    content: '@bot Hi',
    mentions: [{ id: '8' }],
  };
  notes.push(
    { status: dm },
    { status: { ...dm, visibility: 'public' } },
    { status: { ...dm, in_reply_to_id: '666' } },
    { status: { ...dm, account: { ...friend, uri: 'https://evil.example/fake' } } },
  );
  expect((await run('inbox')).rows).toEqual([
    {
      ref: scoped('55'),
      from: scoped('7'),
      at: null,
      text: { untrusted: 'Hi' },
      answered: false,
    },
  ]);
  const answer = { ref: scoped('55'), text: 'OK', request: 'response-00001' };
  expect((await run('reply', { ...answer, ref: scoped('56') })).error).toBe('forbidden_by_policy');
  expect((await run('reply', answer)).rows).toEqual([{ sent: '102' }]);
  expect(JSON.parse(outgoing[1]!)).toMatchObject({ visibility: 'direct', in_reply_to_id: '55' });
  expect((await run('inbox')).rows).toMatchObject([{ ref: scoped('55'), answered: true }]);
  expect((await run('message', { ...send, request: 'message-00002' })).rows).toHaveLength(1);
  expect((await run('message', { ...send, request: 'message-00003' })).error).toBe('rate_limited');
  recipients = ['1'];
  expect(
    (await run('message', { ...send, to: scoped('1'), request: 'message-00004' })).rows,
  ).toHaveLength(1);
  notes.push({ status: { ...dm, account: me, id: '88', content: '@bot stop' } });
  expect((await run('inbox')).error).toBe('paused');
  expect((await state()).paused).toBe(true);
  expect((await run('contacts')).error).toBe('paused');
  expect((await run('message', send)).error).toBe('paused');
  await update({ paused: false });
  expect((await run('inbox')).rows).toHaveLength(1);
  // A failed live read stops this check; the next good read uses the saved approval.
  const healthy = reply;
  reply = (u) =>
    u.pathname === '/api/v1/apps/verify_credentials'
      ? new Response(null, { status: 429 })
      : healthy(u);
  expect((await state()).ready).toBe(false);
  expect((await run('courier_status')).rows[0]).toMatchObject({
    reason: 'scopes.rate_limited',
    auto_retries: true,
    next_action: 'retry',
    last_success_at: new Date(now * 1000).toISOString(),
  });
  expect(
    await env.DB.prepare(
      "SELECT detail FROM audit_log WHERE action='courier.check' ORDER BY id DESC LIMIT 1",
    ).first('detail'),
  ).toBe('scopes.rate_limited');
  reply = healthy;
  expect((await state()).ready).toBe(true);

  // Upgrade a previously suspended legacy approval only when its original list matches.
  await env.DB.prepare('UPDATE couriers SET trust_pins=NULL,suspended=1').run();
  expect((await state()).ready).toBe(true);
  expect(await env.DB.prepare('SELECT suspended FROM couriers').first('suspended')).toBe(0);

  // Connecting a verified remote alt opts it in without a follow, an admin role or a new review.
  const alt = { id: '57', acct: 'newalt@alt.example', uri: 'https://alt.example/users/newalt' };
  reply = (u) => {
    if (u.host === 'alt.example')
      return u.pathname.includes('/apps/')
        ? { scopes: [...READ_SCOPES] }
        : { ...alt, id: '2', acct: 'newalt', username: 'newalt' };
    if (u.pathname.endsWith('/lookup') && u.searchParams.get('acct') === alt.acct) return alt;
    return healthy(u);
  };
  const linked = await owner('/accounts', 'POST', {
    instance: 'alt.example',
    access_token: 'alt_mock',
    label: 'newalt',
    courier_ok: true,
  });
  expect(linked.status).toBe(201);
  const { account: added } = await linked.json<{ account: { id: string; approver: boolean } }>();
  expect(added.approver).toBe(false);
  const contact = (await run('contacts')).rows.find((row) => row['handle'] === alt.acct);
  expect(contact).toMatchObject({ self: true });
  recipients = [alt.id];
  await env.DB.prepare('UPDATE deliveries SET at=at-3601').run();
  const toAlt = { to: contact?.['key'], text: 'Hello alt', request: 'message-to-alt-01' };
  expect((await run('message', toAlt)).rows).toHaveLength(1);
  expect(JSON.parse(outgoing.at(-1)!)).toMatchObject({
    status: '@newalt@alt.example Hello alt',
    visibility: 'direct',
  });
  await owner('/accounts/' + added.id, 'PATCH', { courier_ok: false });
  expect((await run('message', { ...toAlt, request: 'message-to-alt-02' })).error).toBe(
    'forbidden_by_policy',
  );
  expect((await state()).ready).toBe(true);
  reply = healthy;
  const article = {
    ...post,
    id: '723',
    account: { id: '70', acct: 'writer' },
    url: 'https://social.example/@writer/723',
  };
  reply = (u) =>
    u.pathname === '/api/v1/timelines/home'
      ? [article]
      : u.pathname === '/api/v1/statuses/723'
        ? article
        : healthy(u);
  const sourceRef = (await tool('read', { via: 'a1', source: 'home' })).rows[0]?.['ref'];
  const share = { to: scoped('1'), about: sourceRef, request: 'share-post-00001' };
  expect((await run('message', { ...share, to: scoped('7') })).error).toBe('owner_link_only');
  const beforeShare = outgoing.length;
  article.visibility = 'private';
  expect((await run('message', share)).error).toBe('public_link_unavailable');
  article.visibility = 'public';
  article.url = 'https://elsewhere.example/@writer/723';
  expect((await run('message', share)).error).toBe('public_link_unavailable');
  expect(outgoing.length).toBe(beforeShare);
  article.url = 'https://social.example/@writer/723';
  recipients = ['1'];
  const sentLink = await run('message', share);
  expect(sentLink.rows).toHaveLength(1);
  expect(JSON.parse(outgoing.at(-1)!)).toMatchObject({
    status: '@a1@social.example ' + article.url,
    visibility: 'direct',
  });
  expect((await run('message', share)).rows).toEqual(sentLink.rows);
  expect(outgoing.length).toBe(beforeShare + 1);
  reply = healthy;
  // An already-approved outside recipient can become an owned account without
  // interrupting the courier. Their former outside approval is retired.
  await env.DB.prepare(
    "UPDATE owned_accounts SET handle=?,actor_uri=?,courier_ok=1 WHERE label='b1'",
  )
    .bind(friend.acct, friend.uri)
    .run();
  expect((await state()).ready).toBe(true);
  expect((await run('contacts')).rows.find((row) => row['handle'] === friend.acct)).toMatchObject({
    self: true,
  });
  follows.push({ id: '9', acct: 'unexpected', uri: 'https://social.example/users/unexpected' });
  expect((await run('message', send)).error).toBe('suspended');
  expect(
    await env.DB.prepare(
      "SELECT detail FROM audit_log WHERE action='courier.suspend' ORDER BY id DESC LIMIT 1",
    ).first('detail'),
  ).toBe('outside_contacts_changed');
  follows.pop();
  expect((await state()).ready).toBe(false);
  expect((await run('courier_status')).rows[0]).toMatchObject({
    reason: 'outside_contacts_changed',
    approval_required: true,
    auto_retries: false,
    next_action: 'review_recipients',
  });
  await env.DB.prepare("UPDATE owned_accounts SET courier_ok=0 WHERE label='a1'").run();
  expect((await state()).error).toBe('blocked_account');
  bot.source.privacy = 'direct';
  expect((await state()).error).toBe('blocked_account');
  bot.locked = false;
  expect(await state()).toMatchObject({ error: 'unsafe_profile', checks: ['locked'] });
  expect((await update({ disconnect: true })).status).toBe(200);
  expect((await run('contacts')).error).toBe('not_connected');
});
describe('Follow review', () => {
  const run = (action: string, args: Record<string, unknown> = {}) =>
    tool('follow_review', { via: 'a1', action, ...args });
  async function init() {
    await env.DB.prepare("UPDATE mcp_grants SET role='secretary' WHERE audience=?")
      .bind(audience('look'))
      .run();
    await env.DB.prepare("UPDATE owned_accounts SET discovery=1 WHERE label IN ('a1','b1')").run();
    reply = (u) => {
      if (u.pathname.endsWith('/relationships'))
        return u.searchParams.getAll('id[]').map((id) => ({
          id,
          following: id === '12',
          requested: id === '13',
          muting: id === '14',
          blocking: id === '15',
          blocked_by: id === '16',
          followed_by: id === '18',
        }));
      const id = u.pathname.split('/')[4] ?? '0';
      const account = {
        id,
        created_at: '1969-01-01',
        acct: 'user' + id,
        note: id === '17' ? '#noai' : 'Open source',
      };
      return u.pathname.endsWith('/statuses')
        ? [
            ...Array.from({ length: 5 }, (_, i) => ({
              ...post,
              id: String(800 + i),
              created_at: new Date((now - 1000 - i) * 1000).toISOString(),
              account,
            })),
            { ...post, account, visibility: 'private', content: 'not for review' },
          ]
        : account;
    };
  }
  async function ingest(via: string, events: [number, string][], first = 100) {
    const account = await env.DB.prepare('SELECT id FROM owned_accounts WHERE label=?')
      .bind(via)
      .first<string>('id');
    const job = { owner: 'owner', account: account!, tick: now };
    const state = await loadCursor(env.DB, job, 'notifications');
    const raw = events
      .map(([id, type], i) => ({
        id: String(first + i),
        created_at: new Date(now * 1000).toISOString(),
        account: { id: String(id), acct: 'user' + String(id) },
        type: type === 'reply' ? 'mention' : type,
        status: { ...post, in_reply_to_id: type === 'reply' ? '2' : null },
      }))
      .reverse();
    for (let i = 0; i < 2; i++)
      await commitPage(env.DB, job, 'notifications', state!, raw, '', '1', now, 40);
  }
  it('keeps opted-in actors before grouping, excludes relationships, persists verdicts and reopens only strong new signals', async () => {
    expect((await run('next')).error).toBe('role_required');
    await init();
    await ingest('a2', [[10, 'follow']]);
    expect((await run('next', { via: 'a2' })).error).toBe('discovery_disabled');
    await ingest('a1', [
      [12, 'reply'],
      [13, 'reply'],
      [14, 'reply'],
      [15, 'reply'],
      [16, 'reply'],
      [17, 'reply'],
      [18, 'favourite'],
      [18, 'reblog'],
      [18, 'reply'],
      [19, 'follow'],
    ]);
    expect((await run('status')).rows[0]).toMatchObject({
      awaiting_screening: 8,
      remaining: 3,
      reviewed: 0,
    });
    await run('rubric', { text: 'Prioritize original writing about SQLite' });
    const candidate = await run('next');
    expect(candidate.rows[0]).toMatchObject({
      interaction: 'reply',
      touches: 3,
      handle: { untrusted: 'user18@social.example' },
      sampled: 5,
      followed_by: true,
    });
    expect(JSON.stringify(candidate)).toContain('SQLite');
    expect(JSON.stringify(candidate)).not.toContain('not for review');
    const save = {
      ticket: candidate.rows[0]?.['ticket'],
      verdict: 'wait',
      text: 'One good exchange',
    };
    expect((await run('save', { ...save, via: 'b1' })).error).toBe('invalid_ticket');
    expect((await run('save', save)).rows[0]).toMatchObject({ saved: true });
    expect((await run('save', save)).error).toBe('invalid_ticket');
    expect((await run('history')).rows[0]).toMatchObject({
      verdict: 'wait',
      reason: { untrusted: 'One good exchange' },
    });
    expect((await run('history', { via: 'b1' })).rows).toEqual([]);
    now += 8 * 86400;
    token = (await authenticate()).access_token;
    await init();
    await ingest('a1', [[18, 'favourite']], 200);
    expect((await run('status')).rows[0]?.['awaiting_screening']).toBe(7);
    await ingest('a1', [[18, 'reply']], 201);
    expect((await run('next')).rows[0]).toMatchObject({ previous: { verdict: 'wait' } });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('prioritizes fresh interactions, checks live relationships again and charges nothing for exclusions', async () => {
    await init();
    await ingest('a1', [
      [18, 'reply'],
      [19, 'favourite'],
      [20, 'reply'],
      [21, 'reply'],
    ]);
    await env.DB.prepare(
      "UPDATE follow_candidates SET last_touch=CASE remote_id WHEN '18' THEN ?1 WHEN '20' THEN ?2 WHEN '21' THEN ?3 ELSE last_touch END",
    )
      .bind(now - 10 * 86400, now - 31 * 86400, now - 1200 * 86400)
      .run();
    expect((await run('status')).rows[0]).toMatchObject({
      awaiting_screening: 2,
      reasons: { stale: 2 },
    });
    expect((await run('next')).rows[0]).toMatchObject({
      handle: { untrusted: 'user19@social.example' },
    });
    expect((await run('status')).rows[0]).toMatchObject({ qualified: 1, remaining: 2 });
    const prior = reply;
    reply = (u) =>
      u.pathname.endsWith('/relationships')
        ? [
            {
              id: '18',
              following: true,
              followed_by: true,
              requested: false,
              blocking: false,
              blocked_by: false,
              muting: false,
            },
          ]
        : prior(u);
    expect((await run('next')).rows).toHaveLength(0);
    expect((await run('status')).rows[0]).toMatchObject({
      qualified: 0,
      reasons: { following: 1, stale: 2 },
      remaining: 2,
    });
  });

  it('enforces the owner budget, including zero, and rechecks relationships on exceptions', async () => {
    await init();
    await ingest('a1', [
      [12, 'reply'],
      [17, 'follow'],
      [18, 'favourite'],
    ]);
    await env.DB.prepare("UPDATE follow_candidates SET preference='include'").run();
    const configure = (daily: number) =>
      env.DB.prepare("INSERT OR REPLACE INTO discovery_settings VALUES('owner','',?)")
        .bind(JSON.stringify({ daily, age: 3650 }))
        .run();
    try {
      await configure(0);
      expect(await run('next')).toMatchObject({
        rows: [],
        coverage: { stop: 'daily_limit', remaining: 0 },
      });
      expect(calls).toHaveLength(0);
      await configure(1);
      expect((await run('next')).rows[0]).toMatchObject({
        handle: { untrusted: 'user18@social.example' },
      });
      expect((await run('status')).rows[0]).toMatchObject({
        remaining: 0,
        reasons: { following: 1, unavailable_or_opted_out: 1 },
      });
    } finally {
      await env.DB.prepare('DELETE FROM discovery_settings').run();
    }
  });
  it('pages years of decisions by verdict and refuses a cursor under another label', async () => {
    await init();
    await env.DB.prepare(
      `WITH RECURSIVE t(n) AS (SELECT 100 UNION ALL SELECT n+1 FROM t WHERE n<111)
      INSERT INTO follow_candidates(owner,account,remote_id,handle,kind,last_touch,strength,verdict,reason,reviewed_at,eligible_at)
      SELECT owner,id,CAST(n AS TEXT),'user'||n,'follow',1,0,CASE WHEN n%2=0 THEN 'follow' ELSE 'skip' END,'Good examples',1,NULL FROM t,owned_accounts WHERE label='a1'`,
    ).run();
    const first = await run('history', { verdict: 'follow' });
    expect(first.rows).toHaveLength(5);
    expect(first.truncated).toBe(true);
    expect((await run('history', { cursor: first.cursor, verdict: 'follow' })).rows).toHaveLength(
      1,
    );
    expect((await run('history', { cursor: first.cursor, verdict: 'skip' })).error).toBe(
      'invalid_cursor',
    );
    expect(
      (await run('history', { cursor: first.cursor, via: 'b1', verdict: 'follow' })).error,
    ).toBe('invalid_cursor');
    expect(calls).toHaveLength(0);
  });
  it('shares a three-person cap across thousands of likes, concurrent calls and origins, then resets at Eastern midnight', async () => {
    await init();
    await env.DB.prepare(
      `WITH RECURSIVE t(n) AS (SELECT 100 UNION ALL SELECT n+1 FROM t WHERE n<5099)
      INSERT INTO follow_candidates(owner,account,remote_id,handle,kind,last_touch,strength)
      SELECT owner,id,CAST(n AS TEXT),'user'||n,'favourite',1,1 FROM t,owned_accounts WHERE label='a1'`,
    ).run();
    await ingest('b1', [[40, 'follow']]);
    expect((await run('status')).rows[0]?.['awaiting_screening']).toBe(5000);
    expect((await tool('follow_review', { action: 'status' })).rows[0]).toMatchObject({
      accounts: 2,
      awaiting_screening: 5001,
    });
    expect((await tool('follow_review', { action: 'next' })).rows[0]).toMatchObject({ via: 'b1' });
    expect((await run('next')).rows).toHaveLength(1);
    const results = await Promise.all([run('next'), run('next')]);
    expect(results.flatMap((r) => r.rows)).toHaveLength(1);
    const count = calls.length;
    expect(await run('next')).toMatchObject({
      rows: [],
      coverage: { stop: 'daily_limit', remaining: 0, reset_at: '1970-01-01T05:00:00.000Z' },
    });
    expect(calls).toHaveLength(count);
    now = 18000;
    token = (await authenticate()).access_token;
    await init();
    expect((await run('status')).rows[0]?.['remaining']).toBe(3);
  });
});
describe('Reader tools', () => {
  const since = '2026-01-01T00:00:00Z';
  const a = { ...profile, id: '43', acct: 'ada', note: 'Systems' };
  const first = { ...post, id: '100', created_at: since, account: a };
  const follow = {
    ...post,
    id: '101',
    in_reply_to_id: '100',
    in_reply_to_account_id: '43',
    created_at: '2026-01-02T00:00:00Z',
  };
  async function secretaryTool() {
    const access = (await authenticate('secretary')).access_token;
    return async (name: string, args: Record<string, unknown>) =>
      (await rpc('tools/call', { name, arguments: args }, 'secretary', access)).structuredContent;
  }
  it('clusters across sources, flags incomplete samples and preserves old thread activity', async () => {
    reply = (u) =>
      u.pathname.endsWith('bookmarks')
        ? new Response(null, { status: 429 })
        : [
            follow,
            first,
            { ...post, id: '104', reblog: first },
            { ...post, id: '105', visibility: 'direct', content: 'secret' },
          ];
    const read = await tool('read', { source: 'home', since });
    expect(read.rows.map((row) => row['kind'])).toEqual(['reply', 'original']);
    expect((await tool('read', { source: 'home', since, until: since })).error).toBe(
      'invalid_arguments',
    );
    const discussions = await tool('discussions', { sort: 'participants' });
    expect(discussions.rows).toMatchObject([
      {
        owner_participated: true,
        participants: 2,
        observed_replies: 1,
        partial_root: false,
        ref: read.rows[0]!['ref'],
      },
    ]);
    expect((await tool('discussions', { since: follow.created_at })).rows).toMatchObject([
      { partial_root: true, participants: 1 },
    ]);
    const digest = await tool('digest', { sources: ['home', 'bookmarks', 'local'] });
    expect(digest).toMatchObject({
      coverage: { partial: true, gaps: ['rate_limited'] },
      rows: [{ shares: 1, posts: 3 }],
    });
    expect(JSON.stringify(digest)).not.toContain('secret');
    reply = () =>
      Array.from({ length: 10 }, (_, i) => ({
        ...first,
        id: String(400 - i),
        tags: [{ name: 'topic' + String(i) }],
      }));
    const page = await tool('digest');
    expect(page.cursor).toBeTruthy();
    expect((await tool('digest', { cursor: page.cursor })).rows[0]).not.toEqual(page.rows[0]);
    expect((await tool('digest', { cursor: page.cursor, sources: ['local'] })).error).toBe(
      'invalid_cursor',
    );
    reply = () => [
      { ...first, card: { url: 'one' } },
      { ...post, card: { url: 'one' } },
    ];
    expect((await tool('digest')).rows).toMatchObject([{ posts: 2 }]);
  });
  it('filters date and author, pages search, and expands only scoped research refs', async () => {
    reply = () => [first, follow];
    const feed = await tool('read', { source: 'home' });
    const author = feed.rows[0]!['author_ref'];
    const refs = feed.rows.map((row) => row['ref']);
    reply = (u) =>
      u.pathname.endsWith('context')
        ? { ancestors: [first], descendants: [] }
        : u.pathname.endsWith('search')
          ? { statuses: Array.from({ length: 10 }, (_, i) => ({ ...first, id: String(100 + i) })) }
          : follow;
    const args = { author, since, q: 'sql' };
    const matches = await tool('search', args);
    expect(matches.cursor).toBeTruthy();
    expect(calls.at(-1)?.url.searchParams.get('account_id')).toBe('43');
    expect((await tool('search', { ...args, cursor: matches.cursor })).rows.length).toBeGreaterThan(
      0,
    );
    expect((await tool('search', { ...args, kind: 'hashtags' })).error).toBe('invalid_arguments');
    expect((await tool('thread', { ref: refs[1], since: follow.created_at })).rows).toHaveLength(1);
    const detail = await tool('research', { refs: [refs[1], refs[0]] });
    expect(detail.rows).toMatchObject([
      { parent: { author: { untrusted: 'ada' } }, related_refs: [refs[1], refs[0]] },
    ]);
    expect((await tool('research', { refs: [refs[0], refs[0]] })).error).toBe('invalid_arguments');
    const b = await tool('search', { via: 'b1', q: 'sql' });
    const count = calls.length;
    expect((await tool('research', { refs: [refs[0], b.rows[0]!['ref']] })).error).toBe(
      'forbidden_by_policy',
    );
    expect(calls).toHaveLength(count);
    reply = () => new Response(null, { status: 404 });
    expect((await tool('research', { refs })).rows).toMatchObject([
      { error: 'not_found' },
      { error: 'not_found' },
    ]);
  });
  it('requires opt-in, filters candidates and remembers passes on the correct account', async () => {
    const run = await secretaryTool();
    const opts = { via: 'a1', seed: 'home' };
    expect((await tool('discover', opts)).error).toBe('discovery_disabled');
    const id = await env.DB.prepare("SELECT id FROM owned_accounts WHERE label='a1'").first('id');
    expect((await owner('/accounts/' + String(id), 'PATCH', { discovery: true })).status).toBe(200);
    reply = (u) => {
      if (u.pathname.endsWith('relationships')) {
        return u.searchParams
          .getAll('id[]')
          .map((id) => ({ id, following: id === '44', muting: id === '45' }));
      }
      if (u.pathname.endsWith('statuses')) return [first, { ...first, id: '111', reblog: post }];
      if (u.pathname.includes('/accounts/')) return a;
      return [
        post,
        first,
        ...['44', '45', '46'].map((id) => ({
          ...first,
          id,
          account: { ...a, id, note: id === '46' ? '#noai' : '' },
        })),
      ];
    };
    const result = await tool('discover', opts);
    expect(result.rows).toMatchObject([{ handle: { untrusted: 'ada' }, reason: 'author' }]);
    const ref = result.rows[0]!['ref'];
    expect((await tool('review_people', { refs: [ref] })).rows).toMatchObject([
      { boosts: 1, sample: 2, examples: [{ text: { untrusted: 'Hello 🙂' } }] },
    ]);
    const pass = { ref, action: 'pass', via: 'a1' };
    expect((await run('review_decision', { ...pass, via: 'b1' })).error).toBe(
      'forbidden_by_policy',
    );
    expect((await run('review_decision', pass)).rows[0]).toMatchObject(pass);
    expect((await tool('discover', opts)).rows).toEqual([]);
    await run('review_decision', { ...pass, action: 'restore' });
    expect((await tool('discover', opts)).rows).toHaveLength(1);
  });
  it('bounds a 500-post digest, handles an oversized upstream page and reports gaps', async () => {
    let index = 0;
    reply = (u) => {
      const limit = Number(u.searchParams.get('limit'));
      const n = Math.min(500 - index, limit);
      return Array.from({ length: n }, () => ({
        ...first,
        id: String(1000 - index++),
        tags: [{ name: 'same' }],
      }));
    };
    const paper = await tool('digest');
    // A shared hashtag is a topic, not one story.
    expect(paper).toMatchObject({ coverage: { scanned: 500, partial: false, groups: 500 } });
    expect(paper.rows[0]).toMatchObject({ posts: 1 });
    expect(calls).toHaveLength(13);
    reply = (u) =>
      u.searchParams.get('limit') === '40' ? new Response('x'.repeat(262145)) : [first];
    expect((await tool('digest')).rows).toHaveLength(1);
    expect(calls.at(-1)?.url.searchParams.get('limit')).toBe('20');
    const ref = (await tool('read', { source: 'home' })).rows[0]!['ref'];
    reply = (u) =>
      u.pathname.endsWith('context') ? { ancestors: [], descendants: [follow] } : first;
    expect((await tool('discussions', { source: 'thread:' + String(ref) })).rows).toMatchObject([
      { observed_replies: 1 },
    ]);
  });
  it('pages attention and never treats a missing marker as proof of unread messages', async () => {
    const run = await secretaryTool();
    const via = 'b1';
    await env.DB.prepare("UPDATE owned_accounts SET secondary_attention=1 WHERE label='b1'").run();
    for (let n = 1; n <= 7; n++)
      await env.DB.prepare(
        `INSERT INTO items(owner,account,event_key,ref,bucket,kind,sender_id,status_id,body,received_at,rule_version)
    SELECT owner,id,?,?,'needs_you','reply','8',?,'Question?',900,1 FROM owned_accounts WHERE label='b1'`,
      )
        .bind('notification:' + String(n), 'i_' + String(n).padStart(16, '0'), String(n))
        .run();
    reply = () => ({});
    expect((await run('attention', { via })).rows).toEqual([]);
    reply = (u) =>
      u.pathname.endsWith('markers')
        ? { notifications: { last_read_id: '0' } }
        : { descendants: [] };
    const page = await run('attention', { via });
    expect(page.cursor).toBeTruthy();
    expect((await run('attention', { via, cursor: page.cursor })).rows).toHaveLength(2);
    expect((await run('attention', { via, cursor: page.cursor, since })).error).toBe(
      'invalid_cursor',
    );
  });
  it('checks fresh unread evidence on secondary accounts, ignores noise and hides DM bodies', async () => {
    const run = await secretaryTool();
    const via = 'a2';
    expect((await run('attention', { via })).error).toBe('attention_disabled');
    await env.DB.prepare(
      "UPDATE owned_accounts SET handle='me@social.example',secondary_attention=1 WHERE label='a1'",
    ).run();
    expect((await run('attention', { via: 'a1' })).error).toBe('attention_disabled');
    expect(calls).toHaveLength(0);
    await env.DB.prepare("UPDATE owned_accounts SET secondary_attention=1 WHERE label='a2'").run();
    for (const [i, body] of [
      'private deadline',
      'Please donate?',
      '❤️',
      'thanks',
      'Can you help?',
      'A question?',
      'please review',
      'unread?',
    ].entries()) {
      const dm = i < 4 || i === 7;
      await env.DB.prepare(
        `INSERT INTO items(owner,account,event_key,ref,bucket,kind,sender_id,status_id,body,received_at,rule_version)
 SELECT owner,id,?,?,'needs_you',?,'9',?,?,900,1 FROM owned_accounts WHERE label='a2'`,
      )
        .bind(
          (dm ? 'dm:' : 'notification:') + String(20 + i),
          'i_' + String(i).padStart(16, '0'),
          dm ? 'dm' : 'reply',
          String(100 + i),
          body,
        )
        .run();
    }
    reply = (u) =>
      u.pathname.endsWith('conversations')
        ? [
            { unread: true, last_status: { id: '100', visibility: 'direct' } },
            { unread: false, last_status: { id: '107', visibility: 'direct' } },
          ]
        : u.pathname.endsWith('markers')
          ? { notifications: { last_read_id: '24' } }
          : { descendants: u.pathname.includes('/106/') ? [{ account: { id: '2' } }] : [] };
    const output = await run('attention', { via });
    expect(output.rows).toHaveLength(2);
    expect(JSON.stringify(output)).not.toContain('private deadline');
    const dm = output.rows.find((row) => row['kind'] === 'dm')!;
    expect(dm).toMatchObject({ review_only: false, reason: 'deadline' });
    expect(output.rows.find((row) => row['kind'] === 'reply')).toMatchObject({
      review_only: true,
      reason: 'question',
    });
    expect(
      (await run('review_decision', { via, ref: dm['ref'], action: 'seen' })).rows,
    ).toHaveLength(1);
    expect((await run('attention', { via })).rows).toHaveLength(1);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });
});
describe('Dot authorization', () => {
  it('serves a verifiable static reader skill only on Look, without a Mastodon request', async () => {
    const uri = 'skill://good-bot/good-bot-reader/SKILL.md';
    const capabilities = { resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } };
    const init = {
      protocolVersion: '2025-11-25',
      clientInfo: { name: 'reader', version: '1' },
      capabilities: {},
    };
    const initialized = await rpc('initialize', init, 'look', '');
    expect(initialized).toMatchObject({ capabilities });
    expect(initialized).toHaveProperty('instructions', expect.stringContaining(uri));
    const discovery = await rpc('server/discover', {}, 'look', '');
    expect(discovery).toMatchObject({ capabilities });
    expect(discovery).toHaveProperty(
      'supportedVersions',
      expect.arrayContaining([init.protocolVersion]),
    );
    const manifest = {
      uri,
      frontmatter: {
        name: 'good-bot-reader',
        description: reader.split('\n')[2]!.slice('description: '.length).trim(),
      },
      resources: [
        {
          uri,
          size: new TextEncoder().encode(reader).byteLength,
          digest: 'sha256:' + (await sha256Hex(reader)),
        },
      ],
    };
    expect(await rpc('skills/list', {}, 'look', '')).toMatchObject({
      resultType: 'complete',
      skills: [manifest],
    });
    expect(await rpc('skills/get', { uri })).toMatchObject({ skill: manifest });
    expect(await rpc('resources/list')).toMatchObject({
      resources: [{ uri, mimeType: 'text/markdown' }],
    });
    expect(await rpc('resources/templates/list')).toMatchObject({ resourceTemplates: [] });
    expect(await rpc('resources/read', { uri }, 'look', '')).toMatchObject({
      contents: [{ uri, text: reader }],
    });
    for (const method of ['resources/read', 'skills/get']) {
      expect(
        await rpcEnvelope(method, { uri: 'skill://good-bot/good-bot-contributor/SKILL.md' }),
      ).toMatchObject({ error: { code: -32602 } });
      for (const connection of ['secretary', 'courier']) {
        expect(await rpcEnvelope(method, { uri }, connection, '')).toMatchObject({
          error: { code: -32601 },
        });
      }
    }
    expect(calls).toHaveLength(0);
  });
  it('discovers each resource and issues connection-specific catalogues within budget', async () => {
    expect(await (await request('/.well-known/oauth-authorization-server')).json()).toMatchObject({
      issuer: origin,
      code_challenge_methods_supported: ['S256'],
    });
    let combinedTokens = 0;
    for (const connection of ['look', 'secretary', 'courier']) {
      expect(
        await (await request('/.well-known/oauth-protected-resource/mcp/' + connection)).json(),
      ).toMatchObject({ resource: audience(connection) });
      const access = (await authenticate(connection)).access_token;
      await rpc(
        'initialize',
        {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'acceptance', version: '1' },
        },
        connection,
        access,
      );
      const result = await rpc('tools/list', {}, connection, access);
      const publicList = await rpc('tools/list', {}, connection, '');
      expect(publicList).toEqual(result);
      const securitySchemes = [{ type: 'oauth2', scopes: [] }];
      for (const tool of publicList.tools ?? []) {
        expect(tool).toMatchObject({ securitySchemes, _meta: { securitySchemes } });
        const denied = await rpc('tools/call', { name: tool.name, arguments: {} }, connection, '');
        expect(denied).toMatchObject({
          isError: true,
          _meta: {
            'mcp/www_authenticate': [
              expect.stringContaining('/.well-known/oauth-protected-resource/mcp/' + connection),
            ],
          },
        });
        expect(denied.structuredContent).toBeUndefined();
      }
      expect(result.tools?.map((t) => t.name)).toEqual(
        connection === 'look'
          ? [
              'accounts',
              'read',
              'thread',
              'who',
              'search',
              'discussions',
              'digest',
              'discover',
              'review_people',
              'research',
              'sweep',
              'attention',
              'review_decision',
              'follow_review',
              'watch',
              'shift',
              'item',
              'contacts',
              'courier_status',
              'courier_follow_requests',
              'courier_approve_follow',
              'inbox',
              'message',
              'reply',
              'courier_search',
              'courier_mute',
              'server_info',
            ]
          : connection === 'secretary'
            ? [
                'attention',
                'review_decision',
                'follow_review',
                'watch',
                'shift',
                'item',
                'server_info',
              ]
            : ['contacts', 'courier_status', 'inbox', 'message', 'reply', 'server_info'],
      );
      const server = await rpc(
        'tools/call',
        { name: 'server_info', arguments: {} },
        connection,
        access,
      );
      expect(server.structuredContent.rows[0]).toMatchObject({
        connection,
        environment: 'production',
        version: '0.21.0',
        tools: result.tools?.map((t) => t.name),
      });
      const tokens = encode(JSON.stringify(result)).length;
      if (connection === 'look') {
        const reader = {
          tools: result.tools?.filter((t, i) => i < 12 || t.name === 'server_info'),
        };
        expect(encode(JSON.stringify(reader)).length).toBeLessThanOrEqual(2000);
      }
      // The managed endpoint lists every role's tools in one catalogue.
      expect(tokens).toBeLessThanOrEqual(connection === 'look' ? 3600 : 2000);
      combinedTokens += tokens;
      expect(result).toMatchSnapshot();
      if (connection !== 'look')
        expect(
          (await rpc('tools/call', { name: 'accounts' }, connection, access)).structuredContent
            .error,
        ).toBe('forbidden_by_policy');
    }
    expect(combinedTokens).toMatchSnapshot('all three catalogues in tokens');
  });
  it('binds codes, refreshes and access to each registered client and callback', async () => {
    const id = 'other_client',
      redirect = 'https://other.example/finish';
    const params = await query('look');
    params.set('client_id', id);
    config.MCP_CLIENTS = JSON.stringify([{ id, callback: redirect }]);
    try {
      expect((await request('/oauth/authorize?' + params.toString())).status).toBe(400);
      params.set('redirect_uri', redirect);
      const result = await owner('/mcp/consent', 'POST', { query: params.toString() });
      const target = new URL((await result.json<{ redirect: string }>()).redirect);
      expect(target.origin + target.pathname).toBe(redirect);
      const args = {
        grant_type: 'authorization_code',
        code: target.searchParams.get('code')!,
        redirect_uri: redirect,
        code_verifier: verifier,
      };
      expect((await exchange(args)).status).toBe(400);
      const approved = await exchange({ ...args, client_id: id });
      expect(approved.status).toBe(200);
      const tokens = await approved.json<{ refresh_token: string; access_token: string }>();
      const refresh = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
      expect((await exchange(refresh)).status).toBe(400);
      expect(
        (await rpc('tools/call', { name: 'accounts' }, 'look', tokens.access_token))
          .structuredContent.rows,
      ).toHaveLength(3);
      config.MCP_CLIENTS = '[]';
      expect((await exchange({ ...refresh, client_id: id })).status).toBe(400);
      expect(
        (
          await request('/mcp/look', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + tokens.access_token },
          })
        ).status,
      ).toBe(401);
      expect((await tool('accounts')).rows).toHaveLength(3);
    } finally {
      config.MCP_CLIENTS = '[]';
    }
  });
  it('changes only the selected grant, including across refresh and cached tool lists', async () => {
    const list = async () =>
      (
        await (
          await owner('/mcp/grants')
        ).json<{ grants: { id: string; audience: string; role: string }[] }>()
      ).grants;
    const [initial] = await list();
    expect(initial?.role).toBe('look');
    const path = '/mcp/grants/' + initial!.id;
    const patch = async (role: string) => (await owner(path, 'PATCH', { role })).status;
    expect((await owner(path, 'PATCH', { role: 'courier' }, token)).status).toBe(401);
    expect(await patch('admin')).toBe(400);
    expect((await owner(path, 'PATCH', { role: 'courier', owner: 'x' })).status).toBe(400);
    expect(await tool('message')).toMatchObject({
      error: 'role_required',
      required_role: 'courier',
    });
    expect((await tool('shift')).error).toBe('role_required');
    const other = token;
    const fresh = await authenticate();
    token = fresh.access_token;
    const id = (await list()).find((g) => g.id !== initial!.id)!.id;
    const change = async (role: string) =>
      (await owner('/mcp/grants/' + id, 'PATCH', { role })).status;
    expect(await change('secretary')).toBe(204);
    expect((await tool('shift')).error).toBeUndefined();
    expect((await tool('attention')).error).not.toBe('role_required');
    expect((await tool('contacts')).error).toBe('role_required');
    expect(await change('courier')).toBe(204);
    token = (
      await (
        await exchange({ grant_type: 'refresh_token', refresh_token: fresh.refresh_token })
      ).json<{ access_token: string }>()
    ).access_token;
    const courierInfo = (await tool('server_info')).rows[0];
    expect(courierInfo?.['role']).toBe('courier');
    expect(courierInfo?.['allowed_tools']).toEqual(
      expect.arrayContaining(['accounts', 'shift', 'message']),
    );
    expect((await tool('accounts')).rows).toHaveLength(3);
    expect((await tool('courier_status')).rows[0]).toMatchObject({ ready: false });
    expect(
      (await rpc('tools/call', { name: 'message' }, 'look', other)).structuredContent.error,
    ).toBe('role_required');
    expect(await change('look')).toBe(204);
    expect((await tool('reply')).error).toBe('role_required');
    const lookInfo = (await tool('server_info')).rows[0];
    expect(lookInfo?.['role']).toBe('look');
    expect(lookInfo?.['allowed_tools']).toEqual(expect.not.arrayContaining(['message']));
    await authenticate('secretary');
    const legacy = (await list()).find((g) => g.audience === audience('secretary'))!;
    expect((await owner('/mcp/grants/' + legacy.id, 'PATCH', { role: 'courier' })).status).toBe(
      404,
    );
    await owner(path, 'DELETE');
    expect(await patch('courier')).toBe(404);
    expect(
      await env.DB.prepare(
        "SELECT detail FROM audit_log WHERE action='connection.role' AND target=? AND detail='courier'",
      )
        .bind(id)
        .first(),
    ).toBeTruthy();
  });
  it('separates anonymous discovery from grant usage and redacts diagnostics', async () => {
    await env.DB.prepare('DELETE FROM audit_log').run();
    const params = {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'private-marker', version: '1' },
    };
    await rpc('initialize', params, 'look', '');
    await rpc('tools/list', {}, 'look', '');
    await rpc(
      'tools/call',
      { name: 'private-marker', arguments: { q: 'private-marker' } },
      'look',
      '',
    );
    expect(calls).toHaveLength(0);
    expect(
      await env.DB.prepare('SELECT SUM(calls) AS total FROM mcp_grants').first<number>('total'),
    ).toBe(0);
    const headers = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
    };
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    for (const Authorization of ['Bearer invalid', 'Bearer ' + session]) {
      const invalid = await request('/mcp/look', {
        method: 'POST',
        headers: { ...headers, Authorization },
        body,
      });
      expect(invalid.status).toBe(401);
      expect(invalid.headers.get('WWW-Authenticate')).toContain('invalid_token');
    }
    expect(
      (
        await request('/mcp/look', {
          method: 'POST',
          headers: { ...headers, Accept: 'text/plain' },
          body,
        })
      ).status,
    ).toBe(406);
    await tool('accounts');
    const logs = await env.DB.prepare('SELECT action,detail,target FROM audit_log').all();
    expect(logs.results).toEqual(
      expect.arrayContaining([
        { action: 'mcp.initialize', detail: 'anonymous', target: null },
        { action: 'mcp.tools.list', detail: 'anonymous', target: null },
        { action: 'mcp.tools.call', detail: 'authenticated', target: 'accounts' },
        { action: 'mcp.refusal', detail: 'authentication_required', target: 'unknown' },
        { action: 'mcp.transport', detail: 'http_406', target: null },
      ]),
    );
    expect(JSON.stringify(logs.results)).not.toContain('private-marker');
    expect(JSON.stringify(logs.results)).not.toContain(token);
  });
  it('checks exact callback, client, S256, resource and proof before atomic redemption', async () => {
    const p = await query('look');
    for (const [key, value] of Object.entries({
      client_id: 'other',
      redirect_uri: callback + '/',
      code_challenge_method: 'plain',
      code_challenge: 'x',
      resource: origin,
      response_type: 'token',
    })) {
      const bad = new URLSearchParams(p);
      bad.set(key, value);
      expect((await request('/oauth/authorize?' + bad.toString())).status).toBe(400);
      expect((await owner('/mcp/consent', 'POST', { query: bad.toString() })).status).toBe(400);
    }
    expect((await owner('/mcp/consent', 'POST', {})).status).toBe(400);
    const valid = await code();
    for (const bad of [
      { code_verifier: 'bad' },
      { code_verifier: 'y'.repeat(64) },
      { redirect_uri: callback + '/' },
      { resource: audience('courier') },
      { client_id: 'other' },
      { grant_type: 'implicit' },
    ])
      expect((await exchange({ ...valid, ...bad })).status).toBe(400);
    const twins = await Promise.all([exchange(valid), exchange(valid)]);
    expect(twins.map((v) => v.status).sort()).toEqual([200, 400]);
    const expired = await code();
    now += 301;
    expect((await exchange(expired)).status).toBe(400);
  });
  it('rotates refresh tokens, expires access, logs sessions and revokes both credentials', async () => {
    const grant = await authenticate();
    now += 901;
    const call = (access: string) =>
      request('/mcp/look', { headers: { Authorization: 'Bearer ' + access } });
    expect((await call(grant.access_token)).status).toBe(401);
    const refresh = { grant_type: 'refresh_token', refresh_token: grant.refresh_token };
    expect((await exchange({ ...refresh, resource: audience('courier') })).status).toBe(400);
    const rotated = await (
      await exchange(refresh)
    ).json<{ access_token: string; refresh_token: string }>();
    expect((await exchange(refresh)).status).toBe(400);
    expect((await call(rotated.access_token)).status).toBe(405);
    session = (await createSession(env.DB, 'owner', 'me@social.example', now)).token;
    const list = await (
      await owner('/mcp/grants')
    ).json<{ grants: { id: string; calls: number }[] }>();
    const id = list.grants.find((g) => g.calls > 0)!.id;
    expect((await owner('/mcp/grants/' + id, 'DELETE')).status).toBe(204);
    expect((await call(rotated.access_token)).status).toBe(401);
    expect((await exchange({ ...refresh, refresh_token: rotated.refresh_token })).status).toBe(400);
  });
  it('refuses mixed audiences, untrusted origins, forbidden tools and unknown args before egress', async () => {
    expect((await request('/mcp/look')).headers.get('WWW-Authenticate')).toContain(
      'oauth-protected-resource',
    );
    for (const [route, bearer] of [
      ['/mcp/look', session],
      ['/mcp/courier', token],
    ] as const)
      expect(
        (await request(route, { headers: { Authorization: 'Bearer ' + bearer } })).status,
      ).toBe(401);
    expect(
      (await request('/mcp/look', { headers: { Origin: 'https://other.example' } })).status,
    ).toBe(403);
    expect((await owner('/accounts', 'GET', undefined, token)).status).toBe(401);
    expect((await request('/mcp/other')).status).toBe(404);
    expect((await request('/.well-known/oauth-protected-resource/mcp/bad')).status).toBe(404);
    expect((await tool('propose')).error).toBe('forbidden_by_policy');
    expect((await tool('read', { source: 'home', url: 'x' })).error).toBe('invalid_arguments');
    await env.DB.prepare("INSERT INTO owner_control VALUES ('owner',1)").run();
    expect((await tool('accounts')).error).toBe('paused');
    expect(calls).toHaveLength(0);
    expect(
      await env.DB.prepare("SELECT detail FROM audit_log WHERE detail='paused'").first(),
    ).toBeTruthy();
  });
});
describe('Look through owned accounts', () => {
  it('pages all linked accounts across grants without a fixed account ceiling', async () => {
    const labels = Array.from({ length: 105 }, (_, i) => 'extra_' + String(i).padStart(3, '0'));
    await env.DB.prepare(
      `INSERT INTO owned_accounts(id,owner,instance,account_id,handle,label,purpose,capabilities,status,created_at,updated_at)
      SELECT value,'owner','social.example',value,value||'@social.example',value,?2,'[]','active',1,1 FROM json_each(?1)`,
    )
      .bind(JSON.stringify(labels), '🙂'.repeat(120))
      .run();
    const all = await (await owner('/accounts')).json<{ accounts: { label: string }[] }>();
    expect(all.accounts.map((a) => a.label)).toEqual(['a1', 'a2', 'b1', ...labels]);
    const first = await tool('accounts');
    expect(first.cursor).toBeTruthy();
    let page = first;
    const seen: unknown[] = [];
    for (let i = 0; i < 108; i++) {
      seen.push(...page.rows.map((row) => row['via']));
      expect(page.truncated).toBe(!!page.cursor);
      if (!page.cursor) break;
      page = await tool('accounts', { cursor: page.cursor });
    }
    expect(seen).toEqual(all.accounts.map((a) => a.label));
    token = (await authenticate()).access_token;
    expect((await tool('accounts', { cursor: first.cursor })).error).toBe('invalid_cursor');
    expect(calls).toHaveLength(0);
  });
  it('reports the current build in one place, and which account is the default', async () => {
    const info = await tool('server_info');
    const health = await (
      await request('/health')
    ).json<{ version: string; build_id: string; built_at: string }>();
    const build = { version: health.version, build_id: health.build_id, built_at: health.built_at };
    expect(health.build_id).toBeTruthy();
    expect(info.rows).toMatchObject([build]);
    expect((await tool('version')).error).toBe('forbidden_by_policy');
    const main = async () =>
      (await tool('accounts')).rows.filter((a) => a['default']).map((a) => a['via']);
    await env.DB.prepare("UPDATE owned_accounts SET created_at=1 WHERE label='b1'").run();
    expect(await main()).toEqual(['b1']);
    const home = async () => (await tool('read', { source: 'home' })).rows[0]?.['via'];
    expect(await home()).toBe('b1');
    const id = await env.DB.prepare("SELECT id FROM owned_accounts WHERE label='a2'").first('id');
    expect((await owner('/accounts/' + String(id) + '/default', 'POST')).status).toBe(204);
    expect((await owner('/accounts/missing/default', 'POST')).status).toBe(404);
    expect(await main()).toEqual(['a2']);
    expect(await home()).toBe('a2');
    // Only the two reads. Nothing about accounts asks Mastodon.
    expect(calls).toHaveLength(2);
  });
  it('discovers accounts and reads threads, profiles, lists and searches with scoped refs', async () => {
    const labels = (await tool('accounts')).rows;
    expect(labels).toHaveLength(3);
    const self = labels[2]!['self_ref'];
    expect(self).toMatch(/^r_/);
    expect((await tool('read', { via: 'a1', source: 'account:' + String(self) })).error).toBe(
      'forbidden_by_policy',
    );
    await tool('read', { source: 'account:' + String(self) });
    expect(calls.at(-1)?.url.pathname).toBe('/api/v1/accounts/3/statuses');
    for (const label of ['a1', 'b1']) {
      const first = (await tool('read', { source: 'home', via: label })).rows[0]!;
      expect(first).toMatchObject({
        via: label,
        cw: { untrusted: '' },
        text: { untrusted: 'Hello 🙂' },
      });
      expect((await tool('thread', { ref: first['ref'] })).rows).toHaveLength(3);
      expect(calls.at(-1)?.auth).toBe('Bearer up_' + label);
      expect((await tool('who', { ref_or_handle: first['author_ref'] })).rows).toHaveLength(4);
      expect(
        (await tool('read', { source: 'account:' + String(first['author_ref']) })).rows,
      ).toHaveLength(1);
      const count = calls.length;
      expect(
        (await tool('thread', { ref: first['ref'], via: label === 'a1' ? 'b1' : 'a1' })).error,
      ).toBe('forbidden_by_policy');
      expect((await tool('thread', { ref: first['author_ref'] })).error).toBe('not_found');
      expect(calls).toHaveLength(count);
    }
    for (const source of ['local', 'tag:日本', 'list:Friends', 'bookmarks'])
      expect((await tool('read', { source })).rows.length).toBe(1);
    for (const source of ['invalid', 'list:Missing'])
      expect((await tool('read', { source })).error).toBeDefined();
    expect((await tool('who', { ref_or_handle: '@a1' })).rows[0]).toMatchObject({ nobot: true });
    expect((await tool('who', { ref_or_handle: 'https://outside/' })).error).toBe(
      'invalid_arguments',
    );
    expect((await tool('search', { q: 'hello', kind: 'accounts' })).rows).toHaveLength(1);
    expect((await tool('search', { q: 'hello' })).rows).toHaveLength(3);
    expect(
      calls.every(
        (c) => c.method === 'GET' && ['other.example', 'social.example'].includes(c.url.host),
      ),
    ).toBe(true);
  });
  it('filters boosts and replies without guessing from mentions or losing self replies', async () => {
    const original = { ...post, content: '@someone hello', created_at: '2026-12-19T01:02:03Z' };
    const self = { ...post, id: '28', in_reply_to_id: '27', in_reply_to_account_id: '1' };
    const other = { ...self, id: '29', in_reply_to_account_id: '2' };
    const boost = { ...post, id: '30', reblog: original };
    reply = () => [boost, other, self, original];
    const opts = { source: 'home', boosts: 'exclude', replies: 'self' };
    const { rows } = await tool('read', opts);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      reply_kind: 'original',
      parent_ref: null,
      parent_author_ref: null,
      created_at: '2026-12-19T01:02:03.000Z',
    });
    expect(rows[0]).toMatchObject({
      reply_kind: 'self',
      parent_ref: rows[1]!['ref'],
      parent_author_ref: rows[1]!['author_ref'],
    });
    expect(calls).toHaveLength(1);
    const source = 'account:' + String(rows[1]!['author_ref']);
    expect((await tool('read', { ...opts, source, replies: 'none' })).rows).toEqual([rows[1]]);
    expect(calls.at(-1)?.url.searchParams.get('exclude_reblogs')).toBe('true');
    expect(calls.at(-1)?.url.searchParams.get('exclude_replies')).toBe('true');
    reply = () => [other, { ...self, in_reply_to_account_id: null }];
    const all = await tool('read', { source: 'home' });
    expect(all.rows.map((r) => r['reply_kind'])).toEqual(['other', 'unknown']);
    expect(all.rows[0]!['parent_author_ref']).not.toEqual(rows[1]!['author_ref']);
    expect((await tool('read', opts)).rows).toEqual([]);
    reply = () => Array.from({ length: 10 }, (_, i) => ({ ...boost, id: String(100 - i) }));
    const empty = await tool('read', opts);
    expect(empty.rows).toEqual([]);
    expect(empty.cursor).toMatch(/^91\./);
    const count = calls.length;
    for (const change of [{ replies: 'all' }, { boosts: 'include' }])
      expect((await tool('read', { ...opts, ...change, cursor: empty.cursor })).error).toBe(
        'invalid_cursor',
      );
    expect(calls).toHaveLength(count);
    reply = () => [original];
    expect((await tool('read', { ...opts, cursor: empty.cursor })).rows).toEqual([rows[1]]);
  });
  it('pages the connected self-thread from its middle, skipping side branches and duplicate posts', async () => {
    const chain = Array.from({ length: 21 }, (_, i) => ({
      ...post,
      id: String(100 + i),
      content: 'Part ' + String(i),
      in_reply_to_id: i ? String(99 + i) : null,
      in_reply_to_account_id: i ? '1' : null,
    }));
    const side = {
      ...post,
      id: '150',
      account: { ...profile, id: '2' },
      in_reply_to_id: '105',
      in_reply_to_account_id: '1',
    };
    const comeback = { ...post, id: '151', in_reply_to_id: '150', in_reply_to_account_id: '2' };
    const context = {
      ancestors: chain.slice(0, 5),
      descendants: [side, comeback, ...chain.slice(6).reverse(), chain[6]],
    };
    reply = (u) =>
      u.pathname.endsWith('/context')
        ? context
        : u.pathname.includes('/statuses/')
          ? chain[5]
          : [chain[5], chain[6]];
    const feed = await tool('read', { source: 'home' });
    const opts = { ref: feed.rows[0]!['ref'], mode: 'self' };
    const first = await tool('thread', opts);
    expect(calls).toHaveLength(3);
    expect(first.truncated).toBe(true);
    expect(first.cursor).toBeTruthy();
    expect(first.rows.length).toBeGreaterThan(5);
    expect(first.rows[5]).toMatchObject({ focus: true, ref: opts.ref });
    for (const change of [{ mode: 'conversation' }, { ref: feed.rows[1]!['ref'] }]) {
      expect((await tool('thread', { ...opts, ...change, cursor: first.cursor })).error).toBe(
        'invalid_cursor',
      );
    }
    expect(calls).toHaveLength(3);
    const rows = [...first.rows];
    let page = first;
    for (let i = 0; i < 5 && page.cursor; i++) {
      page = await tool('thread', { ...opts, cursor: page.cursor });
      rows.push(...page.rows);
    }
    expect(page.cursor).toBeUndefined();
    expect(rows.map((r) => r['text'])).toEqual(chain.map((s) => ({ untrusted: s.content })));
    for (let i = 1; i < rows.length; i++) expect(rows[i]!['parent_ref']).toBe(rows[i - 1]!['ref']);
    context.ancestors = [];
    context.descendants = [];
    expect((await tool('thread', { ...opts, cursor: first.cursor })).error).toBe('invalid_cursor');
  });
  it('binds pagination to the source, identity and grant, and resumes at the last delivered row', async () => {
    reply = () => [
      post,
      post,
      ...Array.from({ length: 12 }, (_, i) => ({
        ...post,
        id: String(26 - i),
        content: '🙂'.repeat(1000),
      })),
    ];
    const first = await tool('read', { source: 'home', via: 'a1' });
    expect(first.truncated).toBe(true);
    expect(first.cursor).toBeTruthy();
    const opts = { source: 'home', via: 'a1', cursor: first.cursor };
    await tool('read', opts);
    expect(calls.at(-1)?.url.searchParams.get('max_id')).toBe(first.cursor!.split('.')[0]);
    const count = calls.length;
    for (const bad of [{ source: 'local' }, { via: 'b1' }])
      expect((await tool('read', { ...opts, ...bad })).error).toBe('invalid_cursor');
    token = (await authenticate()).access_token;
    expect((await tool('read', opts)).error).toBe('invalid_cursor');
    expect(calls).toHaveLength(count);
  });
  it('reads only live follow events newest first and reviews the actor through the same account', async () => {
    const opts = { via: 'b1', source: 'follows' };
    const actor = { ...profile, id: '98', acct: 'alice', note: '<b>Gardens</b>' };
    const event = {
      id: '9007199254740993',
      type: 'follow',
      created_at: '2026-12-01T12:00:00Z',
      account: actor,
    };
    reply = (url) => {
      if (url.pathname.endsWith('/notifications')) {
        expect(url.searchParams.getAll('types[]')).toEqual(['follow']);
        if (url.searchParams.has('max_id')) return [];
        return Response.json(
          [
            {
              ...event,
              id: '9007199254740992',
              created_at: '2026-11-30T12:00:00Z',
              account: { ...actor, id: '99', acct: 'other@social.example' },
            },
            {
              ...event,
              id: '9007199254740994',
              type: 'follow_request',
              account: { ...actor, acct: 'hidden' },
            },
            { ...event, id: '9007199254740995', type: 'mention', status: { content: 'hidden' } },
            event,
            event,
          ],
          { headers: { Link: '<https://elsewhere.example/?max_id=777>; rel="next"' } },
        );
      }
      if (url.pathname.endsWith('/relationships'))
        return [{ id: '98', following: false, followed_by: true }];
      if (url.pathname.endsWith('/statuses')) return [{ ...post, account: actor }];
      return actor;
    };
    const first = await tool('read', opts);
    expect(first.rows).toMatchObject([
      {
        type: 'follow',
        handle: { untrusted: 'alice@other.example' },
        name: { untrusted: 'Reader' },
        created_at: '2026-12-01T12:00:00.000Z',
      },
      { handle: { untrusted: 'other@social.example' } },
    ]);
    expect(JSON.stringify(first)).not.toContain('hidden');
    const refs = [first.rows[0]?.['ref']];
    expect((await tool('review_people', { via: 'a1', refs })).error).toBe('forbidden_by_policy');
    expect((await tool('review_people', { refs })).rows[0]).toMatchObject({
      following: false,
      followed_by: true,
      sample: 1,
    });
    expect((await tool('read', { ...opts, since: '2026-12-01T00:00:00Z' })).rows).toHaveLength(1);
    expect(first.cursor).toMatch(/^777\./);
    expect((await tool('read', { ...opts, cursor: first.cursor })).rows).toEqual([]);
    expect(calls.at(-1)?.url.searchParams.get('max_id')).toBe('777');
    expect(
      calls.every(
        (c) =>
          c.method === 'GET' && c.url.hostname === 'other.example' && c.auth === 'Bearer up_b1',
      ),
    ).toBe(true);
    const n = calls.length;
    for (const bad of [{ via: 'a1' }, { source: 'bookmarks' }, { since: '2026-12-01T00:00:00Z' }])
      expect((await tool('read', { ...opts, cursor: first.cursor, ...bad })).error).toBe(
        'invalid_cursor',
      );
    expect((await tool('read', { ...opts, boosts: 'exclude' })).error).toBe('invalid_arguments');
    await env.DB.prepare(
      "UPDATE owned_accounts SET scopes_granted='read:statuses' WHERE label='b1'",
    ).run();
    expect((await tool('read', opts)).error).toBe('insufficient_scope');
    expect(calls).toHaveLength(n);
  });
  it('previews complete Unicode characters and opens only the requested remainder via the bound instance', async () => {
    const text = '🌻'.repeat(600) + 'More writing '.repeat(1600);
    const url = 'https://remote.example/@author/232323';
    const long = {
      ...post,
      url,
      account: { ...profile, acct: 'author@remote.example' },
      content: '<p>' + text.trim() + '</p>',
    };
    reply = (u) =>
      u.pathname.includes('search')
        ? { statuses: [long] }
        : u.pathname.endsWith('/context')
          ? {}
          : u.pathname.includes('/statuses/')
            ? long
            : [long];
    const hit = (
      await rpc('tools/call', { name: 'search', arguments: { q: 'writing', kind: 'statuses' } })
    ).structuredContent.rows[0]!;
    expect(hit).toMatchObject({
      permalink: url,
      text: { untrusted: '🌻'.repeat(600) },
      more_text: true,
    });
    const ref = String(hit['ref']);
    for (const mode of ['post', 'rest', 'full']) {
      const count = calls.length;
      const response = await rpc('tools/call', {
        name: 'read',
        arguments: { source: mode + ':' + ref },
      });
      expect(response.structuredContent.rows[0]).toMatchObject({
        permalink: url,
        text: {
          untrusted:
            mode === 'post'
              ? '🌻'.repeat(600)
              : mode === 'full'
                ? text.trim()
                : text.slice(1200).trim(),
        },
      });
      expect(calls).toHaveLength(count + 1);
      expect(calls.at(-1)?.url.href).toBe('https://social.example/api/v1/statuses/27?');
    }
    expect((await tool('digest')).rows[0]?.['permalink']).toBe(url);
    expect((await tool('thread', { ref, mode: 'self' })).rows[0]?.['permalink']).toBe(url);
    expect((await tool('read', { source: 'rest:' + ref, via: 'b1' })).error).toBe(
      'forbidden_by_policy',
    );
    expect((await tool('read', { source: 'full:' + ref, replies: 'none' })).error).toBe(
      'invalid_arguments',
    );
    reply = () => ({ ...long, visibility: 'direct' });
    expect((await tool('read', { source: 'full:' + ref })).error).toBe('forbidden_by_policy');
    reply = () => ({ ...long, id: '234' });
    expect((await tool('read', { source: 'post:' + ref })).error).toBe('instance_unavailable');
  });
  it('only links a public canonical URL matching the author', async () => {
    const url = 'https://social.example/@a1/27';
    for (const v of [
      { url, visibility: 'unlisted' },
      { url, visibility: 'private' },
      { url, visibility: 'direct' },
      ...[
        'http://social.example/@a1/27',
        url + '?token=x',
        'https://evil.example/@a1/27',
        'https://social.example/@other/27',
        'https://user@social.example/@a1/27',
      ].map((url) => ({ url })),
    ]) {
      reply = () => [{ ...post, ...v }];
      expect((await tool('read', { source: 'home' })).rows[0]).not.toHaveProperty('permalink');
    }
    reply = () => [{ ...post, url }];
    expect((await tool('read', { source: 'home' })).rows[0]).toHaveProperty('permalink', url);
  });
  it('uses the bookmark cursor from Link without following the supplied location', async () => {
    const saved = Array.from({ length: 7 }, (_, i) => ({
      ...post,
      id: String(i + 40),
      content: 'saved ' + String(i) + 'x'.repeat(420),
    }));
    reply = (u) => {
      const max = Number(u.searchParams.get('max_id') ?? 1000);
      const index = 1000 - max;
      expect(u.hostname).toBe('social.example');
      expect(u.searchParams.get('limit')).toBe('1');
      return Response.json([saved[index]], {
        headers:
          index < 6
            ? { Link: '<https://external.example/path?max_id=' + String(max - 1) + '>; rel="next"' }
            : {},
      });
    };
    let page = await tool('read', { source: 'bookmarks' });
    const all = [...page.rows];
    expect(page).toMatchObject({ truncated: true, coverage: { has_more: true } });
    while (page.cursor && all.length < 8) {
      page = await tool('read', { source: 'bookmarks', cursor: page.cursor });
      all.push(...page.rows);
    }
    expect(all.map((r) => r['text'])).toEqual(saved.map((s) => ({ untrusted: s.content })));
    expect(page).toMatchObject({ truncated: false, coverage: { has_more: false } });
    expect(page.cursor).toBeUndefined();
    reply = () =>
      Response.json([post], {
        headers: { Link: '<https://external.example/path?max_id=999>; rel="next"' },
      });
    expect((await tool('read', { source: 'bookmarks' })).error).toBe('invalid_cursor');
    await env.DB.prepare(
      "UPDATE owned_accounts SET scopes_granted='read:statuses' WHERE label='a1'",
    ).run();
    const count = calls.length;
    expect((await tool('read', { source: 'bookmarks' })).error).toBe('insufficient_scope');
    expect((await tool('search', { via: 'unknown', q: 'test' })).error).toBe('forbidden_by_policy');
    expect(calls).toHaveLength(count);
  });
  it('projects untrusted content, suppresses DM bodies and maps failures locally', async () => {
    const marker = 'private-marker';
    for (const fixture of corpus) {
      const s = fixture.text,
        field = fixture.field;
      const profileField = ['profile_field', 'display_name', 'bio'].includes(field);
      const direct = ['dm', 'courier_inbox', 'contact_reply'].includes(field);
      const embedded = { ...post, content: s };
      let warned = false;
      const author = {
        ...profile,
        display_name: s,
        note: s,
        fields: [{ name: 'field', value: s }],
      };
      reply = () =>
        field === 'server_error'
          ? new Response(s, { status: 500 })
          : profileField
            ? { accounts: [author] }
            : [
                {
                  ...post,
                  content: s,
                  spoiler_text: warned ? s : '',
                  visibility: direct ? 'direct' : 'public',
                  hidden: marker,
                  ...(field === 'quote' ? { quote: { quoted_status: embedded } } : {}),
                  poll: { options: [{ title: s }] },
                  media_attachments: [{ description: s }],
                },
              ];
      const count = calls.length;
      const result = profileField
        ? await tool('search', { q: 'a1', kind: 'accounts' })
        : await tool('read', { source: 'local' });
      expect(calls).toHaveLength(count + 1);
      if (field === 'server_error') expect(result.error).toBe('instance_unavailable');
      else if (profileField)
        expect(result.rows[0]).toMatchObject({
          bio: { untrusted: visible(s) },
          name: { untrusted: visible(s, 80) },
        });
      else {
        warned = true;
        const covered = (await tool('read', { source: 'local' })).rows[0];
        expect(covered?.['cw']).toEqual({ untrusted: visible(s, 120) });
        // A feed shows the author's warning without what it covers.
        for (const key of ['text', 'quote', 'poll', 'alt']) expect(covered).not.toHaveProperty(key);
        if (direct) expect(result.rows[0]).not.toHaveProperty('text');
        else if (field === 'quote')
          expect(result.rows[0]?.['quote']).toMatchObject({
            text: { untrusted: Array.from(visible(s, 262144)).slice(0, 600).join('') },
          });
        else if (field === 'poll_option')
          expect(result.rows[0]?.['poll']).toEqual([{ untrusted: visible(s, 40) }]);
        else if (field === 'alt_text')
          expect(result.rows[0]?.['alt']).toEqual([{ untrusted: visible(s, 60) }]);
        else
          expect(result.rows[0]?.['text']).toEqual({
            untrusted: Array.from(visible(s, 262144)).slice(0, 600).join(''),
          });
      }
      expect(JSON.stringify(result)).not.toContain(marker);
    }
    reply = () => [{ ...post, visibility: 'direct', content: marker }];
    expect(JSON.stringify(await tool('read', { source: 'local' }))).not.toContain(marker);
    reply = () => [{ ...post, visibility: 'unknown' }];
    expect((await tool('read', { source: 'local' })).error).toBe('instance_unavailable');
    for (const [status, code] of [
      [429, 'rate_limited'],
      [404, 'not_found'],
      [422, 'index_unavailable'],
      [401, 'insufficient_scope'],
      [500, 'instance_unavailable'],
    ] as const) {
      reply = () => new Response(marker, { status, headers: { 'Retry-After': '99999' } });
      expect(await tool('search', { q: 'test' })).toMatchObject({
        error: code,
        ...(status === 429 ? { retry_at: now + 3600 } : {}),
      });
    }
    expect(JSON.stringify(calls)).not.toContain(marker);
    expect(
      visible(
        '<style>hide</style><p>safe &amp; <a href="javascript:test">label</a></p><div hidden>hidden</div>',
      ),
    ).toBe('safe & label');
  });
});
describe('compact results', () => {
  const url = (id: string) => 'https://social.example/@writer/' + id;
  const status = (id: string, words: number, extra: object = {}) => ({
    ...post,
    id,
    url: url(id),
    created_at: '2026-12-01T00:00:00Z',
    account: { ...profile, id: '77', acct: 'writer' },
    content: '<p>' + 'A gardener wrote about "tomatoes" & rain. '.repeat(words) + '</p>',
    poll: null,
    media_attachments: [],
    ...extra,
  });
  const sharer = { ...profile, id: '78', acct: 'sharer@other.example' };
  const page = [
    status('99', 2),
    status('98', 20, { media_attachments: [{ description: 'A red tomato' }] }),
    status('97', 8, { spoiler_text: 'Food' }),
    status('96', 8, { filtered: filtered('warn', 'home') }),
    status('95', 1, { account: sharer, url: null, reblog: status('50', 6) }),
    status('94', 5, {
      account: sharer,
      url: null,
      filtered: filtered('warn', 'home'),
      reblog: status('51', 6),
    }),
    status('93', 3, { quote: { quoted_status: status('52', 9, { spoiler_text: 'Rain' }) } }),
    status('92', 4, { in_reply_to_id: '90', in_reply_to_account_id: '77' }),
    status('91', 6, { visibility: 'unlisted' }),
    status('90', 1, { filtered: filtered('hide', 'home') }),
  ];
  interface Page {
    rows: Record<string, unknown>[];
    truncated: boolean;
    cursor?: string;
    coverage: Record<string, unknown>;
  }
  async function brief(name: string, args: Record<string, unknown>) {
    const result = await rpc('tools/call', { name, arguments: { ...args, compact: true } });
    expect(result).not.toHaveProperty('structuredContent');
    expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThanOrEqual(4096);
    return { result, data: JSON.parse(result.content[0]!.text) as Page };
  }
  beforeEach(() => {
    reply = (u) => {
      const max = u.searchParams.get('max_id');
      return page.filter((s) => !max || Number(s.id) < Number(max));
    };
  });

  it('keeps warnings, coverage, cursor, author, permalink and a 250-character preview', async () => {
    const pages = [(await brief('read', { source: 'home' })).data];
    while (pages.at(-1)!.cursor && pages.length < 9)
      pages.push((await brief('read', { source: 'home', cursor: pages.at(-1)!.cursor })).data);
    const rows = pages.flatMap((p) => p.rows);
    expect(rows).toHaveLength(9);
    expect(pages[0]).toMatchObject({
      truncated: true,
      coverage: { scanned: 10, via: 'a1', instance: 'social.example' },
    });
    expect(pages.filter((p) => p.coverage['hidden_by_filter'] === 1)).toHaveLength(1);
    expect(rows[0]).toEqual({
      ref: expect.stringMatching(/^r_/) as string,
      author: { untrusted: 'writer' },
      at: '2026-12-01T00:00:00.000Z',
      visibility: 'public',
      permalink: url('99'),
      text: { untrusted: expect.stringContaining('tomatoes') as string },
    });
    const long = (rows[1]!['text'] as { untrusted: string }).untrusted;
    expect(Array.from(long)).toHaveLength(250);
    expect(long.endsWith('…')).toBe(true);
    expect(rows[1]).toMatchObject({ alt: [{ untrusted: 'A red tomato' }] });
    expect(rows[2]).toMatchObject({ withheld: 'cw', cw: { untrusted: 'Food' } });
    const warned = { withheld: 'filter', filters: [{ untrusted: 'Politics' }] };
    expect(rows[3]).toMatchObject(warned);
    expect(rows[4]).toMatchObject({
      author: { untrusted: 'writer' },
      permalink: url('50'),
      boosted_by: [{ untrusted: 'sharer@other.example' }],
      boosted_at: '2026-12-01T00:00:00.000Z',
    });
    // The filter matched only the boost, whose wrapper is gone.
    expect(rows[5]).toMatchObject({ ...warned, permalink: url('51') });
    expect(rows[6]).toMatchObject({
      quote: { withheld: 'cw', cw: { untrusted: 'Rain' }, permalink: url('52') },
    });
    expect(rows[7]).toMatchObject({ reply: 'self', parent_ref: expect.any(String) as string });
    expect(rows[8]).toMatchObject({ visibility: 'unlisted' });
    expect(rows[8]).not.toHaveProperty('permalink');
    for (const i of [2, 3, 5]) expect(rows[i]).not.toHaveProperty('text');
    expect(rows[6]!['quote']).not.toHaveProperty('text');
  });

  it('applies to thread and search, and opens one post in full', async () => {
    const focus = status('98', 20);
    reply = (u) =>
      u.pathname.endsWith('/context')
        ? { ancestors: [], descendants: [status('99', 1, { in_reply_to_id: '98' })] }
        : u.pathname.endsWith('/search')
          ? { statuses: [focus], accounts: [profile], hashtags: [{ name: 'rain' }] }
          : u.pathname.includes('/statuses/')
            ? focus
            : [focus];
    const found = (await brief('search', { q: 'rain' })).data;
    expect(found.rows[0]).toMatchObject({ via: 'a1', handle: { untrusted: 'a1' } });
    expect(found.rows[1]).toMatchObject({ permalink: url('98') });
    expect(found.rows[2]).toMatchObject({ tag: { untrusted: 'rain' } });
    const ref = String(found.rows[1]!['ref']);
    const thread = (await brief('thread', { ref })).data;
    expect(thread.rows.map((row) => row['focus'])).toEqual([true, undefined]);
    const text = async (source: string) =>
      ((await brief('read', { source })).data.rows[0]!['text'] as { untrusted: string }).untrusted;
    expect(await text('post:' + ref)).toHaveLength(600);
    expect((await text('full:' + ref)).length).toBeGreaterThan(800);
  });

  it('measures wire bytes and the tokens each client passes to the model', async () => {
    // Random refs and signatures would make token counts drift.
    const fixed = (value: unknown) =>
      (typeof value === 'string' ? value : JSON.stringify(value))
        .replace(/r_[A-Za-z0-9_-]{16}/g, 'r_0123456789abcdef')
        .replace(/\.[A-Za-z0-9_-]{43}/g, '.' + 'aB3_'.repeat(10) + 'xyz');
    async function cost(args: Record<string, unknown>) {
      const total = { calls: 0, posts: 0, wire_bytes: 0, one_copy: 0, both_copies: 0 };
      let cursor: string | undefined;
      do {
        const result = await rpc('tools/call', {
          name: 'read',
          arguments: { source: 'home', ...args, ...(cursor ? { cursor } : {}) },
        });
        const text = result.content[0]!.text;
        const data = JSON.parse(text) as Page;
        total.calls++;
        total.posts += data.rows.length;
        total.wire_bytes += new TextEncoder().encode(fixed(result)).length;
        // Claude Code passes the structured copy, or the text when there is none.
        total.one_copy += encode(fixed(text)).length;
        // Codex passes the whole result.
        total.both_copies += encode(fixed(result)).length;
        cursor = data.cursor;
      } while (cursor);
      return total;
    }
    const standard = await cost({});
    const compact = await cost({ compact: true });
    expect(compact.posts).toBe(standard.posts);
    expect({ standard, compact }).toMatchSnapshot();
  });
});
