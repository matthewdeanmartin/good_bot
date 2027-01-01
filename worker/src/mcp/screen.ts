import { z } from 'zod';
import { UpstreamError } from '../mastodon/client';
import { object, Refusal } from './format';
import type { Row } from './format';
import { remoteId } from './conversation';
import { FULL_HANDLE } from '../util/handle';
import { evaluate, profileFilter, pool, priority, settings } from './discovery';
import type { AccountView } from '../owner/accounts';
export interface Candidate {
  rules: string;
  revision: number;
  preference: string | null;
  seq: number;
  strength: number;
  remote_id: string;
  handle: string;
  kind: string;
  last_touch: number;
  touches: number;
  verdict: string | null;
  reason: string | null;
  reviewed_at: number | null;
  ticket: string | null;
}
const relationship = z.object({
  id: z.string(),
  following: z.boolean(),
  followed_by: z.boolean(),
  requested: z.boolean(),
  blocking: z.boolean(),
  blocked_by: z.boolean(),
  muting: z.boolean(),
});

type Get = (path: string, params?: URLSearchParams) => Promise<unknown>;
async function sample(id: string, get: Get, clock: number) {
  const result: Row[] = [];
  const seen = new Set<string>();
  const params = new URLSearchParams({ limit: '10' });
  for (let page = 0; page < 6; page++) {
    const rows = z
      .array(z.unknown())
      .max(10)
      .parse(await get(id + '/statuses', params))
      .map(object);
    for (const row of rows) {
      const key = remoteId(row['id']);
      if (seen.has(key)) continue;
      seen.add(key);
      if (object(row['account'])['id'] === id && row['visibility'] === 'public') result.push(row);
    }
    const last = rows.at(-1);
    if (
      !last ||
      rows.length < 10 ||
      params.get('max_id') === last['id'] ||
      !(Date.parse(String(last['created_at'])) / 1000 > clock - 86400)
    )
      break;
    params.set('max_id', remoteId(last['id']));
  }
  return result;
}
export async function screen(
  db: D1Database,
  owner: string,
  account: AccountView,
  now: number,
  today: string,
  get: Get,
  own: Set<string>,
  background = false,
) {
  const key = [owner, account.id];

  const batch = (
    await db
      .prepare(
        pool +
          'SELECT * FROM pool WHERE ' +
          (background ? "state='pending'" : "state IN ('qualified','pending')") +
          priority +
          ' LIMIT 24',
      )
      .bind(owner, now, today, account.id)
      .all<Candidate>()
  ).results;
  const ranked: {
    person: Candidate;
    id: string;
    handle: string;
    a: Row;
    posts: Row[];
    originals: Row[];
    metrics: object;
    signs: object;
    followed_by: boolean | undefined;
    rank: number;
  }[] = [];
  if (!batch[0]) return ranked;
  const raw = object(JSON.parse(batch[0].rules));
  delete raw['daily'];
  const rules = settings.parse(raw);
  const params = new URLSearchParams();
  for (const c of batch) params.append('id[]', remoteId(c.remote_id));
  const rels = z.array(relationship).parse(await get('relationships', params));
  const persist = (c: Candidate, why: string, score = 0, metrics: object | null = null) =>
    db
      .prepare(
        `UPDATE follow_candidates SET screening=?,score=?,metrics=?,checked=?
 WHERE owner=? AND account=? AND seq=? AND revision=? AND eligible_at<=? AND day IS NOT ?`,
      )
      .bind(
        why,
        score,
        metrics ? JSON.stringify(metrics) : null,
        now,
        ...key,
        c.seq,
        c.revision,
        now,
        today,
      )
      .run();
  // A waiting agent gets a longer search, but not once there is a choice.
  const limit = background ? 3 : 6;
  let inspected = 0;
  for (const person of batch) {
    const id = person.remote_id;
    const rel = rels.find((r) => r.id === id);
    const include = person.preference === 'include';
    const blocked = !rel
      ? 'unknown_relationship'
      : rel.following
        ? 'following'
        : rel.requested
          ? 'requested'
          : rel.blocking || rel.blocked_by
            ? 'blocked'
            : rel.muting
              ? 'muted'
              : rules.followersOnly && !rel.followed_by && !include
                ? 'not_follower'
                : null;
    if (blocked) {
      await persist(person, blocked);
      continue;
    }
    if (inspected >= limit || (!background && ranked.length >= 2)) continue;
    inspected++;
    try {
      const a = object(await get(id));
      if (a['id'] !== id || typeof a['acct'] !== 'string')
        throw new Refusal('instance_unavailable');
      const acct = a['acct'].toLowerCase();
      const handle = acct.includes('@') ? acct : acct + '@' + account.instance;
      const skip =
        !FULL_HANDLE.test(handle) || handle.length > 260 || own.has(handle)
          ? 'own_or_invalid'
          : profileFilter(a, handle, rules, now, include);
      if (skip) {
        await persist(person, skip);
        continue;
      }
      const { score, metrics, signs, screening, posts, authored } = evaluate(
        a,
        await sample(id, get, now),
        rules,
        now,
        include,
      );
      await persist(person, screening, score, metrics);
      if (screening === 'qualified')
        ranked.push({
          person,
          id,
          handle,
          a,
          posts,
          originals: authored,
          metrics,
          signs,
          followed_by: rel?.followed_by,
          rank:
            person.last_touch + (person.strength + Math.min(person.touches - 1, 3) + score) * 21600,
        });
    } catch (err) {
      if (
        !(err instanceof UpstreamError) ||
        (err.code !== 'not_found' && err.reason !== 'oversized')
      )
        throw err;
      await persist(person, err.reason === 'oversized' ? 'oversized' : 'unavailable');
    }
  }
  return ranked.sort((a, b) => b.rank - a.rank);
}
