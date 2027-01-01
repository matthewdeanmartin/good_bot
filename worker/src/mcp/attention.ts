import { z } from 'zod';
import { readOwnerConfig } from '../owner/config';
import { credentials, listAccounts } from '../owner/accounts';
import { mastodonRead } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import type { Deps } from '../owner/routes';
import { array, object, Refusal, fenced, packet, size } from './format';
import type { Row } from './format';
import { cursor, loadRef } from './refs';
import { audit } from '../audit';
import { refreshInbox } from '../cron/prep';

export const attentionSchema = z.strictObject({
  via: z.string().min(1).max(32),
  cursor: z
    .string()
    .regex(/^\d{1,20}\.[A-Za-z0-9_-]{43}$/)
    .optional(),
  since: z.iso.datetime({ offset: true }).optional(),
});
export const decisionSchema = z.strictObject({
  via: z.string().min(1).max(32),
  ref: z.string().regex(/^[ri]_[A-Za-z0-9_-]{16}$/),
  action: z.enum(['pass', 'seen', 'restore']),
});

interface Candidate {
  seq: number;
  ref: string;
  kind: string;
  status_id: string;
  body: string;
  cw: string | null;
  received_at: number;
  event_key: string;
}
export function priority(body: string) {
  if (
    /\b(donate|donation[s]?|fundraiser|fundraising|gofundme|cashapp|send money|financial assistance|buy me a coffee)\b/i.test(
      body,
    )
  )
    return null;
  if (/\b(deadline|urgent|by tomorrow|by tonight|time sensitive)\b/i.test(body)) return 'deadline';
  if (/\b(please|can you|could you|would you|need your|let me know)\b/i.test(body))
    return 'request';
  return /[\p{L}\p{N}].*[?？]/u.test(body) ? 'question' : null;
}

export async function inboxTool(
  env: Env,
  deps: Deps,
  owner: string,
  grant: string,
  name: string,
  input: unknown,
) {
  const parsed = (name === 'attention' ? attentionSchema : decisionSchema).safeParse(input);
  if (!parsed.success) throw new Refusal('invalid_arguments');
  const args = parsed.data;
  const db = env.DB;
  const account = (await listAccounts(db, owner)).find(
    (a) => a.label === args.via && a.status === 'active',
  );
  if (!account) throw new Refusal('forbidden_by_policy');
  const now = deps.now();
  if ('action' in args) {
    const kind = args.ref.startsWith('i_') ? 'seen' : 'pass';
    if (args.action !== kind && args.action !== 'restore') throw new Refusal('invalid_arguments');
    const valid =
      kind === 'pass'
        ? (await loadRef(db, owner, args.ref, 'account')).account === account.id
        : (await db
            .prepare('SELECT ref FROM items WHERE owner=? AND account=? AND ref=?')
            .bind(owner, account.id, args.ref)
            .first()) !== null;
    if (!valid) throw new Refusal('forbidden_by_policy');
    const statement =
      args.action === 'restore'
        ? 'DELETE FROM reader_decisions WHERE owner=?1 AND account=?2 AND kind=?3 AND ref=?4 AND at<=?5'
        : 'INSERT OR REPLACE INTO reader_decisions(owner,account,kind,ref,at) VALUES(?,?,?,?,?)';
    await db.prepare(statement).bind(owner, account.id, kind, args.ref, now).run();
    await audit(db, now, {
      owner,
      actor: 'mcp:secretary',
      action: 'review.decision',
      outcome: 'ok',
      target: account.id,
      detail: args.action,
    });
    return packet([{ via: account.label, action: args.action, ref: args.ref }]);
  }
  const config = await readOwnerConfig(env);
  if (!account.secondary_attention || !config || config.ownerHandles.has(account.handle))
    throw new Refusal('attention_disabled');
  const creds = await credentials(db, config.masterKey, owner, account.id);
  const instance = parseInstance(account.instance, config.allowHttpLoopback);
  if (
    !creds ||
    !instance ||
    !['read:statuses', 'read:notifications'].every((scope) =>
      account.scopes_granted?.includes(scope),
    )
  )
    throw new Refusal('insufficient_scope');
  const get = (path: string, params: Record<string, string> = {}) =>
    mastodonRead(deps.fetch, instance.baseUrl, creds.token, path, new URLSearchParams(params));
  const since = args.since ? Math.floor(Date.parse(args.since) / 1000) : now - 86400;
  const scope = [owner, account.id, account.instance, grant, 'attention', args.since ?? 'day'];
  const [anchor = '', sig = ''] = (args.cursor ?? '').split('.');
  if (anchor) await cursor(env.TOKEN_MASTER_KEY, scope, anchor, sig);
  // A next page continues the list it came from.
  const stale = anchor ? 0 : await refreshInbox(env, deps, owner, { account: account.id });
  const items = (
    await db
      .prepare(
        `SELECT i.rowid AS seq,i.ref,i.kind,i.status_id,substr(i.body,1,4096) AS body,i.cw,i.received_at,i.event_key FROM items i JOIN owned_accounts a ON a.id=i.account AND a.owner=i.owner
 WHERE i.owner=? AND i.account=? AND i.received_at>=? AND i.kind IN ('dm','mention','reply') AND i.sender_id<>a.account_id AND i.body IS NOT NULL AND (i.kind='dm' OR i.visibility IS NOT 'direct')
 AND (?4='' OR (i.received_at,i.rowid)<=(SELECT received_at,rowid FROM items WHERE owner=?1 AND account=?2 AND rowid=?4))
 AND NOT EXISTS(SELECT 1 FROM reader_decisions d WHERE d.owner=i.owner AND d.account=i.account AND d.kind='seen' AND d.ref=i.ref)
 ORDER BY i.received_at DESC,i.rowid DESC LIMIT 101`,
      )
      .bind(owner, account.id, since, anchor)
      .all<Candidate>()
  ).results;
  if (anchor && !items.length) throw new Refusal('invalid_cursor');
  const candidates = items.slice(0, 100).filter((i) => priority(i.body));
  let resume = items[100]?.seq;
  const unread = new Set<string>();
  if (candidates.some((i) => i.kind === 'dm')) {
    for (const row of array(await get('/api/v1/conversations', { limit: '10' }))) {
      const last = object(object(row)['last_status']);
      if (
        object(row)['unread'] === true &&
        last['visibility'] === 'direct' &&
        typeof last['id'] === 'string'
      )
        unread.add(last['id']);
    }
  }
  const others = candidates.filter((i) => i.kind !== 'dm');
  const marker = others.length
    ? object(
        object(await get('/api/v1/markers', { 'timeline[]': 'notifications' }))['notifications'],
      )['last_read_id']
    : null;
  const mine = await db
    .prepare('SELECT account_id FROM owned_accounts WHERE owner=? AND id=?')
    .bind(owner, account.id)
    .first<string>('account_id');
  const rows: Row[] = [];
  let checked = 0;
  for (const i of candidates) {
    const dm = i.kind === 'dm';
    if (dm && !unread.has(i.status_id)) continue;
    if (!dm) {
      const id = i.event_key.split(':')[1];
      if (
        typeof marker !== 'string' ||
        !/^\d+$/.test(marker) ||
        !id ||
        !/^\d+$/.test(id) ||
        BigInt(id) <= BigInt(marker)
      )
        continue;
      if (checked++ >= 5) {
        resume = i.seq;
        break;
      }
      const context = object(await get('/api/v1/statuses/' + i.status_id + '/context'));
      if (
        !Array.isArray(context['descendants']) ||
        array(context['descendants']).some((d) => object(object(d)['account'])['id'] === mine)
      )
        continue;
    }
    const row = {
      via: account.label,
      ref: i.ref,
      kind: i.kind,
      at: i.received_at,
      cw: fenced(i.cw, 80),
      reason: priority(i.body),
      read_evidence: dm ? 'unread_conversation' : 'after_marker',
      review_only: !dm,
      ...(dm ? {} : { snippet: fenced(i.body, 120) }),
    };
    if (size(packet([...rows, row], false)) > 3500) {
      resume = i.seq;
      break;
    }
    rows.push(row);
  }
  const next = resume ? await cursor(env.TOKEN_MASTER_KEY, scope, String(resume)) : undefined;
  return packet(rows, !!next, next, undefined, {
    ...(stale ? { not_refreshed: true } : {}),
    scanned: Math.min(100, items.length),
    window_start: since,
    conversation_limit: 10,
    notification_marker: typeof marker === 'string',
  });
}
