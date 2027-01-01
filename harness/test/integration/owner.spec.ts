import { readFileSync } from 'node:fs';
import { describe, expect, inject, it } from 'vitest';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { baseFixture } from '../../src/fixtures.ts';
import { dumpLocalD1 } from '../../src/worker.ts';

/**
 * Sprint 02 exit criteria, end to end: the real Worker (wrangler dev, local D1)
 * against real mastodon_mock servers.
 */
const UI = 'http://127.0.0.1:4280';
const worker = inject('workerUrl');
const urls = inject('baseUrls');
const fixture = baseFixture();
const acct = (key: string) => fixture.accounts.find((a) => a.key === key)!;
const host = (origin: string) => urls[origin]!.replace('http://', '');

async function owner(method: string, p: string, body?: unknown, session?: string) {
  const headers: Record<string, string> = { Origin: UI, 'Content-Type': 'application/json' };
  if (session !== undefined) headers['Authorization'] = `Bearer ${session}`;
  const init: RequestInit = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch(`${worker}/owner${p}`, init);
  const text = await res.text();
  return {
    status: res.status,
    json: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

/** A real authorization-code + PKCE flow against mastodon_mock, as the Owner UI does it. */
async function pkceToken(origin: string, username: string, scopes: string) {
  const base = urls[origin]!;
  const redirect = `${UI}/callback`;
  const app = (await (
    await fetch(`${base}/api/v1/apps`, {
      method: 'POST',
      body: new URLSearchParams({ client_name: 'good_bot owner', redirect_uris: redirect, scopes }),
    })
  ).json()) as { client_id: string; client_secret: string };
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(48))).toString('base64url');
  const challenge = Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  ).toString('base64url');
  const authorize = await fetch(`${base}/oauth/authorize`, {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({
      username,
      client_id: app.client_id,
      redirect_uri: redirect,
      scope: scopes,
      state: 'st',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }),
  });
  const code = new URL(authorize.headers.get('location') ?? '').searchParams.get('code') ?? '';
  const token = (await (
    await fetch(`${base}/oauth/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: app.client_id,
        client_secret: app.client_secret,
        redirect_uri: redirect,
        code_verifier: verifier,
        scope: scopes,
      }),
    })
  ).json()) as { access_token: string };
  return { token: token.access_token, app };
}

const READ =
  'read:accounts read:statuses read:notifications read:lists read:follows read:bookmarks read:search read:mutes read:blocks read:favourites push';

describe('sprint 02: owner identity and connecting accounts (real Worker + mocks)', () => {
  let session = '';
  const secrets: string[] = [];

  it('refuses a non-owner and an unknown instance, admits the owner', async () => {
    const stranger = await owner('POST', '/session', {
      instance: host('a'),
      access_token: acct('s1').token,
    });
    expect(stranger).toMatchObject({ status: 403, json: { error: 'not_owner' } });
    const fake = await owner('POST', '/session', {
      instance: 'evil.example',
      access_token: acct('a1').token,
    });
    expect(fake).toMatchObject({ status: 403, json: { error: 'not_owner' } });
    const noOrigin = await fetch(`${worker}/owner/session`, { method: 'POST', body: '{}' });
    expect(noOrigin.status).toBe(403);

    const ok = await owner('POST', '/session', {
      instance: host('a'),
      access_token: acct('a1').token,
    });
    expect(ok).toMatchObject({ status: 201, json: { owner: `me@${host('a')}` } });
    session = ok.json['session'] as string;
    secrets.push(session);
  });

  it('connects 3 accounts across 2 origins', async () => {
    // Seeded mock tokens have no app, so their scopes can't be checked and the
    // Worker refuses them (fail closed; filed in mastodon_mock/bugs).
    const seeded = await owner(
      'POST',
      '/accounts',
      { instance: host('a'), access_token: acct('a1').token, label: 'me' },
      session,
    );
    expect(seeded).toMatchObject({ status: 400, json: { error: 'scopes_unverifiable' } });

    for (const key of ['a1', 'b1']) {
      const a = acct(key);
      const { token, app } = await pkceToken(a.origin, a.username, READ);
      secrets.push(token, app.client_secret);
      const res = await owner(
        'POST',
        '/accounts',
        {
          instance: host(a.origin),
          access_token: token,
          label: a.username,
          client_id: app.client_id,
          client_secret: app.client_secret,
        },
        session,
      );
      expect(res).toMatchObject({ status: 201, json: { account: { health: 'ok' } } });
    }
    const scopes = READ;
    const { token, app } = await pkceToken('a', acct('a2').username, scopes);
    secrets.push(token, app.client_secret);
    const proj = await owner(
      'POST',
      '/accounts',
      {
        instance: host('a'),
        access_token: token,
        label: 'proj',
        client_id: app.client_id,
        client_secret: app.client_secret,
      },
      session,
    );
    expect(proj).toMatchObject({
      status: 201,
      json: {
        account: {
          health: 'ok',
          handle: `proj@${host('a')}`,
          scopes_granted: scopes.split(' ').sort(),
        },
      },
    });
    const list = await owner('GET', '/accounts', undefined, session);
    expect((list.json['accounts'] as { label: string }[]).map((a) => a.label)).toEqual([
      'alt',
      'me',
      'proj',
    ]);
  });

  /** Agents differ: `legacy` opens with a handshake, `auto` uses MCP 2026-07-28. */
  async function connectMcp(connection: 'look' | 'secretary', mode: 'legacy' | 'auto' = 'legacy') {
    const redirect = 'https://dot.example/callback';
    const resource = worker + '/mcp/' + connection;
    const client_id = 'good_bot_dot';
    const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(48))).toString('base64url');
    const challenge = Buffer.from(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
    ).toString('base64url');
    const query = new URLSearchParams({
      client_id,
      resource,
      redirect_uri: redirect,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: challenge,
    }).toString();
    const consent = await owner('POST', '/mcp/consent', { query }, session);
    expect(consent.status).toBe(200);
    const code = new URL(String(consent.json['redirect'])).searchParams.get('code')!;
    const exchange = await fetch(worker + '/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id,
        resource,
        code,
        redirect_uri: redirect,
        grant_type: 'authorization_code',
        code_verifier: verifier,
      }),
    });
    const token = ((await exchange.json()) as { access_token: string }).access_token;
    secrets.push(token, code);
    const client = new McpClient(
      { name: 'good_bot local acceptance', version: '1' },
      { versionNegotiation: { mode } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    );
    return client;
  }
  it('lets a fresh MCP client discover Look but challenges account access', async () => {
    const client = new McpClient({ name: 'discovery', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(worker + '/mcp/look')));
    try {
      const uri = 'skill://good-bot/good-bot-reader/SKILL.md';
      const file = new URL('../../../.agents/skills/good-bot-reader/SKILL.md', import.meta.url);
      expect((await client.listResources()).resources.map((r) => r.uri)).toEqual([uri]);
      expect((await client.readResource({ uri })).contents).toEqual([
        { uri, mimeType: 'text/markdown', text: readFileSync(file, 'utf8') },
      ]);
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toEqual([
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
      ]);
      const result = await client.callTool({ name: 'accounts', arguments: {} });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(result._meta?.['mcp/www_authenticate']).toBeDefined();
    } finally {
      await client.close();
    }
  });
  it('serves the same tools over the current and the previous protocol', async () => {
    const seen = [];
    for (const mode of ['legacy', 'auto'] as const) {
      const client = await connectMcp('look', mode);
      const info = await client.callTool({ name: 'server_info', arguments: {} });
      expect(info.isError).not.toBe(true);
      seen.push({
        tools: (await client.listTools()).tools.map((t) => t.name),
        info: info.structuredContent,
        home: (await client.callTool({ name: 'read', arguments: { source: 'home' } })).isError,
      });
      expect(client.getNegotiatedProtocolVersion()).toBe(
        mode === 'auto' ? '2026-07-28' : '2025-11-25',
      );
      await client.close();
    }
    expect(seen[1]).toEqual(seen[0]);
  });
  it('authorizes Look, searches accounts and reads a thread on both enrolled origins', async () => {
    const client = await connectMcp('look');
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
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
    ]);
    const serverInfo = await client.callTool({ name: 'server_info', arguments: {} });
    expect(serverInfo.structuredContent).toMatchObject({
      rows: [{ connection: 'look', version: '0.21.0', endpoint: '/mcp/look' }],
    });
    async function read(name: string, args: Record<string, string | string[]>) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      return (
        result.structuredContent as {
          rows: { ref: string; via: string; text: { untrusted: string } }[];
        }
      ).rows;
    }
    for (const key of ['a1', 'b1']) {
      const a = acct(key),
        base = urls[a.origin]!;
      await read('read', { source: 'follows', via: a.username });
      await read('read', { source: 'bookmarks', via: a.username });
      const matches = await read('search', { q: a.username, kind: 'accounts', via: a.username });
      expect(matches).toContainEqual(
        expect.objectContaining({
          via: a.username,
          instance: host(a.origin),
          handle: { untrusted: a.username },
        }),
      );
      // Fixture setup is outside the Look connection. Its calls only read.
      const seed = await fetch(base + '/api/v1/statuses', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + a.token },
        body: new URLSearchParams({
          status: 'Sprint three on ' + a.username,
          visibility: 'public',
        }),
      });
      expect(seed.ok).toBe(true);
      const parent = (await seed.json()) as { id: string };
      const part = await fetch(base + '/api/v1/statuses', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + a.token },
        body: new URLSearchParams({
          status: 'Follow-up on ' + a.username,
          visibility: 'public',
          in_reply_to_id: parent.id,
        }),
      });
      expect(part.ok).toBe(true);
      const rows = await read('read', { source: 'local', via: a.username });
      const root = rows.find((row) =>
        row.text.untrusted.includes('Sprint three on ' + a.username),
      )!;
      const digest = await read('digest', { via: a.username });
      expect(Array.isArray(digest)).toBe(true);
      const discussions = await read('discussions', { via: a.username, source: 'local' });
      expect(discussions).toContainEqual(
        expect.objectContaining({ via: a.username, observed_replies: 1 }),
      );
      await read('read', { source: 'lists', via: a.username });
      const other = acct(key === 'a1' ? 'contact_a' : 'contact_b');
      const theirs = await fetch(base + '/api/v1/statuses', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + other.token },
        body: new URLSearchParams({
          status: 'I taught my neighbour how to repair an old bicycle this morning',
          visibility: 'public',
        }),
      });
      expect(theirs.ok).toBe(true);
      // The second identical sweep reuses the saved order and looks posts up by ID.
      for (const expected of ['first', 'reused']) {
        const swept = await client.callTool({
          name: 'sweep',
          arguments: { via: a.username, sources: ['local', 'home'], mode: 'gems' },
        });
        expect([expected, swept.isError]).toEqual([expected, undefined]);
        const page = JSON.parse((swept.content as { text: string }[])[0]!.text) as {
          rows: { ref: string; why: string[] }[];
          coverage: { calls: number; gaps: string[]; unique_originals: number };
        };
        expect(page.coverage.gaps).toEqual([]);
        expect(page.coverage.calls).toBeLessThanOrEqual(30);
        expect(page.rows.length).toBeGreaterThan(0);
        // The owner wrote the seeded posts, so they are never recommended back.
        expect(page.rows.map((row) => row.ref)).not.toContain(root.ref);
      }
      const evidence = await read('research', { via: a.username, refs: [root.ref] });
      expect(evidence[0]).toMatchObject({ ref: root.ref });
      const thread = await read('thread', { ref: root.ref });
      expect(thread).toContainEqual(expect.objectContaining({ via: a.username, ref: root.ref }));
      const essay = await read('thread', { ref: root.ref, mode: 'self' });
      expect(essay).toMatchObject([
        { ref: root.ref, focus: true },
        { parent_ref: root.ref, focus: false, text: { untrusted: 'Follow-up on ' + a.username } },
      ]);
    }
    await client.close();
  });

  it('ignores the timer without a callback and fetches both origins when shift is called', async () => {
    for (const [sender, recipient] of [
      ['contact_a', 'a1'],
      ['contact_b', 'b1'],
    ] as const) {
      const from = acct(sender),
        to = acct(recipient);
      const seed = await fetch(new URL('/api/v1/statuses', urls[from.origin]), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + from.token },
        body: new URLSearchParams({
          status: '@' + to.username + ' prep fixture ' + to.username,
          visibility: 'direct',
        }),
      });
      expect(seed.ok).toBe(true);
      const tagged = await fetch(new URL('/api/v1/statuses', urls[from.origin]), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + from.token },
        body: new URLSearchParams({
          status: 'Seen by a watch for ' + to.username + ' #goodbotwatch',
          visibility: 'public',
        }),
      });
      expect(tagged.ok).toBe(true);
      const client = await connectMcp('secretary');
      const added = await client.callTool({
        name: 'watch',
        arguments: { action: 'add', kind: 'tag', value: '#goodbotwatch', via: to.username },
      });
      expect(added.isError).not.toBe(true);
      await client.close();
    }
    const tick = await fetch(worker + '/cdn-cgi/handler/scheduled');
    expect(tick.status).toBe(200);
    // Longer than the queue needs to deliver a job.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(dumpLocalD1(inject('workerPersistDir'))).not.toContain('prep fixture');
    const agent = await connectMcp('secretary');
    const shift = await agent.callTool({ name: 'shift', arguments: {} });
    expect(shift.isError).not.toBe(true);
    expect(shift.structuredContent).not.toHaveProperty('accounts_not_refreshed');
    await agent.close();
    const dump = dumpLocalD1(inject('workerPersistDir'));
    for (const name of ['me', 'alt']) {
      expect(dump).toContain('prep fixture ' + name);
      expect(dump).toContain('"snippet":"Seen by a watch for ' + name);
    }
    expect(
      (dump.match(/"stream":"conversations","position":"[1-9]/g) ?? []).length,
    ).toBeGreaterThanOrEqual(2);
  }, 20000);

  it('resumes a Secretary shift in a fresh MCP client and opens private items on both origins', async () => {
    const first = await connectMcp('secretary');
    expect((await first.listTools()).tools.map((t) => t.name)).toEqual([
      'attention',
      'review_decision',
      'follow_review',
      'watch',
      'shift',
      'item',
      'server_info',
    ]);
    const packet = await first.callTool({ name: 'shift', arguments: {} });
    expect(JSON.stringify(packet)).not.toContain('prep fixture');
    for (const name of ['me', 'alt'])
      expect(JSON.stringify(packet.structuredContent)).toContain('Seen by a watch for ' + name);
    await first.close();
    const resumed = await connectMcp('secretary');
    try {
      expect((await resumed.callTool({ name: 'shift', arguments: {} })).structuredContent).toEqual(
        packet.structuredContent,
      );
      const data = packet.structuredContent as {
        packet_id: string;
        items: { via: string; ref: string; kind: string }[];
      };
      for (const via of ['me', 'alt']) {
        const dm = data.items.find((row) => row.via === via && row.kind === 'dm')!;
        const detail = await resumed.callTool({ name: 'item', arguments: { ref: dm.ref } });
        expect(
          (detail.structuredContent as { body: { untrusted: string } }).body.untrusted,
        ).toContain('prep fixture ' + via);
        expect(detail.structuredContent).toMatchObject({
          via,
        });
      }
      const next = await resumed.callTool({ name: 'shift', arguments: { ack: data.packet_id } });
      expect(next.isError).not.toBe(true);
      expect(next.structuredContent).toHaveProperty('packet_id');
      expect(next.structuredContent).not.toMatchObject({ packet_id: data.packet_id });
      const activity = JSON.stringify((await owner('GET', '/audit', undefined, session)).json);
      expect(activity).toContain('shift.served');
      expect(activity).toContain('item.read');
      expect(activity).not.toContain('prep fixture');
    } finally {
      await resumed.close();
    }
  });
  it('refuses a token whose app can do more than read', async () => {
    const { token } = await pkceToken('b', acct('contact_b').username, `${READ} write:statuses`);
    const res = await owner(
      'POST',
      '/accounts',
      { instance: host('b'), access_token: token, label: 'greedy' },
      session,
    );
    expect(res).toMatchObject({
      status: 400,
      json: { error: 'excess_scopes', scopes: ['write:statuses'] },
    });
  });

  it('keeps no plaintext token, client secret or session in D1', () => {
    const dump = dumpLocalD1(inject('workerPersistDir'));
    expect(dump).toContain('owned_accounts');
    for (const secret of secrets) expect(dump).not.toContain(secret);
  });

  it('revokes upstream and purges', async () => {
    const accounts = (await owner('GET', '/accounts', undefined, session)).json['accounts'] as {
      id: string;
      label: string;
    }[];
    const proj = accounts.find((a) => a.label === 'proj')!;
    const revoked = await owner('POST', `/accounts/${proj.id}/revoke`, undefined, session);
    expect(revoked.json).toMatchObject({ revoked_upstream: true, account: { status: 'revoked' } });
    const me = accounts.find((a) => a.label === 'me')!;
    expect((await owner('DELETE', `/accounts/${me.id}`, undefined, session)).status).toBe(204);
    const after = (await owner('GET', '/accounts', undefined, session)).json['accounts'] as {
      label: string;
    }[];
    expect(after.map((a) => a.label)).toEqual(['alt', 'proj']);
  });
});
