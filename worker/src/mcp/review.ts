import { permalink } from './post';
import { UpstreamError } from '../mastodon/client';
import { array, object, fenced, visible, Refusal } from './format';
import type { Row } from './format';
import { createdAt, remoteId } from './conversation';
import { batchPage, resolve } from './browse';
import type { Reader } from './browse';
import { match, withheld } from './filters';
import { samples, signals } from './signals';
import type { sample } from './stories';

function excerpt(s: Row, instance: string, held: ReturnType<typeof withheld> = null) {
  if (!['public', 'unlisted', 'private'].includes(String(s['visibility'])))
    return { omitted: true };
  return {
    author: fenced(object(s['account'])['acct'], 60),
    created_at: createdAt(s['created_at']),
    cw: fenced(s['spoiler_text'], 60),
    ...permalink(s, instance),
    ...(held ?? { text: fenced(s['content'], 140) }),
  };
}
export async function research(r: Reader, refs: string[], scope: string[], start: number) {
  const ids = await Promise.all(refs.map((ref) => resolve(r, ref, 'status')));
  const covered = new Set<string>();
  const rows: Row[] = [];
  for (const [i, id] of ids.entries()) {
    if (covered.has(id)) continue;
    const path = '/api/v1/statuses/' + id;
    try {
      const s = object(await r.get(path));
      if (s['id'] !== id) throw new UpstreamError('bad_response');
      const context = object(await r.get(path + '/context'));
      const ancestors = array(context['ancestors']).map(object);
      const parent = ancestors.find((a) => a['id'] === s['in_reply_to_id']);
      const related = [s, ...ancestors, ...array(context['descendants']).map(object)];
      const matches = refs.filter((_, j) => related.some((row) => row['id'] === ids[j]));
      for (const row of related) covered.add(remoteId(row['id']));
      rows.push({
        ref: refs[i],
        via: r.via,
        related_refs: matches,
        ...excerpt(s, r.instance),
        parent: parent ? excerpt(parent, r.instance) : null,
        boost: s['reblog'] ? excerpt(object(s['reblog']), r.instance) : undefined,
      });
    } catch (e) {
      if (!(e instanceof UpstreamError)) throw e;
      rows.push({ ref: refs[i], error: e.code });
    }
  }
  return batchPage(r, scope, rows, start, (row) => Promise.resolve(row), {
    requested: refs.length,
    groups: rows.length,
  });
}
export function optedOut(a: Row) {
  return [
    a['note'],
    a['display_name'],
    ...array(a['fields']).flatMap((f) => [object(f)['name'], object(f)['value']]),
  ].some((v) => /#(?:nobot|noai)\b/i.test(visible(v, 8192)));
}
export async function people(
  r: Reader,
  refs: string[],
  scope: string[],
  start: number,
  seed?: Awaited<ReturnType<typeof sample>>,
) {
  const candidates = new Map<
    string,
    { author: Row; example: Row; held: ReturnType<typeof withheld>; reason: string }
  >();
  for (const row of seed?.posts ?? []) {
    const post = object(row['reblog'] ?? row);
    const author = object(post['account']);
    if (!['public', 'unlisted'].includes(String(post['visibility'])) || optedOut(author)) continue;
    const id = remoteId(author['id']);
    if (!candidates.has(id))
      candidates.set(id, {
        author,
        example: post,
        held: withheld(row, seed?.contexts.get(remoteId(row['id'])) ?? null),
        reason: row['reblog'] ? 'boosted' : post['in_reply_to_id'] ? 'participant' : 'author',
      });
  }
  const ids = seed
    ? [...candidates.keys()]
    : await Promise.all(refs.map((ref) => resolve(r, ref, 'account')));
  const own = await r.db
    .prepare('SELECT account_id FROM owned_accounts WHERE owner=? AND instance=?')
    .bind(r.owner, r.instance)
    .all<{ account_id: string }>();
  const passed = await r.db
    .prepare(
      "SELECT remote_id FROM mcp_refs m JOIN reader_decisions d USING(owner,account,ref) WHERE m.owner=? AND m.account=? AND d.kind='pass'",
    )
    .bind(r.owner, r.account)
    .all<{ remote_id: string }>();
  const blocked = new Set([
    ...own.results.map((a) => a.account_id),
    ...passed.results.map((a) => a.remote_id),
  ]);
  // Mastodon accepts repeated id[] parameters. One relationship request per batch.
  const query = new URLSearchParams();
  for (const id of ids.slice(start, start + 12))
    if (!seed || !blocked.has(id)) query.append('id[]', id);
  const relationships = query.has('id[]')
    ? array(await r.get('/api/v1/accounts/relationships', query)).map(object)
    : [];
  return batchPage(
    r,
    scope,
    ids,
    start,
    async (id) => {
      if (seed && blocked.has(id)) return null;
      try {
        const rel = relationships.find((item) => item['id'] === id);
        if (!rel) throw new UpstreamError('bad_response');
        if (
          seed &&
          (rel['following'] ||
            rel['requested'] ||
            rel['blocking'] ||
            rel['blocked_by'] ||
            rel['muting'])
        )
          return null;
        const c = candidates.get(id);
        const a = c?.author ?? object(await r.get('/api/v1/accounts/' + id));
        if (a['id'] !== id) throw new UpstreamError('bad_response');
        const ref = await r.reference('account', id);
        const base = {
          ref,
          via: r.via,
          handle: fenced(a['acct'], 70),
          bio: fenced(a['note'], 100),
          bot: a['bot'] === true,
        };
        if (c)
          return {
            ...base,
            reason: c.reason,
            evidence: await r.reference('status', c.example['id']),
            example: excerpt(c.example, r.instance, c.held),
          };
        const statuses = array(await r.get('/api/v1/accounts/' + id + '/statuses', { limit: '10' }))
          .map(object)
          .filter(
            (s) =>
              object(s['account'])['id'] === id &&
              ['public', 'unlisted'].includes(String(s['visibility'])) &&
              !match(s, 'account').hide,
          );
        const originals = statuses.filter((s) => !s['reblog']);
        const { metrics, signs } = signals(a, originals, r.now);
        return {
          ...base,
          following: rel['following'] === true,
          followed_by: rel['followed_by'] === true,
          requested: typeof rel['requested'] === 'boolean' ? rel['requested'] : null,
          requested_by: typeof rel['requested_by'] === 'boolean' ? rel['requested_by'] : null,
          muting: rel['muting'] === true,
          blocking: rel['blocking'] === true,
          passed: passed.results.some((p) => p.remote_id === id),
          opted_out: optedOut(a),
          sample: statuses.length,
          boosts: statuses.length - originals.length,
          original_fraction: statuses.length ? originals.length / statuses.length : null,
          last_activity: createdAt(statuses[0]?.['created_at']),
          ...signs,
          metrics,
          examples: await Promise.all(
            samples(originals, (s) => !!withheld(s, 'account')).map(
              async ({ post: s, kind }, i) => ({
                ref: await r.reference('status', s['id']),
                kind,
                cw: fenced(s['spoiler_text'], 48),
                ...permalink(s, r.instance),
                ...(withheld(s, 'account') ?? { text: fenced(s['content'], i ? 80 : 200) }),
              }),
            ),
          ),
        };
      } catch (e) {
        if (!(e instanceof UpstreamError)) throw e;
        return { ref: await r.reference('account', id), error: e.code };
      }
    },
    seed?.coverage ?? { requested: refs.length },
    seed ? 5 : 4,
  );
}
export function checkBatch(refs: string[]) {
  if (new Set(refs).size !== refs.length) throw new Refusal('invalid_arguments');
}
