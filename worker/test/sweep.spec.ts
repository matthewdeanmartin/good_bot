import { env } from 'cloudflare:workers';
import { encode } from 'gpt-tokenizer/encoding/o200k_base';
import { beforeEach, expect, it } from 'vitest';
import { scopesFor } from '../src/capabilities';
import { importMasterKey } from '../src/crypto/vault';
import { UpstreamError } from '../src/mastodon/client';
import type { Reader } from '../src/mcp/browse';
import { referencer } from '../src/mcp/refs';
import { MAX_CALLS, sweep } from '../src/mcp/sweep';
import type { Mode } from '../src/mcp/sweep';
import { insertAccount } from '../src/owner/accounts';

const HOUR = 3_600_000;
const start = Date.parse('2026-12-24T12:00:00Z');
interface Status extends Record<string, unknown> {
  id: string;
  created_at: string;
}
interface Page {
  rows: Record<string, unknown>[];
  cursor?: string;
  coverage: Record<string, unknown> & { gaps: string[] };
}
let serial = 0;
const person = (id: string) => ({ id, acct: 'person' + id });
/** A status the way Mastodon numbers it: milliseconds, then 16 low bits. */
function status(hoursAgo: number, author: string, extra: Record<string, unknown> = {}): Status {
  const ms = Math.round(start - hoursAgo * HOUR);
  return {
    id: ((BigInt(ms) << 16n) + BigInt(++serial % 65536)).toString(),
    created_at: new Date(ms).toISOString(),
    account: person(author),
    visibility: 'public',
    language: 'en',
    spoiler_text: '',
    content: '<p>An ordinary post number ' + String(serial) + ' about nothing much at all</p>',
    favourites_count: 1,
    reblogs_count: 0,
    replies_count: 0,
    in_reply_to_id: null,
    in_reply_to_account_id: null,
    ...extra,
  };
}
const boost = (hoursAgo: number, by: string, reblog: Status) =>
  status(hoursAgo, by, { reblog, content: reblog['content'] });
const newer = (a: Status, b: Status) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1);

const calls: URL[] = [];
let feeds: Record<string, Status[]> = {};
let respond: (u: URL) => unknown;
let r: Reader;
let clock = start / 1000;
/** Pages exactly as Mastodon does, including `min_id` returning the oldest rows. */
function timeline(rows: Status[], u: URL) {
  const limit = Number(u.searchParams.get('limit'));
  const max = u.searchParams.get('max_id'),
    min = u.searchParams.get('min_id');
  const range = [...rows]
    .sort(newer)
    .filter((s) => (!max || BigInt(s.id) < BigInt(max)) && (!min || BigInt(s.id) > BigInt(min)));
  return min ? range.slice(-limit) : range.slice(0, limit);
}
beforeEach(async () => {
  calls.length = 0;
  clock = start / 1000;
  feeds = {};
  await env.DB.batch(
    ['snapshots', 'items', 'mcp_refs', 'owned_accounts'].map((t) =>
      env.DB.prepare('DELETE FROM ' + t),
    ),
  );
  await insertAccount(
    env.DB,
    await importMasterKey(env.TOKEN_MASTER_KEY),
    {
      owner: 'owner',
      instance: 'social.example',
      accountId: '1',
      handle: 'person1@social.example',
      actorUri: null,
      label: 'me',
      purpose: '',
      capabilities: [],
      scopesGranted: scopesFor([]),
      token: 't',
      client: null,
    },
    clock,
  );
  const account = (await env.DB.prepare('SELECT id FROM owned_accounts').first<string>('id'))!;
  respond = (u) => {
    const feed = feeds[u.pathname];
    if (feed) return timeline(feed, u);
    if (u.pathname === '/api/v1/statuses') {
      const all = Object.values(feeds)
        .flat()
        .flatMap((s) => [s, s['reblog'] as Status])
        .filter(Boolean);
      return u.searchParams
        .getAll('id[]')
        .flatMap((id) => all.filter((s) => s.id === id).slice(0, 1));
    }
    if (u.pathname.endsWith('/relationships'))
      return u.searchParams
        .getAll('id[]')
        .map((id) => ({ id, following: true, followed_by: id === '7' }));
    if (u.pathname.endsWith('/context')) return { ancestors: [], descendants: [] };
    return [];
  };
  r = {
    get: (path, params = {}, headers) => {
      const u = new URL('https://social.example' + path);
      u.search = new URLSearchParams(params).toString();
      calls.push(u);
      headers?.(new Headers());
      return Promise.resolve().then(() => respond(u));
    },
    db: env.DB,
    owner: 'owner',
    account,
    instance: 'social.example',
    via: 'me',
    key: env.TOKEN_MASTER_KEY,
    grant: 'g',
    scopes: new Set(scopesFor([])),
    get now() {
      return clock;
    },
    debug: false,
    ...referencer(env.DB, 'owner', account, 'social.example'),
  };
});
async function run(
  mode: Mode = 'mix',
  o: {
    sources?: string[];
    cursor?: string | undefined;
    since?: string;
    until?: string;
    exclude?: boolean;
    compact?: boolean;
  } = {},
) {
  const sources = o.sources ?? ['home'];
  const window = { since: o.since, until: o.until };
  const scope = ['owner', mode, ...sources, o.since ?? '', o.until ?? ''];
  const own = new Set(['person1@social.example']);
  if (o.exclude) scope.push('exclude_withheld');
  const result = await sweep(r, sources, mode, window, own, scope, o.cursor, o.exclude, o.compact);
  expect(result).not.toHaveProperty('structuredContent');
  expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThanOrEqual(8192);
  return JSON.parse(result.content[0]!.text) as Page;
}
async function all(mode: Mode = 'mix', o: Parameters<typeof run>[1] = {}) {
  const pages = [await run(mode, o)];
  for (let next = pages[0]!.cursor; next && pages.length < 12; next = pages.at(-1)!.cursor)
    pages.push(await run(mode, { ...o, cursor: next }));
  return pages;
}
const texts = (page: Page) => page.rows.map((row) => JSON.stringify(row['text']));
const home = '/api/v1/timelines/home';

it('turns one busy feed into a varied shortlist without reading all of it', async () => {
  const good = status(20, '7', {
    content: '<p>GOOD: how I repaired a 1970s synthesizer, with photos</p>',
    favourites_count: 60,
    reblogs_count: 20,
  });
  const shared = status(9, '900', { content: '<p>SHARED by several friends of mine today</p>' });
  // One unliked post from a rare voice every two hours. Any single one can fall
  // between sampled pages, so the promise is about the kind, not each post.
  const gemHours = Array.from({ length: 11 }, (_, i) => 1.5 + i * 2);
  const gems = gemHours.map((hour, i) =>
    status(hour, String(910 + i), {
      content: '<p>GEM: my cat has learned to operate the doorbell</p>',
      favourites_count: 0,
    }),
  );
  const rage = status(1, '902', {
    content: '<p>RAGE: these corrupt liars are pathetic traitors</p>',
    favourites_count: 5000,
    reblogs_count: 3000,
    replies_count: 900,
  });
  feeds[home] = [
    good,
    ...gems,
    rage,
    // Friends pass a good thing around over the day, not in the same minute.
    ...['20', '21', '22', '23', '24', '25'].map((by, i) => boost(8.5 - i * 1.3, by, shared)),
    // 800 posts is what Mastodon retains. One author writes a third of them.
    ...Array.from({ length: 794 }, (_, i) =>
      status((i * 24) / 800, i % 3 ? String(100 + (i % 97)) : '50'),
    ),
  ];
  const pages = await all();
  const first = pages[0]!;
  const rows = pages.flatMap((p) => p.rows);
  const find = (word: string) => rows.filter((row) => JSON.stringify(row).includes(word));
  expect(texts(first).join()).toContain('GOOD');
  expect(find('GOOD')[0]).toMatchObject({
    why: expect.arrayContaining(['mutual']) as unknown,
    counts: [60, 20, 0, 0],
    tone: 'calm',
  });
  const read = calls.filter((u) => u.pathname === home).flatMap((u) => timeline(feeds[home]!, u));
  const sampled = gems.filter((g) => read.includes(g));
  expect(sampled.length).toBeGreaterThanOrEqual(4);
  // Every gem that was read made the shortlist, from early and late in the day.
  expect(find('GEM')).toHaveLength(sampled.length);
  for (const row of find('GEM')) expect(row['why']).toContain('quiet_author');
  const hours = find('GEM').map((row) => (start - Date.parse(String(row['at']))) / HOUR);
  expect(Math.max(...hours) - Math.min(...hours)).toBeGreaterThan(12);
  expect(find('SHARED')).toHaveLength(1);
  const sharers = new Set(
    read
      .filter((s) => (s['reblog'] as Status | undefined)?.id === shared.id)
      .map((s) => (s['account'] as { id: string }).id),
  );
  expect(sharers.size).toBeGreaterThan(1);
  expect(find('SHARED')[0]!['why']).toContain('boosted_by:' + String(sharers.size));
  expect(find('SHARED')[0]!['boosted_by']).toHaveLength(Math.min(3, sharers.size));
  expect(rows.filter((row) => JSON.stringify(row['author']).includes('person50"'))).toHaveLength(2);
  // Anger is last, alone, and announced on page one.
  expect(texts(first).join()).not.toContain('RAGE');
  expect(first.coverage['heated']).toBe(1);
  expect(pages.at(-1)!.rows).toMatchObject([{ tone: 'heated', signs: ['hostile_words'] }]);
  // Bounded, spread over the day, and honest about what was skipped.
  expect(first.coverage['calls']).toBeLessThanOrEqual(MAX_CALLS);
  expect(first.coverage).toMatchObject({ every_post_scanned: false, gaps: [] });
  const span =
    Date.parse(String(first.coverage['to'])) - Date.parse(String(first.coverage['from']));
  expect(span).toBeGreaterThan(20 * HOUR);
  expect(Number(first.coverage['scanned'])).toBeLessThanOrEqual(400);
  expect(rows.length).toBeGreaterThanOrEqual(30);
  expect(new Set(rows.map((row) => row['ref'])).size).toBe(rows.length);
  expect(pages.at(-1)!.coverage['delivered']).toBe(first.coverage['candidates']);
});
it('keeps its order while the feed moves, spends one call a page and reuses a fresh result', async () => {
  feeds[home] = Array.from({ length: 60 }, (_, i) => status(i / 4, String(100 + i)));
  const first = await run('gems');
  const spent = calls.length;
  expect(first.rows.length).toBeGreaterThan(8);
  feeds[home].push(...Array.from({ length: 30 }, (_, i) => status(0, String(300 + i))));
  const again = await run('gems');
  expect(again).toEqual(first);
  expect(calls).toHaveLength(spent + 1);
  const second = await run('gems', { cursor: first.cursor });
  expect(calls).toHaveLength(spent + 2);
  expect(calls.at(-1)!.searchParams.getAll('id[]').length).toBeLessThanOrEqual(20);
  const seen = new Set(first.rows.map((row) => row['ref']));
  expect(second.rows.some((row) => seen.has(row['ref']))).toBe(false);
  await expect(run('top', { cursor: first.cursor })).rejects.toThrow('invalid_cursor');
  clock += 901;
  expect((await run('gems')).coverage['sampled_at']).not.toBe(first.coverage['sampled_at']);
  clock += 3600;
  await expect(run('gems', { cursor: first.cursor })).rejects.toThrow('cursor_expired');
});
it('leaves page one empty when everything good turned out to be angry', async () => {
  feeds[home] = [status(1, '7', { content: 'Pathetic corrupt liars', favourites_count: 9 })];
  const [first, second] = await all();
  expect(first).toMatchObject({ rows: [], coverage: { candidates: 1, heated: 1, delivered: 0 } });
  expect(second!.rows).toMatchObject([{ tone: 'heated' }]);
});
it('honours owner filters and content warnings, including after the first page', async () => {
  const filtered = (filter_action: string) => [
    { filter: { title: 'Politics', context: ['home'], filter_action } },
  ];
  const hidden = status(1, '30', { content: 'SECRET one', filtered: filtered('hide') });
  feeds[home] = [
    hidden,
    boost(1.1, '31', status(2, '32', { content: 'SECRET two', filtered: filtered('hide') })),
    status(3, '33', { content: 'SECRET three', filtered: filtered('warn') }),
    status(4, '34', { content: 'SECRET four', spoiler_text: 'food' }),
    status(5, '35', { filtered: filtered('blur') }),
    status(5.5, '36', { visibility: 'direct', content: 'SECRET five' }),
    status(6, '1', { content: 'SECRET my own post' }),
  ];
  const page = await run('top');
  expect(JSON.stringify(page)).not.toContain('SECRET');
  expect(page.coverage['hidden_by_filter']).toBe(2);
  expect(page.rows).toHaveLength(3);
  expect(page.rows.find((row) => row['withheld'] === 'filter')).toMatchObject({
    filters: [{ untrusted: 'Politics' }],
  });
  expect(page.rows.find((row) => row['withheld'] === 'cw')).toMatchObject({
    cw: { untrusted: 'food' },
  });
  expect(page.rows.find((row) => row['media'])).toHaveProperty('text');
  // A filter added after the snapshot still applies when a page is fetched again.
  for (const s of feeds[home]) s['filtered'] = filtered('hide');
  expect((await run('top')).rows).toEqual([]);
});
it('keeps a warning that only the boost carried, on every page and from any source', async () => {
  const only = (filter_action: string) => [
    { filter: { title: 'Politics', context: ['home'], filter_action } },
  ];
  const warned = status(5, '30', { content: 'SECRET warned original, long enough to be a gem' });
  const hidden = status(6, '31', { content: 'SECRET hidden original, long enough to be a gem' });
  const blurred = status(7, '32');
  feeds[home] = [
    { ...boost(1, '40', warned), filtered: only('warn') },
    { ...boost(2, '41', hidden), filtered: only('hide') },
    { ...boost(3, '42', blurred), filtered: only('blur') },
  ];
  // The same originals also arrive bare through a feed the filter does not cover.
  feeds['/api/v1/timelines/public'] = [warned, hidden];
  for (const attempt of ['fresh', 'reopened']) {
    const page = await run('gems', { sources: ['home', 'local'] });
    expect([attempt, JSON.stringify(page).includes('SECRET')]).toEqual([attempt, false]);
    expect(page.rows).toHaveLength(2);
    expect(page.rows.find((row) => row['withheld'])).toMatchObject({
      withheld: 'filter',
      filters: [{ untrusted: 'Politics' }],
    });
    expect(page.rows.filter((row) => row['media'] === 'filtered')).toHaveLength(1);
  }
});
it('gives the places of withheld posts to readable ones on request', async () => {
  const covered = Array.from({ length: 30 }, (_, i) =>
    status(i / 10, String(100 + i), { spoiler_text: 'food', favourites_count: 500 }),
  );
  const open = Array.from({ length: 60 }, (_, i) => status(4 + i / 10, String(200 + i)));
  feeds[home] = [...covered, ...open];
  const count = async (exclude: boolean) => {
    const pages = await all('top', { exclude });
    const rows = pages.flatMap((p) => p.rows);
    return [rows.length, rows.filter((row) => row['withheld']).length];
  };
  expect(await count(false)).toEqual([50, 30]);
  expect(await count(true)).toEqual([50, 0]);
  expect((await run('top', { exclude: true })).coverage).toMatchObject({
    unique_originals: 90,
    withheld_excluded: 30,
  });
  expect((await run('top')).coverage).not.toHaveProperty('withheld_excluded');
});
it('reports timings only in debug mode, and on every page', async () => {
  feeds[home] = Array.from({ length: 60 }, (_, i) => status(i / 4, String(100 + i)));
  expect((await run('gems')).coverage).not.toHaveProperty('timing');
  r.debug = true;
  clock += 1000;
  const [first, second] = await all('gems');
  expect(Object.keys(first!.coverage['timing'] as object)).toEqual([
    'feeds_ms',
    'checks_ms',
    'slowest_call_ms',
    'oversized_retries',
    'page_ms',
  ]);
  expect(Object.keys(second!.coverage['timing'] as object)).toEqual(['page_ms']);
});
it('previews 250 characters in any script', async () => {
  feeds[home] = ['a', '日', '🌻'].map((c, i) =>
    status(i + 1, String(100 + i), { content: '<p>' + c.repeat(400) + '</p>' }),
  );
  feeds[home].push(status(5, '110', { content: 'Short and complete, nothing cut from the end' }));
  const lengths = (await run('gems')).rows.map((row) => {
    const { untrusted } = row['text'] as { untrusted: string };
    return [Array.from(untrusted).length, untrusted.endsWith('…')];
  });
  expect(lengths.filter(([n]) => n === 250)).toHaveLength(3);
  expect(lengths.filter(([, cut]) => !cut)).toEqual([[44, false]]);
});
it('tells sparse sources from outranked ones and dates a boosted old post', async () => {
  const old = status(24 * 365, '50', { visibility: 'unlisted', favourites_count: 90 });
  feeds[home] = [
    boost(2, '51', old),
    boost(1, '52', old),
    status(3, '53', { favourites_count: 0 }),
  ];
  feeds['/api/v1/timelines/tag/a'] = [status(4, '54', { favourites_count: 0 })];
  feeds['/api/v1/timelines/tag/b'] = [];
  const page = await run('top', { sources: ['home', 'tag:a', 'tag:b'] });
  expect(page.coverage['sources']).toEqual([
    { source: 'home', scanned: 3, originals: 2, shortlisted: 1, every_post_scanned: true },
    { source: 'tag:a', scanned: 1, originals: 1, shortlisted: 0, every_post_scanned: true },
    { source: 'tag:b', scanned: 0, originals: 0, shortlisted: 0, every_post_scanned: true },
  ]);
  expect(page.rows).toMatchObject([
    {
      at: old.created_at,
      boosted_at: new Date(start - HOUR).toISOString(),
      visibility: 'unlisted',
    },
  ]);
  expect(page.rows[0]).not.toHaveProperty('permalink');
});
it('ranks each mode on its own evidence', async () => {
  const asked = status(2, '40', { replies_count: 30, content: 'A question for everyone here' });
  const monologue = status(3, '41', {
    replies_count: 50,
    content: 'MONOLOGUE thread by one person',
  });
  const liked = status(8, '46', { content: 'From someone the owner has liked before' });
  const linked = status(4, '42', { card: { url: 'https://news.example/a' } });
  const tagged = status(5, '43', { tags: [{ name: 'SQLite' }] });
  const both = status(6, '44');
  const friend = status(7, '7');
  feeds[home] = [asked, monologue, linked, tagged, both, friend, liked];
  feeds['/api/v1/favourites'] = [status(700, '46')];
  feeds['/api/v1/timelines/list/8'] = [both];
  feeds['/api/v1/bookmarks'] = [status(900, '45', { card: { url: 'https://news.example/a' } })];
  const base = respond;
  respond = (u) => {
    if (u.pathname === '/api/v1/lists') return [{ id: '8', title: 'Friends' }];
    if (u.pathname === '/api/v1/followed_tags') return [{ name: 'sqlite' }];
    if (u.pathname === '/api/v1/statuses/' + asked.id + '/context')
      return { descendants: ['50', '51', '52'].map((id) => status(1, id)) };
    if (u.pathname === '/api/v1/statuses/' + monologue.id + '/context')
      return { descendants: [status(1, '41'), status(1, '41')] };
    return base(u);
  };
  await env.DB.prepare(
    `INSERT INTO items(owner,account,event_key,ref,bucket,kind,sender_id,received_at,rule_version)
     VALUES('owner',?,'k','i_1','routine','reply','43',?,1)`,
  )
    .bind(r.account, clock - 100)
    .run();
  const why = async (mode: Mode, sources = ['home']) =>
    (await run(mode, { sources })).rows.map((row) => row['why']);
  expect(await why('discussion')).toEqual([['participants:4']]);
  feeds['/api/v1/accounts/1/statuses'] = [
    status(1, '1', { in_reply_to_id: '5', in_reply_to_account_id: '44' }),
    status(2, '1', { in_reply_to_id: '6', in_reply_to_account_id: '1' }),
    // Private conversations never become a public-looking reason.
    status(3, '1', { in_reply_to_id: '7', in_reply_to_account_id: '42', visibility: 'direct' }),
  ];
  expect(await why('social')).toEqual([['you_reply_to'], ['talks_with_you'], ['mutual']]);
  expect(await why('interests', ['home', 'list:Friends'])).toEqual([
    ['saved_link'],
    ['in_sources:2'],
    ['liked_author'],
    ['followed_tag'],
  ]);
  expect((await why('top'))[0]).toContain('popular');
  expect(calls.filter((u) => u.pathname === '/api/v1/lists')).toHaveLength(1);
});
it('reads quiet feeds and saved posts past the default day, and respects an explicit window', async () => {
  feeds[home] = Array.from({ length: 5 }, (_, i) => status(30 + i * 24, String(60 + i)));
  feeds['/api/v1/bookmarks'] = [status(2000, '70')];
  expect((await run('gems')).coverage).toMatchObject({
    unique_originals: 5,
    every_post_scanned: true,
  });
  expect((await run('gems', { sources: ['bookmarks'] })).rows).toHaveLength(1);
  const iso = (hours: number) => new Date(start - hours * HOUR).toISOString();
  const window = await run('gems', { since: iso(60), until: iso(40) });
  expect(window.coverage['unique_originals']).toBe(1);
  expect(await run('gems', { since: iso(20) })).toMatchObject({
    rows: [],
    coverage: { from: null },
  });
  // Every post in a modest day is read, so nothing needs to be called a sample.
  feeds[home] = Array.from({ length: 200 }, (_, i) => status(i / 10, String(100 + i)));
  clock += 1000;
  expect((await run('gems')).coverage).toMatchObject({
    unique_originals: 200,
    every_post_scanned: true,
  });
});
it('pages in order when IDs carry no time, and shrinks oversized pages', async () => {
  feeds[home] = Array.from({ length: 90 }, (_, i) => ({
    ...status(i / 10, String(100 + i)),
    id: String(5000 - i),
  }));
  const base = respond;
  respond = (u) => {
    if (Number(u.searchParams.get('limit')) === 40 && u.pathname === home)
      throw new UpstreamError('bad_response', undefined, 'oversized');
    return base(u);
  };
  const page = await run('gems');
  expect(page.coverage).toMatchObject({ scanned: 90, every_post_scanned: true });
  expect(calls.some((u) => u.searchParams.has('min_id'))).toBe(false);
  feeds[home] = Array.from({ length: 900 }, (_, i) => ({
    ...status(i / 100, String(100 + i)),
    id: String(5000 - i),
  }));
  clock += 1000;
  expect((await run('gems')).coverage).toMatchObject({ scanned: 200, every_post_scanned: false });
});
it('fetches far apart points together, a few at a time, and works without favourites access', async () => {
  feeds[home] = Array.from({ length: 800 }, (_, i) => status(i / 34, String(100 + (i % 300))));
  let open = 0,
    most = 0;
  const get = r.get;
  r.get = async (...args) => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 5));
    try {
      return await get(...args);
    } finally {
      open--;
    }
  };
  r.scopes = new Set(['read:statuses']);
  const page = await run('mix');
  expect(most).toBe(4);
  expect(page.coverage).toMatchObject({ scanned: 400, unique_originals: 400 });
  expect(page.coverage.gaps).toContain('favourites_need_reconnect');
  expect(calls.some((u) => u.pathname === '/api/v1/favourites')).toBe(false);
});
it('stops when the server asks, keeps what it has and names what is missing', async () => {
  feeds[home] = Array.from({ length: 30 }, (_, i) =>
    status(i, String(100 + i), { replies_count: 9 }),
  );
  const base = respond;
  respond = (u) => {
    if (u.pathname !== home) throw new UpstreamError('rate_limited', 60);
    return base(u);
  };
  const page = await run('mix');
  expect(page.rows.length).toBeGreaterThan(0);
  expect(page.coverage.gaps).toEqual(
    expect.arrayContaining([
      'relationships',
      'own_replies',
      'bookmarks',
      'followed_tags',
      'replies',
      'rate_limited',
    ]),
  );
  expect(Number(page.coverage['calls'])).toBeLessThan(7);
  // A failed source is a gap when another worked, and an error when none did.
  respond = (u) => {
    if (u.pathname.endsWith('/public')) throw new UpstreamError('unavailable');
    return base(u);
  };
  expect((await run('gems', { sources: ['home', 'local'] })).coverage.gaps).toEqual([
    'source_1:unavailable',
  ]);
  await expect(run('gems', { sources: ['local'] })).rejects.toThrow('unavailable');
  respond = () => {
    throw new TypeError('bug');
  };
  await expect(run('top', { sources: ['tag:x'] })).rejects.toThrow('bug');
  await expect(run('top', { sources: ['nonsense'] })).rejects.toThrow('invalid_arguments');
});
it('never exceeds the call ceiling across five busy sources', async () => {
  const sources = ['home', 'local', 'tag:a', 'tag:b', 'bookmarks'];
  const busy = Array.from({ length: 800 }, (_, i) =>
    status(i / 40, String(100 + (i % 300)), { replies_count: 12 }),
  );
  for (const path of [
    home,
    '/api/v1/timelines/public',
    '/api/v1/timelines/tag/a',
    '/api/v1/timelines/tag/b',
    '/api/v1/bookmarks',
  ])
    feeds[path] = busy;
  const page = await run('mix', { sources });
  expect(calls.length).toBeLessThanOrEqual(MAX_CALLS);
  expect(page.coverage['calls']).toBe(calls.length);
});

/** A morning paper: three sources, authors from elsewhere, boosts and warnings. */
function newspaper() {
  const words =
    'the council finally approved a new cycle path along the river after two years of meetings and I went to see the first stretch being surfaced this morning with a flask of tea and my daughter who asked better questions than any reporter about where the herons will go'.split(
      ' ',
    );
  const posts = Array.from({ length: 60 }, (_, i) => {
    const host = ['mastodon.social', 'hachyderm.io', 'fosstodon.org'][i % 3]!;
    const text = Array.from({ length: 15 + ((i * 11) % 60) }, (_, k) => words[(k * 7 + i) % 47]);
    return status(1 + (i % 22), String(200 + i), {
      account: { id: String(200 + i), acct: 'writer' + String(i) + '@' + host },
      url: 'https://' + host + '/@writer' + String(i) + '/' + String(115700000000000000 + i * 64),
      content: '<p>' + text.join(' ') + '</p>',
      favourites_count: i % 13,
      reblogs_count: i % 5,
      replies_count: i % 4,
      language: i % 6 ? 'en' : 'de',
      ...(i % 9 === 4 ? { spoiler_text: 'Politics, UK' } : {}),
      ...(i % 10 === 3 ? { visibility: 'unlisted' } : {}),
    });
  });
  feeds[home] = [
    ...posts.slice(0, 45),
    ...posts.slice(0, 16).map((p, i) => boost(0.5 + (i % 8), String(400 + (i % 3)), p)),
  ];
  feeds['/api/v1/timelines/tag/river'] = posts.slice(30, 55);
  feeds['/api/v1/timelines/tag/herons'] = posts.slice(20, 60);
  return ['home', 'tag:river', 'tag:herons'];
}
it('shows the same shortlist in fewer tokens with compact', async () => {
  const sources = newspaper();
  const standard = await all('mix', { sources });
  const asked = calls.filter((u) => u.pathname !== '/api/v1/statuses').length;
  const brief = await all('mix', { sources, compact: true });
  // The saved order is reused, so switching costs no new sampling.
  expect(calls.filter((u) => u.pathname !== '/api/v1/statuses')).toHaveLength(asked);
  const full = standard.flatMap((p) => p.rows);
  const rows = brief.flatMap((p) => p.rows);
  expect(rows).toHaveLength(full.length);
  for (const [i, row] of rows.entries()) {
    const before = full[i]!;
    for (const key of [
      'ref',
      'author',
      'permalink',
      'text',
      'cw',
      'withheld',
      'boosted_by',
      'from',
    ])
      expect(row[key]).toEqual(before[key]);
    // Whatever is left out can be read back exactly, except seconds.
    expect(row['visibility'] ?? 'public').toBe(before['visibility']);
    expect(row['tone'] ?? 'calm').toBe(before['tone']);
    const counts = (row['counts'] ?? []) as number[];
    expect([...counts, 0, 0, 0, 0].slice(0, 4)).toEqual(before['counts']);
    expect(Date.parse(String(row['at']))).toBe(Date.parse(String(before['at'])));
    const shared = (row['from'] as number[]).length;
    expect([
      ...((row['why'] ?? []) as string[]),
      ...(shared > 1 ? ['in_sources:' + String(shared)] : []),
    ]).toEqual(before['why']);
  }
  expect(rows.some((row) => row['withheld'] === 'cw')).toBe(true);
  expect(rows.some((row) => row['visibility'] === 'unlisted')).toBe(true);
  expect(brief[0]!.coverage).toEqual({
    ...standard[0]!.coverage,
    delivered: brief[0]!.rows.length,
  });
  // Random refs and signatures would make token counts drift.
  const cost = (pages: Page[]) => {
    const text = JSON.stringify(pages)
      .replace(/r_[A-Za-z0-9_-]{16}/g, 'r_0123456789abcdef')
      .replace(/"cursor":"[^"]+"/g, '"cursor":"10000.' + 'aB3_'.repeat(10) + 'xyz"');
    return {
      calls: pages.length,
      posts: pages.flatMap((p) => p.rows).length,
      tokens: encode(text).length,
    };
  };
  expect({ standard: cost(standard), compact: cost(brief) }).toMatchSnapshot();
});
it('keeps heated posts, filter warnings and covered media visible in compact', async () => {
  const warn = { filter: { title: 'Politics', context: ['home'], filter_action: 'warn' } };
  const blur = { filter: { title: 'Eyes', context: ['home'], filter_action: 'blur' } };
  feeds[home] = [
    status(1, '20', { filtered: [warn] }),
    status(2, '21', { filtered: [blur] }),
    status(3, '22', { content: '<p>these corrupt liars are pathetic traitors</p>' }),
  ];
  const rows = (await all('gems', { compact: true })).flatMap((p) => p.rows);
  expect(rows).toHaveLength(3);
  expect(rows).toContainEqual(
    expect.objectContaining({ withheld: 'filter', filters: [{ untrusted: 'Politics' }] }),
  );
  expect(rows).toContainEqual(expect.objectContaining({ media: 'filtered' }));
  expect(rows.at(-1)).toMatchObject({ tone: 'heated' });
  // One source needs no index.
  for (const row of rows) expect(row).not.toHaveProperty('from');
});
