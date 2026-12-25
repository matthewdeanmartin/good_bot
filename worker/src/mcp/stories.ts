import { permalink } from './post';
import { UpstreamError } from '../mastodon/client';
import { array, object, fenced, packet } from './format';
import type { Row } from './format';
import { createdAt, remoteId } from './conversation';
import { feedPage, feedPath, inWindow, pagedByLink, resolve } from './browse';
import type { Reader, WindowArgs } from './browse';
import { match, sourceContext, withheld } from './filters';
import type { Context } from './filters';
import { openSnapshot, saveSnapshot, snapshotPage } from './snapshot';
import type { Snapshot } from './snapshot';
import { isWatch, watchPosts } from './watch';

interface Sample {
  posts: Row[];
  coverage: Row;
  contexts: Map<string, Context | null>;
}
export async function sample(
  r: Reader,
  sources: string[],
  w: WindowArgs,
  large = false,
): Promise<Sample> {
  const posts = new Map<string, Row>();
  const contexts = new Map<string, Context | null>();
  const hidden = new Set<string>();
  const gaps: string[] = [];
  const incompleteSources: number[] = [];
  let scanned = 0;
  for (const [sourceIndex, source] of sources.entries()) {
    const context = sourceContext(source);
    const add = (row: Row) => {
      scanned++;
      if (!inWindow(row, w)) return;
      const id = remoteId(row['id']);
      if (match(row, context).hide) {
        hidden.add(id);
        return;
      }
      posts.set(id, row);
      contexts.set(id, context);
    };
    try {
      const pages = large ? Math.ceil(13 / sources.length) : 5;
      const params: Record<string, string> = { limit: large ? '40' : '10' };
      if (source.startsWith('thread:')) {
        const path = '/api/v1/statuses/' + (await resolve(r, source.slice(7), 'status'));
        const focus = object(await r.get(path));
        const thread = object(await r.get(path + '/context'));
        for (const row of [focus, ...array(thread['ancestors']), ...array(thread['descendants'])])
          add(object(row));
        continue;
      }
      if (isWatch(source)) {
        const { hits, more } = await watchPosts(r, source, w, large ? 80 : 40);
        for (const { post } of hits) if (post) add(post);
        if (more) {
          incompleteSources.push(sourceIndex);
          gaps.push('scan_limit');
        }
        continue;
      }
      const path = await feedPath(r, source, params);
      for (let page = 0; page < pages; page++) {
        const { rows, link, limit } = await feedPage(r.get, path, params);
        for (const row of rows) add(row);
        const last = rows.at(-1);
        const next =
          link || (!pagedByLink(source) && rows.length === limit ? remoteId(last?.['id']) : '');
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
  const visible = [...posts.values()].filter((s) => shown(s['visibility']));
  visible.sort((a, b) =>
    (createdAt(b['created_at']) ?? '').localeCompare(createdAt(a['created_at']) ?? ''),
  );
  return {
    posts: visible,
    contexts,
    coverage: {
      via: r.via,
      source_count: sources.length,
      scanned,
      matched: visible.length,
      hidden_by_filter: hidden.size,
      gaps,
      incomplete_source_indexes: incompleteSources,
      partial: gaps.length > 0,
      sample: true,
    },
  };
}
export const shown = (visibility: unknown) =>
  ['public', 'unlisted', 'private'].includes(String(visibility));
export function rootOf(row: Row, index: Map<string, Row>) {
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
interface Story {
  id: string;
  context: Context | null;
  /** Owner filters that matched the anchor or a boost carrying it. */
  filters: string[];
  /** The starter, when the sample contained it. */
  root: string | null;
  participants: number;
  replies: number;
  shares: number;
  posts: number;
  latest: string | null;
  owned: boolean;
}
function group(
  { posts, contexts }: Sample,
  index: Map<string, Row>,
  digest: boolean,
  own: string | null,
) {
  const groups = new Map<
    string,
    Pick<Story, 'id' | 'context' | 'filters' | 'root' | 'latest' | 'posts' | 'owned'> & {
      anchor: Row;
      participants: Set<string>;
      replies: Set<string>;
      shares: Set<string>;
    }
  >();
  for (const row of posts) {
    if (!digest && row['reblog']) continue;
    const post = object(row['reblog'] ?? row);
    const id = remoteId(post['id']);
    if (!index.has(id)) continue;
    const root = rootOf(post, index);
    const starter = index.get(root);
    // A shared link is one story. A shared hashtag is only a topic.
    const link = object((starter ?? post)['card'])['url'];
    const key = digest && typeof link === 'string' && link ? 'url:' + link : root;
    const g = groups.get(key) ?? {
      id,
      anchor: post,
      context: contexts.get(remoteId(row['id'])) ?? null,
      filters: [],
      root: starter ? root : null,
      participants: new Set<string>(),
      replies: new Set<string>(),
      shares: new Set<string>(),
      latest: createdAt(row['created_at']),
      posts: 0,
      owned: false,
    };
    g.posts++;
    if (g.id === id)
      g.filters.push(...match(row, contexts.get(remoteId(row['id'])) ?? null).titles);
    const author = remoteId(object(post['account'])['id']);
    g.participants.add(author);
    if (own === author) g.owned = true;
    if (post['in_reply_to_id'] != null) g.replies.add(id);
    if (row['reblog']) g.shares.add(remoteId(object(row['account'])['id']));
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => digest || g.replies.size > 0 || Number(g.anchor['replies_count']) > 0)
    .map(({ anchor: _, ...g }): Story => ({
      ...g,
      participants: g.participants.size,
      replies: g.replies.size,
      shares: g.shares.size,
    }));
}
/** `load` runs only for a first page. Later pages read the saved order. */
export async function stories(
  r: Reader,
  load: () => Promise<Sample>,
  digest: boolean,
  sort: string | undefined,
  scope: string[],
  token: string | undefined,
) {
  const known = new Map<string, Row>();
  let start: number | null = null;
  let snapshot: Snapshot<Story>;
  if (token) ({ snapshot, start } = await openSnapshot<Story>(r, scope, token));
  else {
    const data = await load();
    for (const row of data.posts) {
      const s = object(row['reblog'] ?? row);
      if (shown(s['visibility'])) known.set(remoteId(s['id']), s);
    }
    const own = await r.db
      .prepare('SELECT account_id FROM owned_accounts WHERE owner=? AND id=?')
      .bind(r.owner, r.account)
      .first<string>('account_id');
    const entries = group(data, known, digest, own);
    if (sort === 'participants') entries.sort((a, b) => b.participants - a.participants);
    snapshot = await saveSnapshot(r, scope, entries, { ...data.coverage, groups: entries.length });
  }
  return snapshotPage(r, scope, snapshot, start, {
    known,
    limit: 10,
    budget: 4096,
    pack: packet,
    coverage: () => snapshot.coverage,
    ids: (g) => (g.root ? [g.id, g.root] : [g.id]),
    render: async (g, found) => {
      const anchor = found.get(g.id);
      if (!anchor || !shown(anchor['visibility']) || match(anchor, g.context).hide) return null;
      const root = g.root ? found.get(g.root) : undefined;
      const held = withheld(anchor, g.context, g.filters);
      return {
        via: r.via,
        ref: await r.reference('status', g.id),
        starter: root ? fenced(object(root['account'])['acct'], 64) : null,
        started_at: createdAt(root?.['created_at']),
        last_activity: g.latest,
        partial_root: !g.root,
        participants: g.participants,
        owner_participated: g.owned,
        observed_replies: g.replies,
        ...(digest ? { shares: g.shares, posts: g.posts } : {}),
        author: fenced(object(anchor['account'])['acct'], 64),
        visibility: anchor['visibility'],
        cw: fenced(anchor['spoiler_text'], 100),
        ...permalink(anchor, r.instance),
        ...(held ?? { excerpt: fenced(anchor['content'], 140) }),
      };
    },
  });
}
