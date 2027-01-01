import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { audit } from '../audit';
import { open, seal } from '../crypto/vault';
import { OWNER_ID, readOwnerConfig } from '../owner/config';
import type { Deps } from '../owner/routes';
import { fromB64, randomToken, sha256Hex } from '../util/b64';
import { activeClient, clients } from './oauth';

/**
 * MCP Events with webhook delivery, as ChatGPT (Dot) and Hermes implement it.
 * The agent subscribes with its own callback URL and secret. Good Bot signs
 * each request with Standard Webhooks. Events only carry counts and the
 * owner's own labels, never text written on Mastodon.
 */
const names = ['courier.reply', 'dm.received', 'inbox.updated'] as const;
type EventName = (typeof names)[number];
const day = 86400;
const MAX_TTL = 7 * day;
const MIN_TTL = 300;
const MAX_PER_GRANT = 5;
const MAX_ATTEMPTS = 6;
/** Old posts that arrive late, or with a new account, should not wake anyone. */
const RECENT = 2 * day;
const TIMEOUT_MS = 10_000;

const FORBIDDEN = -32024;
const NOT_FOUND = -32023;
const INVALID = -32602;
const CALLBACK = -32015;

const inputSchema = {
  type: 'object',
  properties: {
    poll: {
      type: 'boolean',
      description:
        'Also check Mastodon every 15 minutes, for accounts that cannot announce news themselves. Costs many requests. Only use it while something needs it, and unsubscribe afterwards. The owner may forbid it and sets the hours.',
    },
  },
  additionalProperties: false,
};
const count = (description: string) => ({ type: 'integer', description });
const accounts = {
  type: 'array',
  items: { type: 'string' },
  description: 'Labels of the accounts concerned',
};
const event = (name: EventName, description: string, properties: object) => ({
  name,
  description:
    description + ' Carries counts only. Arrives within seconds if the owner allowed push.',
  delivery: ['webhook'],
  inputSchema,
  payloadSchema: {
    type: 'object',
    properties: {
      ...properties,
      test: { type: 'boolean', description: 'Sent by the owner to test the callback' },
    },
    required: Object.keys(properties),
    additionalProperties: false,
  },
});
export const eventCatalogue = [
  event(
    'courier.reply',
    'Someone answered a private message you sent, usually the owner. Use this to hold a conversation. On arrival call inbox to read it and reply to answer. Needs the Courier role.',
    { replies: count('New answers') },
  ),
  event(
    'dm.received',
    "A private message reached one of the owner's own accounts. On arrival call shift.",
    { messages: count('New private messages'), accounts },
  ),
  event(
    'inbox.updated',
    "Something needs attention on the owner's accounts: a DM, a question in a reply, a follow request or a watch hit. On arrival call shift to read what came in, then acknowledge it.",
    {
      needs_you: count('New inbox items that need attention'),
      watch_hits: count('New posts found by watches'),
      accounts,
    },
  ),
];
const empty: Record<EventName, object> = {
  'courier.reply': { replies: 0 },
  'dm.received': { messages: 0, accounts: [] },
  'inbox.updated': { needs_you: 0, watch_hits: 0, accounts: [] },
};

export interface Subscription {
  id: string;
  name: EventName;
  poll: number;
  client_id: string;
  audience: string;
  url: string;
  secret: string;
  previous_secret: string | null;
  previous_until: number;
  created_at: number;
  verified_at: number;
  expires_at: number;
  item_seen: number;
  hit_seen: number;
  mail_seen: number;
  pending: string | null;
  attempts: number;
  retry_at: number;
  last_at: number | null;
  last_result: string | null;
}

/** Subscriptions whose grant still exists, is registered and may read the inbox. */
export async function liveSubscriptions(env: Env, now: number) {
  return (
    await env.DB.prepare(
      `SELECT s.*,mcp_grants.client_id,mcp_grants.audience FROM event_subscriptions s JOIN mcp_grants ON mcp_grants.id=s.grant_id
      WHERE s.owner=?1 AND s.expires_at>?2 AND mcp_grants.expires_at>?2 AND mcp_grants.access_hash IS NOT NULL
      AND mcp_grants.role!='look' AND (s.name!='courier.reply' OR mcp_grants.role='courier') AND ${activeClient.replace('?', '?3')} ORDER BY s.created_at,s.id`,
    )
      .bind(OWNER_ID, now, JSON.stringify(clients(env)))
      .all<Subscription>()
  ).results;
}

/** Public HTTPS names only. Workers cannot reach a private network either way. */
export function callbackUrl(raw: string): string | null {
  if (raw.length > 2048 || !URL.canParse(raw)) return null;
  const u = new URL(raw);
  const host = u.hostname.replace(/\.$/, '');
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.hash ||
    !['', '8443'].includes(u.port) ||
    !host.includes('.') ||
    /^[\d.]+$|[[\]:]/.test(host) ||
    /\.(?:localhost|local|internal|home\.arpa)$/.test(host)
  )
    return null;
  return u.href;
}

function signingKey(secret: string): Uint8Array | null {
  if (!secret.startsWith('whsec_')) return null;
  try {
    const key = fromB64(secret.slice(6));
    return key.length >= 24 && key.length <= 64 ? key : null;
  } catch {
    return null;
  }
}

async function sign(secret: string, content: string) {
  const raw = signingKey(secret);
  if (!raw) throw new Error('invalid_event_secret');
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(content));
  return 'v1,' + btoa(String.fromCharCode(...new Uint8Array(mac)));
}

async function post(
  deps: Deps,
  target: { id: string; url: string; secrets: string[] },
  message: string,
  body: string,
) {
  const timestamp = String(deps.now());
  const content = message + '.' + timestamp + '.' + body;
  return deps.fetch(target.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'webhook-id': message,
      'webhook-timestamp': timestamp,
      'webhook-signature': (await Promise.all(target.secrets.map((s) => sign(s, content)))).join(
        ' ',
      ),
      'X-MCP-Subscription-Id': target.id,
    },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

async function shortText(res: Response) {
  const body: ReadableStream<Uint8Array> | null = res.body;
  if (!body) return '';
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of body) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > 4096) return '';
  }
  return text;
}

/** Prove that the callback holds the secret's other end before sending it anything. */
async function verify(deps: Deps, target: { id: string; url: string; secrets: string[] }) {
  const challenge = randomToken();
  let echoed: unknown;
  try {
    const res = await post(
      deps,
      target,
      'msg_' + randomToken(12),
      JSON.stringify({ type: 'verification', challenge }),
    );
    if (!res.ok) {
      await res.body?.cancel();
      return 'http_' + String(res.status);
    }
    echoed = (JSON.parse(await shortText(res)) as { challenge?: unknown } | null)?.challenge;
  } catch (err) {
    if (err instanceof SyntaxError) return 'challenge_failed';
    return err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'unreachable';
  }
  // Comparing digests reveals nothing about how much of the challenge matched.
  return typeof echoed === 'string' && (await sha256Hex(echoed)) === (await sha256Hex(challenge))
    ? null
    : 'challenge_failed';
}

const subscribeSchema = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).nullish(),
  delivery: z.object({ mode: z.literal('webhook'), url: z.string(), secret: z.string() }),
  ttlMs: z.number().nullish(),
});
const unsubscribeSchema = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).nullish(),
  delivery: z.object({ url: z.string() }),
});

const sealedAs = (id: string) => 'event|' + id;
const host = (url: string) => new URL(url).host;
const choices = z.strictObject({ poll: z.boolean().optional() });
function known(value: string, args: Record<string, unknown> | null | undefined) {
  const name = names.find((n) => n === value);
  if (!name) throw new McpError(NOT_FOUND, 'EventNotFound');
  const parsed = choices.safeParse(args ?? {});
  if (!parsed.success) throw new McpError(INVALID, 'Invalid event arguments');
  return { name, poll: parsed.data.poll === true };
}
type Chosen = ReturnType<typeof known>;
const identity = async (grant: string, url: string, { name, poll }: Chosen) =>
  'sub_' + (await sha256Hex(JSON.stringify([grant, url, name, poll]))).slice(0, 32);

export async function subscribe(env: Env, deps: Deps, grant: string | null, input: unknown) {
  const parsed = subscribeSchema.safeParse(input);
  if (!parsed.success) throw new McpError(INVALID, 'Invalid subscription');
  const { delivery, ttlMs } = parsed.data;
  const chosen = known(parsed.data.name, parsed.data.arguments);
  const db = env.DB,
    now = deps.now();
  const role =
    grant &&
    (await db.prepare('SELECT role FROM mcp_grants WHERE id=?').bind(grant).first<string>('role'));
  const needed = chosen.name === 'courier.reply' ? 'courier' : 'secretary';
  if (!grant || !role || role === 'look' || (needed === 'courier' && role !== needed))
    throw new McpError(FORBIDDEN, 'Forbidden', {
      reason: role ? 'role_required' : 'authentication_required',
      ...(role ? { required_role: needed } : {}),
    });
  const url = callbackUrl(delivery.url);
  if (!url) throw new McpError(CALLBACK, 'CallbackEndpointError', { reason: 'invalid_url' });
  if (!signingKey(delivery.secret)) throw new McpError(INVALID, 'Invalid delivery secret');
  const config = await readOwnerConfig(env);
  if (!config) throw new McpError(FORBIDDEN, 'Forbidden', { reason: 'owner_unconfigured' });

  const id = await identity(grant, url, chosen);
  const others = await db
    .prepare(
      'SELECT count(*) n FROM event_subscriptions WHERE grant_id=? AND id!=? AND expires_at>?',
    )
    .bind(grant, id, now)
    .first<number>('n');
  if ((others ?? 0) >= MAX_PER_GRANT)
    throw new McpError(FORBIDDEN, 'Forbidden', { reason: 'too_many_subscriptions' });
  const existing = await db
    .prepare('SELECT * FROM event_subscriptions WHERE id=?')
    .bind(id)
    .first<Subscription>();
  const same =
    !!existing && (await open(config.masterKey, sealedAs(id), existing.secret)) === delivery.secret;
  const trusted = same && existing.verified_at > now - day;
  if (!trusted) {
    const reason = await verify(deps, { id, url, secrets: [delivery.secret] });
    if (reason) {
      await audit(db, now, {
        owner: OWNER_ID,
        actor: 'mcp:look',
        action: 'event.subscribe',
        target: host(url),
        outcome: 'failed',
        detail: reason,
      });
      throw new McpError(CALLBACK, 'CallbackEndpointError', { reason });
    }
  }
  const ttl =
    ttlMs === undefined
      ? day
      : ttlMs === null
        ? MAX_TTL
        : Math.min(MAX_TTL, Math.max(MIN_TTL, Math.floor(ttlMs / 1000)));
  const expires = now + ttl;
  // A new subscription starts from now. A refresh keeps its place.
  await db
    .prepare(
      `INSERT INTO event_subscriptions(id,owner,grant_id,name,url,secret,created_at,verified_at,expires_at,poll,item_seen,hit_seen,mail_seen)
      SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?12,(SELECT coalesce(max(rowid),0) FROM items),(SELECT coalesce(max(seq),0) FROM watch_hits),
      (SELECT coalesce(max(seq),0) FROM courier_mail)
      WHERE true ON CONFLICT(id) DO UPDATE SET secret=excluded.secret,verified_at=excluded.verified_at,
      expires_at=excluded.expires_at,previous_secret=coalesce(?10,previous_secret),previous_until=max(previous_until,?11)`,
    )
    .bind(
      id,
      OWNER_ID,
      grant,
      chosen.name,
      url,
      same ? existing.secret : await seal(config.masterKey, sealedAs(id), delivery.secret),
      now,
      trusted ? existing.verified_at : now,
      expires,
      existing && !same ? existing.secret : null,
      existing && !same ? now + 3600 : 0,
      Number(chosen.poll),
    )
    .run();
  if (!existing)
    await audit(db, now, {
      owner: OWNER_ID,
      actor: 'mcp:look',
      action: 'event.subscribe',
      target: host(url),
      outcome: 'ok',
      detail: chosen.name + (chosen.poll ? '+poll' : ''),
    });
  return {
    id,
    refreshBefore: new Date(expires * 1000).toISOString(),
    cursor: null,
    truncated: false,
  };
}

export async function unsubscribe(env: Env, deps: Deps, grant: string | null, input: unknown) {
  const parsed = unsubscribeSchema.safeParse(input);
  if (!parsed.success) throw new McpError(INVALID, 'Invalid subscription');
  const chosen = known(parsed.data.name, parsed.data.arguments);
  if (!grant) throw new McpError(FORBIDDEN, 'Forbidden', { reason: 'authentication_required' });
  const url = callbackUrl(parsed.data.delivery.url);
  if (url && (await removeSubscription(env.DB, await identity(grant, url, chosen))))
    await audit(env.DB, deps.now(), {
      owner: OWNER_ID,
      actor: 'mcp:look',
      action: 'event.unsubscribe',
      target: host(url),
      outcome: 'ok',
      detail: chosen.name + (chosen.poll ? '+poll' : ''),
    });
  return {};
}

export async function removeSubscription(db: D1Database, id: string) {
  const { meta } = await db
    .prepare('DELETE FROM event_subscriptions WHERE id=? AND owner=?')
    .bind(id, OWNER_ID)
    .run();
  return meta.changes > 0;
}

const envelope = (now: number, name: EventName, data: object) =>
  JSON.stringify({
    eventId: 'evt_' + randomToken(12),
    name,
    timestamp: new Date(now * 1000).toISOString(),
    data,
    cursor: null,
  });

/** Send one saved event. Retries keep its ID, so the agent can drop duplicates. */
async function deliver(env: Env, deps: Deps, s: Subscription, body: string, retry: boolean) {
  const db = env.DB,
    now = deps.now();
  const config = await readOwnerConfig(env);
  if (!config) return 'owner_unconfigured';
  const secrets = [await open(config.masterKey, sealedAs(s.id), s.secret)];
  if (s.previous_secret && s.previous_until > now)
    secrets.push(await open(config.masterKey, sealedAs(s.id), s.previous_secret));
  let result: string;
  try {
    const { eventId } = JSON.parse(body) as { eventId: string };
    const res = await post(deps, { ...s, secrets }, eventId, body);
    await res.body?.cancel();
    result = res.ok ? 'ok' : 'http_' + String(res.status);
  } catch {
    result = 'network';
  }
  await audit(db, now, {
    owner: OWNER_ID,
    actor: 'cron',
    action: 'event.deliver',
    target: host(s.url),
    outcome: result === 'ok' ? 'sent' : 'failed',
    ...(result === 'ok' ? {} : { detail: result }),
  });
  if (result === 'http_410') {
    await removeSubscription(db, s.id);
    return result;
  }
  const attempts = s.attempts + 1;
  const again = retry && !['ok', 'http_413'].includes(result) && attempts < MAX_ATTEMPTS;
  await db
    .prepare(
      retry
        ? 'UPDATE event_subscriptions SET last_at=?2,last_result=?3,pending=CASE WHEN ?4 THEN pending END,attempts=CASE WHEN ?4 THEN ?5 ELSE 0 END,retry_at=?6 WHERE id=?1'
        : 'UPDATE event_subscriptions SET last_at=?2,last_result=?3 WHERE id=?1',
    )
    .bind(
      s.id,
      now,
      result,
      // 15 minutes, then 30, 60 and so on. Slightly early so a cron tick never just misses it.
      ...(retry
        ? [Number(again), attempts, again ? now + 900 * 2 ** (attempts - 1) - 120 : 0]
        : []),
    )
    .run();
  return result;
}

export async function testSubscription(env: Env, deps: Deps, id: string) {
  const s = (await liveSubscriptions(env, deps.now())).find((row) => row.id === id);
  if (!s) return null;
  const body = envelope(deps.now(), s.name, { ...empty[s.name], test: true });
  return deliver(env, deps, s, body, false);
}

interface Found {
  label: string;
  n: number;
}
const sum = (rows: Found[]) => rows.reduce((n, r) => n + r.n, 0);
const labels = (rows: Found[]) => [...new Set(rows.map((r) => r.label))];
function summary(name: EventName, items: Found[], hits: Found[], mail: number) {
  if (name === 'courier.reply') return mail ? { replies: mail } : null;
  if (name === 'dm.received')
    return items.length ? { messages: sum(items), accounts: labels(items) } : null;
  return items.length || hits.length
    ? { needs_you: sum(items), watch_hits: sum(hits), accounts: labels([...items, ...hits]) }
    : null;
}

/** Tell each subscriber once about what arrived since its last event. */
export async function notify(env: Env, deps: Deps) {
  const db = env.DB;
  for (const s of await liveSubscriptions(env, deps.now())) {
    const now = deps.now();
    if (s.pending) {
      if (s.retry_at <= now) await deliver(env, deps, s, s.pending, true);
      continue;
    }
    // What arrived before the agent subscribed is not news. Allow for clock skew.
    const from = Math.max(now - RECENT, s.created_at - 60);
    const [items, hits, mail, top] = (await db.batch([
      db
        .prepare(
          `SELECT a.label,count(*) n FROM items i JOIN owned_accounts a ON a.id=i.account AND a.owner=i.owner AND a.status='active'
          WHERE i.owner=? AND i.rowid>? AND i.acked_at IS NULL AND i.bucket='needs_you' AND i.received_at>=? AND (?='inbox.updated' OR i.kind='dm')
          GROUP BY a.id ORDER BY a.label`,
        )
        .bind(OWNER_ID, s.item_seen, from, s.name),
      db
        .prepare(
          `SELECT a.label,count(*) n FROM watch_hits h JOIN owned_accounts a ON a.id=h.account AND a.owner=h.owner AND a.status='active'
          WHERE h.owner=? AND h.seq>? AND h.acked_at IS NULL GROUP BY a.id ORDER BY a.label`,
        )
        .bind(OWNER_ID, s.hit_seen),
      db
        .prepare('SELECT count(*) n FROM courier_mail WHERE owner=? AND seq>? AND at>=?')
        .bind(OWNER_ID, s.mail_seen, from),
      db.prepare(
        'SELECT (SELECT coalesce(max(rowid),0) FROM items) item,(SELECT coalesce(max(seq),0) FROM watch_hits) hit,(SELECT coalesce(max(seq),0) FROM courier_mail) mail',
      ),
    ])) as [
      D1Result<Found>,
      D1Result<Found>,
      D1Result<{ n: number }>,
      D1Result<{ item: number; hit: number; mail: number }>,
    ];
    const seen = top.results[0] ?? { item: s.item_seen, hit: s.hit_seen, mail: s.mail_seen };
    const data = summary(s.name, items.results, hits.results, mail.results[0]?.n ?? 0);
    const body = data && envelope(now, s.name, data);
    // Saved before sending. If this run dies, the next one sends the same event.
    const claim = await db
      .prepare(
        'UPDATE event_subscriptions SET item_seen=?,hit_seen=?,mail_seen=?,pending=?,attempts=0,retry_at=0 WHERE id=? AND pending IS NULL AND item_seen=? AND hit_seen=? AND mail_seen=?',
      )
      .bind(seen.item, seen.hit, seen.mail, body, s.id, s.item_seen, s.hit_seen, s.mail_seen)
      .run();
    if (body && claim.meta.changes) await deliver(env, deps, { ...s, attempts: 0 }, body, true);
  }
}

/** Mounted on the one managed connection, where a role is just a permission level. */
export function registerEvents(
  server: McpServer,
  env: Env,
  deps: Deps,
  grant: string | null,
  changed: (env: Env, deps: Deps) => Promise<void>,
) {
  const rpc = server.server;
  const params = z.unknown();
  rpc.setRequestHandler(z.object({ method: z.literal('events/list') }), () => ({
    events: eventCatalogue,
  }));
  rpc.setRequestHandler(
    z.object({ method: z.literal('events/subscribe'), params }),
    async (request) => {
      const granted = await subscribe(env, deps, grant, request.params);
      await changed(env, deps);
      return granted;
    },
  );
  rpc.setRequestHandler(
    z.object({ method: z.literal('events/unsubscribe'), params }),
    async (request) => {
      const removed = await unsubscribe(env, deps, grant, request.params);
      await changed(env, deps);
      return removed;
    },
  );
}
