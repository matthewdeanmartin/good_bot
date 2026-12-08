import { randomToken } from '../util/b64';
import { Refusal, size } from './format';
import type { Row } from './format';

export function result<T extends Row>(structuredContent: T) {
  return {
    structuredContent,
    content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }],
  };
}

interface Counts {
  account: string;
  via: string;
  needs_you: number;
  routine: number;
  noise: number;
  hostile_candidate: number;
  favourites: number;
  boosts: number;
  followers: number;
  backlog: number;
}
interface Candidate {
  account: string;
  via: string;
  ref: string;
  kind: string;
  bucket: string;
  cw: string | null;
  snippet: string | null;
  visibility: string | null;
  sender_id: string | null;
  review: string | null;
  count: number;
}
interface Packet {
  omitted: number;
  id: string;
  wake: string;
  more: number;
  closed_at: number | null;
  created_at: number;
}
const countsSql = `SELECT a.id account,a.label via,
 coalesce(sum(i.count) FILTER(WHERE i.bucket='needs_you'),0) needs_you,
 coalesce(sum(i.count) FILTER(WHERE i.bucket='routine'),0) routine,
 coalesce(sum(i.count) FILTER(WHERE i.bucket='noise'),0) noise,
 coalesce(sum(i.count) FILTER(WHERE i.bucket='hostile_candidate'),0) hostile_candidate,
 coalesce(sum(i.count) FILTER(WHERE i.kind='favourite'),0) favourites,
 coalesce(sum(i.count) FILTER(WHERE i.kind='reblog'),0) boosts,
 count(i.ref) FILTER(WHERE i.kind='follow') followers,
 EXISTS(SELECT 1 FROM cursors WHERE owner=a.owner AND account=a.id AND backlog=1) backlog
 FROM owned_accounts a LEFT JOIN items i ON i.owner=a.owner AND i.account=a.id AND i.acked_at IS NULL
 WHERE a.owner=?1 AND a.status='active' GROUP BY a.id
 HAVING count(i.ref)>0 OR backlog OR (SELECT count(*) FROM owned_accounts WHERE owner=?1 AND status='active')<=40
 ORDER BY a.label`;
const candidatesSql = `SELECT i.account,a.label via,i.ref,i.kind,i.bucket,i.cw,i.snippet,i.visibility,i.sender_id,i.review,i.count
 FROM items i JOIN owned_accounts a ON a.id=i.account AND a.owner=i.owner AND a.status='active'
 WHERE i.owner=? AND i.acked_at IS NULL ORDER BY CASE i.bucket WHEN 'needs_you' THEN 0 WHEN 'hostile_candidate' THEN 1
 WHEN 'routine' THEN 2 ELSE 3 END,i.received_at DESC,i.ref LIMIT 11`;

function render(
  id: string,
  counts: Row[],
  rows: Row[],
  more: boolean,
  wake: string,
  omitted: number,
  offset = counts.length,
) {
  return result({
    packet_id: id,
    accounts: counts,
    items: rows,
    proposal_results: [],
    watch_hits: [],
    memory_brief: [],
    next_wake_hint: wake,
    ...(omitted ? { omitted_accounts: omitted, account_continuation: { packet: id, offset } } : {}),
    ...(more ? { continuation: { ack: id } } : {}),
  });
}
function summary(c: Counts) {
  const { account, via, ...values } = c;
  return {
    account,
    projection: { via, ...Object.fromEntries(Object.entries(values).filter(([, n]) => n > 0)) },
  };
}
function project(i: Candidate): Row {
  return {
    via: i.via,
    bucket: i.bucket,
    kind: i.kind,
    ref: i.ref,
    sender: i.sender_id,
    cw: { untrusted: i.cw ?? '' },
    ...(i.kind === 'dm' || i.visibility === 'direct'
      ? {}
      : { snippet: { untrusted: i.snippet ?? '' } }),
    ...(i.kind === 'follow' ? { review_reasons: i.review?.split(',').filter(Boolean) ?? [] } : {}),
    ...(i.count > 1 ? { count: i.count } : {}),
  };
}

async function acknowledge(db: D1Database, owner: string, id: string, now: number) {
  const row = await db
    .prepare('SELECT closed_at FROM shift_packets WHERE owner=? AND id=? AND created_at>?')
    .bind(owner, id, now - 7 * 86400)
    .first<{ closed_at: number | null }>();
  if (!row) throw new Refusal('invalid_packet');
  if (row.closed_at !== null) return;
  // UPDATE FROM sees the original count in every assignment. A later reaction
  // in the same polling tick stays pending, even if this ack is retried.
  await db.batch([
    db
      .prepare(
        `UPDATE items AS i SET acked_at=CASE WHEN i.count=r.quantity THEN ?3 END,
      acked_shift=CASE WHEN i.count=r.quantity THEN ?2 END,
      count=CASE WHEN i.count>r.quantity THEN i.count-r.quantity ELSE i.count END
      FROM shift_rows r JOIN shift_packets p ON p.id=r.packet
      WHERE i.owner=?1 AND p.owner=?1 AND p.id=?2 AND p.closed_at IS NULL AND i.acked_at IS NULL
      AND i.ref=r.ref AND i.account=r.account`,
      )
      .bind(owner, id, now),
    db
      .prepare('UPDATE shift_packets SET closed_at=? WHERE owner=? AND id=? AND closed_at IS NULL')
      .bind(now, owner, id),
  ]);
}
async function replay(db: D1Database, p: Packet, owner: string) {
  const [accounts, items] = (await db.batch([
    db
      .prepare(
        `SELECT s.counts,s.ordinal FROM shift_accounts s JOIN owned_accounts a ON a.id=s.account
      WHERE s.packet=? AND a.owner=? AND a.status='active' AND s.shown=1 ORDER BY s.ordinal`,
      )
      .bind(p.id, owner),
    db
      .prepare(
        `SELECT r.projection FROM shift_rows r JOIN owned_accounts a ON a.id=r.account
      WHERE r.packet=? AND a.owner=? AND a.status='active' ORDER BY r.ordinal`,
      )
      .bind(p.id, owner),
  ])) as [D1Result<{ counts: string; ordinal: number }>, D1Result<{ projection: string }>];
  return render(
    p.id,
    accounts.results.map((a) => JSON.parse(a.counts) as Row),
    items.results.map((a) => JSON.parse(a.projection) as Row),
    !!p.more,
    p.wake,
    p.omitted,
    (accounts.results.at(-1)?.ordinal ?? -1) + 1,
  );
}
export async function accountPage(
  db: D1Database,
  owner: string,
  now: number,
  page: { packet: string; offset: number },
) {
  const packet = await db
    .prepare(
      'SELECT * FROM shift_packets WHERE id=? AND owner=? AND closed_at IS NULL AND created_at>?',
    )
    .bind(page.packet, owner, now - 7 * 86400)
    .first<Packet>();
  if (!packet) throw new Refusal('invalid_packet');
  const { results } = await db
    .prepare(
      `SELECT s.counts,s.ordinal FROM shift_accounts s JOIN owned_accounts a ON a.id=s.account
    WHERE s.packet=? AND s.ordinal>=? AND a.owner=? AND a.status='active' ORDER BY s.ordinal`,
    )
    .bind(page.packet, page.offset, owner)
    .all<{ counts: string; ordinal: number }>();
  const lines: Row[] = [];
  for (const row of results) {
    const line = JSON.parse(row.counts) as Row;
    if (
      size(
        render(
          packet.id,
          [...lines, line],
          [],
          !!packet.more,
          packet.wake,
          results.length,
          row.ordinal + 1,
        ),
      ) > 8192
    )
      return render(
        packet.id,
        lines,
        [],
        !!packet.more,
        packet.wake,
        results.length - lines.length,
        row.ordinal,
      );
    lines.push(line);
  }
  return render(packet.id, lines, [], !!packet.more, packet.wake, 0);
}
export async function shift(db: D1Database, owner: string, now: number, previous?: string) {
  if (previous) await acknowledge(db, owner, previous, now);
  for (let attempt = 0; attempt < 4; attempt++) {
    const [state, totals, candidates, version] = (await db.batch([
      db.prepare('SELECT * FROM shift_packets WHERE owner=? AND closed_at IS NULL').bind(owner),
      db.prepare(countsSql).bind(owner),
      db.prepare(candidatesSql).bind(owner),
      db
        .prepare('SELECT coalesce(max(rowid),0) revision FROM shift_packets WHERE owner=?')
        .bind(owner),
    ])) as [
      D1Result<Packet>,
      D1Result<Counts>,
      D1Result<Candidate>,
      D1Result<{ revision: number }>,
    ];
    const p = state.results[0];
    const accounts = totals.results;
    const pending = candidates.results;
    const revision = version.results[0] as { revision: number };
    if (p) {
      const saved = await replay(db, p, owner);
      if (
        p.created_at > now - 7 * 86400 &&
        (saved.structuredContent.items.length || (!pending.length && p.created_at > now - 900))
      )
        return saved;
      // An expired or empty packet may be retired without acknowledging anything.
      await db
        .prepare(
          'UPDATE shift_packets SET closed_at=? WHERE owner=? AND id=? AND closed_at IS NULL',
        )
        .bind(now, owner, p.id)
        .run();
      continue;
    }
    const id = 'p_' + randomToken(12);
    const needs = accounts.reduce((n, a) => n + a.needs_you, 0);
    const wake = accounts.some((a) => a.backlog)
      ? 'next: 1h'
      : needs >= 5
        ? 'next: 2h'
        : needs
          ? 'next: 6h'
          : 'next: 24h';
    const lines: ReturnType<typeof summary>[] = [];
    const selected: { account: string; ref: string; quantity: number; projection: Row }[] = [];
    const fits = (cs: Row[], rs: Row[]) =>
      size(render(id, cs, rs, true, wake, accounts.length)) <= 8192;
    // Reserve room for the highest-ranked item so every acknowledgement advances.
    const first = pending[0] ? [project(pending[0])] : [];
    for (const a of accounts) {
      const line = summary(a);
      if (!fits([...lines.map((l) => l.projection), line.projection], first)) break;
      lines.push(line);
    }
    for (const i of pending.slice(0, 10)) {
      const projection = project(i);
      if (
        !fits(
          lines.map((l) => l.projection),
          [...selected.map((r) => r.projection), projection],
        )
      )
        break;
      selected.push({ account: i.account, ref: i.ref, quantity: i.count, projection });
    }
    const more = pending.length > selected.length;
    const omitted = accounts.length - lines.length;
    // Competing builders use the same snapshot revision. Only the winning
    // insert gets child rows; the others reread its open packet.
    const inserted = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO shift_packets(id,owner,created_at,wake,more,omitted)
        SELECT ?1,?2,?3,?4,?5,?6 WHERE (SELECT coalesce(max(rowid),0) FROM shift_packets WHERE owner=?2)=?7`,
        )
        .bind(id, owner, now, wake, Number(more), omitted, revision.revision),
      db
        .prepare(
          `INSERT INTO shift_accounts(packet,account,label,counts,ordinal,shown) SELECT ?1,a.id,a.label,j.value->'projection',j.key,j.key<?4
        FROM json_each(?2) j JOIN owned_accounts a ON a.id=j.value->>'account' AND a.owner=?3 AND a.status='active'
        WHERE EXISTS(SELECT 1 FROM shift_packets WHERE id=?1)`,
        )
        .bind(id, JSON.stringify(accounts.map(summary)), owner, lines.length),
      db
        .prepare(
          `INSERT INTO shift_rows(packet,account,ref,quantity,ordinal,projection) SELECT ?1,a.id,i.ref,j.value->>'quantity',j.key,j.value->'projection'
        FROM json_each(?2) j JOIN items i ON i.ref=j.value->>'ref' AND i.acked_at IS NULL
        JOIN owned_accounts a ON a.id=i.account AND a.owner=?3 AND a.status='active'
        WHERE EXISTS(SELECT 1 FROM shift_packets WHERE id=?1)`,
        )
        .bind(id, JSON.stringify(selected), owner),
    ]);
    if (inserted[0]?.meta.changes)
      return replay(
        db,
        { id, more: Number(more), wake, omitted, created_at: now, closed_at: null },
        owner,
      );
  }
  throw new Refusal('shift_busy');
}
