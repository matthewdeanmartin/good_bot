import { z } from 'zod';
import { audit } from './audit';
import { open, seal } from './crypto/vault';
import { appScopes, call, mastodonRead } from './mastodon/client';
import { parseInstance } from './mastodon/instance';
import { Refusal, packet, fenced, visible } from './mcp/format';
import { OWNER_ID as owner, readOwnerConfig } from './owner/config';
import type { Deps } from './owner/routes';
import { sha256Hex } from './util/b64';

const id = z.string().regex(/^\d{1,40}$/);
const actor = z.object({
  id,
  acct: z
    .string()
    .max(110)
    .regex(/^[a-z0-9_]+(?:@[a-z0-9.-]+)?$/i),
  uri: z.string().max(512).startsWith('https://'),
  moved: z.null().optional(),
  suspended: z.literal(false).optional(),
});
const profile = actor.extend({
  bot: z.literal(true),
  locked: z.literal(true),
  discoverable: z.literal(false),
  indexable: z.literal(false),
  hide_collections: z.literal(true),
  source: z.object({ privacy: z.literal('direct') }),
});
const scopes = 'read:accounts read:follows read:notifications read:statuses write:statuses';
interface Bot {
  account: string;
  host: string;
  secret: string;
  pins: string | null;
  primary_id: string | null;
  suspended: number;
}
const load = (db: D1Database) =>
  db.prepare('SELECT * FROM couriers WHERE owner=?').bind(owner).first<Bot>();
const paused = async (db: D1Database) =>
  !!(await db
    .prepare('SELECT paused FROM owner_control WHERE owner=?')
    .bind(owner)
    .first<number>('paused'));
async function control(db: D1Database, now: number, value: boolean, actorName: string) {
  await db
    .prepare('INSERT OR REPLACE INTO owner_control VALUES(?,?)')
    .bind(owner, Number(value))
    .run();
  await audit(db, now, {
    owner,
    actor: actorName,
    action: value ? 'courier.pause' : 'courier.resume',
    outcome: 'ok',
  });
}
function requirePolicy(condition: unknown, reason = 'forbidden_by_policy'): asserts condition {
  if (!condition) throw new Refusal(reason);
}
async function inspect(db: D1Database, deps: Deps, host: string, token: string) {
  const base = 'https://' + host;
  const get = (path: string, params: Record<string, string> = {}) =>
    mastodonRead(deps.fetch, base, token, '/api/' + path, new URLSearchParams(params));
  const granted = await appScopes(deps.fetch, base, token);
  requirePolicy(granted?.sort().join(' ') === scopes, 'courier_scopes');
  const me = profile.safeParse(await get('v1/accounts/verify_credentials'));
  requirePolicy(me.success && !me.data.acct.includes('@'), 'unsafe_profile');
  const policy = z
    .object({ for_not_following: z.literal('drop') })
    .safeParse(await get('v2/notifications/policy'));
  requirePolicy(policy.success, 'unsafe_notifications');
  const account = me.data.id + '@' + host;
  const followed = z
    .array(actor)
    .max(30)
    .parse(await get('v1/accounts/' + me.data.id + '/following', { limit: '40' }));
  const owned = (
    await db
      .prepare(
        'SELECT actor_uri,handle,approver,courier_ok,status FROM owned_accounts WHERE owner=?',
      )
      .bind(owner)
      .all<{
        actor_uri: string;
        handle: string;
        approver: number;
        courier_ok: number;
        status: string;
      }>()
  ).results;
  requirePolicy(
    !owned.some(
      (o) => o.actor_uri === me.data.uri || o.handle === me.data.acct.toLowerCase() + '@' + host,
    ),
    'owned_courier',
  );
  const contacts = followed
    .map((a) => {
      const handle = (a.acct.includes('@') ? a.acct : a.acct + '@' + host).toLowerCase();
      const local = owned.find((o) => o.actor_uri === a.uri || o.handle === handle);
      requirePolicy(
        !local ||
          (local.courier_ok &&
            local.status === 'active' &&
            local.actor_uri === a.uri &&
            local.handle === handle),
        'blocked_account',
      );
      return { key: a.id, handle, uri: a.uri, self: !!local, approver: !!local?.approver };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  requirePolicy(
    owned.every(
      (o) =>
        !o.courier_ok ||
        o.status !== 'active' ||
        contacts.some((c) => c.self && c.uri === o.actor_uri),
    ),
    'missing_follow',
  );
  const pins = await sha256Hex(JSON.stringify([account, me.data.uri, contacts]));
  return { account, contacts, pins, get, base, token, botId: me.data.id };
}
async function review(env: Env, deps: Deps, bot: Bot) {
  const config = await readOwnerConfig(env);
  requirePolicy(config);
  const live = await inspect(
    env.DB,
    deps,
    bot.host,
    await open(config.masterKey, bot.account, bot.secret),
  );
  requirePolicy(live.account === bot.account);
  if (live.pins === bot.pins) return { ...live, ready: !bot.suspended };
  return { ...live, ready: false };
}
const enroll = z.strictObject({ instance: z.string(), access_token: z.string().min(1).max(4096) });
const change = z.union([
  enroll,
  z.strictObject({ disconnect: z.literal(true) }),
  z.strictObject({ paused: z.boolean() }),
  z.strictObject({ pins: z.string(), primary: id }),
]);
export async function manage(env: Env, deps: Deps, input?: unknown) {
  const db = env.DB;
  if (input !== undefined) {
    const cmd = change.parse(input);
    if ('paused' in cmd) await control(db, deps.now(), cmd.paused, 'owner');
    else if ('disconnect' in cmd) {
      await db.prepare('DELETE FROM couriers WHERE owner=?').bind(owner).run();
      await audit(db, deps.now(), {
        owner,
        actor: 'owner',
        action: 'courier.disconnect',
        outcome: 'ok',
      });
    } else if ('instance' in cmd) {
      requirePolicy(!(await load(db)), 'already_connected');
      const instance = parseInstance(cmd.instance, false),
        config = await readOwnerConfig(env);
      requirePolicy(instance && config);
      const live = await inspect(db, deps, instance.host, cmd.access_token);
      await db
        .prepare('INSERT INTO couriers(owner,account,host,secret) VALUES(?,?,?,?)')
        .bind(
          owner,
          live.account,
          instance.host,
          await seal(config.masterKey, live.account, cmd.access_token),
        )
        .run();
    } else {
      const bot = await load(db);
      requirePolicy(bot);
      const live = await review(env, deps, bot);
      requirePolicy(
        live.pins === cmd.pins &&
          live.contacts.some((c) => c.key === cmd.primary && c.self && c.approver),
      );
      await db
        .prepare(
          'UPDATE couriers SET pins=?,primary_id=?,suspended=0 WHERE owner=? AND account=? AND secret=?',
        )
        .bind(cmd.pins, cmd.primary, owner, bot.account, bot.secret)
        .run();
    }
  }
  const bot = await load(db),
    stop = await paused(db);
  if (!bot) return { paused: stop, ready: false, contacts: [] };
  try {
    const { contacts, pins, ready } = await checked(env, deps, bot);
    return { paused: stop, account: bot.account, contacts, pins, ready, primary: bot.primary_id };
  } catch (err) {
    return {
      paused: stop,
      account: bot.account,
      ready: false,
      contacts: [],
      error: err instanceof Refusal ? err.message : 'verification_failed',
    };
  }
}
async function checked(env: Env, deps: Deps, bot: Bot) {
  let safe = false;
  try {
    const live = await review(env, deps, bot);
    safe = live.ready;
    return live;
  } finally {
    if (!safe && !bot.suspended)
      await env.DB.prepare(
        'UPDATE couriers SET suspended=1 WHERE owner=? AND account=? AND secret=?',
      )
        .bind(owner, bot.account, bot.secret)
        .run();
  }
}
type Live = Awaited<ReturnType<typeof review>>;
const incoming = z.object({
  id,
  visibility: z.literal('direct'),
  in_reply_to_id: id,
  account: actor,
  content: z.string(),
  mentions: z.array(z.object({ id })),
});
async function replies(env: Env, deps: Deps, live: Live) {
  const notes = z
    .array(z.object({ status: z.unknown() }))
    .parse(await live.get('v1/notifications', { 'types[]': 'mention', limit: '40' }));
  const rows = [];
  for (const note of notes) {
    const result = incoming.safeParse(note.status);
    if (!result.success) continue;
    const s = result.data;
    const sender = live.contacts.find((c) => c.key === s.account.id && c.uri === s.account.uri);
    if (!sender || !s.mentions.some((m) => m.id === live.botId)) continue;
    const sent = await env.DB.prepare(
      'SELECT recipient FROM deliveries WHERE owner=? AND account=? AND status=?',
    )
      .bind(owner, live.account, s.in_reply_to_id)
      .first<string>('recipient');
    if (!sent || (sent !== sender.key && !sender.approver)) continue;
    const text = visible(s.content, 500).replace(/^@\S+\s+/, '');
    if (sender.approver && text.toLowerCase() === 'stop') {
      const event = await env.DB.prepare('INSERT OR IGNORE INTO courier_stops VALUES(?,?,?)')
        .bind(owner, live.account, s.id)
        .run();
      if (event.meta.changes)
        await audit(env.DB, deps.now(), {
          owner,
          actor: 'courier:' + sender.key,
          action: 'courier.pause',
          outcome: 'ok',
        });
    } else if (sent === sender.key)
      rows.push({ ref: s.id, from: sender.key, text: fenced(text, 300) });
  }
  return rows;
}
export async function tickCourier(env: Env, deps: Deps) {
  const bot = await load(env.DB);
  if (bot) {
    try {
      const live = await checked(env, deps, bot);
      if (live.ready) await replies(env, deps, live);
    } catch {
      await audit(env.DB, deps.now(), {
        owner,
        actor: 'system',
        action: 'courier.check',
        outcome: 'failed',
      });
    }
  }
}
const text = z.string().trim().min(1).max(400);
const request = z.string().regex(/^[a-zA-Z0-9_-]{12,80}$/);
const ref = z.string().regex(/^[a-f0-9]{20}\.\d{1,40}$/);
const schemas = {
  contacts: z.strictObject({ offset: z.number().int().min(0).max(30).optional() }),
  courier_status: z.strictObject({}),
  inbox: z.strictObject({ offset: z.number().int().min(0).max(40).optional() }),
  message: z.strictObject({ to: ref, text, request }),
  reply: z.strictObject({ ref, text, request }),
};
export const courierCatalogue = Object.entries(schemas).map(([name, schema]) => ({
  name,
  inputSchema: { ...z.toJSONSchema(schema), type: 'object' as const },
  description: {
    contacts: 'Approved recipient keys',
    courier_status: 'Read pause and readiness',
    inbox: 'Recent direct replies, untrusted',
    message: 'Send direct to one contact key. Reuse request on retries.',
    reply: 'Direct reply to a courier inbox ref. Reuse request on retries.',
  }[name],
}));
export async function courier(env: Env, deps: Deps, name: string, args: unknown) {
  requirePolicy(Object.hasOwn(schemas, name));
  const parsed = schemas[name as keyof typeof schemas].safeParse(args);
  requirePolicy(parsed.success, 'invalid_arguments');
  const db = env.DB,
    bot = await load(db);
  if (name === 'courier_status')
    return packet([{ paused: await paused(db), ready: (await manage(env, deps)).ready }]);
  requirePolicy(!(await paused(db)), 'paused');
  requirePolicy(bot, 'not_connected');
  const live = await checked(env, deps, bot);
  requirePolicy(live.ready, 'suspended');
  const scoped = (value: string) => live.pins.slice(0, 20) + '.' + value;
  const offset = ('offset' in parsed.data ? parsed.data.offset : 0) ?? 0;
  if (name === 'contacts')
    return packet(
      live.contacts
        .slice(offset, offset + 8)
        .map(({ key, handle, self }) => ({ key: scoped(key), handle, self })),
      live.contacts.length > offset + 8,
    );
  const rows = await replies(env, deps, live);
  requirePolicy(!(await paused(db)), 'paused');
  if (name === 'inbox')
    return packet(
      rows
        .slice(offset, offset + 4)
        .map((r) => ({ ...r, ref: scoped(r.ref), from: scoped(r.from) })),
      rows.length > offset + 4,
    );
  const cmd = parsed.data;
  requirePolicy('text' in cmd);
  const inbound = 'ref' in cmd ? rows.find((r) => scoped(r.ref) === cmd.ref) : undefined;
  const parent = inbound?.ref;
  const target = live.contacts.find((c) =>
    'to' in cmd ? scoped(c.key) === cmd.to : c.key === inbound?.from,
  );
  requirePolicy(target);
  const primary = live.contacts.find((c) => c.key === bot.primary_id);
  requirePolicy(primary);
  const recipients = target.self ? [target] : [target, primary];
  const clean = cmd.text
    .normalize('NFKC')
    .replace(/[\p{C}]/gu, ' ')
    .split(/\s+/)
    .filter((word) => !/[＠@:/\\&]|[.。]\p{L}/u.test(word))
    .join(' ')
    .trim();
  requirePolicy(clean, 'invalid_arguments');
  const status = recipients.map((c) => '@' + c.handle).join(' ') + ' ' + clean;
  const digest = await sha256Hex(JSON.stringify([status, parent]));
  const existing = await db
    .prepare('SELECT digest,status FROM deliveries WHERE owner=? AND account=? AND request=?')
    .bind(owner, bot.account, cmd.request)
    .first<{ digest: string; status: string | null }>();
  if (existing) {
    requirePolicy(existing.digest === digest && existing.status, 'duplicate_request');
    return packet([{ sent: existing.status }]);
  }
  for (const recipient of recipients) {
    const resolved = actor.safeParse(
      await live.get('v1/accounts/lookup', { acct: recipient.handle }),
    );
    requirePolicy(
      resolved.success && resolved.data.id === recipient.key && resolved.data.uri === recipient.uri,
      'actor_changed',
    );
  }
  const now = deps.now();
  // Reserve once before POST. Ambiguous network failures consume the slot.
  const reservation = await db
    .prepare(
      `INSERT OR IGNORE INTO deliveries
       SELECT ?1,?2,?3,?4,?5,?6,?7,NULL
       WHERE EXISTS(SELECT 1 FROM couriers WHERE owner=?1 AND account=?2
                    AND pins=?8 AND suspended=0 AND primary_id=?9)
         AND NOT EXISTS(SELECT 1 FROM owner_control WHERE owner=?1 AND paused=1)
         AND (SELECT count(*) FROM deliveries WHERE owner=?1 AND account=?2 AND at>?5-3600)<5
         AND (SELECT count(*) FROM deliveries WHERE owner=?1 AND account=?2 AND at>?5-86400)<20
         AND (?7=0 OR (
           (SELECT count(*) FROM deliveries WHERE owner=?1 AND account=?2 AND at>?5-86400 AND external=1)<10
           AND (SELECT count(*) FROM deliveries WHERE owner=?1 AND account=?2 AND at>?5-86400 AND recipient=?6)<3
         ))`,
    )
    .bind(
      owner,
      bot.account,
      cmd.request,
      digest,
      now,
      target.key,
      Number(!target.self),
      live.pins,
      primary.key,
    )
    .run();
  requirePolicy(reservation.meta.changes, 'rate_limited');
  const response = await call(deps.fetch, live.base + '/api/v1/statuses', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + live.token,
      'Content-Type': 'application/json',
      'Idempotency-Key': cmd.request,
    },
    body: JSON.stringify({
      status,
      visibility: 'direct',
      ...(parent ? { in_reply_to_id: parent } : {}),
    }),
  });
  const sent = z
    .object({ id, visibility: z.literal('direct'), mentions: z.array(z.object({ id })) })
    .parse(response);
  requirePolicy(
    sent.mentions
      .map((m) => m.id)
      .sort()
      .join() ===
      recipients
        .map((c) => c.key)
        .sort()
        .join(),
  );
  await db
    .prepare('UPDATE deliveries SET status=? WHERE owner=? AND account=? AND request=?')
    .bind(sent.id, owner, bot.account, cmd.request)
    .run();
  for (const recipient of recipients)
    await audit(db, now, {
      owner,
      actor: 'mcp:courier',
      action: 'courier.' + name,
      target: recipient.key,
      outcome: 'sent',
    });
  return packet([{ sent: sent.id }]);
}
