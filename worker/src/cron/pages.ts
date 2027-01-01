import { audit } from '../audit';
import { UpstreamError } from '../mastodon/client';
import { object } from '../mcp/format';
import { insertReplies, replyEvent } from '../mcp/replies';
import { randomToken } from '../util/b64';
import { ACCT } from '../util/handle';
import { historyRules, id, project, RULE_VERSION } from './triage';
import type { Stream } from './triage';

export interface Job {
  owner: string;
  account: string;
  tick: number;
}
export interface Cursor {
  position: string;
  revision: number;
  tick: number;
  pages: number;
  backlog: number;
  page_size: number;
  grow_after: number;
}
/** Expects ?1 owner and ?2 account. */
export const live =
  "EXISTS (SELECT 1 FROM owned_accounts a WHERE a.owner=?1 AND a.id=?2 AND a.status='active') AND NOT EXISTS (SELECT 1 FROM owner_control WHERE owner=?1 AND paused=1)";
export async function loadCursor(db: D1Database, j: Job, stream: Stream) {
  await db
    .prepare('INSERT OR IGNORE INTO cursors(owner,account,stream) SELECT ?1,?2,?3 WHERE ' + live)
    .bind(j.owner, j.account, stream)
    .run();
  return db
    .prepare(
      'SELECT position,revision,tick,pages,backlog,page_size,grow_after FROM cursors WHERE owner=?1 AND account=?2 AND stream=?3 AND ' +
        live,
    )
    .bind(j.owner, j.account, stream)
    .first<Cursor>();
}
function newer(a: string, b: string) {
  return a.length > b.length || (a.length === b.length && a > b);
}
export async function commitPage(
  db: D1Database,
  j: Job,
  stream: Stream,
  previous: Cursor,
  raw: unknown,
  link: string,
  ownedId: string,
  now: number,
  pageSize = previous.page_size,
  nextSize = pageSize,
) {
  if (!Array.isArray(raw) || raw.length > pageSize) throw new UpstreamError('bad_response');
  const entries: unknown[] = raw;
  let position = previous.position;
  const seen = new Set<string>();
  const items = [];
  const touches = [];
  const replies = [];

  for (const entry of [...entries].reverse()) {
    const remote = id(object(entry)['id']);
    if (seen.has(remote)) continue;
    seen.add(remote);
    if (stream === 'notifications') {
      if (!newer(remote, previous.position)) continue;
      if (newer(remote, position)) position = remote;
    }
    const item = project(entry, stream, ownedId, j.tick, now);
    if (!item) continue;
    items.push({ ...item, ref: 'i_' + randomToken(12) });
    // Reaction summaries discard sender identity. Capture only the outer
    // actor here, under the same revision guard as the page commit.
    if (stream === 'notifications' && item.visibility !== 'direct') {
      replies.push(...replyEvent(object(entry), ownedId, now, true));
      const actor = object(object(entry)['account']);
      const handle = actor['acct'];
      const strength =
        ['favourite', 'reblog', 'follow_request', 'follow', 'mention', 'reply'].indexOf(item.kind) +
        1;
      if (
        strength &&
        Number.isFinite(Date.parse(String(object(entry)['created_at']))) &&
        item.received >= now - 90 * 86400 &&
        actor['id'] !== ownedId &&
        typeof handle === 'string' &&
        ACCT.test(handle) &&
        handle.length <= 260
      )
        touches.push({
          id: actor['id'],
          handle: handle.toLowerCase(),
          kind: item.kind,
          at: item.received,
          strength,
        });
    }
  }
  if (stream === 'conversations' && entries.length) {
    // Conversation IDs identify threads. The API's pagination key is separate.
    const href = /<([^>]+)>\s*;\s*rel=(?:"prev"|prev)(?=\s*[,;]|\s*$)/i.exec(link)?.[1];
    const next = href && URL.canParse(href) && new URL(href).searchParams.get('min_id');
    if (!next || !/^[1-9]\d{0,39}$/.test(next) || !newer(next, previous.position))
      throw new UpstreamError('bad_response', undefined, 'invalid_cursor');
    position = next;
  }
  const more = entries.length === pageSize;
  if (more && position === previous.position) throw new UpstreamError('bad_response');
  const guard = 'owner=?1 AND account=?2 AND stream=?3 AND revision=?4 AND ' + live;
  const match = [j.owner, j.account, stream, previous.revision];
  const reduced = pageSize < previous.page_size;
  const growAfter = reduced ? now + 86400 : previous.grow_after;
  const result = await db.batch([
    db
      .prepare(
        `INSERT INTO items(owner,account,event_key,ref,bucket,kind,sender_id,status_id,visibility,cw,snippet,body,received_at,count,rule_version,parent_id,review)
      SELECT ?1,?2,value->>'key',value->>'ref',value->>'bucket',value->>'kind',value->>'sender',value->>'status',
      value->>'visibility',value->>'cw',value->>'snippet',value->>'body',value->>'received',1,?6,value->>'parent',value->>'review' FROM json_each(?5)
      WHERE EXISTS (SELECT 1 FROM cursors WHERE ` +
          guard +
          `)
      ON CONFLICT(owner,account,event_key) DO UPDATE SET
        count=CASE WHEN items.acked_at IS NULL THEN items.count+1 ELSE 1 END, acked_at=NULL, acked_shift=NULL
        WHERE items.kind IN ('favourite','reblog')`,
      )
      .bind(...match, JSON.stringify(items), RULE_VERSION),
    db
      .prepare(historyRules)
      .bind(j.owner, j.account, JSON.stringify(items.map((item) => item.ref))),
    db
      .prepare(
        `INSERT INTO follow_candidates(owner,account,remote_id,handle,kind,last_touch,strength)
      SELECT ?1,?2,value->>'id',value->>'handle',value->>'kind',value->>'at',value->>'strength'
      FROM json_each(?5) WHERE EXISTS(SELECT 1 FROM cursors WHERE ` +
          guard +
          `)
      AND EXISTS(SELECT 1 FROM owned_accounts WHERE owner=?1 AND id=?2 AND discovery=1)
      ON CONFLICT(owner,account,remote_id) DO UPDATE SET
      touches=touches+1, last_touch=max(last_touch,excluded.last_touch),handle=excluded.handle,
      screening=NULL,checked=NULL,metrics=NULL,score=0,revision=revision+1,
      kind=CASE WHEN excluded.last_touch>last_touch OR (excluded.last_touch=last_touch AND excluded.strength>=strength) THEN excluded.kind ELSE kind END,
      strength=CASE WHEN excluded.last_touch>last_touch THEN excluded.strength WHEN excluded.last_touch=last_touch THEN max(strength,excluded.strength) ELSE strength END,
      eligible_at=CASE WHEN eligible_at IS NULL AND verdict IN ('wait','skip')
        AND excluded.strength>=4 AND excluded.last_touch>reviewed_at
        THEN reviewed_at+CASE verdict WHEN 'wait' THEN 604800 ELSE 2592000 END
        ELSE eligible_at END`,
      )
      .bind(...match, JSON.stringify(touches)),
    db
      .prepare(
        insertReplies +
          ' WHERE EXISTS(SELECT 1 FROM cursors WHERE owner=?1 AND account=?2 AND stream=?4 AND revision=?5 AND ' +
          live +
          ')',
      )
      .bind(j.owner, j.account, JSON.stringify(replies), stream, previous.revision),
    db
      .prepare(
        'UPDATE cursors SET position=?5,revision=revision+1,pages=CASE WHEN tick=?6 THEN pages+1 ELSE 1 END,tick=?6,backlog=?7,page_size=?8,grow_after=?9 WHERE ' +
          guard,
      )
      .bind(...match, position, j.tick, Number(more), nextSize, growAfter),
  ]);
  if (!result.at(-1)?.meta.changes) return false;
  if (reduced)
    await audit(db, now, {
      owner: j.owner,
      actor: 'cron',
      action: 'poll.' + stream,
      target: j.account,
      outcome: 'ok',
      detail:
        'resized:' +
        String(previous.page_size) +
        ':' +
        String(pageSize) +
        ':' +
        String(entries.length),
    });
  return more;
}
