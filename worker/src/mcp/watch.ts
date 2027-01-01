import { z } from 'zod';
import { audit } from '../audit';
import { mastodonRead } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { credentials, defaultAccount, listAccounts } from '../owner/accounts';
import { readOwnerConfig } from '../owner/config';
import type { Deps } from '../owner/routes';
import { position, resolve } from './browse';
import type { Reader, WindowArgs } from './browse';
import { fenced, object, packet, Refusal, size } from './format';
import type { Row } from './format';
import { qualified, remoteId } from './conversation';
import { cursor, loadRef, saveRef } from './refs';
import { fetchStatuses } from './snapshot';
import { TYPED_HANDLE } from '../util/handle';

export const HIT_TTL = 30 * 86400;
export const MAX_WATCHES = 50;
const refPattern = /^r_[A-Za-z0-9_-]{16}$/;
export const watchSchema = z.strictObject({
  action: z.enum(['list', 'add', 'remove']),
  kind: z.enum(['tag', 'query', 'account']).optional(),
  value: z.string().trim().min(1).max(160).optional(),
  via: z.string().min(1).max(32).optional(),
  note: z.string().trim().min(1).max(140).optional(),
  ref: z.string().regex(refPattern).optional(),
  cursor: z.string().max(84).optional(),
});

interface Watch {
  ref: string;
  via: string;
  kind: string;
  term: string;
  note: string | null;
  checked_at: number | null;
  problem: string | null;
  hits: number;
  pending: number;
}
/** What the results cannot be trusted to include. */
export const gaps = (w: { kind: string; problem: string | null }) => [
  ...(w.kind === 'query' ? ['indexed_posts_only'] : []),
  ...(w.problem ? [w.problem] : []),
];
const iso = (at: number) => new Date(at * 1000).toISOString();
const project = (w: Watch): Row => ({
  ref: w.ref,
  via: w.via,
  kind: w.kind,
  value: fenced(w.term, 160),
  ...(w.note ? { note: fenced(w.note, 160) } : {}),
  checked_at: w.checked_at === null ? null : iso(w.checked_at),
  hits: w.hits,
  pending: w.pending,
  gaps: gaps(w),
});
const watchesSql = `SELECT w.ref,a.label via,w.kind,w.term,w.note,w.checked_at,w.problem,
  (SELECT count(*) FROM watch_hits h WHERE h.watch=w.ref) hits,
  (SELECT count(*) FROM watch_hits h WHERE h.watch=w.ref AND h.acked_at IS NULL) pending
  FROM watches w JOIN owned_accounts a ON a.id=w.account AND a.owner=w.owner AND a.status='active'
  WHERE w.owner=?1`;

export async function watchTool(
  env: Env,
  deps: Deps,
  owner: string,
  grant: string,
  input: unknown,
) {
  const parsed = watchSchema.safeParse(input);
  if (!parsed.success) throw new Refusal('invalid_arguments');
  const { action, kind, value, via, note, ref, cursor: token } = parsed.data;
  if (
    (action === 'add') !== (kind !== undefined && value !== undefined) ||
    (action !== 'add' && (kind ?? value ?? note) !== undefined) ||
    (action === 'remove') !== (ref !== undefined) ||
    (action === 'remove' && via !== undefined) ||
    (token !== undefined && (action !== 'list' || !/^\d{1,4}\.[A-Za-z0-9_-]{43}$/.test(token)))
  )
    throw new Refusal('invalid_arguments');
  const db = env.DB,
    now = deps.now();
  const record = (done: string, target: string) =>
    audit(db, now, { owner, actor: 'mcp:secretary', action: done, target, outcome: 'ok' });
  if (action === 'remove') {
    const gone = await db
      .prepare('DELETE FROM watches WHERE owner=? AND ref=?')
      .bind(owner, ref ?? '')
      .run();
    if (!gone.meta.changes) throw new Refusal('not_found');
    await record('watch.remove', ref ?? '');
    return packet([{ ref, removed: true }]);
  }
  const accounts = await listAccounts(db, owner);
  if (action === 'list') {
    if (via && !accounts.some((a) => a.label === via && a.status === 'active'))
      throw new Refusal('forbidden_by_policy');
    const scope = [owner, grant, 'watches', via ?? ''];
    const start = await position(env.TOKEN_MASTER_KEY, scope, token);
    const { results } = await db
      .prepare(
        watchesSql +
          " AND (?2='' OR a.label=?2) ORDER BY a.label,w.created_at,w.ref LIMIT 100 OFFSET ?3",
      )
      .bind(owner, via ?? '', start)
      .all<Watch>();
    const rows: Row[] = [];
    for (const w of results) {
      const row = project(w);
      if (size(packet([...rows, row], true, '0'.repeat(84))) > 4096)
        return packet(
          rows,
          true,
          await cursor(env.TOKEN_MASTER_KEY, scope, String(start + rows.length)),
        );
      rows.push(row);
    }
    return packet(rows);
  }
  let term = value ?? '';
  const target =
    kind === 'account' && refPattern.test(term) ? await loadRef(db, owner, term, 'account') : null;
  const settings = await readOwnerConfig(env);
  const account =
    via === undefined && !target
      ? defaultAccount(accounts, settings?.ownerHandles)
      : accounts.find(
          (a) =>
            a.status === 'active' &&
            (via === undefined || a.label === via) &&
            (!target || a.id === target.account),
        );
  if (!account) throw new Refusal('forbidden_by_policy');
  if (
    !['read:statuses', ...(kind === 'query' ? ['read:search'] : [])].every((scope) =>
      account.scopes_granted?.includes(scope),
    )
  )
    throw new Refusal('insufficient_scope');
  let remote: string | null = null;
  if (kind === 'tag') {
    term = term.replace(/^#/, '').toLowerCase();
    if (!/^[\p{L}\p{N}_]{1,100}$/u.test(term)) throw new Refusal('invalid_arguments');
  } else if (kind === 'account') {
    if (!target && !TYPED_HANDLE.test(term)) throw new Refusal('invalid_arguments');
    const creds = settings && (await credentials(db, settings.masterKey, owner, account.id));
    const instance = settings && parseInstance(account.instance, settings.allowHttpLoopback);
    if (!creds || !instance) throw new Refusal('instance_unavailable');
    const found = object(
      await mastodonRead(
        deps.fetch,
        instance.baseUrl,
        creds.token,
        '/api/v1/accounts/' + (target?.remote_id ?? 'lookup'),
        new URLSearchParams(target ? {} : { acct: term.replace(/^@/, '') }),
      ),
    );
    remote = remoteId(found['id']);
    if (typeof found['acct'] !== 'string') throw new Refusal('instance_unavailable');
    term = qualified(found['acct'], account.instance);
    // The owner's own posts are never hits, so this could only stay silent.
    if (accounts.some((a) => a.handle === term)) throw new Refusal('own_account');
  }
  // The same watch on the same account always gets the same ref.
  const key = String(kind) + ':' + (remote ?? term);
  const watch = await saveRef(db, owner, account.id, account.instance, 'watch', key);
  const saved = await db
    .prepare(
      `INSERT INTO watches(ref,owner,account,kind,term,remote_id,note,created_at)
      SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE EXISTS(SELECT 1 FROM watches WHERE ref=?1)
        OR (SELECT count(*) FROM watches w JOIN owned_accounts a ON a.id=w.account AND a.status='active' WHERE w.owner=?2)<?9
      ON CONFLICT(ref) DO UPDATE SET note=coalesce(excluded.note,note),term=excluded.term`,
    )
    .bind(watch, owner, account.id, kind, term, remote, note ?? null, now, MAX_WATCHES)
    .run();
  if (!saved.meta.changes) throw new Refusal('watch_limit');
  await record('watch.add', watch);
  const row = await db
    .prepare(watchesSql + ' AND w.ref=?2')
    .bind(owner, watch)
    .first<Watch>();
  return packet(row ? [project(row)] : []);
}

export const isWatch = (source: string) => source === 'watches' || source.startsWith('watch:');

/** Saved hits as live posts, latest find first, so edits, deletions and filters apply. */
export async function watchPosts(
  r: Reader,
  source: string,
  w: WindowArgs,
  limit: number,
  before = 0,
) {
  const ref = source === 'watches' ? '' : source.slice(6);
  if (ref) await resolve(r, ref, 'watch');
  const [state, saved] = (await r.db.batch([
    r.db
      .prepare(
        "SELECT ref,kind,checked_at,problem FROM watches WHERE owner=?1 AND account=?2 AND (?3='' OR ref=?3)",
      )
      .bind(r.owner, r.account, ref),
    r.db
      .prepare(
        `SELECT seq,watch,status_id FROM watch_hits WHERE owner=?1 AND account=?2 AND (?3='' OR watch=?3)
        AND found_at>?4 AND at>=?5 AND at<?6 AND (?7=0 OR seq<?7) ORDER BY seq DESC LIMIT ?8`,
      )
      .bind(
        r.owner,
        r.account,
        ref,
        r.now - HIT_TTL,
        w.since ? Date.parse(w.since) / 1000 : 0,
        w.until ? Date.parse(w.until) / 1000 : 253402300799,
        before,
        limit,
      ),
  ])) as [
    D1Result<{ ref: string; kind: string; checked_at: number | null; problem: string | null }>,
    D1Result<{ seq: number; watch: string; status_id: string }>,
  ];
  const watches = state.results;
  if (ref && !watches.length) throw new Refusal('not_found');
  const hits = saved.results;
  const posts = new Map<string, Row>();
  const batches = Array.from({ length: Math.ceil(hits.length / 20) }, (_, i) =>
    hits.slice(i * 20, (i + 1) * 20).map((h) => h.status_id),
  );
  for (const found of await Promise.all(batches.map((ids) => fetchStatuses(r, ids))))
    for (const [id, row] of found) posts.set(id, row);
  const checks = watches.map((v) => v.checked_at).filter((at) => at !== null);
  return {
    hits: hits.map((h) => ({ seq: h.seq, watch: h.watch, post: posts.get(h.status_id) })),
    more: hits.length === limit,
    coverage: {
      watching: watches.length,
      unchecked: watches.length - checks.length,
      oldest_check: checks.length ? iso(Math.min(...checks)) : null,
      watch_gaps: [...new Set(watches.flatMap(gaps))],
    },
  };
}
