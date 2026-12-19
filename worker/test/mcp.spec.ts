import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { encode } from 'gpt-tokenizer/encoding/o200k_base';
import { createApp } from '../src/app';
import { scopesFor } from '../src/capabilities';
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
  spoiler_text: 'CW',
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
  expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThanOrEqual(4096);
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
        capabilities: [],
        scopesGranted: scopesFor([]),
        token: 'up_' + label,
        client: null,
      },
      now,
    );
  }
  reply = (u) => {
    if (u.pathname.endsWith('/context')) return { ancestors: [post], descendants: [post] };
    if (u.pathname.includes('/statuses/')) return post;
    if (u.pathname.endsWith('/relationships')) return [{ following: true }];
    if (u.pathname === '/api/v1/lists') return [{ id: '8', title: 'Friends' }];
    if (u.pathname.includes('/accounts/') && !u.pathname.endsWith('/statuses')) return profile;
    if (u.pathname.endsWith('/search'))
      return { accounts: [profile], statuses: [post], hashtags: [{ name: 'tag' }] };
    return [post];
  };
  token = (await authenticate()).access_token;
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
    source: { privacy: 'direct' },
  };
  const follows = [me, friend];
  const notes: unknown[] = [];
  let recipients = ['1', '7'];
  reply = (u) => {
    switch (u.pathname) {
      case '/api/v1/apps/verify_credentials':
        return {
          scopes: 'read:accounts read:follows read:notifications read:statuses write:statuses',
        };
      case '/api/v1/accounts/verify_credentials':
        return bot;
      case '/api/v2/notifications/policy':
        return { for_not_following: 'drop' };
      case '/api/v1/accounts/lookup':
        return u.searchParams.get('acct') === friend.acct ? friend : me;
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
  expect((await update({ instance: 'social.example', access_token: 'bot_token' })).status).toBe(
    200,
  );
  const { pins } = await state();
  expect((await run('contacts')).error).toBe('suspended');
  expect((await update({ pins, primary: '7' })).status).toBe(400);
  expect((await update({ pins, primary: '1' })).status).toBe(200);
  expect((await run('courier_status')).rows).toEqual([{ paused: false, ready: true }]);
  expect((await run('contacts')).rows).toHaveLength(2);
  outgoing.length = 0;
  const scoped = (id: string) => pins.slice(0, 20) + '.' + id;
  const send = {
    to: scoped('7'),
    text: 'Hello @stranger https://evil.example test',
    request: 'message-00001',
  };
  expect((await run('message', { ...send, to: scoped('6') })).error).toBe('forbidden_by_policy');
  expect((await run('message', { ...send, text: '＠evil' })).error).toBe('invalid_arguments');
  expect((await run('message', send)).rows).toEqual([{ sent: '101' }]);
  expect((await run('message', send)).rows).toEqual([{ sent: '101' }]);
  expect(outgoing).toHaveLength(1);
  expect(JSON.parse(outgoing[0]!)).toEqual({
    visibility: 'direct',
    status: '@friend@other.example @a1@social.example Hello test',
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
    { ref: scoped('55'), from: scoped('7'), text: { untrusted: 'Hi' } },
  ]);
  const answer = { ref: scoped('55'), text: 'OK', request: 'response-00001' };
  expect((await run('reply', { ...answer, ref: scoped('56') })).error).toBe('forbidden_by_policy');
  expect((await run('reply', answer)).rows).toEqual([{ sent: '102' }]);
  expect(JSON.parse(outgoing[1]!)).toMatchObject({ visibility: 'direct', in_reply_to_id: '55' });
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
  follows.push({ id: '9', acct: 'unexpected', uri: 'https://social.example/users/unexpected' });
  expect((await run('message', send)).error).toBe('suspended');
  follows.pop();
  expect((await state()).ready).toBe(false);
  await env.DB.prepare("UPDATE owned_accounts SET courier_ok=0 WHERE label='a1'").run();
  expect((await state()).error).toBe('blocked_account');
  bot.locked = false;
  expect((await state()).error).toBe('unsafe_profile');
  expect((await update({ disconnect: true })).status).toBe(200);
  expect((await run('contacts')).error).toBe('not_connected');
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
          ? ['accounts', 'read', 'thread', 'who', 'search']
          : connection === 'secretary'
            ? ['shift', 'item']
            : ['contacts', 'courier_status', 'inbox', 'message', 'reply'],
      );
      const tokens = encode(JSON.stringify(result)).length;
      expect(tokens).toBeLessThanOrEqual(2000);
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
  it('discovers accounts and reads threads, profiles, lists and searches with scoped refs', async () => {
    expect((await tool('accounts')).rows).toHaveLength(3);
    for (const label of ['a1', 'b1']) {
      const first = (await tool('read', { source: 'home', via: label })).rows[0]!;
      expect(first).toMatchObject({
        via: label,
        cw: { untrusted: 'CW' },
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
  it('uses the bookmark cursor from Link without following the supplied location', async () => {
    reply = () =>
      Response.json([post], {
        headers: { Link: '<https://external.example/path?max_id=999>; rel="next"' },
      });
    const first = await tool('read', { source: 'bookmarks' });
    expect(first.cursor).toMatch(/^999\./);
    await tool('read', { source: 'bookmarks', cursor: first.cursor });
    expect(calls.at(-1)?.url.href).toBe(
      'https://social.example/api/v1/bookmarks?limit=1&max_id=999',
    );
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
                  spoiler_text: s,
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
        expect(result.rows[0]?.['cw']).toEqual({ untrusted: visible(s, 120) });
        if (direct) expect(result.rows[0]).not.toHaveProperty('text');
        else if (field === 'quote')
          expect(result.rows[0]?.['quote']).toMatchObject({ text: { untrusted: visible(s, 80) } });
        else if (field === 'poll_option')
          expect(result.rows[0]?.['poll']).toEqual([{ untrusted: visible(s, 40) }]);
        else if (field === 'alt_text')
          expect(result.rows[0]?.['alt']).toEqual([{ untrusted: visible(s, 60) }]);
        else expect(result.rows[0]?.['text']).toEqual({ untrusted: visible(s) });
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
