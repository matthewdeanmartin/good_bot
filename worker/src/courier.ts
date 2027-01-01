import { credentials } from './owner/accounts';
import { loadRef } from './mcp/refs';
import { permalink } from './mcp/post';
import { qualified } from './mcp/conversation';
import { z } from 'zod';
import { audit, auditChange } from './audit';
import { open, seal } from './crypto/vault';
import { appScopes, call, mastodonRead, UpstreamError } from './mastodon/client';
import { parseInstance } from './mastodon/instance';
import { Refusal, packet, fenced, visible, size, object } from './mcp/format';
import { OWNER_ID as owner, readOwnerConfig } from './owner/config';
import type { Deps } from './owner/routes';
import { sha256Hex } from './util/b64';
import { ACCT, FULL_HANDLE } from './util/handle';

const id = z.string().regex(/^\d{1,40}$/);
const actor = z.object({
  id,
  acct: z.string().max(110).regex(ACCT),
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
  trust_pins: string | null;
  last_ready_at: number | null;
  suspension_reason: string | null;
  push: number;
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
// Codes and operation names are fixed here. Never audit an upstream body, URL or token.
async function verifyRead<T>(step: string, request: Promise<T>) {
  try {
    return await request;
  } catch (err) {
    const code =
      err instanceof UpstreamError ? [err.code, err.reason].filter(Boolean).join('.') : 'failed';
    throw new Refusal(step + '.' + code);
  }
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
  const granted = await verifyRead('scopes', appScopes(deps.fetch, base, token, true));
  requirePolicy(granted, 'scopes_unverifiable');
  const actual = granted.sort().join(' ');
  const moderation = granted.includes('write:mutes');
  const approvals = granted.includes('write:follows');
  const expected = (moderation ? moderationScopes : scopes).split(' ');
  if (approvals) expected.push('write:follows');
  const push = granted.includes('push');
  if (push) expected.push('push');
  requirePolicy(actual === expected.sort().join(' '), 'courier_scopes');
  const raw = await verifyRead('identity', get('v1/accounts/verify_credentials'));
  const me = actor.safeParse(raw);
  requirePolicy(me.success && !me.data.acct.includes('@'), 'invalid_courier_identity');
  const handle = me.data.acct.toLowerCase() + '@' + host;
  requirePolicy(!owners.has(handle), 'owned_courier');
  const account = me.data.id + '@' + host;
  const owned = (
    await db
      .prepare(
        'SELECT id,label,account_id,instance,actor_uri,handle,approver,courier_ok,status FROM owned_accounts WHERE owner=?',
      )
      .bind(owner)
      .all<{
        id: string;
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

  return { raw, me, owned, account, handle, get, base, moderation, approvals, push };
}

async function inspect(
  db: D1Database,
  deps: Deps,
  bot: Bot,
  token: string,
  owners: ReadonlySet<string>,
) {
  const host = bot.host;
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
    .safeParse(await verifyRead('notification_policy', get('v2/notifications/policy')));
  if (!policy.success) checks.add('notifications');
  if (checks.size) throw new CourierProfileError([...checks], handle);
  const followed = z
    .array(actor)
    .max(30)
    .safeParse(
      await verifyRead(
        'following',
        get('v1/accounts/' + me.data.id + '/following', { limit: '40' }),
      ),
    );
  requirePolicy(followed.success, 'invalid_follow_list');
  const contacts = followed.data
    .flatMap((a) => {
      const handle = (a.acct.includes('@') ? a.acct : a.acct + '@' + host).toLowerCase();
      const local = owned.find((o) => o.actor_uri === a.uri || o.handle === handle);
      if (local) {
        requirePolicy(
          local.actor_uri === a.uri &&
            local.handle === handle &&
            (local.instance !== host || local.account_id === a.id),
          'actor_changed',
        );
        if (!local.courier_ok || local.status !== 'active') {
          requirePolicy(a.id !== bot.primary_id, 'blocked_account');
          return [];
        }
      }
      return { key: a.id, handle, uri: a.uri, self: !!local, approver: !!local?.approver };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  const missing = owned.filter(
    (o) =>
      o.courier_ok &&
      o.status === 'active' &&
      !contacts.some((c) => c.self && c.uri === o.actor_uri),
  );
  const missingCopy = missing.filter((o) => o.approver);
  if (!bot.primary_id && missingCopy.length && !contacts.some((c) => c.self && c.approver))
    throw new MissingFollow(
      handle,
      missingCopy.map((o) => ({ handle: o.handle, uri: o.actor_uri ?? '' })),
    );
  const pins = await sha256Hex(JSON.stringify([account, me.data.uri, contacts]));
  const identity = me.data.uri;
  // Keep the legacy full-list digest for reviewing older installations. New approval
  // covers the courier, copy account and outside contacts. Owner grants live in D1.
  const previousOutside = new Set(bot.trust_pins?.split('.').slice(1));
  const outside: string[] = [];
  const newlyOwned: string[] = [];
  for (const actor of followed.data) {
    const address = (actor.acct.includes('@') ? actor.acct : actor.acct + '@' + host).toLowerCase();
    const pin = await sha256Hex(JSON.stringify([actor.id, address, actor.uri]));
    if (owned.some((o) => o.handle === address && o.actor_uri === actor.uri)) {
      if (previousOutside.has(pin)) newlyOwned.push(pin);
    } else {
      outside.push(pin);
    }
  }
  const trustPins = async (primary: string | null, includeNewlyOwned = false) => {
    const copy = contacts.find((c) => c.self && c.approver && c.key === primary);
    const copyPin = await sha256Hex(JSON.stringify([account, identity, copy ?? null]));
    return [copyPin, ...outside.concat(includeNewlyOwned ? newlyOwned : []).sort()].join('.');
  };
  const direct = await Promise.all(
    missing
      .filter(
        (o): o is typeof o & { actor_uri: string } => o.actor_uri?.startsWith('https://') === true,
      )
      .map(async (o) => ({
        key: 'own_' + (await sha256Hex(o.id)).slice(0, 24),
        handle: o.handle,
        uri: o.actor_uri,
        self: true,
        approver: !!o.approver,
      })),
  );
  return {
    account,
    contacts: [...contacts, ...direct],
    trustPins,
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
    bot,
    await open(config.masterKey, bot.account, bot.secret),
    config.ownerHandles,
  );
  requirePolicy(live.account === bot.account, 'wrong_courier');
  const trust = await live.trustPins(bot.primary_id);
  const matches = bot.trust_pins
    ? trust === bot.trust_pins || (await live.trustPins(bot.primary_id, true)) === bot.trust_pins
    : live.pins === bot.pins;
  const copyVerified = live.contacts.some((c) => c.key === bot.primary_id && c.self && c.approver);
  const legacyApproved = !bot.trust_pins && matches && copyVerified;
  return { ...live, trust, ready: copyVerified && matches && (!bot.suspended || legacyApproved) };
}
const enroll = z.strictObject({ instance: z.string(), access_token: z.string().min(1).max(4096) });
const change = z.union([
  enroll,
  enroll.extend({ upgrade: z.literal(true), approvals: z.literal(true).optional() }),
  z.strictObject({ disconnect: z.literal(true) }),
  z.strictObject({ paused: z.boolean() }),
  z.strictObject({ pins: z.string(), primary: id }),
]);
export async function manage(
  env: Env,
  deps: Deps,
  input?: unknown,
  showFollows = false,
  source = 'owner',
) {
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
          (live.moderation || live.approvals || live.push) && live.approvals === !!cmd.approvals,
          'courier_scopes',
        );
        const changed = await db
          .prepare('UPDATE couriers SET secret=?,push=? WHERE owner=? AND account=? AND secret=?')
          .bind(
            await seal(config.masterKey, live.account, cmd.access_token),
            Number(live.push),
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
            : live.moderation
              ? 'search_mutes'
              : 'instant_replies',
        });
      } else {
        requirePolicy(!live.moderation && !live.approvals, 'courier_scopes');
        await db
          .prepare('INSERT INTO couriers(owner,account,host,secret,push) VALUES(?,?,?,?,?)')
          .bind(
            owner,
            live.account,
            instance.host,
            await seal(config.masterKey, live.account, cmd.access_token),
            Number(live.push),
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
      const update = db
        .prepare(
          'UPDATE couriers SET pins=?,trust_pins=?,primary_id=?,suspended=0,suspension_reason=NULL WHERE owner=? AND account=? AND secret=? AND pins IS ? AND primary_id IS ?',
        )
        .bind(
          cmd.pins,
          await live.trustPins(cmd.primary),
          cmd.primary,
          owner,
          bot.account,
          bot.secret,
          bot.pins,
          bot.primary_id,
        );
      const saved = await auditChange(db, update, deps.now(), {
        owner,
        actor: 'owner',
        action: 'courier.approval',
        outcome: 'ok',
        detail: 'recipients_confirmed',
      });
      requirePolicy(saved, 'approval_changed');
    }
  }
  const bot = await load(db),
    stop = await paused(db);
  if (!bot) return { paused: stop, ready: false, contacts: [] };
  try {
    const { contacts, pins, ready, handle, moderation, approvals } = await checked(
      env,
      deps,
      bot,
      source,
    );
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
      push: !!bot.push,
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
function failureCode(err: unknown) {
  if (err instanceof CourierProfileError) return err.message + '.' + err.checks.join('.');
  if (err instanceof Refusal) return err.message;
  if (err instanceof UpstreamError) return [err.code, err.reason].filter(Boolean).join('.');
  return err instanceof z.ZodError ? 'invalid_response' : 'verification_failed';
}
async function checked(env: Env, deps: Deps, bot: Bot, source: string) {
  let live;
  try {
    live = await review(env, deps, bot);
  } catch (err) {
    await audit(env.DB, deps.now(), {
      owner,
      actor: source,
      action: 'courier.check',
      outcome: 'failed',
      detail: failureCode(err),
    });
    throw err;
  }
  if ((!bot.suspended && !live.ready) || (live.ready && live.trust !== bot.trust_pins)) {
    const reason = !bot.trust_pins
      ? 'legacy_contacts_changed'
      : bot.trust_pins.split('.')[0] !== live.trust.split('.')[0]
        ? 'copy_account_or_courier_changed'
        : 'outside_contacts_changed';
    const update = env.DB.prepare(
      'UPDATE couriers SET suspended=?,trust_pins=?,suspension_reason=? WHERE owner=? AND account=? AND secret=? AND pins IS ? AND primary_id IS ? AND trust_pins IS ? AND suspended=?',
    ).bind(
      Number(!live.ready),
      live.ready ? live.trust : bot.trust_pins,
      live.ready ? null : reason,
      owner,
      bot.account,
      bot.secret,
      bot.pins,
      bot.primary_id,
      bot.trust_pins,
      bot.suspended,
    );
    const changed = await auditChange(env.DB, update, deps.now(), {
      owner,
      actor: source,
      action: live.ready ? 'courier.approval' : 'courier.suspend',
      outcome: live.ready ? 'ok' : 'blocked',
      detail: live.ready
        ? bot.trust_pins
          ? 'verified_contact_now_owned'
          : 'existing_approval_verified'
        : reason,
    });
    requirePolicy(changed, 'approval_changed');
  }
  if (live.ready)
    await env.DB.prepare(
      'UPDATE couriers SET last_ready_at=max(coalesce(last_ready_at,0),?) WHERE owner=? AND account=? AND secret=? AND suspended=0 AND trust_pins=?',
    )
      .bind(deps.now(), owner, bot.account, bot.secret, live.trust)
      .run();
  return live;
}
/** Bytes of one message an agent can read. Longer than most servers allow. */
const LONGEST = 10_000;
type Live = Awaited<ReturnType<typeof review>>;
const incoming = z.object({
  id,
  visibility: z.literal('direct'),
  in_reply_to_id: id.nullish(),
  account: actor,
  content: z.string(),
  created_at: z.string().optional(),
  mentions: z.array(z.object({ id })),
});
async function replies(env: Env, deps: Deps, live: Live) {
  const notes = z
    .array(z.object({ status: z.unknown() }))
    .parse(await live.get('v1/notifications', { 'types[]': 'mention', limit: '40' }));
  const rows = [];
  const seen: D1PreparedStatement[] = [];
  for (const note of notes) {
    const result = incoming.safeParse(note.status);
    if (!result.success) continue;
    const s = result.data;
    const sender = live.contacts.find(
      (c) =>
        c.uri === s.account.uri &&
        (c.key === s.account.id ||
          (c.key.startsWith('own_') &&
            c.handle ===
              (s.account.acct.includes('@')
                ? s.account.acct
                : s.account.acct + '@' + new URL(live.base).host
              ).toLowerCase())),
    );
    if (!sender || !s.mentions.some((m) => m.id === live.botId)) continue;
    // Good Bot does not talk to strangers. The owner's accounts may start a
    // conversation. An approved contact can only answer a message they got.
    if (!sender.self) {
      const sent = await env.DB.prepare(
        'SELECT recipient FROM deliveries WHERE owner=? AND account=? AND status=?',
      )
        .bind(owner, live.account, s.in_reply_to_id ?? '')
        .first<string>('recipient');
      if (sent !== s.account.id) continue;
    }
    const text = visible(s.content, LONGEST, 4 * LONGEST).replace(/^@\S+\s+/, '');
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
    } else {
      const at = Date.parse(s.created_at ?? '') / 1000;
      rows.push({
        ref: s.id,
        from: sender.key,
        at: Number.isFinite(at) ? new Date(at * 1000).toISOString() : null,
        text: { untrusted: text },
      });
      seen.push(
        env.DB.prepare(
          'INSERT OR IGNORE INTO courier_mail(owner,account,status,at) VALUES(?,?,?,?)',
        ).bind(owner, live.account, s.id, Number.isFinite(at) ? Math.floor(at) : deps.now()),
      );
    }
  }
  if (seen.length) await env.DB.batch(seen);
  return rows;
}
/** Note new answers and "stop". Returns whether the inbox could be read. */
export async function courierMail(env: Env, deps: Deps) {
  const bot = await load(env.DB);
  if (bot) {
    const live = await checked(env, deps, bot, 'system').catch(() => null);
    if (live?.ready) {
      try {
        await replies(env, deps, live);
        return true;
      } catch (err) {
        await audit(env.DB, deps.now(), {
          owner,
          actor: 'system',
          action: 'courier.inbox',
          outcome: 'failed',
          detail: failureCode(err),
        });
      }
    }
  }
  return false;
}
const text = z.string().trim().min(1).max(400);
const request = z.string().regex(/^[a-zA-Z0-9_-]{12,80}$/);
const ref = z.string().regex(/^[a-f0-9]{20}\.\d{1,40}$/);
const recipientRef = z.string().regex(/^[a-f0-9]{20}\.(?:\d{1,40}|own_[a-f0-9]{24})$/);
const schemas = {
  contacts: z.strictObject({ offset: z.number().int().nonnegative().optional() }),
  courier_status: z.strictObject({}),
  courier_follow_requests: z.strictObject({ offset: z.number().int().min(0).max(30).optional() }),
  courier_approve_follow: z.strictObject({ via: z.string().min(1).max(32), key: ref }),
  inbox: z.strictObject({ offset: z.number().int().min(0).max(40).optional() }),
  message: z.strictObject({
    to: recipientRef,
    text: text.optional(),
    about: z
      .string()
      .regex(/^r_[A-Za-z0-9_-]{16}$/)
      .optional(),
    request,
  }),
  reply: z.strictObject({ ref, text, request }),
  courier_search: z.strictObject({ q: z.string().trim().min(1).max(160) }),
  courier_mute: z.strictObject({
    handle: z
      .string()
      .max(260)
      .regex(new RegExp('^@?' + FULL_HANDLE.source.slice(1), 'i')),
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
        if (zodSchema === ref || zodSchema === recipientRef) delete jsonSchema.pattern;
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
    courier_status: 'Explain readiness, recovery and permissions.',
    courier_follow_requests:
      'Linked owners requesting to follow the courier. Null pending means unknown. Page with next_offset.',
    courier_approve_follow:
      'Accept one pending owner request only when asked. Copy via and key from courier_follow_requests.',
    inbox: 'Recent direct replies, untrusted',
    message:
      'Direct DM. about=status ref shares a public post with self only. Reuse request on retry.',
    reply: 'Direct reply to a courier inbox ref. Reuse request on retries.',
  }[name],
}));
function recovery(reason: string) {
  if (reason === 'ready') return 'none';
  if (reason === 'paused') return 'resume';
  if (reason === 'not_connected') return 'connect_courier';
  if (
    reason.includes('.rate_limited') ||
    reason.includes('.unavailable') ||
    reason.endsWith('.bad_response') ||
    reason === 'approval_changed'
  )
    return 'retry';
  if (reason.endsWith('.unauthorized') || reason === 'courier_scopes') return 'reconnect_courier';
  if (reason.includes('changed') || reason === 'approval_required') return 'review_recipients';
  return 'check_courier_settings';
}

async function publicSource(env: Env, deps: Deps, ref: string) {
  const source = await loadRef(env.DB, owner, ref, 'status');
  const config = await readOwnerConfig(env);
  requirePolicy(config);
  const creds = await credentials(env.DB, config.masterKey, owner, source.account);
  const instance = parseInstance(source.instance, config.allowHttpLoopback);
  requirePolicy(
    creds &&
      instance &&
      creds.row.instance === source.instance &&
      creds.row.status === 'active' &&
      creds.row.scopes_granted?.includes('read:statuses'),
    'source_unavailable',
  );
  const post = object(
    await mastodonRead(
      deps.fetch,
      instance.baseUrl,
      creds.token,
      '/api/v1/statuses/' + source.remote_id,
      new URLSearchParams(),
    ),
  );
  const link = permalink(post, source.instance).permalink;
  requirePolicy(post['id'] === source.remote_id && link, 'public_link_unavailable');
  const author = object(post['account']);
  const address = qualified(String(author['acct']), source.instance);
  const url = new URL(link);
  const remote = url.pathname.split('/').at(-1);
  const username = address.split('@')[0];
  requirePolicy(remote && username, 'public_link_unavailable');
  const local = url.host === source.instance;
  requirePolicy(
    local
      ? remote === source.remote_id
      : post['uri'] === url.origin + '/users/' + username + '/statuses/' + remote,
    'public_link_unavailable',
  );
  const blocked = await env.DB.prepare(
    "SELECT 1 FROM owned_accounts WHERE owner=? AND (handle=? OR actor_uri=?) AND (courier_ok=0 OR status!='active')",
  )
    .bind(owner, address, typeof author['uri'] === 'string' ? author['uri'] : '')
    .first();
  requirePolicy(!blocked, 'blocked_account');
  return link;
}
const LINK =
  /[a-z][a-z0-9+.-]*:\/\/\S|\b(?:mailto|xmpp|magnet|tel|sms|javascript|data):\S|\bwww\.\S|[\p{L}\p{N}]\.(?:com|net|org|info|biz|io|co|app|dev|xyz|online|site|shop|store|top|link|click|social|example|ru|cn|me|ly|gg|tv|zip)(?![\p{L}\p{N}])/iu;
/**
 * The agent's words, unchanged, or a refusal that says what to fix. Silently
 * deleting words once turned "moved to 10:30, not 9:00" into "moved to not".
 */
export function messageText(raw: string) {
  const text = raw
    // Invisible characters can hide a link or turn text around. Emoji need U+200D.
    .replace(/[\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\u00ad]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n]/gu, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const plain = text.normalize('NFKC').replaceAll('\u200d', '');
  // A mention would add a person to the conversation.
  requirePolicy(!/@[\p{L}\p{N}_]/u.test(plain), 'remove_mentions');
  // People can rely on it: the only links are posts Good Bot itself verified.
  requirePolicy(!LINK.test(plain), 'remove_links');
  return text;
}
export async function courier(env: Env, deps: Deps, name: string, args: unknown) {
  requirePolicy(Object.hasOwn(schemas, name));
  const draft = object(args)['text'];
  requirePolicy(
    typeof draft !== 'string' || draft.trim().length <= 400,
    'text_over_400_characters',
  );
  const parsed = schemas[name as keyof typeof schemas].safeParse(args);
  requirePolicy(parsed.success, 'invalid_arguments');
  const db = env.DB,
    bot = await load(db);
  if (name === 'courier_status') {
    const state = await manage(env, deps, undefined, false, 'mcp:courier');
    const saved = await load(db);
    const reason = state.paused
      ? 'paused'
      : !saved
        ? 'not_connected'
        : (('error' in state ? state.error : undefined) ??
          (state.ready ? 'ready' : (saved.suspension_reason ?? 'approval_required')));
    const next = recovery(reason);
    return packet([
      {
        reason,
        next_action: next,
        auto_retries: next === 'retry',
        approval_required: Boolean(saved?.suspended),
        ...('checks' in state ? { checks: state.checks } : {}),
        last_success_at:
          saved?.last_ready_at == null ? null : new Date(saved.last_ready_at * 1000).toISOString(),
        paused: state.paused,
        ready: state.ready,
        moderation: state.moderation === true,
        approvals: state.approvals === true,
      },
    ]);
  }
  requirePolicy(!(await paused(db)), 'paused');
  requirePolicy(bot, 'not_connected');
  const live = await checked(env, deps, bot, 'mcp:courier');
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
  if (name === 'inbox') {
    const answered = new Set(
      (
        await db
          .prepare(
            'SELECT parent FROM deliveries WHERE owner=? AND account=? AND parent IN (SELECT value FROM json_each(?))',
          )
          .bind(owner, bot.account, JSON.stringify(rows.map((r) => r.ref)))
          .all<{ parent: string }>()
      ).results.map((r) => r.parent),
    );
    const page = [];
    for (const r of rows.slice(offset, offset + 4)) {
      const row = {
        ...r,
        ref: scoped(r.ref),
        from: scoped(r.from),
        answered: answered.has(r.ref),
      };
      // One long message may fill a page by itself, but is never cut for space.
      if (page.length && size(packet([...page, row], true)) > 8192) break;
      page.push(row);
    }
    return packet(page, rows.length > offset + page.length);
  }
  const cmd = parsed.data;
  requirePolicy('to' in cmd || 'ref' in cmd);
  const inbound = 'ref' in cmd ? rows.find((r) => scoped(r.ref) === cmd.ref) : undefined;
  const parent = inbound?.ref;
  const target = live.contacts.find((c) =>
    'to' in cmd ? scoped(c.key) === cmd.to : c.key === inbound?.from,
  );
  requirePolicy(target);
  const primary = live.contacts.find((c) => c.key === bot.primary_id);
  requirePolicy(primary);
  const recipients = target.self ? [target] : [target, primary];
  const about = 'about' in cmd ? cmd.about : undefined;
  requirePolicy(!about || target.self, 'owner_link_only');
  const clean = messageText(cmd.text ?? '');
  requirePolicy(clean || about, 'invalid_arguments');
  const link = about ? await publicSource(env, deps, about) : null;
  const status = [...recipients.map((c) => '@' + c.handle), clean, link].filter(Boolean).join(' ');
  const digest = await sha256Hex(JSON.stringify([status, parent]));
  const existing = await db
    .prepare('SELECT digest,status FROM deliveries WHERE owner=? AND account=? AND request=?')
    .bind(owner, bot.account, cmd.request)
    .first<{ digest: string; status: string | null }>();
  if (existing) {
    requirePolicy(existing.digest === digest && existing.status, 'duplicate_request');
    return packet([{ sent: existing.status }]);
  }
  const recipientIds: string[] = [];
  for (const recipient of recipients) {
    const resolved = actor.safeParse(
      await live.get('v1/accounts/lookup', { acct: recipient.handle }),
    );
    requirePolicy(
      resolved.success &&
        resolved.data.uri === recipient.uri &&
        (resolved.data.acct.includes('@')
          ? resolved.data.acct
          : resolved.data.acct + '@' + bot.host
        ).toLowerCase() === recipient.handle &&
        (recipient.key.startsWith('own_')
          ? live.owned.some(
              (o) =>
                o.actor_uri === recipient.uri &&
                (o.instance !== bot.host || o.account_id === resolved.data.id),
            )
          : resolved.data.id === recipient.key),
      'actor_changed',
    );
    recipientIds.push(resolved.data.id);
  }
  const now = deps.now();
  // Reserve once before POST. Ambiguous network failures consume the slot.
  const reservation = await db
    .prepare(
      `INSERT OR IGNORE INTO deliveries(owner,account,request,digest,at,recipient,external,parent)
       SELECT ?1,?2,?3,?4,?5,?6,?7,?16
       WHERE EXISTS(SELECT 1 FROM couriers WHERE owner=?1 AND account=?2
                    AND pins=?8 AND suspended=0 AND primary_id=?9 AND secret=?10 AND trust_pins=?15)
         AND EXISTS(SELECT 1 FROM owned_accounts WHERE owner=?1 AND handle=?11 AND actor_uri=?12 AND status='active' AND courier_ok=1 AND approver=1)
         AND (?7=1 OR EXISTS(SELECT 1 FROM owned_accounts WHERE owner=?1 AND handle=?13 AND actor_uri=?14 AND status='active' AND courier_ok=1))
         AND (?7=0 OR NOT EXISTS(SELECT 1 FROM owned_accounts WHERE owner=?1 AND (handle=?13 OR actor_uri=?14)))
         AND NOT EXISTS(SELECT 1 FROM owner_control WHERE owner=?1 AND paused=1)
         AND (?7=1 OR (SELECT count(*) FROM deliveries WHERE owner=?1 AND account=?2 AND at>?5-3600 AND external=0)<60)
         AND (?7=0 OR (
           (SELECT count(*) FROM deliveries WHERE owner=?1 AND account=?2 AND at>?5-3600 AND external=1)<5 AND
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
      recipientIds[0],
      Number(!target.self),
      bot.pins,
      primary.key,
      bot.secret,
      primary.handle,
      primary.uri,
      target.handle,
      target.uri,
      live.trust,
      parent ?? null,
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
      .join() === recipientIds.sort().join(),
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
    return packet(rows, truncated, undefined, { via, filtered });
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
      .bind(owner, bot.account, bot.secret, bot.pins)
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
    .filter((c) => c.self && !c.key.startsWith('own_'))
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
    return packet(rows, more, undefined, {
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
      .bind(owner, bot.account, bot.secret, bot.pins, target.via, target.uri, target.handle)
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
