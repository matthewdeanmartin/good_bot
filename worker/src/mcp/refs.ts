import { fromB64, randomToken, toB64u } from '../util/b64';
import { remoteId } from './conversation';
import { object, Refusal } from './format';
export interface Ref {
  account: string;
  instance: string;
  kind: string;
  remote_id: string;
}
/** Verified owner identities for an accounts page. No profile fetches or handle matching. */
export async function selfRefs(db: D1Database, owner: string, ids: string[]) {
  const { results } = await db
    .prepare(
      `INSERT INTO mcp_refs(ref,owner,account,instance,kind,remote_id)
    SELECT value->>'ref',a.owner,a.id,a.instance,'account',a.account_id
    FROM json_each(?2) JOIN owned_accounts a ON a.id=value->>'id'
    WHERE a.owner=?1 AND a.status='active' AND a.account_id<>'' AND a.account_id NOT GLOB '*[^0-9]*'
    ON CONFLICT(owner,account,instance,kind,remote_id) DO UPDATE SET kind=excluded.kind
    RETURNING account,ref`,
    )
    .bind(owner, JSON.stringify(ids.map((id) => ({ id, ref: 'r_' + randomToken(12) }))))
    .all<{ account: string; ref: string }>();
  return new Map(results.map((row) => [row.account, row.ref]));
}
export async function saveRef(
  db: D1Database,
  owner: string,
  account: string,
  instance: string,
  kind: string,
  id: string,
) {
  const row = await db
    .prepare(
      'INSERT INTO mcp_refs(ref,owner,account,instance,kind,remote_id) VALUES(?,?,?,?,?,?) ON CONFLICT(owner,account,instance,kind,remote_id) DO UPDATE SET kind=excluded.kind RETURNING ref',
    )
    .bind('r_' + randomToken(12), owner, account, instance, kind, id)
    .first<{ ref: string }>();
  if (!row) throw new Refusal('instance_unavailable');
  return row.ref;
}
/**
 * Refs for one request. `prime` saves a whole page in a single statement, since
 * a D1 round trip per row costs more than everything else on the page.
 */
export function referencer(db: D1Database, owner: string, account: string, instance: string) {
  const cache = new Map<string, Promise<string>>();
  const reference = (kind: string, id: unknown) => {
    const remote = remoteId(id);
    const k = kind + ':' + remote;
    const saved = cache.get(k) ?? saveRef(db, owner, account, instance, kind, remote);
    cache.set(k, saved);
    return saved;
  };
  const prime = async (wanted: [kind: string, id: unknown][]) => {
    const missing = new Map<string, { ref: string; kind: string; id: string }>();
    for (const [kind, id] of wanted) {
      if (id == null) continue;
      const remote = remoteId(id);
      const k = kind + ':' + remote;
      if (!cache.has(k)) missing.set(k, { ref: 'r_' + randomToken(12), kind, id: remote });
    }
    if (missing.size < 2) return;
    const { results } = await db
      .prepare(
        `INSERT INTO mcp_refs(ref,owner,account,instance,kind,remote_id)
         SELECT value->>'ref',?1,?2,?3,value->>'kind',value->>'id' FROM json_each(?4) WHERE true
         ON CONFLICT(owner,account,instance,kind,remote_id) DO UPDATE SET kind=excluded.kind
         RETURNING ref,kind,remote_id`,
      )
      .bind(owner, account, instance, JSON.stringify([...missing.values()]))
      .all<{ ref: string; kind: string; remote_id: string }>();
    for (const row of results) cache.set(row.kind + ':' + row.remote_id, Promise.resolve(row.ref));
  };
  return { reference, prime };
}
/** Everything a rendered status refers to. */
export function statusRefs(raw: unknown): [string, unknown][] {
  const s = object(raw);
  if (!s['id']) return [];
  return [
    ['status', s['id']],
    ['status', s['in_reply_to_id']],
    ['account', s['in_reply_to_account_id']],
    ['account', object(s['account'])['id']],
    ...statusRefs(s['reblog']),
    ...statusRefs(object(s['quote'])['quoted_status']),
  ];
}
export async function loadRef(db: D1Database, owner: string, key: string, kind: string) {
  const row = await db
    .prepare(
      'SELECT account,instance,kind,remote_id FROM mcp_refs WHERE ref=? AND owner=? AND kind=?',
    )
    .bind(key, owner, kind)
    .first<Ref>();
  if (!row) throw new Refusal('not_found');
  return row;
}
export async function cursor(key: string, scope: string[], id: string, signature?: string) {
  const hmac = await crypto.subtle.importKey(
    'raw',
    fromB64(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
  const bytes = new TextEncoder().encode(JSON.stringify(['good_bot.cursor.v1', ...scope, id]));
  if (
    signature !== undefined &&
    !(await crypto.subtle.verify('HMAC', hmac, fromB64(signature), bytes))
  )
    throw new Refusal('invalid_cursor');
  return id + '.' + toB64u(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, bytes)));
}
