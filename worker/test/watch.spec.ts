import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import corpus from '../../harness/corpus/injection.json';
import { scopesFor } from '../src/capabilities';
import { enqueueTick, poll } from '../src/cron/prep';
import type { Job } from '../src/cron/pages';
import { importMasterKey } from '../src/crypto/vault';
import { size } from '../src/mcp/format';
import { look } from '../src/mcp/look';
import { shift } from '../src/mcp/shift';
import { watchTool } from '../src/mcp/watch';
import { insertAccount } from '../src/owner/accounts';
import type { Deps } from '../src/owner/routes';

const db = env.DB,
  start = 1_900_000_000;
type Row = Record<string, unknown>;
interface Page {
  rows: Row[];
  cursor?: string;
  truncated: boolean;
  coverage: Row;
}
interface Group {
  watch: string;
  via: string;
  value: { untrusted: string };
  posts: Row[];
  more?: number;
  gaps?: string[];
}
let now = start;
let calls: URL[] = [];
let serial = 0;
/** Rows by `host + path`. Search rows live under the query. */
let feeds: Record<string, Row[]> = {};
let fail: (u: URL) => Response | undefined;
const respond = (u: URL): unknown => {
  const limit = Number(u.searchParams.get('limit') ?? 20),
    max = u.searchParams.get('max_id');
  const page = (rows: Row[] = []) =>
    [...rows]
      .sort((a, b) => Number(b['id']) - Number(a['id']))
      .filter((s) => !max || Number(s['id']) < Number(max))
      .slice(0, limit);
  if (u.pathname === '/api/v2/search')
    return { statuses: page(feeds[u.host + '?' + String(u.searchParams.get('q'))]) };
  if (u.pathname === '/api/v1/accounts/lookup')
    return { id: '77', acct: String(u.searchParams.get('acct')).replace('@a.example', '') };
  if (u.pathname === '/api/v1/accounts/77') return { id: '77', acct: 'writer@far.example' };
  if (u.pathname === '/api/v1/statuses') {
    const all = Object.entries(feeds).flatMap(([k, rows]) => (k.startsWith(u.host) ? rows : []));
    return u.searchParams
      .getAll('id[]')
      .flatMap((id) => all.filter((s) => s['id'] === id).slice(0, 1));
  }
  return page(feeds[u.host + u.pathname]);
};
const deps: Deps = {
  now: () => now,
  fetch: (url, init) => {
    expect(init?.method ?? 'GET').toBe('GET');
    const u = new URL(url);
    calls.push(u);
    return Promise.resolve(fail(u) ?? Response.json(respond(u)));
  },
};
const post = (extra: Row = {}): Row => {
  const id = String(100 + ++serial);
  return {
    id,
    uri: 'https://far.example/posts/' + id,
    url: 'https://far.example/@writer/' + id,
    created_at: new Date((now - 60) * 1000).toISOString(),
    visibility: 'public',
    content: '<p>Post ' + id + '</p>',
    spoiler_text: '',
    in_reply_to_id: null,
    in_reply_to_account_id: null,
    account: { id: '77', acct: 'writer@far.example', bot: false },
    ...extra,
  };
};
const tag = (host: string, name: string) => host + '/api/v1/timelines/tag/' + name;
const watch = async (input: Row) =>
  (await watchTool(env, deps, 'owner', 'g', input)).structuredContent as unknown as Page;
const add = async (kind: string, value: string, via = 'a1') =>
  String((await watch({ action: 'add', kind, value, via })).rows[0]!['ref']);
const read = async (input: Row) =>
  ((await look(env, deps, 'owner', 'g', 'read', input)) as { structuredContent: unknown })
    .structuredContent as Page;
async function tick(seconds = 0) {
  now += seconds;
  const jobs: Job[] = [];
  await enqueueTick(
    db,
    (more) => {
      jobs.push(...more);
      return Promise.resolve();
    },
    now,
  );
  for (const j of jobs) await poll(env, j, deps);
}
const next = async (ack?: string) => {
  const packet = await shift(db, 'owner', now, ack);
  expect(size(packet)).toBeLessThanOrEqual(8192);
  const data = packet.structuredContent;
  return { ...data, groups: data.watch_hits as unknown as Group[] };
};
const watching = () => calls.filter((u) => !/notifications|conversations/.test(u.pathname));

beforeEach(async () => {
  now = start;
  calls = [];
  feeds = {};
  fail = () => undefined;
  await db.batch(
    [
      'shift_packets',
      'snapshots',
      'mcp_refs',
      'owned_accounts',
      'owner_control',
      'poll_hosts',
      'audit_log',
    ].map((t) => db.prepare('DELETE FROM ' + t)),
  );
  const key = await importMasterKey(env.TOKEN_MASTER_KEY);
  for (const [i, label] of ['a1', 'a2', 'b1'].entries()) {
    const instance = label.charAt(0) + '.example';
    await insertAccount(
      db,
      key,
      {
        owner: 'owner',
        instance,
        accountId: String(i + 1),
        handle: label + '@' + instance,
        actorUri: null,
        label,
        purpose: '',
        capabilities: [],
        scopesGranted: scopesFor([]),
        token: 't_' + label,
        client: null,
      },
      now,
    );
  }
});

it('delivers tag, query and account hits once across accounts on two servers', async () => {
  const shared = post({ content: 'Shared' });
  feeds[tag('a.example', 'sqlite')] = [
    shared,
    // Accounts are polled in no fixed order, so either server may claim `shared`.
    post({ content: 'Only on a' }),
    post({ created_at: new Date((now - 90000) * 1000).toISOString(), content: 'Too old' }),
    post({ account: { id: '3', acct: 'b1@b.example' }, content: 'Mine' }),
    post({ visibility: 'direct', content: 'Secret' }),
    post({ created_at: 'nonsense' }),
  ];
  // Another server numbers the same post differently.
  feeds[tag('b.example', 'sqlite')] = [{ ...shared, id: '5' }, post({ content: 'Only on b' })];
  feeds['a.example?cloudflare workers'] = [shared, post({ content: 'Search' })];
  feeds['a.example/api/v1/accounts/77/statuses'] = [
    post({ content: 'Essay' }),
    post({ content: 'Part two', in_reply_to_id: '1', in_reply_to_account_id: '77' }),
    post({ content: 'Chat', in_reply_to_id: '2', in_reply_to_account_id: '9' }),
  ];
  const a = await add('tag', '#SQLite');
  expect(await add('tag', 'sqlite')).toBe(a);
  await add('tag', 'sqlite', 'b1');
  await add('query', 'cloudflare workers');
  await add('account', '@writer@far.example');
  await tick();
  const first = await next();
  const text = JSON.stringify(first.groups);
  for (const word of ['Shared', 'Only on a', 'Only on b', 'Search', 'Essay', 'Part two'])
    expect(text.split(word)).toHaveLength(2);
  expect(text).not.toMatch(/Too old|Mine|Secret|Chat/);
  expect(first.groups).toHaveLength(4);
  expect(first.groups.find((g) => g.value.untrusted === 'cloudflare workers')?.gaps).toEqual([
    'indexed_posts_only',
  ]);
  const sharedRow = first.groups
    .flatMap((g) => g.posts)
    .find((p) => p['permalink'] === shared['url']);
  expect(sharedRow).toMatchObject({
    ref: expect.stringMatching(/^r_/) as string,
    author: { untrusted: 'writer@far.example' },
  });
  expect(await next()).toEqual(first);
  // An hour later only the new post is new, although the feeds repeat.
  feeds[tag('a.example', 'sqlite')]!.push(post({ content: 'Fresh' }));
  const before = watching().length;
  await tick(900);
  expect(watching()).toHaveLength(before);
  await tick(2700);
  const second = await next(first.packet_id);
  expect(second.groups.flatMap((g) => g.posts)).toHaveLength(1);
  expect(JSON.stringify(second.groups)).toContain('Fresh');
  expect((await next(second.packet_id)).groups).toEqual([]);
});

it('shows five posts of a busy tag, counts the rest and acknowledges only what it had seen', async () => {
  feeds[tag('a.example', 'busy')] = Array.from({ length: 150 }, () => post());
  feeds[tag('a.example', 'quiet')] = [
    post({ account: { id: '8', acct: 'robot', bot: true }, content: 'Automated' }),
    post({ in_reply_to_id: '1', content: 'Reply' }),
    post({ content: 'Original' }),
  ];
  await add('tag', 'busy');
  const quiet = await add('tag', 'quiet');
  await tick();
  const first = await next();
  const [busy, calm] = [
    first.groups.find((g) => g.watch !== quiet)!,
    first.groups.find((g) => g.watch === quiet)!,
  ];
  expect(busy.posts.length + busy.more!).toBe(120);
  expect(busy.posts.length).toBeLessThanOrEqual(5);
  expect(busy.gaps).toEqual(['busy']);
  expect(JSON.stringify(calm.posts[0])).toContain('Original');
  feeds[tag('a.example', 'quiet')]!.push(post({ content: 'Later' }));
  await tick(3600);
  const second = await next(first.packet_id);
  expect(JSON.stringify(second.groups)).toContain('Later');
  expect(second.groups.find((g) => g.watch === quiet)?.posts).toHaveLength(1);
});

it('never lets a full inbox starve the watches', async () => {
  const account = await db
    .prepare("SELECT id FROM owned_accounts WHERE label='a1'")
    .first<string>('id');
  await db.batch(
    Array.from({ length: 12 }, (_, i) =>
      db
        .prepare(
          "INSERT INTO items(owner,account,event_key,ref,bucket,kind,cw,snippet,received_at,rule_version) VALUES('owner',?,?,?,'routine','mention',?,?,?,1)",
        )
        .bind(
          account,
          String(i),
          'i_' + String(i).padStart(16, '0'),
          '🌷'.repeat(120),
          'x'.repeat(140),
          now,
        ),
    ),
  );
  for (let i = 0; i < 12; i++) {
    feeds[tag('a.example', 'tag' + String(i))] = [post({ content: 'word '.repeat(40) })];
    await add('tag', 'tag' + String(i));
  }
  await tick();
  const seen = new Set<string>();
  let items = 0;
  for (let page = await next(), n = 0; n < 20; n++) {
    if (page.items.length) expect(page.groups.length).toBeGreaterThan(0);
    items += page.items.length;
    for (const g of page.groups) seen.add(g.watch);
    if (!page.continuation) break;
    page = await next(page.packet_id);
  }
  expect([items, seen.size]).toEqual([12, 12]);
});

it('keeps filtered and covered text out, and corpus text inside its fence', async () => {
  const filter = (filter_action: string) => [
    { filter: { title: 'Politics', context: ['public'], filter_action } },
  ];
  feeds[tag('a.example', 'news')] = [
    post({ content: 'Unseen', filtered: filter('hide') }),
    post({ content: 'Warned', filtered: filter('warn') }),
    post({ content: 'Covered', spoiler_text: 'Spiders' }),
    ...corpus.map((c) => post({ content: c.text })),
  ];
  const ref = await add('tag', 'news');
  await tick();
  const stored = await db.prepare('SELECT * FROM watch_hits').all();
  expect(stored.results).toHaveLength(corpus.length + 2);
  expect(JSON.stringify(stored.results)).not.toMatch(/Unseen|Warned|Covered/);
  const { groups } = await next();
  for (const p of groups[0]!.posts) expect(Object.keys(p['snippet'] as Row)).toEqual(['untrusted']);
  // Later reads fetch the posts again, so a new filter or a deletion counts.
  const rows: Row[] = [];
  let cursor: string | undefined;
  do {
    const page = await read({ source: 'watch:' + ref, ...(cursor ? { cursor } : {}) });
    rows.push(...page.rows);
    cursor = page.cursor;
  } while (cursor);
  expect(rows).toHaveLength(corpus.length + 2);
  expect(rows.filter((row) => row['withheld'])).toHaveLength(2);
  feeds[tag('a.example', 'news')] = [];
  expect((await read({ source: 'watches', via: 'a1' })).rows).toEqual([]);
});

it('feeds saved hits to read, sweep and digest without touching the shift', async () => {
  feeds[tag('a.example', 'sqlite')] = [post({ content: 'A long look at the query planner' })];
  const ref = await add('tag', 'sqlite');
  expect((await read({ source: 'watches' })).coverage).toMatchObject({ watching: 1, unchecked: 1 });
  await tick();
  const page = await read({ source: 'watches' });
  expect(page.rows).toMatchObject([{ watch: ref, via: 'a1' }]);
  expect(page.coverage).toMatchObject({ unchecked: 0, watch_gaps: [], scanned: 1 });
  expect((await read({ source: 'watches', via: 'b1' })).rows).toEqual([]);
  const since = new Date((now + 1) * 1000).toISOString();
  expect((await read({ source: 'watches', since })).rows).toEqual([]);
  for (const name of ['sweep', 'digest'])
    expect(
      JSON.stringify(
        await look(env, deps, 'owner', 'g', name, { sources: ['home', 'watch:' + ref] }),
      ),
    ).toContain('query planner');
  const swept = await look(env, deps, 'owner', 'g', 'sweep', {
    sources: ['watches'],
    mode: 'interests',
  });
  expect(JSON.stringify(swept)).toContain('watched');
  expect((await next()).groups).toHaveLength(1);
  await expect(read({ source: 'watch:' + ref, via: 'b1' })).rejects.toThrow('forbidden_by_policy');
  await watch({ action: 'remove', ref });
  await expect(read({ source: 'watch:' + ref })).rejects.toThrow('not_found');
  expect((await next()).groups).toEqual([]);
});

it('keeps a broken watch from hurting the others or the account, and respects rate limits', async () => {
  await add('query', 'anything');
  await add('tag', 'gone');
  feeds[tag('a.example', 'fine')] = [post({ content: 'Fine' })];
  await add('tag', 'fine');
  fail = (u) =>
    u.pathname.endsWith('/search')
      ? new Response(null, { status: 422 })
      : u.pathname.endsWith('/gone')
        ? Response.json([
            { id: 'bad' },
            { id: 'x', created_at: new Date(now * 1000).toISOString() },
          ])
        : undefined;
  await tick();
  const listed = (await watch({ action: 'list' })).rows;
  const state = (value: string) =>
    listed.find((w) => (w['value'] as { untrusted: string }).untrusted === value)!;
  expect(state('anything')).toMatchObject({
    checked_at: null,
    gaps: ['indexed_posts_only', 'index_unavailable'],
  });
  expect(state('fine')).toMatchObject({ hits: 1, pending: 1, gaps: [] });
  const health = () =>
    db.prepare("SELECT health FROM owned_accounts WHERE label='a1'").first<string>('health');
  expect(await health()).toBe('ok');
  fail = (u) => (u.pathname.includes('/tag/') ? new Response(null, { status: 503 }) : undefined);
  calls = [];
  await tick(3600);
  expect(calls.filter((u) => u.pathname.includes('/tag/'))).toHaveLength(1);
  expect(await health()).toBe('ok');
  fail = (u) =>
    /tag|search/.test(u.pathname)
      ? new Response(null, { status: 429, headers: { 'Retry-After': '600' } })
      : undefined;
  await tick(3600);
  expect(await health()).toBe('rate_limited');
});

it('spreads many watches over ticks', async () => {
  await add('tag', 'tag0');
  await db
    .prepare(
      `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<49)
      INSERT INTO watches(ref,owner,account,kind,term,created_at) SELECT 'w'||i,owner,account,kind,'tag'||i,created_at FROM n,watches`,
    )
    .run();
  await expect(add('tag', 'onemore')).rejects.toThrow('watch_limit');
  await add('tag', 'tag0');
  const listed: Row[] = [];
  let cursor: string | undefined;
  do {
    const page = await watch({ action: 'list', ...(cursor ? { cursor } : {}) });
    expect(size(page)).toBeLessThanOrEqual(4096);
    listed.push(...page.rows);
    cursor = page.cursor;
  } while (cursor);
  expect(new Set(listed.map((w) => w['ref'])).size).toBe(50);
  await db
    .prepare('DELETE FROM watches WHERE rowid NOT IN (SELECT rowid FROM watches LIMIT 24)')
    .run();
  calls = [];
  for (const expected of [20, 24, 24]) {
    await tick(300);
    expect(watching()).toHaveLength(expected);
  }
});

it('stores a bounded history and expires it', async () => {
  const ref = await add('tag', 'tag0');
  await db
    .prepare(
      `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<499)
      INSERT INTO watch_hits(owner,account,watch,uri,status_id,at,found_at,reply,bot,author)
      SELECT owner,account,ref,'old:'||i,i,?1,?1,0,0,'x' FROM n,watches WHERE ref=?2`,
    )
    .bind(now, ref)
    .run();
  feeds[tag('a.example', 'tag0')] = Array.from({ length: 30 }, () => post());
  await tick();
  const count = () => db.prepare('SELECT count(*) n FROM watch_hits').first<number>('n');
  expect(await count()).toBe(500);
  expect(
    await db.prepare("SELECT count(*) n FROM watch_hits WHERE uri LIKE 'old:%'").first('n'),
  ).toBe(470);
  feeds = {};
  await tick(31 * 86400);
  expect(await count()).toBe(0);
});

it('skips posts already in the inbox and refuses bad or foreign requests', async () => {
  const account = { id: '77', acct: 'writer@far.example' };
  const mine = post({ content: 'For you', account });
  feeds[tag('a.example', 'hello')] = [mine];
  feeds['a.example/api/v1/notifications'] = [
    { id: '1', type: 'mention', account, status: mine, created_at: mine['created_at'] },
  ];
  await add('tag', 'hello');
  await tick();
  const page = await next();
  expect(page.items.length).toBeGreaterThan(0);
  expect(page.groups).toEqual([]);
  for (const bad of [
    { action: 'add', kind: 'tag' },
    { action: 'add', kind: 'tag', value: 'two words' },
    { action: 'add', kind: 'account', value: 'https://evil.example/@x' },
    { action: 'add', kind: 'tag', value: 'x', cursor: '1.x' },
    { action: 'remove' },
    { action: 'remove', ref: 'r_' + '0'.repeat(16), via: 'a1' },
    { action: 'list', value: 'x' },
    { action: 'list', cursor: '9.nope' },
    { action: 'write' },
  ])
    await expect(watch(bad)).rejects.toThrow('invalid_arguments');
  await expect(watch({ action: 'remove', ref: 'r_' + '0'.repeat(16) })).rejects.toThrow(
    'not_found',
  );
  await expect(watch({ action: 'list', via: 'nobody' })).rejects.toThrow('forbidden_by_policy');
  await expect(add('tag', 'x', 'nobody')).rejects.toThrow('forbidden_by_policy');
  await expect(add('account', 'a2@a.example')).rejects.toThrow('own_account');
  const { rows } = await read({ source: 'tag:hello', via: 'a1' });
  const byRef = await watch({
    action: 'add',
    kind: 'account',
    value: String(rows[0]!['author_ref']),
    note: 'Good essays',
  });
  expect(byRef.rows[0]).toMatchObject({
    via: 'a1',
    value: { untrusted: 'writer@far.example' },
    note: { untrusted: 'Good essays' },
  });
  await db
    .prepare("UPDATE owned_accounts SET scopes_granted='read:statuses' WHERE label='a2'")
    .run();
  await expect(add('query', 'x', 'a2')).rejects.toThrow('insufficient_scope');
  const log = JSON.stringify((await db.prepare('SELECT * FROM audit_log').all()).results);
  expect(log).toContain('watch.add');
  expect(log).not.toMatch(/hello|Good essays|writer/);
});
