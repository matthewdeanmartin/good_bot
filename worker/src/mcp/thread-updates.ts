import type { Reader } from './browse';
import { position } from './browse';
import { conversation, remoteId } from './conversation';
import { match } from './filters';
import { fenced, object, packet, Refusal, size } from './format';
import type { Row } from './format';
import { cursor } from './refs';

const week = 7 * 86400;
export async function watchedThreads(
  env: Env,
  owner: string,
  grant: string,
  via?: string,
  token?: string,
) {
  const scope = [owner, grant, 'watched_threads', via ?? ''];
  const before = await position(env.TOKEN_MASTER_KEY, scope, token);
  const { results } = await env.DB.prepare(
    `SELECT t.id,t.ref,t.since,t.label,a.label via FROM watched_threads t JOIN owned_accounts a
    ON a.id=t.account WHERE a.owner=? AND t.grant_id=? AND a.status='active' AND (?='' OR a.label=?) AND (?=0 OR t.id<?)
    ORDER BY t.id DESC LIMIT 6`,
  )
    .bind(owner, grant, via ?? '', via ?? '', before, before)
    .all<{ id: number; ref: string; since: number; label: string | null; via: string }>();
  const page = results.slice(0, 5);
  return packet(
    page.map((t) => ({
      ref: t.ref,
      ...(t.label ? { label: fenced(t.label, 80) } : {}),
      via: t.via,
      watching_since: new Date(t.since * 1000).toISOString(),
    })),
    results.length > 5,
    results.length > 5
      ? await cursor(env.TOKEN_MASTER_KEY, scope, String(page.at(-1)?.id))
      : undefined,
  );
}

export async function threadUpdates(
  r: Reader,
  ref: string,
  remote: string,
  mode: string,
  render: (post: Row) => Promise<Row>,
  receipt?: string,
  finish = false,
  label?: string,
) {
  const watchQuery = r.db
    .prepare('SELECT id,root_id FROM watched_threads WHERE grant_id=? AND account=? AND ref=?')
    .bind(r.grant, r.account, ref);
  if (mode === 'unwatch') {
    await r.db
      .prepare('DELETE FROM watched_threads WHERE grant_id=? AND account=? AND ref=?')
      .bind(r.grant, r.account, ref)
      .run();
    return packet([{ ref, via: r.via, watching: false }]);
  }
  const saved = await watchQuery.first<{ id: number; root_id: string }>();
  const watch = saved?.id ?? null;
  if (mode === 'watch' && watch) return packet([{ ref, via: r.via, watching: true }]);
  if (mode === 'updates' && !watch) throw new Refusal('thread_not_watched');
  const scope = [r.owner, r.account, r.grant, 'thread_updates', ref, String(watch)];
  if (receipt) {
    const id = await position(r.key, scope, receipt);
    const page = await r.db
      .prepare('SELECT statuses FROM thread_pages WHERE id=? AND watch=? AND issued>?')
      .bind(id, watch, r.now - week)
      .first<string>('statuses');
    if (!page) throw new Refusal('receipt_expired');
    await r.db
      .prepare(
        'INSERT OR IGNORE INTO thread_seen(watch,status) SELECT watch,value FROM thread_pages,json_each(statuses) WHERE thread_pages.id=? AND watch=?',
      )
      .bind(id, watch)
      .run();
    if (finish) return packet([]);
  }
  const visible = (p: Row) =>
    ['public', 'unlisted', 'private'].includes(String(p['visibility'])) && !match(p, 'thread').hide;
  async function loadThread(id: string) {
    const path = '/api/v1/statuses/' + id;
    const focus = object(await r.get(path));
    if (focus['id'] !== id || !visible(focus)) throw new Refusal('thread_unavailable');
    const context = object(await r.get(path + '/context'));
    if (!Array.isArray(context['ancestors']) || !Array.isArray(context['descendants']))
      throw new Refusal('instance_unavailable');
    return conversation(focus, context, false).filter(visible);
  }
  let root = saved?.root_id ?? remote;
  let posts = await loadThread(root);
  // A reply's context only includes descendants of that reply. Start the watch
  // at the oldest visible ancestor so later replies to siblings are included.
  if (mode === 'watch' && posts[0] && posts[0]['id'] !== root) {
    root = remoteId(posts[0]['id']);
    posts = await loadThread(root);
  }
  if (mode === 'watch') {
    await r.db
      .prepare(
        `INSERT OR IGNORE INTO watched_threads(grant_id,account,ref,since,root_id,label,baseline)
      SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE (SELECT count(*) FROM watched_threads WHERE grant_id=?1)<50`,
      )
      .bind(
        r.grant,
        r.account,
        ref,
        r.now,
        root,
        label ?? null,
        JSON.stringify(posts.map((p) => remoteId(p['id']))),
      )
      .run();
    if (!(await watchQuery.first())) throw new Refusal('thread_watch_limit');
    return packet([{ ref, via: r.via, watching: true }]);
  }
  // Compare IDs across every branch. A newly federated reply may sort before yesterday's last reply.
  const { results } = await r.db
    .prepare(
      `SELECT value status FROM watched_threads,json_each(baseline) WHERE watched_threads.id=?1
    UNION SELECT status FROM thread_seen WHERE watch=?1 AND status IN (SELECT value FROM json_each(?2))`,
    )
    .bind(watch, JSON.stringify(posts.map((p) => remoteId(p['id']))))
    .all<{ status: string }>();
  const seen = new Set(results.map((s) => s.status));
  const unseen = posts.filter((p) => !seen.has(remoteId(p['id'])));
  const rows: Row[] = [],
    ids: string[] = [];
  for (const post of unseen.slice(0, 8)) {
    const row = await render(post);
    if (
      size(
        packet([...rows, row], true, '0'.repeat(84), undefined, {
          ack: '0'.repeat(84),
          scope: 'instance_context',
        }),
      ) > 4096
    ) {
      if (!rows.length) throw new Refusal('row_too_large');
      break;
    }
    rows.push(row);
    ids.push(remoteId(post['id']));
  }
  if (!ids.length) return packet([], false, undefined, undefined, { scope: 'instance_context' });
  const issued = await r.db
    .prepare(
      `INSERT INTO thread_pages(watch,statuses,issued) VALUES(?,?,?)
    ON CONFLICT(watch,statuses) DO UPDATE SET issued=excluded.issued RETURNING id`,
    )
    .bind(watch, JSON.stringify(ids), r.now)
    .first<number>('id');
  const ack = await cursor(r.key, scope, String(issued));
  const more = ids.length < unseen.length;
  return packet(rows, more, more ? ack : undefined, undefined, { ack, scope: 'instance_context' });
}
