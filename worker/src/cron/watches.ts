import { UpstreamError } from '../mastodon/client';
import { feedPage } from '../mcp/browse';
import type { Get } from '../mcp/browse';
import { createdAt, includePost, qualified, remoteId } from '../mcp/conversation';
import { match, withheld } from '../mcp/filters';
import { object, Refusal, visible } from '../mcp/format';
import type { Row } from '../mcp/format';
import { permalink } from '../mcp/post';
import { shown } from '../mcp/stories';
import { Backoff } from './budget';
import { live } from './pages';
import type { Job } from './pages';

const EVERY = 3600;
/** Mastodon requests per account and tick. Watches still due wait for the next one. */
const CALLS = 20;
const PAGES = 3;
const PAGE = 40;
const FIRST = 86400;
// Posts from other servers can arrive late with an old date, so look back a
// little past the previous check. Stored hits make the repeat harmless.
const OVERLAP = 7200;
/** A busy tag nobody reads must not fill the database. */
const KEEP = 500;

interface Watch {
  ref: string;
  kind: 'tag' | 'query' | 'account';
  term: string;
  remote_id: string | null;
  checked_at: number | null;
}
const seconds = (row: Row) => Date.parse(createdAt(row['created_at']) ?? '') / 1000;

async function collect(get: Get, w: Watch, from: number) {
  const params: Record<string, string> = { limit: String(PAGE) };
  let path = '/api/v1/timelines/tag/' + encodeURIComponent(w.term);
  let read = get;
  if (w.kind === 'account') {
    path = '/api/v1/accounts/' + remoteId(w.remote_id) + '/statuses';
    params['exclude_reblogs'] = 'true';
  } else if (w.kind === 'query') {
    path = '/api/v2/search';
    Object.assign(params, { q: w.term, type: 'statuses', resolve: 'false' });
    read = async (...args) => object(await get(...args))['statuses'];
  }
  const rows: Row[] = [];
  for (let n = 0; n < PAGES; n++) {
    const page = await feedPage(read, path, params);
    rows.push(...page.rows);
    const last = page.rows.at(-1);
    if (!last || page.rows.length < page.limit || seconds(last) < from)
      return { rows, complete: true };
    params['max_id'] = remoteId(last['id']);
  }
  return { rows, complete: false };
}

function hit(s: Row, w: Watch, from: number, now: number, host: string, own: Set<string>) {
  const author = object(s['account']);
  const acct = author['acct'];
  const at = seconds(s);
  if (
    !(at >= from) ||
    typeof acct !== 'string' ||
    s['reblog'] ||
    !shown(s['visibility']) ||
    own.has(qualified(acct, host)) ||
    // Someone's replies to other people are conversation, not their writing.
    (w.kind === 'account' && !includePost(s, 'self', 'exclude')) ||
    match(s, 'public').hide
  )
    return null;
  const id = remoteId(s['id']);
  const uri = s['uri'];
  const held = withheld(s, 'public');
  return {
    id,
    uri: typeof uri === 'string' && uri && uri.length <= 500 ? uri : host + ':' + id,
    at: Math.min(now, Math.floor(at)),
    reply: Number(s['in_reply_to_id'] != null),
    bot: Number(author['bot'] === true),
    author: visible(qualified(acct, host), 96),
    permalink: permalink(s, host).permalink ?? null,
    cw: visible(s['spoiler_text'], 120),
    withheld: held?.withheld ?? null,
    snippet: held ? null : Array.from(visible(s['content'], 1024)).slice(0, 140).join(''),
  };
}

/** Run this account's due watches. Reads only, inside the poll's rate budgets. */
export async function runWatches(
  db: D1Database,
  j: Job,
  clock: () => number,
  host: string,
  own: Set<string>,
  read: Get,
) {
  const due = await db
    .prepare(
      'SELECT ref,kind,term,remote_id,checked_at FROM watches WHERE owner=? AND account=? AND next_at<=? ORDER BY next_at,rowid LIMIT ?',
    )
    .bind(j.owner, j.account, j.tick, CALLS)
    .all<Watch>();
  let calls = 0;
  const get: Get = (...args) => {
    calls++;
    return read(...args);
  };
  for (const w of due.results) {
    if (calls >= CALLS) break;
    // Claim first. A redelivered job skips it and a broken one cannot block the rest.
    const claim = await db
      .prepare('UPDATE watches SET next_at=? WHERE ref=? AND next_at<=?')
      .bind(j.tick + EVERY, w.ref, j.tick)
      .run();
    if (!claim.meta.changes) continue;
    const now = clock();
    const from = w.checked_at === null ? now - FIRST : w.checked_at - OVERLAP;
    try {
      const { rows, complete } = await collect(get, w, from);
      const hits = rows
        .map((s) => hit(s, w, from, now, host, own))
        .filter((h) => h !== null)
        .sort((a, b) => a.at - b.at);
      const checked = db
        .prepare('UPDATE watches SET checked_at=?,problem=? WHERE ref=?')
        .bind(now, complete ? null : 'busy', w.ref);
      if (!hits.length) {
        await checked.run();
        continue;
      }
      await db.batch([
        db
          .prepare(
            `INSERT OR IGNORE INTO watch_hits(owner,account,watch,uri,status_id,at,found_at,reply,bot,author,permalink,cw,withheld,snippet)
            SELECT ?1,?2,w.ref,h.value->>'uri',h.value->>'id',h.value->>'at',?5,h.value->>'reply',h.value->>'bot',
              h.value->>'author',h.value->>'permalink',h.value->>'cw',h.value->>'withheld',h.value->>'snippet'
            FROM json_each(?4) h JOIN watches w ON w.ref=?3 WHERE ` +
              live +
              ` AND NOT EXISTS(SELECT 1 FROM items i WHERE i.owner=?1 AND i.account=?2 AND i.status_id=h.value->>'id')
            ORDER BY h.key`,
          )
          .bind(j.owner, j.account, w.ref, JSON.stringify(hits), now),
        db
          .prepare(
            'DELETE FROM watch_hits WHERE watch=?1 AND seq<=(SELECT seq FROM watch_hits WHERE watch=?1 ORDER BY seq DESC LIMIT 1 OFFSET ?2)',
          )
          .bind(w.ref, KEEP),
        checked,
      ]);
    } catch (error) {
      if (!(error instanceof UpstreamError || error instanceof Backoff || error instanceof Refusal))
        throw error;
      const problem =
        error instanceof UpstreamError
          ? error.code
          : error instanceof Backoff
            ? error.health
            : 'bad_response';
      await db.prepare('UPDATE watches SET problem=? WHERE ref=?').bind(problem, w.ref).run();
      // Only a rate limit concerns the whole account. A slow or missing search
      // index must not mark it unhealthy, but there is no point in asking again.
      if (problem === 'rate_limited' || error instanceof Backoff) throw error;
      if (problem === 'unavailable') return;
    }
  }
}
