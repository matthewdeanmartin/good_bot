import { UpstreamError } from '../mastodon/client';
import { feedPage, feedPath, inWindow, pagedByLink } from './browse';
import type { Get, Reader, WindowArgs } from './browse';
import { createdAt, qualified, remoteId, replyKind } from './conversation';
import { match, sourceContext, withheld } from './filters';
import type { Context } from './filters';
import { array, fenced, object, visible } from './format';
import type { packet, Row } from './format';
import { permalink } from './post';
import { BATCH, openSnapshot, recentSnapshot, saveSnapshot, snapshotPage } from './snapshot';
import type { Snapshot } from './snapshot';
import { rootOf, shown } from './stories';
import { counts, readReplies, tone } from './tone';
import { isWatch, watchPosts } from './watch';
import type { Replies, Tone } from './tone';

export const modes = ['mix', 'social', 'discussion', 'gems', 'interests', 'top'] as const;
export type Mode = (typeof modes)[number];

/** Hard ceiling on Mastodon requests for one sweep, however many feeds it covers. */
export const MAX_CALLS = 30;
const PAGES = 10;
const PAGE = 40;
const CONTEXTS = 10;
const SHORTLIST = 50;
const PER_AUTHOR = 2;
const REUSE = 900;
/** Characters, not bytes, so every script gets the same amount of reading. */
const PREVIEW = 250;
const DAY = 86_400_000;
/** Requests in flight at once. Workers queue beyond six, which would eat into timeouts. */
const PARALLEL = 4;

/** Counts every request, and stops asking as soon as the server is short of patience. */
function meter(get: Get) {
  const state = { calls: 0, gaps: new Set<string>(), stopped: false, oversized: 0, slowest: 0 };
  let lists: Promise<unknown> | undefined;
  let free = PARALLEL;
  const waiting: (() => void)[] = [];
  const turn = async <T>(work: () => Promise<T>) => {
    if (free > 0) free--;
    else
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
  const limited: Get = async (path, params, onHeaders) => {
    if (path === '/api/v1/lists' && lists) return lists;
    const result = turn(async () => {
      if (state.stopped || state.calls >= MAX_CALLS) {
        state.gaps.add(state.stopped ? 'rate_limited' : 'call_limit');
        throw new UpstreamError('rate_limited');
      }
      state.calls++;
      const began = Date.now();
      try {
        return await get(path, params, (h) => {
          const left = h.get('X-RateLimit-Remaining');
          if (left !== null && /^\d+$/.test(left) && Number(left) < MAX_CALLS) state.stopped = true;
          onHeaders?.(h);
        });
      } catch (e) {
        if (e instanceof UpstreamError && e.code === 'rate_limited') state.stopped = true;
        if (e instanceof UpstreamError && e.reason === 'oversized') state.oversized++;
        throw e;
      } finally {
        state.slowest = Math.max(state.slowest, Date.now() - began);
      }
    });
    if (path === '/api/v1/lists') lists = result;
    return result;
  };
  return { get: limited, state };
}

// Mastodon status IDs carry a millisecond timestamp above their low 16 bits,
// so a max_id built from a time jumps straight to that point in a feed.
const idAt = (ms: number) => (BigInt(Math.max(0, Math.floor(ms))) << 16n).toString();
const timeOf = (row: Row) => Date.parse(createdAt(row['created_at']) ?? '');
const timed = (rows: Row[]) =>
  rows.filter((row) => Math.abs(Number(BigInt(remoteId(row['id'])) >> 16n) - timeOf(row)) < DAY)
    .length >
  rows.length / 2;
const oldest = (rows: Row[]) => Math.min(...rows.map(timeOf).filter(Number.isFinite));

/**
 * Read a feed across its window instead of only its newest minutes: the newest
 * page, then the oldest page still retained, then evenly spaced points between.
 */
async function collect(
  get: Get,
  path: string,
  params: Record<string, string>,
  source: string,
  pages: number,
  from: number,
  until: number | null,
  onPage: (rows: Row[], newest: boolean) => void,
) {
  if (until !== null && !pagedByLink(source)) params['max_id'] = idAt(until);
  const first = await feedPage(get, path, params);
  onPage(first.rows, true);
  const jump = !pagedByLink(source) && first.rows.length > 0 && timed(first.rows);
  if (!jump) {
    let page = first;
    for (let n = 1; ; n++) {
      const last = page.rows.at(-1);
      const next =
        page.link ||
        (!pagedByLink(source) && last && page.rows.length === page.limit
          ? remoteId(last['id'])
          : '');
      if (!next || !last || next === params['max_id'] || oldest(page.rows) < from) return true;
      if (n >= pages) return false;
      params['max_id'] = next;
      page = await feedPage(get, path, params);
      onPage(page.rows, false);
    }
  }
  const last = first.rows.at(-1);
  if (!last || first.rows.length < first.limit || oldest(first.rows) <= from) return true;
  if (pages < 2) return false;
  let below = remoteId(last['id']);
  params['max_id'] = below;
  const floor = await feedPage(get, path, { ...params, min_id: idAt(from) });
  onPage(floor.rows, false);
  if (floor.rows.length < floor.limit) return true;
  const top = oldest(first.rows);
  const bottom = Math.max(...floor.rows.map(timeOf).filter(Number.isFinite));
  const inner = pages - 2;
  const target = (i: number) => top - ((top - bottom) * i) / inner;
  // On a busy feed the points are far apart, so their pages cannot overlap and
  // may be fetched together. Otherwise go in order and join pages end to end.
  const newest = timeOf(first.rows[0] ?? {});
  if (top - target(1) > 2 * (newest - top)) {
    await Promise.all(
      Array.from({ length: inner }, async (_, i) => {
        const at = { ...params, max_id: i ? idAt(target(i)) : below };
        onPage((await feedPage(get, path, at)).rows, false);
      }),
    );
    return false;
  }
  let complete = true;
  for (let i = 0; i < inner; i++) {
    const point = idAt(target(i));
    const gap = BigInt(point) < BigInt(below) && i > 0;
    if (gap) complete = false;
    params['max_id'] = gap ? point : below;
    const page = await feedPage(get, path, params);
    onPage(page.rows, false);
    const end = page.rows.at(-1);
    if (!end || page.rows.length < page.limit || oldest(page.rows) <= bottom) return complete;
    below = remoteId(end['id']);
  }
  return false;
}

interface Post {
  id: string;
  s: Row;
  author: string;
  acct: string;
  root: string;
  /** When it last appeared in a feed, which for a boost is the boost. */
  at: number;
  boostedAt: number | null;
  filters: Set<string>;
  blur: boolean;
  context: Context | null;
  from: Set<number>;
  /** Found by one of the owner's watches. */
  watched: boolean;
  boosters: Map<string, string>;
}
/** What a snapshot keeps: identifiers, times, sharers, filter names and reason codes. */
interface Pick {
  id: string;
  context: Context | null;
  boostedAt: number | null;
  filters: string[];
  blur: boolean;
  from: number[];
  boosters: string[];
  why: string[];
  tone: Tone;
  signs: string[];
}

async function gather(
  r: Reader,
  get: Get,
  gaps: Set<string>,
  sources: string[],
  w: WindowArgs,
  own: Set<string>,
) {
  const pool = new Map<string, Post>();
  const hidden = new Set<string>();
  const now = r.now * 1000;
  const read = sources.map((source) => ({ source, scanned: 0, every_post_scanned: false }));
  let failure: UpstreamError | undefined;
  const pages = Math.max(2, Math.floor(PAGES / sources.length));
  await Promise.all(
    sources.map(async (source, index) => {
      const context = sourceContext(source);
      // Saved posts and one person's writing are read further back than a feed.
      const span = pagedByLink(source) ? Infinity : source.startsWith('account:') ? 30 * DAY : DAY;
      const until = w.until ? Date.parse(w.until) : null;
      const from = w.since ? Date.parse(w.since) : Math.max(0, (until ?? now) - span);
      const add = (row: Row, newest: boolean) => {
        const progress = read[index];
        if (progress) progress.scanned++;
        if (!inWindow(row, w)) return;
        // A quiet feed still gets its newest page when no window was requested.
        if (!w.since && !newest && timeOf(row) < from) return;
        const s = object(row['reblog'] ?? row);
        const id = remoteId(s['id']);
        const filter = match(row, context);
        if (filter.hide) {
          hidden.add(id);
          return;
        }
        if (!shown(row['visibility']) || !shown(s['visibility'])) return;
        const writer = object(s['account']),
          sharer = object(row['account']);
        const acct = String(writer['acct']);
        if (own.has(qualified(acct, r.instance))) return;
        const post = pool.get(id) ?? {
          id,
          s,
          author: remoteId(writer['id']),
          acct,
          root: id,
          at: 0,
          boostedAt: null,
          filters: new Set<string>(),
          blur: false,
          context,
          from: new Set<number>(),
          watched: false,
          boosters: new Map<string, string>(),
        };
        post.from.add(index);
        post.watched ||= isWatch(source);
        // Each copy can carry its own filter match, so keep every warning.
        for (const title of filter.titles) post.filters.add(title);
        post.blur ||= filter.blur;
        const appeared = timeOf(row);
        post.at = Math.max(post.at, appeared);
        if (row['reblog']) post.boostedAt = Math.max(post.boostedAt ?? 0, appeared);
        if (row['reblog'] && !own.has(qualified(String(sharer['acct']), r.instance)))
          post.boosters.set(remoteId(sharer['id']), String(sharer['acct']));
        pool.set(id, post);
      };
      try {
        if (isWatch(source)) {
          const { hits, more } = await watchPosts({ ...r, get }, source, w, 2 * PAGE);
          for (const { post } of hits) if (post) add(post, false);
          const progress = read[index];
          if (progress) progress.every_post_scanned = !more;
          return;
        }
        const params: Record<string, string> = { limit: String(PAGE) };
        const path = await feedPath({ ...r, get }, source, params);
        const all = await collect(get, path, params, source, pages, from, until, (rows, newest) => {
          for (const row of rows) add(row, newest);
        });
        const progress = read[index];
        if (progress) progress.every_post_scanned = all;
      } catch (e) {
        if (!(e instanceof UpstreamError)) throw e;
        failure ??= e;
        gaps.add('source_' + String(index) + ':' + e.code);
      }
    }),
  );
  if (!pool.size && failure) throw failure;
  // Hidden through one feed means hidden, even if another feed also carried it.
  for (const id of hidden) pool.delete(id);
  const index = new Map([...pool].map(([id, p]) => [id, p.s]));
  for (const post of pool.values()) post.root = rootOf(post.s, index);
  return { posts: [...pool.values()], read, hidden: hidden.size };
}

/** Optional evidence. A failure becomes a named gap, never a failed sweep. */
async function optional<T>(gaps: Set<string>, name: string, fallback: T, load: () => Promise<T>) {
  try {
    return await load();
  } catch (e) {
    if (!(e instanceof UpstreamError)) throw e;
    gaps.add(name);
    return fallback;
  }
}

const wants = (mode: Mode, name: Mode) => mode === 'mix' || mode === name;

/** The owner's own habits. Independent of the pool, so read alongside the feeds. */
async function habits(r: Reader, get: Get, gaps: Set<string>, mode: Mode) {
  const talks = new Set<string>();
  const answered = new Set<string>();
  const savedAuthors = new Set<string>();
  const savedLinks = new Set<string>();
  const likedAuthors = new Set<string>();
  const tags = new Set<string>();
  const work: Promise<unknown>[] = [];
  const limit = String(PAGE);
  if (wants(mode, 'social')) {
    // Who the owner chooses to answer says more than who answers the owner.
    const self = await r.db
      .prepare('SELECT account_id FROM owned_accounts WHERE owner=? AND id=?')
      .bind(r.owner, r.account)
      .first<string>('account_id');
    if (self)
      work.push(
        optional(gaps, 'own_replies', undefined, async () => {
          const { rows } = await feedPage(get, '/api/v1/accounts/' + remoteId(self) + '/statuses', {
            limit,
            exclude_reblogs: 'true',
          });
          for (const s of rows) {
            const to = s['in_reply_to_account_id'];
            if (typeof to === 'string' && to !== self && s['visibility'] !== 'direct')
              answered.add(to);
          }
          return undefined;
        }),
      );
    // Already collected by the inbox poll, so this costs Mastodon nothing.
    const recent = await r.db
      .prepare(
        "SELECT DISTINCT sender_id FROM items WHERE owner=? AND account=? AND kind IN ('reply','mention') AND received_at>? AND sender_id IS NOT NULL",
      )
      .bind(r.owner, r.account, r.now - 90 * 86400)
      .all<{ sender_id: string }>();
    for (const { sender_id } of recent.results) talks.add(sender_id);
  }
  if (wants(mode, 'interests')) {
    work.push(
      optional(gaps, 'bookmarks', undefined, async () => {
        const { rows } = await feedPage(get, '/api/v1/bookmarks', { limit });
        for (const s of rows) {
          savedAuthors.add(String(object(s['account'])['id']));
          const url = object(s['card'])['url'];
          if (typeof url === 'string' && url) savedLinks.add(url);
        }
        return undefined;
      }),
      optional(gaps, 'followed_tags', undefined, async () => {
        for (const tag of array(await get('/api/v1/followed_tags', { limit: '100' })))
          tags.add(String(object(tag)['name']).toLowerCase());
        return undefined;
      }),
    );
    if (r.scopes.has('read:favourites'))
      work.push(
        optional(gaps, 'favourites', undefined, async () => {
          const { rows } = await feedPage(get, '/api/v1/favourites', { limit });
          for (const s of rows) likedAuthors.add(String(object(s['account'])['id']));
          return undefined;
        }),
      );
    else gaps.add('favourites_need_reconnect');
  }
  await Promise.all(work);
  return { talks, answered, savedAuthors, savedLinks, likedAuthors, tags };
}

/** Mutuals among authors already in the pool. Never crawls follower lists. */
async function mutuals(get: Get, gaps: Set<string>, posts: Post[]) {
  const mutual = new Set<string>();
  // Check the authors of the strongest posts first.
  const reach = (p: Post) => counts(p.s).likes + counts(p.s).boosts + p.boosters.size;
  const everyone = [
    ...new Set([...posts].sort((a, b) => reach(b) - reach(a)).map((p) => p.author)),
  ];
  const authors = everyone.slice(0, 3 * PAGE);
  if (everyone.length > authors.length) gaps.add('some_authors_unchecked');
  const batches = Array.from({ length: Math.ceil(authors.length / PAGE) }, (_, i) =>
    authors.slice(i * PAGE, (i + 1) * PAGE),
  );
  await Promise.all(
    batches.map((batch) =>
      optional(gaps, 'relationships', undefined, async () => {
        const params = new URLSearchParams();
        for (const id of batch) params.append('id[]', id);
        for (const rel of array(await get('/api/v1/accounts/relationships', params)).map(object))
          if (rel['following'] === true && rel['followed_by'] === true)
            mutual.add(String(rel['id']));
        return undefined;
      }),
    ),
  );
  return mutual;
}

type Ranked = [post: Post, score: number][];
const byScore = (list: Ranked) =>
  list
    .filter(([, score]) => score > 0)
    .sort(([a, x], [b, y]) => y - x || b.at - a.at)
    .map(([post]) => post);

/** Quiet authors from every part of the window. Popularity plays no part. */
function gems(posts: Post[]) {
  const written = new Map<string, number>();
  for (const p of posts) written.set(p.author, (written.get(p.author) ?? 0) + 1);
  const eligible = posts.filter(
    (p) =>
      (written.get(p.author) ?? 0) <= 2 &&
      ['original', 'self'].includes(replyKind(p.s)) &&
      (String(p.s['content']).length >= 40 || array(p.s['media_attachments']).length > 0),
  );
  const times = eligible.map((p) => p.at);
  const start = Math.min(...times),
    width = (Math.max(...times) - start) / 6 || 1;
  const slots: Post[][] = Array.from({ length: 6 }, () => []);
  for (const p of eligible) slots[Math.min(5, Math.floor((p.at - start) / width))]?.push(p);
  for (const slot of slots) {
    slot.sort(
      (a, b) =>
        (written.get(a.author) ?? 0) - (written.get(b.author) ?? 0) ||
        a.boosters.size - b.boosters.size ||
        counts(a.s).boosts - counts(b.s).boosts ||
        b.at - a.at,
    );
  }
  const result: Post[] = [];
  for (let i = 0; slots.some((slot) => i < slot.length); i++)
    for (const slot of slots) result.push(...slot.slice(i, i + 1));
  return result;
}

async function rank(
  get: Get,
  gaps: Set<string>,
  posts: Post[],
  mode: Mode,
  known: Awaited<ReturnType<typeof habits>>,
) {
  // Independent of the thread checks below, so do not wait for it yet.
  const relating = wants(mode, 'social') ? mutuals(get, gaps, posts) : new Set<string>();
  const checked = new Map<string, Replies>();
  let lookups = 0;
  const inspect = async (list: Post[]) => {
    const batch = list.filter((p) => !checked.has(p.id)).slice(0, CONTEXTS - lookups);
    lookups += batch.length;
    await Promise.all(
      batch.map((p) =>
        optional(gaps, 'replies', undefined, async () => {
          const context = object(await get('/api/v1/statuses/' + p.id + '/context'));
          checked.set(p.id, readReplies(p.s, context));
          return undefined;
        }),
      ),
    );
  };
  const people = new Map<string, Set<string>>();
  for (const p of posts) people.set(p.root, (people.get(p.root) ?? new Set()).add(p.author));
  const participants = (p: Post) =>
    Math.max(people.get(p.root)?.size ?? 1, checked.get(p.id)?.participants ?? 1);
  if (mode === 'mix' || mode === 'discussion') {
    // Reply counts only choose what to check. Distinct people decide.
    const lively = posts
      .filter((p) => counts(p.s).replies >= 2)
      .sort(
        (a, b) => participants(b) - participants(a) || counts(b.s).replies - counts(a.s).replies,
      );
    await inspect(lively.slice(0, mode === 'mix' ? CONTEXTS / 2 : CONTEXTS));
  }
  const mutual = await relating;
  const reasons = (p: Post) => {
    const url = object(p.s['card'])['url'];
    const voices = participants(p);
    return [
      ...(mutual.has(p.author) ? ['mutual'] : []),
      ...(known.answered.has(p.author) ? ['you_reply_to'] : []),
      ...(known.talks.has(p.author) ? ['talks_with_you'] : []),
      ...(p.boosters.size > 1 ? ['boosted_by:' + String(p.boosters.size)] : []),
      ...(voices > 2 ? ['participants:' + String(voices)] : []),
      ...(known.savedAuthors.has(p.author) ? ['saved_author'] : []),
      ...(known.likedAuthors.has(p.author) ? ['liked_author'] : []),
      ...(typeof url === 'string' && known.savedLinks.has(url) ? ['saved_link'] : []),
      ...(array(p.s['tags']).some((t) => known.tags.has(String(object(t)['name']).toLowerCase()))
        ? ['followed_tag']
        : []),
      ...(p.watched ? ['watched'] : []),
      ...(p.from.size > 1 ? ['in_sources:' + String(p.from.size)] : []),
    ];
  };
  const worth = (p: Post, weights: Record<string, number>) =>
    reasons(p).reduce((sum, why) => sum + (weights[why.split(':')[0] ?? ''] ?? 0), 0);
  const lone = posts.filter((p) => replyKind(p.s) !== 'other');
  const arms: Record<Exclude<Mode, 'mix'>, () => Post[]> = {
    social: () =>
      byScore(
        posts.map((p) => [
          p,
          worth(p, { you_reply_to: 4, talks_with_you: 3, mutual: 2, boosted_by: 1 }) +
            (p.boosters.size > 1 ? p.boosters.size : 0),
        ]),
      ),
    discussion: () => byScore(posts.map((p) => [p, participants(p) > 2 ? participants(p) : 0])),
    gems: () => gems(posts),
    interests: () =>
      byScore(
        posts.map((p) => [
          p,
          worth(p, {
            saved_link: 3,
            watched: 3,
            saved_author: 2,
            liked_author: 2,
            in_sources: 2,
            followed_tag: 1,
          }),
        ]),
      ),
    top: () =>
      byScore(
        lone.map((p) => {
          const { likes, boosts, replies } = counts(p.s);
          return [p, likes ? (likes + 1) * (boosts + 1) * Math.sqrt(replies + 1) : 0];
        }),
      ),
  };
  const label: Partial<Record<Mode, string>> = { gems: 'quiet_author', top: 'popular' };
  const order =
    mode === 'mix' ? (['social', 'discussion', 'gems', 'interests', 'top'] as const) : [mode];
  const queues = order.map((name) => ({ name, posts: arms[name]() }));
  const picked: { post: Post; why: string[] }[] = [];
  const conversations = new Set<string>();
  const authors = new Map<string, number>();
  while (picked.length < SHORTLIST && queues.some((q) => q.posts.length)) {
    for (const { name, posts: queue } of queues) {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const used = authors.get(p.author) ?? 0;
        if (used >= PER_AUTHOR || conversations.has(p.root)) continue;
        authors.set(p.author, used + 1);
        conversations.add(p.root);
        const extra = label[name];
        picked.push({ post: p, why: [...(extra ? [extra] : []), ...reasons(p)] });
        break;
      }
      if (picked.length >= SHORTLIST) break;
    }
  }
  // Spend what is left on the finalists most likely to be an argument.
  await inspect(
    picked
      .map(({ post }) => post)
      .filter((p) => counts(p.s).replies >= 3)
      .sort((a, b) => heat(b) - heat(a)),
  );
  const entries = picked.map(({ post: p, why }): Pick => {
    const { tone: verdict, signs } = tone(p.s, checked.get(p.id));
    return {
      id: p.id,
      context: p.context,
      boostedAt: p.boostedAt,
      filters: [...p.filters],
      blur: p.blur,
      from: [...p.from].sort(),
      boosters: [...p.boosters.values()].slice(0, 3),
      why,
      tone: verdict,
      signs,
    };
  });
  return [
    ...entries.filter((e) => e.tone !== 'heated'),
    ...entries.filter((e) => e.tone === 'heated'),
  ];
}
const heat = (p: Post) => {
  const { likes, boosts, replies, quotes } = counts(p.s);
  return (replies + quotes) / (likes + boosts + 1);
};

const preview = (content: unknown) => {
  const text = Array.from(visible(content, PREVIEW * 4));
  return {
    untrusted: text.length > PREVIEW ? text.slice(0, PREVIEW - 1).join('') + '…' : text.join(''),
  };
};

/** Text only. The usual second, structured copy would halve the shortlist. */
const single = (...args: Parameters<typeof packet>) => {
  const [rows, truncated = false, cursor, , coverage] = args;
  const text = JSON.stringify({
    rows,
    truncated: truncated || !!cursor,
    ...(cursor ? { cursor } : {}),
    coverage,
  });
  return { content: [{ type: 'text' as const, text }] };
};

export async function sweep(
  r: Reader,
  sources: string[],
  mode: Mode,
  w: WindowArgs,
  own: Set<string>,
  scope: string[],
  token: string | undefined,
  excludeWithheld = false,
) {
  const began = Date.now();
  const timing: Row = {};
  const known = new Map<string, Row>();
  let start: number | null = null;
  let snapshot: Snapshot<Pick> | null;
  if (token) ({ snapshot, start } = await openSnapshot<Pick>(r, scope, token));
  else snapshot = await recentSnapshot<Pick>(r, scope, REUSE);
  if (!snapshot) {
    const { get, state } = meter(r.get);
    const [found, personal] = await Promise.all([
      gather(r, get, state.gaps, sources, w, own),
      habits(r, get, state.gaps, mode),
    ]);
    const gathered = Date.now();
    // Before ranking, so readable posts take the places instead of leaving holes.
    const readable = excludeWithheld
      ? found.posts.filter((p) => !withheld(p.s, p.context, [...p.filters]))
      : found.posts;
    const entries = await rank(get, state.gaps, readable, mode, personal);
    Object.assign(timing, {
      feeds_ms: gathered - began,
      checks_ms: Date.now() - gathered,
      slowest_call_ms: state.slowest,
      oversized_retries: state.oversized,
    });
    for (const p of found.posts) known.set(p.id, p.s);
    const times = found.posts.map((p) => p.at).filter(Number.isFinite);
    const iso = (ms: number) => (times.length ? new Date(ms).toISOString() : null);
    snapshot = await saveSnapshot(r, scope, entries, {
      via: r.via,
      mode,
      // Enough to tell a sparse source from one that lost the ranking.
      sources: found.read.map((source, i) => ({
        ...source,
        originals: found.posts.filter((p) => p.from.has(i)).length,
        shortlisted: entries.filter((e) => e.from.includes(i)).length,
      })),
      scanned: found.read.reduce((sum, source) => sum + source.scanned, 0),
      unique_originals: found.posts.length,
      candidates: entries.length,
      heated: entries.filter((e) => e.tone === 'heated').length,
      hidden_by_filter: found.hidden,
      ...(excludeWithheld ? { withheld_excluded: found.posts.length - readable.length } : {}),
      from: iso(Math.min(...times)),
      to: iso(Math.max(...times)),
      every_post_scanned: found.read.every((source) => source.every_post_scanned),
      calls: state.calls,
      gaps: [...state.gaps],
      sampled_at: new Date(r.now * 1000).toISOString(),
    });
  }
  const { entries, coverage } = snapshot;
  const paging = Date.now();
  const calm = entries.findIndex((e) => e.tone === 'heated');
  return snapshotPage(r, scope, snapshot, start, {
    known,
    limit: BATCH,
    budget: 8192,
    pack: single as typeof packet,
    barrier: calm < 0 ? entries.length : calm,
    ids: (e) => [e.id],
    coverage: (delivered) => ({
      ...(start === null
        ? coverage
        : { via: r.via, candidates: entries.length, heated: coverage['heated'] }),
      delivered,
      ...(r.debug ? { timing: { ...timing, page_ms: Date.now() - paging } } : {}),
    }),
    render: async (e, found) => {
      const s = found.get(e.id);
      if (!s || !shown(s['visibility']) || match(s, e.context).hide) return null;
      const n = counts(s);
      const blur = e.blur || match(s, e.context).blur;
      return {
        ref: await r.reference('status', e.id),
        author: fenced(object(s['account'])['acct'], 64),
        at: createdAt(s['created_at']),
        ...(e.boostedAt ? { boosted_at: new Date(e.boostedAt).toISOString() } : {}),
        visibility: s['visibility'],
        from: e.from,
        why: e.why,
        ...(e.boosters.length ? { boosted_by: e.boosters.map((b) => fenced(b, 48)) } : {}),
        counts: [n.likes, n.boosts, n.replies, n.quotes],
        tone: e.tone,
        ...(e.signs.length ? { signs: e.signs } : {}),
        ...permalink(s, r.instance),
        ...(s['spoiler_text'] ? { cw: fenced(s['spoiler_text'], 60) } : {}),
        ...(blur ? { media: 'filtered' } : {}),
        ...(withheld(s, e.context, e.filters) ?? { text: preview(s['content']) }),
      };
    },
  });
}
