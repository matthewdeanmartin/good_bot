import { fromB64, randomToken, toB64u } from '../util/b64';
import { Refusal } from './format';
export interface Ref {
  account: string;
  instance: string;
  kind: string;
  remote_id: string;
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
