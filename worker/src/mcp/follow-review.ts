import { z } from 'zod';
import { readOwnerConfig } from '../owner/config';
import { credentials, listAccounts } from '../owner/accounts';
import type { Deps } from '../owner/routes';
import { mastodonRead, UpstreamError } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { randomToken } from '../util/b64';
import { fenced, object, packet, Refusal, size, visible } from './format';
import type { Row } from './format';
import { cursor, saveRef } from './refs';
import { optedOut } from './review';
import { createdAt, remoteId } from './conversation';

export const followSchema = z.strictObject({
  via: z.string().min(1).max(32).optional(),
  action: z.enum(['status', 'next', 'save', 'history', 'rubric']),
  ticket: z.string().max(32).optional(),
  verdict: z.enum(['follow', 'wait', 'skip']).optional(),
  text: z.string().trim().min(1).max(400).optional(),
  cursor: z.string().max(84).optional(),
});
const initial =
  'Would you want this person in your feed next week? Look for thoughtful exchanges, shared interests and recurring original writing. A like alone is insufficient.';
const limit = 3;
const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
function budgetWindow(now: number) {
  const today = calendar.format(now * 1000);
  let reset = Math.floor(now / 3600) * 3600 + 3600;
  while (calendar.format(reset * 1000) === today) reset += 3600;
  return { today, reset };
}
interface Candidate {
  seq: number;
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
const eligible = `c.owner=?1 AND c.account=?2 AND c.eligible_at<=?3 AND c.day IS NOT ?4
  AND NOT EXISTS (SELECT 1 FROM reader_decisions d JOIN mcp_refs m USING(owner,account,ref)
    WHERE d.owner=c.owner AND d.account=c.account AND d.kind='pass' AND m.kind='account' AND m.remote_id=c.remote_id)
  AND NOT EXISTS (SELECT 1 FROM owned_accounts a WHERE a.owner=c.owner AND a.instance=?5 AND a.account_id=c.remote_id)`;
const relationship = z.object({
  id: z.string(),
  following: z.boolean(),
  followed_by: z.boolean(),
  requested: z.boolean(),
  blocking: z.boolean(),
  blocked_by: z.boolean(),
  muting: z.boolean(),
});
export async function followReview(
  env: Env,
  deps: Deps,
  owner: string,
  grant: string,
  input: unknown,
) {
  const parsed = followSchema.safeParse(input);
  if (!parsed.success) throw new Refusal('invalid_arguments');
  const { via: label, action, ticket, verdict, text, cursor: token } = parsed.data;
  if (
    (action === 'save'
      ? !ticket || !verdict
      : ticket !== undefined || (action !== 'history' && verdict !== undefined)) ||
    (action === 'save' || action === 'rubric') !== !!text ||
    (token !== undefined && (action !== 'history' || !/^\d{1,16}\.[A-Za-z0-9_-]{43}$/.test(token)))
  )
    throw new Refusal('invalid_arguments');
  const db = env.DB,
    now = deps.now(),
    { today, reset } = budgetWindow(now);
  const budget = async () => {
    const used = await db
      .prepare('SELECT count(*) n FROM follow_candidates WHERE owner=? AND day=?')
      .bind(owner, today)
      .first<number>('n');
    return {
      daily_limit: limit,
      remaining: limit - (used ?? 0),
      reset_at: new Date(reset * 1000).toISOString(),
    };
  };
  const allowance = await budget();
  if (!label && action !== 'next' && action !== 'status') throw new Refusal('invalid_arguments');
  if (!label && action === 'next' && allowance.remaining <= 0)
    return packet([], false, undefined, undefined, { ...allowance, stop: 'daily_limit' });
  if (!label && action === 'status') {
    const counts = await db
      .prepare(
        `SELECT count(DISTINCT a.id) AS accounts,
      count(c.reviewed_at) AS reviewed,
      count(CASE WHEN c.eligible_at<=?2 AND c.day IS NOT ?3 THEN 1 END) AS awaiting_screening
      FROM owned_accounts a LEFT JOIN follow_candidates c ON c.account=a.id AND c.owner=a.owner
      WHERE a.owner=?1 AND a.discovery=1 AND a.status='active'`,
      )
      .bind(owner, now, today)
      .first();
    return packet([{ ...counts, ...allowance }]);
  }
  const via =
    label ??
    (await db
      .prepare(
        `SELECT a.label FROM follow_candidates c
    JOIN owned_accounts a ON a.id=c.account AND a.owner=c.owner
    WHERE c.owner=?1 AND a.status='active' AND a.discovery=1 AND c.eligible_at<=?2 AND c.day IS NOT ?3
      AND NOT EXISTS (SELECT 1 FROM reader_decisions d JOIN mcp_refs m USING(owner,account,ref)
        WHERE d.owner=c.owner AND d.account=c.account AND d.kind='pass' AND m.kind='account' AND m.remote_id=c.remote_id)
      AND NOT EXISTS (SELECT 1 FROM owned_accounts o WHERE o.owner=c.owner AND o.instance=a.instance AND o.account_id=c.remote_id)
    ORDER BY c.strength DESC,c.last_touch DESC,c.seq DESC LIMIT 1`,
      )
      .bind(owner, now, today)
      .first<string>('label'));
  if (!via) return packet([], false, undefined, undefined, { ...allowance, stop: 'empty' });
  const accounts = await listAccounts(db, owner);
  const account = accounts.find((a) => a.label === via && a.status === 'active');
  if (!account) throw new Refusal('forbidden_by_policy');
  if (!account.discovery) throw new Refusal('discovery_disabled');
  const key = [owner, account.id];
  const note = visible(text, action === 'save' ? 240 : 400);
  if (text && !note) throw new Refusal('invalid_arguments');
  if (action === 'rubric') {
    await db
      .prepare(
        'INSERT OR REPLACE INTO follow_rubrics(owner,account,rubric,revised_at) VALUES(?,?,?,?)',
      )
      .bind(...key, note, now)
      .run();
    return packet([{ via, rubric: fenced(note, 400), revised_at: now }]);
  }
  if (action === 'save') {
    const changed = await db
      .prepare(
        `UPDATE follow_candidates SET verdict=?,reason=?,reviewed_at=?,ticket=NULL,eligible_at=NULL,strength=0
      WHERE owner=? AND account=? AND ticket=?`,
      )
      .bind(verdict, note, now, ...key, ticket)
      .run();
    if (!changed.meta.changes) throw new Refusal('invalid_ticket');
    return packet([{ via, verdict, reviewed_at: now, saved: true }]);
  }
  const address = (handle: string) =>
    handle.includes('@') ? handle : handle + '@' + account.instance;
  if (action === 'history') {
    const scope = [...key, grant, 'follow_history', verdict ?? ''];
    const [before = '', signature = ''] = (token ?? '').split('.');
    if (before) await cursor(env.TOKEN_MASTER_KEY, scope, before, signature);
    const saved = (
      await db
        .prepare(
          `SELECT * FROM follow_candidates WHERE owner=? AND account=? AND reviewed_at IS NOT NULL AND seq<? AND (?4 IS NULL OR verdict=?4) ORDER BY seq DESC LIMIT 6`,
        )
        .bind(...key, before ? Number(before) : Number.MAX_SAFE_INTEGER, verdict ?? null)
        .all<Candidate>()
    ).results;
    const rows: Row[] = [];
    let last = 0;
    for (const item of saved) {
      const row = {
        via,
        handle: fenced(address(item.handle), 260),
        verdict: item.verdict,
        reason: fenced(item.reason, 240),
        reviewed_at: item.reviewed_at,
      };
      if (rows.length >= 5 || size(packet([...rows, row], true, '0'.repeat(84))) > 4096) break;
      rows.push(row);
      last = item.seq;
    }
    const next =
      last && rows.length < saved.length
        ? await cursor(env.TOKEN_MASTER_KEY, scope, String(last))
        : undefined;
    return packet(rows, !!next, next);
  }
  const rubric =
    (await db
      .prepare('SELECT rubric FROM follow_rubrics WHERE owner=? AND account=?')
      .bind(...key)
      .first<string>('rubric')) ?? initial;
  const where = [...key, now, today, account.instance];
  if (action === 'status') {
    const waiting = await db
      .prepare('SELECT count(*) n FROM follow_candidates c WHERE ' + eligible)
      .bind(...where)
      .first<number>('n');
    const done = await db
      .prepare(
        'SELECT count(*) n FROM follow_candidates WHERE owner=? AND account=? AND reviewed_at IS NOT NULL',
      )
      .bind(...key)
      .first<number>('n');
    const open = (
      await db
        .prepare(
          'SELECT ticket,handle FROM follow_candidates WHERE owner=? AND account=? AND ticket IS NOT NULL AND day=?',
        )
        .bind(...key, today)
        .all<Candidate>()
    ).results;
    return packet([
      {
        via,
        ...allowance,
        awaiting_screening: waiting,
        reviewed: done,
        rubric: fenced(rubric, 400),
        open: open.map((c) => ({ ticket: c.ticket, handle: fenced(address(c.handle), 96) })),
      },
    ]);
  }
  if (allowance.remaining <= 0)
    return packet([], false, undefined, undefined, { ...allowance, stop: 'daily_limit' });
  const pool = (
    await db
      .prepare(
        'SELECT * FROM follow_candidates c WHERE ' +
          eligible +
          ' ORDER BY strength DESC,last_touch DESC,seq DESC LIMIT 24',
      )
      .bind(...where)
      .all<Candidate>()
  ).results;
  if (!pool.length) return packet([], false, undefined, undefined, { ...allowance, stop: 'empty' });
  const config = await readOwnerConfig(env);
  if (!config) throw new Refusal('instance_unavailable');
  const creds = await credentials(db, config.masterKey, owner, account.id);
  const instance = parseInstance(account.instance, config.allowHttpLoopback);
  if (
    !creds ||
    !instance ||
    !['read:accounts', 'read:follows', 'read:statuses'].every((s) =>
      account.scopes_granted?.includes(s),
    )
  )
    throw new Refusal('insufficient_scope');
  const get = (path: string, params = new URLSearchParams()) =>
    mastodonRead(deps.fetch, instance.baseUrl, creds.token, '/api/v1/accounts/' + path, params);
  const params = new URLSearchParams();
  for (const person of pool) params.append('id[]', remoteId(person.remote_id));
  const rels = z.array(relationship).parse(await get('relationships', params));
  const omitted: number[] = [];
  const choices = pool.filter((c) => {
    const rel = rels.find((r) => r.id === c.remote_id);
    if (!rel || rel.following || rel.requested || rel.blocking || rel.blocked_by || rel.muting) {
      omitted.push(c.seq);
      return false;
    }
    return true;
  });
  const defer = async () => {
    if (omitted.length)
      await db
        .prepare(
          'UPDATE follow_candidates SET eligible_at=? WHERE owner=? AND account=? AND seq IN (SELECT value FROM json_each(?)) AND eligible_at<=?',
        )
        .bind(now + 86400, ...key, JSON.stringify(omitted), now)
        .run();
  };
  await defer();
  omitted.length = 0;
  for (const person of choices.slice(0, 3)) {
    const id = remoteId(person.remote_id);
    let a: Row;
    try {
      a = object(await get(id));
    } catch (err) {
      if (!(err instanceof UpstreamError) || err.code !== 'not_found') throw err;
      omitted.push(person.seq);
      continue;
    }
    if (a['id'] !== id || typeof a['acct'] !== 'string') throw new Refusal('instance_unavailable');
    const handle = address(a['acct'].toLowerCase());
    if (
      !/^[a-z0-9_]+@[a-z0-9.-]+$/.test(handle) ||
      handle.length > 260 ||
      a['bot'] ||
      a['moved'] ||
      a['suspended'] ||
      optedOut(a) ||
      config.ownerHandles.has(handle) ||
      accounts.some((o) => o.handle === handle)
    ) {
      omitted.push(person.seq);
      continue;
    }
    const posts = z
      .array(z.unknown())
      .max(10)
      .parse(await get(id + '/statuses', new URLSearchParams({ limit: '10' })))
      .map(object)
      .filter((p) => object(p['account'])['id'] === id && p['visibility'] === 'public');
    const originals = posts.filter((p) => !p['reblog']);
    const claim = randomToken(12);
    // One conditional write serializes competing grants and daily reservations.
    const result = await db
      .prepare(
        `UPDATE follow_candidates SET ticket=?1,day=?2,identity=?3,handle=?3
      WHERE owner=?4 AND account=?5 AND seq=?6 AND eligible_at<=?7 AND day IS NOT ?2
      AND (SELECT count(*) FROM follow_candidates WHERE owner=?4 AND day=?2)<?8
      AND NOT EXISTS(SELECT 1 FROM follow_candidates WHERE owner=?4 AND day=?2 AND identity=?3)
      AND EXISTS(SELECT 1 FROM owned_accounts WHERE owner=?4 AND id=?5 AND status='active' AND discovery=1)`,
      )
      .bind(claim, today, handle, ...key, person.seq, now, limit)
      .run();
    if (!result.meta.changes) {
      omitted.push(person.seq);
      continue;
    }
    await defer();
    const ref = await saveRef(db, owner, account.id, account.instance, 'account', id);
    const examples: Row[] = [];
    const row = {
      via,
      ticket: claim,
      ref,
      handle: fenced(handle, 260),
      bio: fenced(a['note'], 140),
      interaction: person.kind,
      touches: person.touches,
      last_touch: person.last_touch,
      followed_by: rels.find((rel) => rel.id === id)?.followed_by,
      sampled: posts.length,
      boosts: posts.length - originals.length,
      examples,
      previous: person.verdict
        ? {
            verdict: person.verdict,
            reason: fenced(person.reason, 120),
            reviewed_at: person.reviewed_at,
          }
        : null,
    };
    const coverage = { ...(await budget()), rubric: fenced(rubric, 400) };
    if (size(packet([row], false, undefined, undefined, coverage)) > 4096) {
      coverage.rubric = fenced(rubric, 140);
      row.bio = fenced(a['note'], 60);
    }
    for (const post of originals.slice(0, 3)) {
      examples.push({
        ref: await saveRef(db, owner, account.id, account.instance, 'status', remoteId(post['id'])),
        created_at: createdAt(post['created_at']),
        reply: !!post['in_reply_to_id'],
        cw: fenced(post['spoiler_text'], 40),
        text: fenced(post['content'], 120),
      });
      if (size(packet([row], false, undefined, undefined, coverage)) > 4096) {
        examples.pop();
        break;
      }
    }
    return packet([row], false, undefined, undefined, coverage);
  }
  await defer();
  return packet([], false, undefined, undefined, {
    ...(await budget()),
    stop: 'no_match_in_sample',
  });
}
