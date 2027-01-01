import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from './audit';
import { courierMail } from './courier';
import { poll } from './cron/prep';
import { open } from './crypto/vault';
import { call, UpstreamError } from './mastodon/client';
import { parseInstance } from './mastodon/instance';
import { liveSubscriptions, notify } from './mcp/events';
import { credentials } from './owner/accounts';
import { OWNER_ID, readOwnerConfig } from './owner/config';
import type { Deps } from './owner/routes';
import { fromB64, randomToken, sha256Hex, toB64u } from './util/b64';

/**
 * Mastodon Web Push, used only as a doorbell. Mastodon's payload contains the
 * account's access token, so Good Bot registers a public key whose private half
 * is thrown away. Nobody can read the payload. A ring that proves it came from
 * the right server makes Good Bot fetch the news itself.
 */
const COURIER = 'courier';
const day = 86400;
/** A lost queue job must not silence the bell for good. */
const STUCK = 600;
const MAX_ATTEMPTS = 5;

export interface Ring {
  ring: string;
  attempt?: number;
}
export interface Sync {
  sync: true;
}

interface Bell {
  target: string;
  bell: string;
  origin: string;
  server_key: string | null;
  credential: string;
  alerts: string;
  checked_at: number;
  retry_at: number;
  problem: string | null;
  last_ring: number | null;
}
interface Wanted {
  target: string;
  credential: string;
  alerts: string;
  origin: string;
}

const bells = async (db: D1Database) =>
  (await db.prepare('SELECT * FROM push_bells WHERE owner=?').bind(OWNER_ID).all<Bell>()).results;

/** What could ring: accounts that granted `push`, and what they are wanted for. */
async function wanted(env: Env, now: number): Promise<Wanted[]> {
  const subs = await liveSubscriptions(env, now);
  const first = subs[0];
  if (!first) return [];
  const origin = new URL(first.audience).origin;
  const has = (name: string) => subs.some((s) => s.name === name);
  const found: Wanted[] = [];
  if (has('courier.reply')) {
    const courier = await env.DB.prepare('SELECT secret FROM couriers WHERE owner=? AND push=1')
      .bind(OWNER_ID)
      .first<string>('secret');
    if (courier)
      found.push({
        target: COURIER,
        credential: await sha256Hex(courier),
        alerts: 'mention',
        origin,
      });
  }
  if (has('dm.received') || has('inbox.updated')) {
    const { results } = await env.DB.prepare(
      `SELECT id,token_sealed FROM owned_accounts WHERE owner=? AND status='active' AND token_sealed IS NOT NULL
      AND ' '||scopes_granted||' ' LIKE '% push %' ORDER BY id`,
    )
      .bind(OWNER_ID)
      .all<{ id: string; token_sealed: string }>();
    for (const a of results)
      found.push({
        target: a.id,
        credential: await sha256Hex(a.token_sealed),
        alerts: has('inbox.updated') ? 'mention follow_request' : 'mention',
        origin,
      });
  }
  return found;
}

async function access(env: Env, target: string) {
  const config = await readOwnerConfig(env);
  if (!config) return null;
  if (target === COURIER) {
    const bot = await env.DB.prepare('SELECT account,host,secret FROM couriers WHERE owner=?')
      .bind(OWNER_ID)
      .first<{ account: string; host: string; secret: string }>();
    return (
      bot && {
        base: 'https://' + bot.host,
        token: await open(config.masterKey, bot.account, bot.secret),
      }
    );
  }
  const creds = await credentials(env.DB, config.masterKey, OWNER_ID, target);
  const instance = creds && parseInstance(creds.row.instance, config.allowHttpLoopback);
  return instance ? { base: instance.baseUrl, token: creds.token } : null;
}

const path = '/api/v1/push/subscription';
const registration = z.object({ server_key: z.string().min(80).max(100) });

/** A valid key that nobody can decrypt with. */
async function blindKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  return toB64u(
    new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer),
  );
}

async function register(env: Env, deps: Deps, w: Wanted) {
  const db = env.DB,
    now = deps.now();
  const token = randomToken();
  // Saved first, so a ring during registration is not refused as unknown.
  await db
    .prepare(
      `INSERT INTO push_bells(target,owner,bell,origin,credential,alerts) VALUES(?,?,?,?,?,?)
      ON CONFLICT(target) DO UPDATE SET bell=excluded.bell,origin=excluded.origin,credential=excluded.credential,alerts=excluded.alerts,rung_at=NULL`,
    )
    .bind(w.target, OWNER_ID, await sha256Hex(token), w.origin, w.credential, w.alerts)
    .run();
  let problem: string | null = null,
    key: string | null = null;
  try {
    const account = await access(env, w.target);
    if (!account) return;
    const body = registration.safeParse(
      await call(deps.fetch, account.base + path, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + account.token,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          subscription: {
            endpoint: w.origin + '/push/' + token,
            standard: true,
            keys: { p256dh: await blindKey(), auth: randomToken(16) },
          },
          data: {
            policy: 'all',
            alerts: Object.fromEntries(w.alerts.split(' ').map((a) => [a, true])),
          },
        }),
      }),
    );
    if (body.success) key = body.data.server_key;
    else problem = 'bad_response';
  } catch (err) {
    problem = err instanceof UpstreamError ? err.code : 'unavailable';
  }
  await db
    .prepare(
      'UPDATE push_bells SET server_key=coalesce(?2,server_key),problem=?3,checked_at=CASE WHEN ?3 IS NULL THEN ?4 ELSE checked_at END,retry_at=?5 WHERE target=?1',
    )
    .bind(
      w.target,
      key,
      problem,
      now,
      problem ? now + (problem === 'unauthorized' ? day : 3600) : 0,
    )
    .run();
  await audit(db, now, {
    owner: OWNER_ID,
    actor: 'system',
    action: 'push.register',
    target: w.target,
    outcome: problem ? 'failed' : 'ok',
    ...(problem ? { detail: problem } : {}),
  });
  // Catches up on anything that arrived while no bell was working.
  if (!problem) await env.PREP_QUEUE.send({ ring: w.target } satisfies Ring);
}

async function unregister(env: Env, deps: Deps, target: string) {
  await env.DB.prepare('DELETE FROM push_bells WHERE target=?').bind(target).run();
  try {
    const account = await access(env, target);
    if (account)
      await call(deps.fetch, account.base + path, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + account.token, Accept: 'application/json' },
      });
  } catch {
    // Mastodon drops the registration itself when the next ring gets a 404.
  }
}

/**
 * Keep registrations in step with what agents subscribed to. Local reads only,
 * unless something changed or a registration is a day old.
 */
export async function syncBells(env: Env, deps: Deps) {
  const now = deps.now();
  const [have, want] = [await bells(env.DB), await wanted(env, now)];
  for (const b of have)
    if (!want.some((w) => w.target === b.target)) await unregister(env, deps, b.target);
  for (const w of want) {
    const b = have.find((row) => row.target === w.target);
    const changed =
      b?.credential !== w.credential || b.alerts !== w.alerts || b.origin !== w.origin;
    if (changed || (b.checked_at <= now - day && b.retry_at <= now)) await register(env, deps, w);
  }
}

/** Apply a change soon, without making an agent or the owner wait for Mastodon. */
export async function requestSync(env: Env, deps: Deps) {
  if ((await wanted(env, deps.now())).length || (await bells(env.DB)).length)
    await env.PREP_QUEUE.send({ sync: true } satisfies Sync);
}

const claims = z.object({ aud: z.string(), exp: z.number() });
const json = (part: string): unknown => JSON.parse(new TextDecoder().decode(fromB64(part)));

/** VAPID (RFC 8292): the server signs a short-lived token for this origin. */
export async function signedByServer(header: string, key: string, origin: string, now: number) {
  // Mastodon 4.3 sends `WebPush <jwt>`. Later versions send `vapid t=<jwt>,k=<key>`.
  const jwt = /^(?:WebPush |vapid (?:[^,]*, ?)?t=)([\w-]+\.[\w-]+\.[\w-]+)(?:,|$)/i.exec(
    header,
  )?.[1];
  const [head, body, signature] = jwt?.split('.') ?? [];
  if (!head || !body || !signature) return false;
  try {
    if (!z.object({ alg: z.literal('ES256') }).safeParse(json(head)).success) return false;
    const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const verified = await crypto.subtle.verify(
      algorithm,
      await crypto.subtle.importKey('raw', fromB64(key), algorithm, false, ['verify']),
      fromB64(signature),
      new TextEncoder().encode(head + '.' + body),
    );
    const claim = claims.safeParse(json(body));
    return (
      verified &&
      claim.success &&
      claim.data.aud === origin &&
      claim.data.exp > now &&
      claim.data.exp <= now + day + 3600
    );
  } catch {
    return false;
  }
}

export function pushRoutes(deps: Deps) {
  const r = new Hono<{ Bindings: Env }>();
  r.post('/push/:token', async (c) => {
    // Unreadable by design, so never read.
    await c.req.raw.body?.cancel();
    const db = c.env.DB,
      now = deps.now();
    const bell = await sha256Hex(c.req.param('token'));
    const row = await db.prepare('SELECT * FROM push_bells WHERE bell=?').bind(bell).first<Bell>();
    // A 404 tells Mastodon to forget this registration.
    if (!row) return c.json({ error: 'not_found' }, 404);
    // Still registering. Mastodon retries on 5xx.
    if (!row.server_key) return c.json({ error: 'not_ready' }, 503);
    if (
      !(await signedByServer(
        c.req.header('Authorization') ?? '',
        row.server_key,
        new URL(c.req.url).origin,
        now,
      ))
    )
      return c.json({ error: 'invalid_signature' }, 401);
    // Several rings in a row need one fetch.
    const claimed = await db
      .prepare(
        'UPDATE push_bells SET rung_at=?1,last_ring=?1 WHERE bell=?2 AND (rung_at IS NULL OR rung_at<?3)',
      )
      .bind(now, bell, now - STUCK)
      .run();
    if (claimed.meta.changes)
      try {
        await c.env.PREP_QUEUE.send({ ring: row.target } satisfies Ring, { delaySeconds: 2 });
      } catch (err) {
        await db.prepare('UPDATE push_bells SET rung_at=NULL WHERE bell=?').bind(bell).run();
        throw err;
      }
    return c.body(null, 201);
  });
  return r;
}

/** Fetch what the ring was about, then tell whoever subscribed. */
export async function answerBell(env: Env, deps: Deps, { ring: target, attempt = 0 }: Ring) {
  const db = env.DB,
    now = deps.now();
  // Cleared first. A ring during the fetch must lead to another one.
  await db.prepare('UPDATE push_bells SET rung_at=NULL WHERE target=?').bind(target).run();
  const stopped = await db
    .prepare('SELECT paused FROM owner_control WHERE owner=?')
    .bind(OWNER_ID)
    .first<number>('paused');
  if (stopped || !(await liveSubscriptions(env, now)).length) return;
  let fetched;
  if (target === COURIER) fetched = await courierMail(env, deps);
  else {
    await poll(env, { owner: OWNER_ID, account: target, tick: now }, deps, {});
    fetched =
      (await db
        .prepare('SELECT count(*) n FROM cursors WHERE owner=? AND account=? AND tick>=?')
        .bind(OWNER_ID, target, now)
        .first<number>('n')) === 2;
  }
  await notify(env, deps);
  // Mastodon only rings once, so a busy or broken server needs another try.
  if (!fetched && attempt < MAX_ATTEMPTS)
    await env.PREP_QUEUE.send({ ring: target, attempt: attempt + 1 } satisfies Ring, {
      delaySeconds: 60 * 2 ** attempt,
    });
}

export type BellState = 'on' | 'idle' | 'waiting' | 'needs_reconnect' | 'failed';
/** For the owner console: which accounts can ring, and whether they do. */
export async function bellStates(env: Env, now: number) {
  const have = await bells(env.DB);
  const want = await wanted(env, now);
  const state = (target: string, allowed: boolean): BellState => {
    if (!allowed) return 'needs_reconnect';
    if (!want.some((w) => w.target === target)) return 'idle';
    const b = have.find((row) => row.target === target);
    if (!b) return 'waiting';
    return b.problem ? 'failed' : b.server_key ? 'on' : 'waiting';
  };
  const last = (target: string) => have.find((b) => b.target === target)?.last_ring ?? null;
  const courier = await env.DB.prepare('SELECT push FROM couriers WHERE owner=?')
    .bind(OWNER_ID)
    .first<number>('push');
  const { results } = await env.DB.prepare(
    "SELECT id,label,' '||coalesce(scopes_granted,'')||' ' LIKE '% push %' allowed FROM owned_accounts WHERE owner=? AND status='active' ORDER BY label",
  )
    .bind(OWNER_ID)
    .all<{ id: string; label: string; allowed: number }>();
  return {
    courier:
      courier === null ? null : { state: state(COURIER, !!courier), last_ring: last(COURIER) },
    accounts: results.map((a) => ({
      label: a.label,
      state: state(a.id, !!a.allowed),
      last_ring: last(a.id),
    })),
  };
}
