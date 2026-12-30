import { UpstreamError } from '../mastodon/client';
import { feedPage } from './browse';
import type { Get, Reader } from './browse';
import { includePost, qualified, remoteId } from './conversation';
import { match } from './filters';
import { array, object, Refusal } from './format';
import type { Row } from './format';
import { conversations, DAY, insertReplies, replyEvent, seconds } from './replies';
import { shown } from './stories';

export interface ReadingAccount extends Reader {
  self: string;
  known: Map<string, Row>;
}
interface Head {
  position?: string;
  checked?: number;
  more?: boolean;
}
interface State {
  started?: number;
  catchStarted?: number;
  retryAt?: number;
  initialMore?: boolean;
  own?: Head;
  history?: string | null;
  mentions?: string | null;
  backfilled?: number;
  listsAt?: number;
  list?: string;
  feed?: Head;
  checked?: number;
  gaps?: string[];
}
class Exhausted extends Error {}
const HOUR = 3600;
const titles = ['good bot: conversations', 'mawkingbird: mutuals', 'mawkingbird: top friends'];

// Shared between grants, origins and both sources. Oversized retries count too.
function limited(r: ReadingAccount, targeted = false): Get {
  return async (path, params, headers) => {
    const result = await r.db
      .prepare(
        `INSERT INTO reading_budget VALUES(?1,?2,1,?3)
      ON CONFLICT(owner) DO UPDATE SET day=?2,
      calls=CASE WHEN day=?2 THEN calls+1 ELSE 1 END,
      targeted=CASE WHEN day=?2 THEN targeted+?3 ELSE ?3 END
      WHERE day<>?2 OR (calls<50 AND targeted+?3<=10)`,
      )
      .bind(r.owner, Math.floor(r.now / DAY), Number(targeted))
      .run();
    if (!result.meta.changes) throw new Exhausted();
    return r.get(path, params, headers);
  };
}

export function identity(s: Row, r: ReadingAccount) {
  const author = object(s['account']);
  const acct = author['acct'];
  if (typeof acct !== 'string' || !acct || acct.length > 260) return null;
  const uri = s['uri'];
  const id = remoteId(s['id']);
  return {
    id,
    peer: remoteId(author['id']),
    person: qualified(acct, r.instance),
    uri: typeof uri === 'string' && uri && uri.length <= 500 ? uri : r.instance + ':' + id,
  };
}

async function savePosts(
  r: ReadingAccount,
  rows: Row[],
  own: Set<string>,
  from: number,
  peers?: Set<string>,
) {
  const posts = [];
  for (const s of rows) {
    const at = seconds(s);
    if (
      !(at >= from && at <= r.now) ||
      !shown(s['visibility']) ||
      !includePost(s, 'self', 'exclude') ||
      match(s, 'account').hide ||
      (peers && match(s, 'home').hide)
    )
      continue;
    const p = identity(s, r);
    if (!p || (peers ? !peers.has(p.peer) || own.has(p.person) : p.peer !== r.self)) continue;
    posts.push({ ...p, at });
    r.known.set(p.id, s);
  }
  if (posts.length)
    await r.db
      .prepare(
        `INSERT OR IGNORE INTO reading_posts(owner,account,source,status_id,uri,peer,person,at)
      SELECT ?1,?2,?3,value->>'id',value->>'uri',value->>'peer',value->>'person',value->>'at'
      FROM json_each(?4)`,
      )
      .bind(r.owner, r.account, peers ? 'catch_up' : 'my_posts', JSON.stringify(posts))
      .run();
  return new Set(posts.map((p) => p.peer));
}

async function evidence(r: ReadingAccount, rows: Row[], incoming: boolean) {
  const events = rows.flatMap((s) => replyEvent(s, r.self, r.now, incoming));
  if (events.length)
    await r.db.prepare(insertReplies).bind(r.owner, r.account, JSON.stringify(events)).run();
}

const timeline = (id: string) => '/api/v1/accounts/' + remoteId(id) + '/statuses';
function advance(head: Head, rows: Row[], limit: number, now: number) {
  const first = rows[0];
  if (first) head.position = remoteId(first['id']);
  head.checked = now;
  head.more = rows.length === limit;
}
function older(rows: Row[], limit: number, now: number) {
  const last = rows.at(-1);
  return last && rows.length === limit && seconds(last) >= now - 90 * DAY
    ? remoteId(last['id'])
    : null;
}

// The forward cursor never moves backwards during initial history collection.
async function mine(r: ReadingAccount, state: State, own: Set<string>, get: Get) {
  const head = (state.own ??= {});
  if (head.checked !== undefined && head.checked > r.now - HOUR && !head.more) return;
  const params: Record<string, string> = { limit: '40', exclude_reblogs: 'true' };
  if (head.position) params['min_id'] = head.position;
  const { rows, limit } = await feedPage(get, timeline(r.self), params);
  await evidence(r, rows, false);
  const from = Math.max((state.started ??= r.now - DAY), r.now - 30 * DAY);
  await savePosts(r, rows, own, from);
  if (state.history === undefined) {
    state.history = older(rows, limit, r.now);
    state.initialMore = !!state.history && seconds(rows.at(-1) ?? {}) >= from;
  }
  advance(head, rows, limit, r.now);
  if (!params['min_id']) head.more = false;
}

async function backfill(
  r: ReadingAccount,
  state: State,
  own: Set<string>,
  get: Get,
  catchUp: boolean,
) {
  if (state.backfilled !== undefined && state.backfilled > r.now - DAY) return;
  if (catchUp && state.mentions !== null) {
    const params: Record<string, string> = { limit: '40', 'types[]': 'mention' };
    if (state.mentions) params['max_id'] = state.mentions;
    const { rows, limit } = await feedPage(get, '/api/v1/notifications', params);
    await evidence(r, rows, true);
    state.mentions = older(rows, limit, r.now);
  }
  if (state.history) {
    const { rows, limit } = await feedPage(get, timeline(r.self), {
      limit: '40',
      exclude_reblogs: 'true',
      max_id: state.history,
    });
    await evidence(r, rows, false);
    const from = Math.max(state.started ?? r.now - DAY, r.now - 30 * DAY);
    await savePosts(r, rows, own, from);
    state.history = older(rows, limit, r.now);
    state.initialMore = !!state.history && seconds(rows.at(-1) ?? {}) >= from;
  }
  if (catchUp) state.backfilled = r.now;
}

async function roster(r: ReadingAccount, get: Get, gaps: Set<string>) {
  const { results } = await r.db
    .prepare(
      `WITH contacts AS (` +
        conversations +
        `)
    SELECT peer,mutual,checked,visited FROM contacts LEFT JOIN reading_peers USING(owner,account,peer)
    WHERE account=?3 ORDER BY checked, last_reply DESC`,
    )
    .bind(r.owner, r.now - 90 * DAY, r.account)
    .all<{ peer: string; mutual: number | null; checked: number | null; visited: number | null }>();
  const due = results.filter((p) => p.checked === null || p.checked <= r.now - 7 * DAY);
  const batch = due.slice(0, 40);
  if (batch.length) {
    const params = new URLSearchParams();
    for (const p of batch) params.append('id[]', p.peer);
    const rels = array(await get('/api/v1/accounts/relationships', params)).map(object);
    const changes = [];
    for (const p of batch) {
      const rel = rels.find((v) => v['id'] === p.peer);
      if (!rel || typeof rel['following'] !== 'boolean' || typeof rel['followed_by'] !== 'boolean')
        continue;
      p.mutual = Number(
        rel['following'] &&
          rel['followed_by'] &&
          !rel['blocking'] &&
          !rel['muting'] &&
          !rel['blocked_by'],
      );
      p.checked = r.now;
      changes.push(p);
    }
    if (changes.length < due.length) gaps.add('relationships');
    await r.db
      .prepare(
        `INSERT INTO reading_peers(owner,account,peer,mutual,checked)
      SELECT ?1,?2,value->>'peer',value->>'mutual',?3 FROM json_each(?4) WHERE true
      ON CONFLICT(owner,account,peer) DO UPDATE SET mutual=excluded.mutual,checked=excluded.checked`,
      )
      .bind(r.owner, r.account, r.now, JSON.stringify(changes))
      .run();
  }
  return results
    .filter((p) => p.mutual && p.checked !== null && p.checked > r.now - 7 * DAY)
    .sort((a, b) => (a.visited ?? 0) - (b.visited ?? 0));
}

async function friends(
  r: ReadingAccount,
  state: State,
  own: Set<string>,
  get: Get,
  gaps: Set<string>,
) {
  state.catchStarted ??= r.now - DAY;
  await backfill(r, state, own, get, true);
  if (state.history || state.mentions) gaps.add('building_history');
  const people = await roster(r, get, gaps);
  if (!people.length) return;
  if (state.listsAt === undefined || state.listsAt <= r.now - DAY) {
    const lists = array(await get('/api/v1/lists')).map(object);
    const list = titles
      .map((title) => lists.find((l) => String(l['title']).trim().toLowerCase() === title))
      .find(Boolean);
    const id = list ? remoteId(list['id']) : '';
    if (state.list !== id) state.feed = {};
    state.list = id;
    state.listsAt = r.now;
  }
  const peers = new Set(people.map((p) => p.peer));
  const found = new Set<string>();
  const head = (state.feed ??= {});
  const from = Math.max(state.catchStarted, r.now - 30 * DAY);
  for (let i = 0; i < 3; i++) {
    const params: Record<string, string> = { limit: '40' };
    if (head.position) params['min_id'] = head.position;
    const path = state.list ? '/api/v1/timelines/list/' + state.list : '/api/v1/timelines/home';
    const { rows, limit } = await feedPage(get, path, params);
    for (const id of await savePosts(r, rows, own, from, peers)) found.add(id);
    const initial = !head.position;
    advance(head, rows, limit, r.now);
    if (initial || !head.more) break;
  }
  if (head.more) gaps.add('feed_window');
  // A list may be stale. Rotate through missing authors, oldest check first.
  const missed = people.filter((p) => !found.has(p.peer));
  if (missed.length > 1) gaps.add('rotation');
  const next = missed[0];
  if (next) {
    const { rows, limit } = await feedPage(limited(r, true), timeline(next.peer), {
      limit: '40',
      exclude_reblogs: 'true',
    });
    await savePosts(r, rows, own, from, new Set([next.peer]));
    if (rows.length === limit) gaps.add('author_window');
    await r.db
      .prepare('UPDATE reading_peers SET visited=? WHERE owner=? AND account=? AND peer=?')
      .bind(r.now, r.owner, r.account, next.peer)
      .run();
  }
}

export async function refresh(r: ReadingAccount, catchUp: boolean, own: Set<string>) {
  const stateRow = await r.db
    .prepare(
      `INSERT INTO reading_sync(owner,account,lease) VALUES(?1,?2,?3+120)
    ON CONFLICT(owner,account) DO UPDATE SET lease=excluded.lease WHERE lease<=?3 RETURNING state`,
    )
    .bind(r.owner, r.account, r.now)
    .first<string>('state');
  if (!stateRow) return ['refresh_in_progress'];
  const state = JSON.parse(stateRow) as State;
  const gaps = new Set<string>();
  try {
    if (state.retryAt !== undefined && state.retryAt > r.now) return ['rate_limited'];
    const get = limited(r);
    await mine(r, state, own, get);
    if (!catchUp && state.initialMore) await backfill(r, state, own, get, false);
    if (catchUp) {
      if (state.checked !== undefined && state.checked > r.now - HOUR) {
        for (const gap of state.gaps ?? []) gaps.add(gap);
      } else {
        await friends(r, state, own, get, gaps);
        state.checked = r.now;
        state.gaps = [...gaps];
      }
    }
    if (state.own?.more || state.initialMore) gaps.add('own_window');
  } catch (error) {
    if (error instanceof UpstreamError && error.code === 'rate_limited')
      state.retryAt = r.now + Math.max(60, error.retryAfter ?? 300);
    if (error instanceof Exhausted) gaps.add('daily_budget');
    else if (error instanceof UpstreamError || error instanceof Refusal)
      gaps.add(
        error instanceof UpstreamError && error.code === 'rate_limited'
          ? 'rate_limited'
          : 'unavailable',
      );
    else throw error;
  } finally {
    await r.db
      .prepare('UPDATE reading_sync SET state=?,lease=0 WHERE owner=? AND account=? AND lease=?')
      .bind(JSON.stringify(state), r.owner, r.account, r.now + 120)
      .run();
  }
  return [...gaps];
}
