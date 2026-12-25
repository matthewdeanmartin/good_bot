import { sha256Hex } from '../util/b64';
import { array, object, Refusal, size } from './format';
import type { packet, Row } from './format';
import type { Reader } from './browse';
import { cursor } from './refs';
import { remoteId } from './conversation';

export const SNAPSHOT_TTL = 3600;
/** Mastodon rejects a batch lookup of more than 20 statuses. */
export const BATCH = 20;
// Position digits inside the numeric part of the cursor.
const WIDTH = 4;
// Raise when the shape of saved entries changes, so older rows read as expired.
const SHAPE = 2;
const scopeHash = (scope: string[]) => sha256Hex(JSON.stringify([SHAPE, ...scope]));

export interface Snapshot<T> {
  seq: number;
  created: number;
  entries: T[];
  coverage: Row;
}
interface Stored {
  seq: number;
  created_at: number;
  entries: string;
  coverage: string;
}
function restore<T>(row: Stored): Snapshot<T> {
  return {
    seq: row.seq,
    created: row.created_at,
    entries: JSON.parse(row.entries) as T[],
    coverage: object(JSON.parse(row.coverage)),
  };
}
const columns =
  'SELECT seq,created_at,entries,coverage FROM snapshots WHERE owner=? AND account=? AND scope=?';

export async function saveSnapshot<T>(
  r: Reader,
  scope: string[],
  entries: T[],
  coverage: Row,
): Promise<Snapshot<T>> {
  const row = await r.db
    .prepare(
      'INSERT INTO snapshots(owner,account,scope,created_at,entries,coverage) VALUES(?,?,?,?,?,?) RETURNING seq',
    )
    .bind(
      r.owner,
      r.account,
      await scopeHash(scope),
      r.now,
      JSON.stringify(entries),
      JSON.stringify(coverage),
    )
    .first<number>('seq');
  if (row === null) throw new Refusal('instance_unavailable');
  return { seq: row, created: r.now, entries, coverage };
}
/** The newest snapshot of the same request, if it is young enough to reuse. */
export async function recentSnapshot<T>(r: Reader, scope: string[], maxAge: number) {
  const row = await r.db
    .prepare(columns + ' AND created_at>? ORDER BY seq DESC LIMIT 1')
    .bind(r.owner, r.account, await scopeHash(scope), r.now - maxAge)
    .first<Stored>();
  return row && restore<T>(row);
}
/** Continue the same frozen order. The cursor is signed for this exact request. */
export async function openSnapshot<T>(r: Reader, scope: string[], token: string) {
  const [id = '', signature = ''] = token.split('.');
  await cursor(r.key, scope, id, signature);
  const row = await r.db
    .prepare(columns + ' AND seq=? AND created_at>?')
    .bind(
      r.owner,
      r.account,
      await scopeHash(scope),
      Number(id.slice(0, -WIDTH)),
      r.now - SNAPSHOT_TTL,
    )
    .first<Stored>();
  if (!row) throw new Refusal('cursor_expired');
  return { snapshot: restore<T>(row), start: Number(id.slice(-WIDTH)) };
}
export const snapshotCursor = (r: Reader, scope: string[], seq: number, position: number) =>
  cursor(r.key, scope, String(seq) + String(position).padStart(WIDTH, '0'));

/** One request for up to 20 posts. Deleted or newly hidden posts are simply absent. */
export async function fetchStatuses(r: Reader, ids: string[], known = new Map<string, Row>()) {
  const found = new Map<string, Row>();
  const params = new URLSearchParams();
  for (const id of new Set(ids)) {
    const row = known.get(id);
    if (row) found.set(id, row);
    else params.append('id[]', id);
  }
  if (params.has('id[]'))
    for (const raw of array(await r.get('/api/v1/statuses', params))) {
      const row = object(raw);
      found.set(remoteId(row['id']), row);
    }
  return found;
}

export interface PageOptions<T> {
  ids: (entry: T) => string[];
  render: (entry: T, found: Map<string, Row>) => Promise<Row | null>;
  coverage: (delivered: number) => Row;
  known?: Map<string, Row> | undefined;
  limit: number;
  budget: number;
  pack: typeof packet;
  /** Entries from this index on never share a page with the ones before it. */
  barrier?: number;
}
export async function snapshotPage<T>(
  r: Reader,
  scope: string[],
  snapshot: Snapshot<T>,
  start: number | null,
  o: PageOptions<T>,
) {
  const { entries, seq } = snapshot;
  const barrier = o.barrier ?? entries.length;
  const first = start ?? 0;
  // A continuation may open on the far side of the barrier. Page one may not,
  // even when that leaves page one empty.
  const end = start === null || first < barrier ? barrier : entries.length;
  const window = entries.slice(first, Math.min(end, first + o.limit));
  const found = await fetchStatuses(r, window.flatMap(o.ids), o.known);
  await r.prime([...found.keys()].map((id) => ['status', id]));
  const reserve = '0'.repeat(84);
  const rows: Row[] = [];
  let at = first;
  for (const entry of window) {
    const row = await o.render(entry, found);
    if (row) {
      if (size(o.pack([...rows, row], true, reserve, undefined, o.coverage(at + 1))) > o.budget) {
        if (!rows.length) throw new Refusal('row_too_large');
        break;
      }
      rows.push(row);
    }
    at++;
  }
  const next = at < entries.length ? await snapshotCursor(r, scope, seq, at) : undefined;
  return o.pack(rows, !!next, next, undefined, o.coverage(at));
}
