import { z } from 'zod';
import { audit } from './audit';
import { open, seal } from './crypto/vault';
import { appScopes, call, mastodonRead } from './mastodon/client';
import { parseInstance } from './mastodon/instance';
import { Refusal, packet, fenced, visible, size, object } from './mcp/format';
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
  // Stock Mastodon only offers followers-only as its most restrictive default.
  // Delivery below always supplies and verifies direct visibility independently.
  source: z.object({ privacy: z.enum(['private', 'direct']) }),
});
class CourierProfileError extends Refusal {
  constructor(
    readonly checks: string[],
    readonly handle: string,
  ) {
    super(
      checks.length === 1 && checks[0] === 'notifications'
        ? 'unsafe_notifications'
        : 'unsafe_profile',
    );
  }
}
interface FollowTarget {
  handle: string;
  uri: string;
}
class MissingFollow extends Refusal {
  constructor(
    readonly handle: string,
    readonly targets: FollowTarget[],
  ) {
    super('missing_follow');
  }
}

// Only an explicit owner status request gets relationship details. A stale or
// missing follow list must never enable messaging, even if the lookup succeeds.
async function followDetails(env: Env, deps: Deps, bot: Bot, problem: MissingFollow) {
  const config = await readOwnerConfig(env);
  requirePolicy(config);
  const token = await open(config.masterKey, bot.account, bot.secret);
  const get = (path: string, params: Record<string, string>) =>
    mastodonRead(
      deps.fetch,
      'https://' + bot.host,
      token,
      '/api/v1/accounts/' + path,
      new URLSearchParams(params),
    );
  const results = [];
  // Bound lookups on accounts with many links. The remaining names still appear.
  for (const [i, target] of problem.targets.entries()) {
    let status = 'unknown';
    if (i < 5) {
      try {
        const local = actor.parse(await get('lookup', { acct: target.handle }));
        const address = local.acct.includes('@') ? local.acct : local.acct + '@' + bot.host;
        if (local.uri !== target.uri || address.toLowerCase() !== target.handle)
          status = 'mismatch';
        else {
          const [rel] = z
            .array(z.object({ id, following: z.boolean(), requested: z.boolean() }))
            .parse(await get('relationships', { 'id[]': local.id }));
          if (rel?.id === local.id)
            status = rel.following ? 'syncing' : rel.requested ? 'pending' : 'missing';
        }
      } catch {
        // A remote account might not yet be known to the bot's server.
        status = 'unknown';
      }
    }
    results.push({ ...target, status });
  }
  return { handle: problem.handle, missing: results };
}
const scopes = 'read:accounts read:follows read:notifications read:statuses write:statuses';
const moderationScopes =
  'read:accounts read:follows read:notifications read:search read:statuses write:mutes write:statuses';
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
async function identify(
  db: D1Database,
  deps: Deps,
  host: string,
  token: string,
  owners: ReadonlySet<string>,
) {
  const base = 'https://' + host;
  const get = (path: string, params: Record<string, string> = {}) =>
    mastodonRead(deps.fetch, base, token, '/api/' + path, new URLSearchParams(params));
  const granted = await appScopes(deps.fetch, base, token);
  const actual = granted?.sort().join(' ');
  const moderation = granted?.includes('write:mutes') === true;
  const approvals = granted?.includes('write:follows') === true;
  const expected = (moderation ? moderationScopes : scopes).split(' ');
  if (approvals) expected.push('write:follows');
  requirePolicy(actual === expected.sort().join(' '), 'courier_scopes');
  const raw = await get('v1/accounts/verify_credentials');
  const me = actor.safeParse(raw);
  requirePolicy(me.success && !me.data.acct.includes('@'), 'invalid_courier_identity');
  const handle = me.data.acct.toLowerCase() + '@' + host;
  requirePolicy(!owners.has(handle), 'owned_courier');
  const account = me.data.id + '@' + host;
  const owned = (
    await db
      .prepare(
        'SELECT label,account_id,instance,actor_uri,handle,approver,courier_ok,status FROM owned_accounts WHERE owner=?',
      )
      .bind(owner)
      .all<{
        label: string;
        account_id: string;
        instance: string;
        actor_uri: string | null;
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

  return { raw, me, owned, account, handle, get, base, moderation, approvals };
}

async function inspect(
  db: D1Database,
  deps: Deps,
  host: string,
  token: string,
  owners: ReadonlySet<string>,
) {
  const { raw, me, owned, account, handle, get, base, moderation, approvals } = await identify(
    db,
    deps,
    host,
    token,
    owners,
  );
  const verified = profile.safeParse(raw);
  const checks = new Set<string>();
  if (!verified.success) {
    // Identity already passed. Return only fixed setting keys, never profile values.
    for (const { path } of verified.error.issues) {
      checks.add(path[0] === 'source' ? 'privacy' : String(path[0]));
    }
  }
  const policy = z
    .object({ for_not_following: z.literal('drop') })
    .safeParse(await get('v2/notifications/policy'));
  if (!policy.success) checks.add('notifications');
  if (checks.size) throw new CourierProfileError([...checks], handle);
  const followed = z
    .array(actor)
    .max(30)
    .parse(await get('v1/accounts/' + me.data.id + '/following', { limit: '40' }));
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
  const missing = owned.filter(
    (o) =>
      o.courier_ok &&
      o.status === 'active' &&
      !contacts.some((c) => c.self && c.uri === o.actor_uri),
  );
  if (missing.length)
    throw new MissingFollow(
      handle,
      missing.map((o) => ({ handle: o.handle, uri: o.actor_uri ?? '' })),
    );
  const pins = await sha256Hex(JSON.stringify([account, me.data.uri, contacts]));
  return {
    account,
    contacts,
    pins,
    get,
    base,
    token,
    botId: me.data.id,
    handle,
    moderation,
    approvals,
    owners,
    owned,
  };
}
async function review(env: Env, deps: Deps, bot: Bot) {
  const config = await readOwnerConfig(env);
  requirePolicy(config);
  const live = await inspect(
    env.DB,
    deps,
    bot.host,
    await open(config.masterKey, bot.account, bot.secret),
    config.ownerHandles,
  );
  requirePolicy(live.account === bot.account);
  if (live.pins === bot.pins) return { ...live, ready: !bot.suspended };
  return { ...live, ready: false };
}
const enroll = z.strictObject({ instance: z.string(), access_token: z.string().min(1).max(4096) });
const change = z.union([
  enroll,
  enroll.extend({ upgrade: z.literal(true), approvals: z.literal(true).optional() }),
  z.strictObject({ disconnect: z.literal(true) }),
  z.strictObject({ paused: z.boolean() }),
  z.strictObject({ pins: z.string(), primary: id }),
]);
export async function manage(env: Env, deps: Deps, input?: unknown, showFollows = false) {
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
      const previous = await load(db);
      const upgrade = 'upgrade' in cmd;
      if (!upgrade) requirePolicy(!previous, 'already_connected');
      const instance = parseInstance(cmd.instance, false),
        config = await readOwnerConfig(env);
      requirePolicy(instance && config);
      // A verified dedicated identity can be saved for setup. New rows start
      // suspended, with no approved recipients. Activation still runs full review.
      const live = await identify(db, deps, instance.host, cmd.access_token, config.ownerHandles);
      if (upgrade) {
        requirePolicy(previous?.account === live.account, 'wrong_courier');
        requirePolicy(
          (live.moderation || live.approvals) && live.approvals === !!cmd.approvals,
          'courier_scopes',
        );
        const changed = await db
          .prepare('UPDATE couriers SET secret=? WHERE owner=? AND account=? AND secret=?')
          .bind(
            await seal(config.masterKey, live.account, cmd.access_token),
            owner,
            live.account,
            previous.secret,
          )
          .run();
        requirePolicy(changed.meta.changes, 'wrong_courier');
        await audit(db, deps.now(), {
          owner,
          actor: 'owner',
          action: 'courier.permissions',
          outcome: 'ok',
          detail: live.approvals
            ? live.moderation
              ? 'search_mutes_approvals'
              : 'follow_approvals'
            : 'search_mutes',
        });
      } else {
        requirePolicy(!live.moderation && !live.approvals, 'courier_scopes');
        await db
          .prepare('INSERT INTO couriers(owner,account,host,secret) VALUES(?,?,?,?)')
          .bind(
            owner,
            live.account,
            instance.host,
            await seal(config.masterKey, live.account, cmd.access_token),
          )
          .run();
      }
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
    const { contacts, pins, ready, handle, moderation, approvals } = await checked(env, deps, bot);
    return {
      paused: stop,
      account: bot.account,
      handle,
      contacts,
      pins,
      ready,
      primary: bot.primary_id,
      moderation,
      approvals,
    };
  } catch (err) {
    return {
      paused: stop,
      account: bot.account,
      ready: false,
      contacts: [],
      error: err instanceof Refusal ? err.message : 'verification_failed',
      ...(showFollows && err instanceof MissingFollow
        ? await followDetails(env, deps, bot, err)
        : {}),
      ...(err instanceof CourierProfileError ? { checks: err.checks, handle: err.handle } : {}),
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
  courier_follow_requests: z.strictObject({ offset: z.number().int().min(0).max(30).optional() }),
  courier_approve_follow: z.strictObject({ via: z.string().min(1).max(32), key: ref }),
  inbox: z.strictObject({ offset: z.number().int().min(0).max(40).optional() }),
  message: z.strictObject({ to: ref, text, request }),
  reply: z.strictObject({ ref, text, request }),
  courier_search: z.strictObject({ q: z.string().trim().min(1).max(160) }),
  courier_mute: z.strictObject({
    handle: z
      .string()
      .max(260)
      .regex(/^@?[a-z0-9_]+@[a-z0-9.-]+$/i),
    muted: z.boolean(),
  }),
};
export const courierCatalogue = Object.entries(schemas).map(([name, schema]) => ({
  name,
  inputSchema: {
    ...z.toJSONSchema(schema, {
      target: 'openapi-3.0',
      override: ({ zodSchema, jsonSchema }) => {
        // Opaque contact keys come from the server. Still enforce ref at dispatch.
        if (zodSchema === ref) delete jsonSchema.pattern;
      },
    }),
    type: 'object' as const,
  },
  ...(name.startsWith('courier_') && name !== 'courier_status'
    ? {
        annotations: {
          readOnlyHint: name === 'courier_search' || name === 'courier_follow_requests',
        },
      }
    : {}),
  description: {
    courier_search: 'Search public posts as the courier, excluding muted authors.',
    courier_mute: 'Courier only. Mute a spam handle (user@host) or set muted=false to undo.',
    contacts: 'Approved recipient keys',
    courier_status: 'Read pause, readiness and optional courier permissions.',
    courier_follow_requests:
      'Linked owners requesting to follow the courier. Null pending means unknown. Page with next_offset.',
    courier_approve_follow:
      'Accept one pending owner request only when asked. Copy via and key from courier_follow_requests.',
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
  if (name === 'courier_status') {
    const state = await manage(env, deps);
    return packet([
      {
        paused: state.paused,
        ready: state.ready,
        moderation: state.moderation === true,
        approvals: state.approvals === true,
      },
    ]);
  }
  requirePolicy(!(await paused(db)), 'paused');
  requirePolicy(bot, 'not_connected');
  const live = await checked(env, deps, bot);
  requirePolicy(live.ready, 'suspended');
  if ('q' in parsed.data || 'muted' in parsed.data) {
    requirePolicy(live.moderation, 'courier_upgrade_required');
    const command =
      'q' in parsed.data
        ? { q: parsed.data.q }
        : { handle: parsed.data.handle, muted: parsed.data.muted };
    return moderate(env, deps, bot, live, command);
  }
  const scoped = (value: string) => live.pins.slice(0, 20) + '.' + value;
  const offset = ('offset' in parsed.data ? parsed.data.offset : 0) ?? 0;
  if (name === 'courier_follow_requests' || 'key' in parsed.data) {
    return followRequests(
      env,
      deps,
      bot,
      live,
      'key' in parsed.data ? { via: parsed.data.via, key: parsed.data.key } : { offset },
    );
  }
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

// Only the dedicated, reviewed courier token ever reaches these endpoints.
async function moderate(
  env: Env,
  deps: Deps,
  bot: Bot,
  live: Live,
  cmd: { q: string } | { handle: string; muted: boolean },
) {
  const qualify = (acct: string) =>
    (acct.includes('@') ? acct : acct + '@' + bot.host).toLowerCase();
  const via = live.handle;
  if ('q' in cmd) {
    const result = object(
      await live.get('v2/search', { q: cmd.q, type: 'statuses', resolve: 'false', limit: '10' }),
    );
    const statuses = z
      .array(z.unknown())
      .max(10)
      .parse(result['statuses'])
      .map(object)
      .filter((s) => s['visibility'] === 'public' && !s['reblog']);
    const authors = statuses.map((s) => actor.parse(s['account']));
    const ids = new Set(authors.map((a) => a.id));
    const params = new URLSearchParams();
    for (const remote of ids) params.append('id[]', remote);
    const relationships = ids.size
      ? z
          .array(z.object({ id, muting: z.boolean() }))
          .parse(
            await mastodonRead(
              deps.fetch,
              live.base,
              live.token,
              '/api/v1/accounts/relationships',
              params,
            ),
          )
      : [];
    const rows: Record<string, unknown>[] = [];
    let filtered = 0,
      truncated = false;
    for (const [index, author] of authors.entries()) {
      const rel = relationships.find((r) => r.id === author.id);
      requirePolicy(rel, 'relationship_unavailable');
      if (rel.muting) {
        filtered++;
        continue;
      }
      const post = statuses[index];
      const row = {
        via,
        handle: fenced(qualify(author.acct), 200),
        cw: fenced(post?.['spoiler_text'], 64),
        text: fenced(post?.['content'], 200),
      };
      if (size(packet([...rows, row])) > 3800) {
        truncated = true;
        break;
      }
      rows.push(row);
    }
    return packet(rows, truncated, undefined, undefined, { via, filtered });
  }
  const handle = cmd.handle.replace(/^@/, '').toLowerCase();
  const target = actor.parse(await live.get('v1/accounts/lookup', { acct: handle }));
  requirePolicy(qualify(target.acct) === handle, 'identity_changed');
  requirePolicy(
    target.id !== live.botId &&
      !live.owners.has(handle) &&
      !live.contacts.some(
        (c) => c.key === target.id || c.uri === target.uri || c.handle === handle,
      ) &&
      !live.owned.some((o) => o.actor_uri === target.uri || o.handle === handle),
    'protected_account',
  );
  const action = cmd.muted ? 'mute' : 'unmute';
  requirePolicy(
    await env.DB.prepare(
      'SELECT 1 FROM couriers WHERE owner=?1 AND account=?2 AND secret=?3 AND pins=?4 AND suspended=0 AND NOT EXISTS(SELECT 1 FROM owner_control WHERE owner=?1 AND paused=1)',
    )
      .bind(owner, bot.account, bot.secret, live.pins)
      .first(),
    'suspended',
  );
  const response = await call(
    deps.fetch,
    live.base + '/api/v1/accounts/' + target.id + '/' + action,
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + live.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmd.muted ? { notifications: true } : {}),
    },
  );
  const rel = object(response);
  requirePolicy(rel['id'] === target.id && rel['muting'] === cmd.muted, 'mute_unconfirmed');
  await audit(env.DB, deps.now(), {
    owner,
    actor: 'mcp:look',
    action: 'courier.' + action,
    target: handle,
    outcome: 'ok',
  });
  return packet([{ via, handle: fenced(handle, 260), muted: cmd.muted }]);
}

// Only intersect the verified outbound pins with our own active accounts.
// Never enumerate the courier's general follow request inbox.
async function followRequests(
  env: Env,
  deps: Deps,
  bot: Bot,
  live: Live,
  cmd: { offset: number } | { via: string; key: string },
) {
  const eligible = live.contacts
    .filter((c) => c.self)
    .map((c) => {
      const linked = live.owned.find(
        (o) =>
          o.actor_uri === c.uri && o.handle === c.handle && o.courier_ok && o.status === 'active',
      );
      requirePolicy(
        linked && (linked.instance !== bot.host || linked.account_id === c.key),
        'actor_changed',
      );
      return { ...c, via: linked.label, ref: live.pins.slice(0, 20) + '.' + c.key };
    });
  const relationship = async (target: (typeof eligible)[number]) => {
    const [rel] = z
      .array(
        z.object({
          id,
          following: z.boolean(),
          followed_by: z.boolean(),
          requested_by: z.boolean().optional(),
          blocking: z.boolean().optional(),
          blocked_by: z.boolean().optional(),
          domain_blocking: z.boolean().optional(),
        }),
      )
      .length(1)
      .parse(await live.get('v1/accounts/relationships', { 'id[]': target.key }));
    requirePolicy(
      rel?.id === target.key &&
        rel.following &&
        !rel.blocking &&
        !rel.blocked_by &&
        !rel.domain_blocking,
      'relationship_unavailable',
    );
    return {
      via: target.via,
      handle: target.handle,
      mutual: rel.followed_by,
      pending: rel.requested_by ?? null,
    };
  };
  if ('offset' in cmd) {
    const rows = [];
    for (const target of eligible.slice(cmd.offset, cmd.offset + 3)) {
      const state = await relationship(target);
      rows.push({ ...state, ...(state.pending && !state.mutual ? { key: target.ref } : {}) });
    }
    const end = cmd.offset + rows.length,
      more = end < eligible.length;
    return packet(rows, more, undefined, undefined, {
      approvals: live.approvals,
      eligible: eligible.length,
      ...(more ? { next_offset: end } : {}),
    });
  }
  requirePolicy(live.approvals, 'follow_approval_required');
  const target = eligible.find((c) => c.ref === cmd.key && c.via === cmd.via);
  requirePolicy(target, 'ineligible_request');
  const resolved = actor.safeParse(await live.get('v1/accounts/lookup', { acct: target.handle }));
  requirePolicy(
    resolved.success &&
      resolved.data.id === target.key &&
      resolved.data.uri === target.uri &&
      (resolved.data.acct.includes('@')
        ? resolved.data.acct
        : resolved.data.acct + '@' + bot.host
      ).toLowerCase() === target.handle,
    'actor_changed',
  );
  const state = await relationship(target);
  requirePolicy(state.pending === true && !state.mutual, 'no_pending_request');
  // Recheck local authorization after network reads, including pause and token replacement.
  requirePolicy(
    await env.DB.prepare(
      `SELECT 1 FROM couriers c JOIN owned_accounts a ON a.owner=c.owner
 WHERE c.owner=?1 AND c.account=?2 AND c.secret=?3 AND c.pins=?4 AND c.suspended=0
 AND a.label=?5 AND a.actor_uri=?6 AND a.handle=?7 AND a.status='active' AND a.courier_ok=1
 AND NOT EXISTS(SELECT 1 FROM owner_control WHERE owner=?1 AND paused=1)`,
    )
      .bind(owner, bot.account, bot.secret, live.pins, target.via, target.uri, target.handle)
      .first(),
    'ineligible_request',
  );
  const result = object(
    await call(deps.fetch, live.base + '/api/v1/follow_requests/' + target.key + '/authorize', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + live.token },
    }),
  );
  requirePolicy(
    result['id'] === target.key &&
      result['followed_by'] === true &&
      result['following'] === true &&
      result['requested_by'] !== true,
    'approval_unconfirmed',
  );
  await audit(env.DB, deps.now(), {
    owner,
    actor: 'mcp:look',
    action: 'courier.approve_follow',
    target: target.handle,
    outcome: 'ok',
  });
  return packet([{ ...state, pending: false, mutual: true, approved: true }]);
}
