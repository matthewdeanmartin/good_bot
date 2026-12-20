import { permalink } from './post';
import { UpstreamError } from '../mastodon/client';
import { array, object, fenced } from './format';
import type { Row } from './format';
import { createdAt, remoteId } from './conversation';
import { batchPage, feedPath, inWindow, pageLink, resolve } from './browse';
import type { Reader, WindowArgs } from './browse';

interface Sample {
  posts: Row[];
  coverage: Row;
}
export async function sample(
  r: Reader,
  sources: string[],
  w: WindowArgs,
  large = false,
): Promise<Sample> {
  const posts = new Map<string, Row>();
  const gaps: string[] = [];
  const incompleteSources: number[] = [];
  let scanned = 0;
  for (const [sourceIndex, source] of sources.entries()) {
    try {
      const pages = large ? Math.ceil(13 / sources.length) : 5;
      let limit = large ? 40 : 10;
      const params: Record<string, string> = { limit: String(limit) };
      if (source.startsWith('thread:')) {
        const path = '/api/v1/statuses/' + (await resolve(r, source.slice(7), 'status'));
        const focus = await r.get(path);
        const context = object(await r.get(path + '/context'));
        for (const row of [
          focus,
          ...array(context['ancestors']),
          ...array(context['descendants']),
        ]) {
          scanned++;
          if (inWindow(row, w)) posts.set(remoteId(object(row)['id']), object(row));
        }
        continue;
      }
      const path = await feedPath(r, source, params);
      for (let page = 0; page < pages; page++) {
        let link = '';
        let data: unknown;
        for (;;) {
          try {
            data = await r.get(path, params, (h) => {
              link = pageLink(h);
            });
            break;
          } catch (error) {
            if (!(error instanceof UpstreamError) || error.reason !== 'oversized' || limit <= 5)
              throw error;
            limit = Math.floor(limit / 2);
            params['limit'] = String(limit);
          }
        }
        if (!Array.isArray(data)) throw new UpstreamError('bad_response');
        const rows = array(data).slice(0, limit);
        scanned += rows.length;
        for (const row of rows)
          if (inWindow(row, w)) posts.set(remoteId(object(row)['id']), object(row));
        const last = rows.at(-1);
        const next =
          link ||
          (source !== 'bookmarks' && rows.length === limit ? remoteId(object(last)['id']) : '');
        if (!next || !last) break;
        if (page === pages - 1 || next === params['max_id']) {
          incompleteSources.push(sourceIndex);
          gaps.push('scan_limit');
          break;
        }
        params['max_id'] = next;
      }
    } catch (e) {
      if (!(e instanceof UpstreamError)) throw e;
      incompleteSources.push(sourceIndex);
      gaps.push(e.code);
    }
  }
  const visible = [...posts.values()].filter((s) =>
    ['public', 'unlisted', 'private'].includes(String(s['visibility'])),
  );
  visible.sort((a, b) =>
    (createdAt(b['created_at']) ?? '').localeCompare(createdAt(a['created_at']) ?? ''),
  );
  return {
    posts: visible,
    coverage: {
      via: r.via,
      source_count: sources.length,
      scanned,
      matched: visible.length,
      gaps,
      incomplete_source_indexes: incompleteSources,
      partial: gaps.length > 0,
      sample: true,
    },
  };
}
function rootOf(row: Row, index: Map<string, Row>) {
  let id = remoteId(row['id']);
  const seen = new Set<string>();
  while (!seen.has(id)) {
    seen.add(id);
    const parent = index.get(id)?.['in_reply_to_id'];
    if (parent == null) break;
    id = remoteId(parent);
  }
  return id;
}
export async function stories(
  r: Reader,
  sample: Sample,
  digest: boolean,
  sort: string | undefined,
  scope: string[],
  start: number,
) {
  const { posts, coverage } = sample;
  const index = new Map<string, Row>();
  for (const row of posts) {
    const s = object(row['reblog'] ?? row);
    if (!['public', 'unlisted', 'private'].includes(String(s['visibility']))) continue;
    index.set(remoteId(s['id']), s);
  }
  const groups = new Map<
    string,
    {
      anchor: Row;
      root: Row | undefined;
      participants: Set<string>;
      replies: Set<string>;
      shares: Set<string>;
      latest: string | null;
      count: number;
      owned: boolean;
    }
  >();
  const own = await r.db
    .prepare('SELECT account_id FROM owned_accounts WHERE owner=? AND id=?')
    .bind(r.owner, r.account)
    .first<string>('account_id');
  for (const row of posts) {
    if (!digest && row['reblog']) continue;
    const post = object(row['reblog'] ?? row);
    if (!index.has(remoteId(post['id']))) continue;
    const root = rootOf(post, index);
    const starter = index.get(root);
    const topic = starter ?? post;
    const link = object(topic['card'])['url'];
    const tag = object(array(topic['tags'])[0])['name'];
    const key =
      digest && typeof link === 'string' && link
        ? 'url:' + link
        : digest && typeof tag === 'string' && tag
          ? 'tag:' + tag.toLowerCase()
          : root;
    const g = groups.get(key) ?? {
      anchor: post,
      root: starter,
      participants: new Set<string>(),
      replies: new Set<string>(),
      shares: new Set<string>(),
      latest: createdAt(row['created_at']),
      count: 0,
      owned: false,
    };
    g.count++;
    const author = remoteId(object(post['account'])['id']);
    g.participants.add(author);
    if (own === author) g.owned = true;
    if (post['in_reply_to_id'] != null) g.replies.add(remoteId(post['id']));
    if (row['reblog']) g.shares.add(remoteId(object(row['account'])['id']));
    groups.set(key, g);
  }
  const entries = [...groups.values()].filter(
    (g) => digest || g.replies.size > 0 || Number(g.anchor['replies_count']) > 0,
  );
  if (sort === 'participants') entries.sort((a, b) => b.participants.size - a.participants.size);
  return batchPage(
    r,
    scope,
    entries,
    start,
    async (g) => ({
      via: r.via,
      ref: await r.reference('status', g.anchor['id']),
      starter: g.root ? fenced(object(g.root['account'])['acct'], 64) : null,
      started_at: createdAt(g.root?.['created_at']),
      last_activity: g.latest,
      partial_root: !g.root,
      participants: g.participants.size,
      owner_participated: g.owned,
      observed_replies: g.replies.size,
      ...(digest ? { shares: g.shares.size, posts: g.count } : {}),
      author: fenced(object(g.anchor['account'])['acct'], 64),
      visibility: g.anchor['visibility'],
      cw: fenced(g.anchor['spoiler_text'], 100),
      ...permalink(g.anchor, r.instance),
      excerpt: fenced(g.anchor['content'], 140),
    }),
    { ...coverage, groups: entries.length },
  );
}
