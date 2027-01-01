import { match, withheld } from './filters';
import { permalink } from './post';
import { z } from 'zod';
import { readOwnerConfig } from '../owner/config';
import { credentials, listAccounts } from '../owner/accounts';
import type { Deps } from '../owner/routes';
import { mastodonRead } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { randomToken } from '../util/b64';
import { fenced, packet, Refusal, size, visible } from './format';
import type { Row } from './format';
import { cursor, saveRef } from './refs';
import { screen } from './screen';
import { samples } from './signals';
import { refreshInbox } from '../cron/prep';
import { pollingSettings } from '../cron/window';
import type { Candidate } from './screen';
import { counts, pool, priority, rulesFor } from './discovery';
import { createdAt, remoteId } from './conversation';

export const followSchema = z.strictObject({
  via: z.string().min(1).max(32).optional(),
  action: z.enum(['status', 'next', 'save', 'history', 'rubric']),
  ticket: z.string().max(32).optional(),
  verdict: z.enum(['follow', 'wait', 'skip']).optional(),
  text: z.string().trim().min(1).max(400).optional(),
  cursor: z.string().max(84).optional(),
});
export const initial =
  'Would you want this person in your feed next week? Look for thoughtful exchanges, shared interests and recurring original writing. A like alone is insufficient.';

/** The owner's calendar day. Steps by 15 minutes, since some zones are not on the hour. */
export async function budgetWindow(db: D1Database, owner: string, now: number) {
  const calendar = new Intl.DateTimeFormat('en-CA', {
    timeZone: (await pollingSettings(db, owner)).timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const today = calendar.format(now * 1000);
  let reset = Math.floor(now / 900) * 900 + 900;
  while (calendar.format(reset * 1000) === today) reset += 900;
  return { today, reset };
}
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
    { today, reset } = await budgetWindow(db, owner, now);
  const { daily: limit } = await rulesFor(db, owner);
  const budget = async () => {
    const used = await db
      .prepare('SELECT count(*) n FROM follow_candidates WHERE owner=? AND day=?')
      .bind(owner, today)
      .first<number>('n');
    return {
      daily_limit: limit,
      remaining: Math.max(0, limit - (used ?? 0)),
      reset_at: new Date(reset * 1000).toISOString(),
    };
  };
  const allowance = await budget();
  if (!label && action !== 'next' && action !== 'status') throw new Refusal('invalid_arguments');
  if (!label && action === 'next' && allowance.remaining <= 0)
    return packet([], false, undefined, { ...allowance, stop: 'daily_limit' });
  // Nothing collects interactions in the background unless a callback is set.
  if (action === 'status' || (action === 'next' && allowance.remaining > 0)) {
    const account = label && (await listAccounts(db, owner)).find((a) => a.label === label)?.id;
    if (!label || account)
      await refreshInbox(env, deps, owner, {
        discovery: true,
        ...(account ? { account } : {}),
      });
  }
  if (!label && action === 'status') {
    return packet([{ ...(await counts(db, owner, now, today)), ...allowance }]);
  }
  const via =
    label ??
    (await db
      .prepare(
        pool +
          "SELECT label FROM pool WHERE state IN ('pending','qualified')" +
          priority +
          ' LIMIT 1',
      )
      .bind(owner, now, today, '')
      .first<string>('label'));
  if (!via) return packet([], false, undefined, { ...allowance, stop: 'empty' });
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
  if (action === 'status') {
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
        ...(await counts(db, owner, now, today, account.id)),
        rubric: fenced(rubric, 400),
        open: open.map((c) => ({ ticket: c.ticket, handle: fenced(address(c.handle), 96) })),
      },
    ]);
  }
  if (allowance.remaining <= 0)
    return packet([], false, undefined, { ...allowance, stop: 'daily_limit' });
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
  const choices = await screen(
    db,
    owner,
    account,
    now,
    today,
    get,
    new Set([...config.ownerHandles, ...accounts.map((o) => o.handle)]),
  );
  for (const { person, id, a, handle, posts, originals, metrics, signs, followed_by } of choices) {
    const claim = randomToken(12);
    // One conditional write serializes competing grants and daily reservations.
    const result = await db
      .prepare(
        `UPDATE follow_candidates SET ticket=?1,day=?2,identity=?3,handle=?3
      WHERE owner=?4 AND account=?5 AND seq=?6 AND revision=?9 AND screening='qualified' AND preference IS NOT 'exclude' AND eligible_at<=?7 AND day IS NOT ?2
      AND (SELECT count(*) FROM follow_candidates WHERE owner=?4 AND day=?2)<min(?8,coalesce((SELECT json_extract(settings,'$.daily') FROM discovery_settings WHERE owner=?4 AND account=''),3))
      AND NOT EXISTS(SELECT 1 FROM follow_candidates WHERE owner=?4 AND day=?2 AND identity=?3)
      AND EXISTS(SELECT 1 FROM owned_accounts WHERE owner=?4 AND id=?5 AND status='active' AND discovery=1)`,
      )
      .bind(claim, today, handle, ...key, person.seq, now, limit, person.revision)
      .run();
    if (!result.meta.changes) {
      continue;
    }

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
      followed_by,
      ...signs,
      metrics,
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
    if (size(packet([row], false, undefined, coverage)) > 4096) {
      coverage.rubric = fenced(rubric, 140);
      row.bio = fenced(a['note'], 60);
    }
    const shown = samples(
      originals.filter((p) => !match(p, 'account').hide),
      (p) => !!withheld(p, 'account'),
    );
    for (const { post, kind } of shown) {
      examples.push({
        ref: await saveRef(db, owner, account.id, account.instance, 'status', remoteId(post['id'])),
        created_at: createdAt(post['created_at']),
        kind,
        reply: !!post['in_reply_to_id'],
        cw: fenced(post['spoiler_text'], 40),
        ...permalink(post, account.instance),
        ...(withheld(post, 'account') ?? {
          text: fenced(post['content'], examples.length ? 120 : 280),
        }),
      });
      if (size(packet([row], false, undefined, coverage)) > 4096) {
        examples.pop();
        break;
      }
    }
    return packet([row], false, undefined, coverage);
  }

  return packet([], false, undefined, {
    ...(await budget()),
    stop: 'no_match_in_sample',
  });
}
