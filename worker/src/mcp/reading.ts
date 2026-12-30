import { UpstreamError } from '../mastodon/client';
import { position } from './browse';
import { createdAt, includePost, replyKind } from './conversation';
import { match, withheld } from './filters';
import { fenced, packet, Refusal, single, size } from './format';
import type { Row } from './format';
import { permalink } from './post';
import { identity, refresh } from './reading-sync';
import type { ReadingAccount } from './reading-sync';
import { conversations, DAY } from './replies';
import { cursor } from './refs';
import { fetchStatuses } from './snapshot';
import { shown } from './stories';

interface Entry {
  account: string;
  status_id: string;
  uri: string;
  person: string;
  peer: string;
  at: number;
  last_reply: number;
  sent: number;
  received: number;
}
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

// For catch-up one item represents the person's developments through that time.
// For my_posts each individual URI needs its own receipt, even on a busy thread.
async function acknowledge(r: ReadingAccount, source: string, seq: number) {
  const entries = await r.db
    .prepare(
      `SELECT entries FROM reading_pages WHERE owner=? AND reader=?
    AND source=? AND seq=? AND issued>=?`,
    )
    .bind(r.owner, r.grant, source, seq, r.now - 7 * DAY)
    .first<string>('entries');
  if (!entries) throw new Refusal('cursor_expired');
  await r.db
    .prepare(
      `INSERT INTO reading_seen(owner,reader,source,uri,at)
    SELECT ?1,?2,?3,value->>'key',value->>'at' FROM json_each(?4) WHERE true
    ON CONFLICT(owner,reader,source,uri) DO UPDATE SET at=max(at,excluded.at)`,
    )
    .bind(r.owner, r.grant, source, entries)
    .run();
}

async function unread(r: ReadingAccount, source: string, accounts: string[]) {
  const friends = source === 'catch_up';
  const key = friends ? 'p.person' : 'p.uri';
  const joins = friends
    ? `JOIN contacts c USING(owner,account,peer)
    JOIN reading_peers m USING(owner,account,peer)`
    : '';
  const fields = friends
    ? `,max(c.last_reply) OVER (PARTITION BY p.person) last_reply,c.sent,c.received`
    : '';
  const where = friends
    ? ' AND m.mutual=1 AND m.checked>?7 AND p.at>coalesce(s.at,-1)'
    : ' AND s.uri IS NULL';
  const { results } = await r.db
    .prepare(
      `WITH contacts AS (` +
        conversations +
        `), ranked AS (
    SELECT p.*,row_number() OVER (PARTITION BY ` +
        key +
        ` ORDER BY p.at DESC,p.seq DESC) AS pick` +
        fields +
        `
    FROM reading_posts p ` +
        joins +
        `
    LEFT JOIN reading_seen s ON s.owner=p.owner AND s.source=p.source AND s.reader=?3 AND s.uri=` +
        key +
        `
    WHERE p.owner=?1 AND p.source=?4 AND p.account IN (SELECT value FROM json_each(?5)) AND p.at>=?6` +
        where +
        `)
    SELECT * FROM ranked WHERE pick=1 ORDER BY at DESC,seq DESC LIMIT 11`,
    )
    .bind(
      r.owner,
      r.now - 90 * DAY,
      r.grant,
      source,
      JSON.stringify(accounts),
      r.now - 30 * DAY,
      ...(friends ? [r.now - 7 * DAY] : []),
    )
    .all<Entry>();
  return results;
}

async function render(r: ReadingAccount, entry: Entry, s: Row, friends: boolean) {
  const p = identity(s, r);
  if (
    p?.uri !== entry.uri ||
    p.peer !== entry.peer ||
    p.person !== entry.person ||
    !shown(s['visibility']) ||
    !includePost(s, 'self', 'exclude') ||
    match(s, 'account').hide ||
    (friends && match(s, 'home').hide)
  )
    return null;
  const held = withheld(s, 'account', friends ? match(s, 'home').titles : []);
  return {
    via: r.via,
    instance: r.instance,
    author: fenced(p.person, 128),
    author_ref: await r.reference('account', p.peer),
    ref: await r.reference('status', p.id),
    created_at: createdAt(s['created_at']),
    reply_kind: replyKind(s),
    ...(s['in_reply_to_id']
      ? { parent_ref: await r.reference('status', s['in_reply_to_id']) }
      : {}),
    visibility: s['visibility'],
    ...permalink(s, r.instance),
    ...(held ?? { text: fenced(s['content'], 480) }),
    ...(held ? { cw: fenced(s['spoiler_text'], 100) } : {}),
    ...(friends
      ? {
          last_interaction: iso(entry.last_reply),
          replies_sent: entry.sent,
          replies_received: entry.received,
        }
      : {}),
  };
}

export async function reading(
  readers: ReadingAccount[],
  own: Set<string>,
  source: string,
  via: string | undefined,
  token: string | undefined,
  ack: string | undefined,
  brief: boolean,
  skipped: number,
) {
  const r = readers[0];
  if (!r) throw new Refusal('insufficient_scope');
  const scope = [r.owner, r.grant, 'reading', source, via ?? ''];
  const friends = source === 'catch_up';
  const pack = brief ? (single as typeof packet) : packet;
  if (ack || token) {
    await acknowledge(r, source, await position(r.key, scope, ack ?? token));
    if (ack) return pack([], false, undefined, undefined, { acknowledged: true });
  }
  const gaps = new Set<string>();
  if (skipped) gaps.add('insufficient_scope');
  // Only a fresh read collects. Following the cursor just drains the queue.
  if (!token) {
    for (let i = 0; i < readers.length; i += 3) {
      const results = await Promise.all(
        readers.slice(i, i + 3).map((a) => refresh(a, friends, own)),
      );
      for (const gap of results.flat()) gaps.add(gap);
    }
  }
  const accounts = new Map(readers.map((a) => [a.account, a]));
  const entries = await unread(r, source, [...accounts.keys()]);
  const rows: Row[] = [];
  const receipt = [];
  const loaded = new Set<string>();
  const coverage: Row = { accounts: accounts.size, gaps: [], has_more: false };
  const placeholder = '0'.repeat(84);
  let more = entries.length > 10;
  for (const e of entries.slice(0, 10)) {
    const a = accounts.get(e.account);
    if (!a) throw new Refusal('forbidden_by_policy');
    if (!loaded.has(e.account)) {
      loaded.add(e.account);
      const ids = entries
        .slice(0, 10)
        .filter((v) => v.account === e.account)
        .map((v) => v.status_id);
      try {
        a.known = await fetchStatuses(a, ids, a.known);
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        gaps.add('unavailable');
        a.known.clear();
      }
    }
    const s = a.known.get(e.status_id);
    const row = s && (await render(a, e, s, friends));
    if (!row) {
      if (!gaps.has('unavailable'))
        await a.db
          .prepare('DELETE FROM reading_posts WHERE owner=? AND account=? AND source=? AND uri=?')
          .bind(a.owner, a.account, source, e.uri)
          .run();
      continue;
    }
    const reserve = { ...coverage, ack: placeholder, gaps: [...gaps, 'unavailable'] };
    if (size(pack([...rows, row], true, placeholder, undefined, reserve)) > 4096) {
      if (!rows.length) throw new Refusal('row_too_large');
      more = true;
      break;
    }
    rows.push(row);
    receipt.push({ key: friends ? e.person : e.uri, at: e.at });
  }
  let next;
  if (receipt.length) {
    const seq = await r.db
      .prepare(
        `INSERT INTO reading_pages(owner,reader,source,entries,issued)
      VALUES(?,?,?,?,?) RETURNING seq`,
      )
      .bind(r.owner, r.grant, source, JSON.stringify(receipt), r.now)
      .first<number>('seq');
    const id = await cursor(r.key, scope, String(seq));
    coverage['ack'] = id;
    if (more) next = id;
  }
  coverage['gaps'] = [...gaps];
  coverage['has_more'] = more;
  return pack(rows, more, next, undefined, coverage);
}
