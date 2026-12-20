import { createdAt, remoteId } from './conversation';
import { array, object, Refusal, packet, size } from './format';
import type { Row } from './format';
import { cursor, loadRef } from './refs';

export type Get = (
  path: string,
  params?: Record<string, string> | URLSearchParams,
  headers?: (h: Headers) => void,
) => Promise<unknown>;
export interface WindowArgs {
  since?: string | undefined;
  until?: string | undefined;
}
export function inWindow(value: unknown, w: WindowArgs) {
  if (!w.since && !w.until) return true;
  const time = createdAt(object(value)['created_at']);
  return (
    !!time &&
    (!w.since || Date.parse(time) >= Date.parse(w.since)) &&
    (!w.until || Date.parse(time) < Date.parse(w.until))
  );
}
export function windowScope(scope: string[], w: WindowArgs) {
  return w.since || w.until ? [...scope, w.since ?? '', w.until ?? ''] : scope;
}
export async function position(key: string, scope: string[], token?: string) {
  if (!token) return 0;
  const [id = '', signature = ''] = token.split('.');
  await cursor(key, scope, id, signature);
  return Number(id);
}
export interface Reader {
  get: Get;
  db: D1Database;
  owner: string;
  account: string;
  instance: string;
  via: string;
  reference: (kind: string, id: unknown) => Promise<string>;
  key: string;
  grant: string;
}
export async function resolve(r: Reader, ref: string, kind: string) {
  const bound = await loadRef(r.db, r.owner, ref, kind);
  if (bound.account !== r.account || bound.instance !== r.instance)
    throw new Refusal('forbidden_by_policy');
  return bound.remote_id;
}
export async function feedPath(r: Reader, source: string, params: Record<string, string>) {
  if (source === 'home') return '/api/v1/timelines/home';
  if (source === 'bookmarks') return '/api/v1/bookmarks';
  if (source === 'local') {
    params['local'] = 'true';
    return '/api/v1/timelines/public';
  }
  if (/^tag:[\p{L}\p{N}_]+$/u.test(source))
    return '/api/v1/timelines/tag/' + encodeURIComponent(source.slice(4));
  if (source.startsWith('account:'))
    return '/api/v1/accounts/' + (await resolve(r, source.slice(8), 'account')) + '/statuses';
  if (source.startsWith('list:') && source.length > 5) {
    const list = array(await r.get('/api/v1/lists')).find(
      (v) => object(v)['title'] === source.slice(5),
    );
    if (!list) throw new Refusal('not_found');
    return '/api/v1/timelines/list/' + remoteId(object(list)['id']);
  }
  throw new Refusal('invalid_arguments');
}
export function pageLink(headers: Headers) {
  const target = /<([^>]+)>;\s*rel="next"/i.exec(headers.get('Link') ?? '')?.[1];
  if (!target || !URL.canParse(target)) return '';
  const id = new URL(target).searchParams.get('max_id') ?? '';
  return /^\d{1,40}$/.test(id) ? id : '';
}
export async function batchPage<T>(
  r: Reader,
  scope: string[],
  entries: T[],
  start: number,
  render: (v: T) => Promise<Row | null>,
  coverage: Row,
  limit = 10,
) {
  const rows: Row[] = [];
  let next: string | undefined;
  for (const [i, entry] of entries.entries()) {
    if (i < start) continue;
    if (rows.length >= limit || i - start >= 12) {
      next = await cursor(r.key, scope, String(i));
      break;
    }
    const row = await render(entry);
    if (!row) continue;
    if (size(packet([...rows, row], true, '0'.repeat(84), undefined, coverage)) > 4096) {
      if (!rows.length) throw new Refusal('row_too_large');
      next = await cursor(r.key, scope, String(i));
      break;
    }
    rows.push(row);
  }
  return packet(rows, !!next, next, undefined, coverage);
}
