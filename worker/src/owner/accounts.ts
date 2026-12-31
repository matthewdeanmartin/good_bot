import type { Capability } from '../capabilities';
import { isCapability } from '../capabilities';
import { open, seal } from '../crypto/vault';
import { randomToken } from '../util/b64';

/** What the Owner UI sees. Never includes secrets. */
export interface AccountView {
  id: string;
  label: string;
  handle: string;
  instance: string;
  purpose: string;
  capabilities: Capability[];
  scopes_granted: string[] | null;
  approver: boolean;
  courier_ok: boolean;
  secondary_attention: boolean;
  discovery: boolean;
  reading_history: boolean;
  status: 'active' | 'revoked';
  health: string;
  created_at: number;
  last_verified_at: number | null;
}

interface Row {
  id: string;
  label: string;
  handle: string;
  instance: string;
  account_id: string;
  purpose: string;
  capabilities: string;
  scopes_granted: string | null;
  approver: number;
  courier_ok: number;
  secondary_attention: number;
  discovery: number;
  reading_history: number;
  status: 'active' | 'revoked';
  health: string;
  created_at: number;
  last_verified_at: number | null;
  token_sealed: string | null;
  client_id: string | null;
  client_secret_sealed: string | null;
}

function view(r: Row): AccountView {
  const caps: unknown = JSON.parse(r.capabilities);
  return {
    id: r.id,
    label: r.label,
    handle: r.handle,
    instance: r.instance,
    purpose: r.purpose,
    capabilities: Array.isArray(caps) ? caps.filter(isCapability) : [],
    scopes_granted: r.scopes_granted === null ? null : r.scopes_granted.split(' '),
    approver: r.approver === 1,
    courier_ok: r.courier_ok === 1,
    secondary_attention: r.secondary_attention === 1,
    discovery: r.discovery === 1,
    reading_history: r.reading_history === 1,
    status: r.status,
    health: r.health,
    created_at: r.created_at,
    last_verified_at: r.last_verified_at,
  };
}

/** Associated data binding each envelope to its row and field. */
const aad = (owner: string, id: string, field: string): string => `${owner}|${id}|${field}`;

export interface NewAccount {
  owner: string;
  instance: string;
  accountId: string;
  handle: string;
  actorUri: string | null;
  courierOk?: boolean;
  label: string;
  purpose: string;
  capabilities: Capability[];
  scopesGranted: string[];
  token: string;
  client: { clientId: string; clientSecret: string } | null;
}

export async function insertAccount(
  db: D1Database,
  master: CryptoKey,
  a: NewAccount,
  now: number,
): Promise<AccountView> {
  const id = `acct_${randomToken(12)}`;
  const tokenSealed = await seal(master, aad(a.owner, id, 'token'), a.token);
  const secretSealed =
    a.client === null
      ? null
      : await seal(master, aad(a.owner, id, 'client_secret'), a.client.clientSecret);
  await db
    .prepare(
      `INSERT INTO owned_accounts (id, owner, instance, account_id, handle, actor_uri, label, purpose,
         capabilities, scopes_granted, status, health, token_sealed, client_id, client_secret_sealed,
         created_at, updated_at, last_verified_at, courier_ok)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'active', ?11, ?12, ?13, ?14, ?15, ?15, ?15, ?16)`,
    )
    .bind(
      id,
      a.owner,
      a.instance,
      a.accountId,
      a.handle,
      a.actorUri,
      a.label,
      a.purpose,
      JSON.stringify(a.capabilities),
      a.scopesGranted.join(' '),
      'ok',
      tokenSealed,
      a.client?.clientId ?? null,
      secretSealed,
      now,
      Number(a.courierOk === true),
    )
    .run();
  const created = await getRow(db, a.owner, id);
  if (created === null) throw new Error('insert did not persist');
  return view(created);
}

/**
 * Swap in a new token for an account that is already enrolled, keeping its
 * label, settings, inbox and reviews. Null when `id` is a different identity.
 */
export async function replaceCredentials(
  db: D1Database,
  master: CryptoKey,
  id: string,
  a: Omit<NewAccount, 'label' | 'purpose'>,
  now: number,
): Promise<AccountView | null> {
  const token = await seal(master, aad(a.owner, id, 'token'), a.token);
  const secret =
    a.client === null
      ? null
      : await seal(master, aad(a.owner, id, 'client_secret'), a.client.clientSecret);
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE owned_accounts SET token_sealed=?5,client_id=?6,client_secret_sealed=?7,capabilities=?8,
           scopes_granted=?9,handle=?10,status='active',health='ok',updated_at=?11,last_verified_at=?11
         WHERE owner=?1 AND id=?2 AND instance=?3 AND account_id=?4`,
      )
      .bind(
        a.owner,
        id,
        a.instance,
        a.accountId,
        token,
        a.client?.clientId ?? null,
        secret,
        JSON.stringify(a.capabilities),
        a.scopesGranted.join(' '),
        a.handle,
        now,
      ),
    // The old token's backoff says nothing about the new one.
    db
      .prepare(
        'DELETE FROM account_health WHERE owner=?1 AND account=?2 AND EXISTS(SELECT 1 FROM owned_accounts WHERE owner=?1 AND id=?2 AND instance=?3 AND account_id=?4)',
      )
      .bind(a.owner, id, a.instance, a.accountId),
  ]);
  return updated?.meta.changes ? getAccount(db, a.owner, id) : null;
}

async function getRow(db: D1Database, owner: string, id: string): Promise<Row | null> {
  return db
    .prepare(`SELECT * FROM owned_accounts WHERE owner = ?1 AND id = ?2`)
    .bind(owner, id)
    .first<Row>();
}

export async function getAccount(
  db: D1Database,
  owner: string,
  id: string,
): Promise<AccountView | null> {
  const r = await getRow(db, owner, id);
  return r === null ? null : view(r);
}

export async function listAccounts(
  db: D1Database,
  owner: string,
  after?: string,
): Promise<AccountView[]> {
  // The owner UI requests the full list. Look requests a bounded window by
  // unique label, with one extra row to detect another page.
  const { results } = await db
    .prepare(
      `SELECT id,label,handle,instance,purpose,capabilities,scopes_granted,
      approver,courier_ok,secondary_attention,discovery,reading_history,status,health,created_at,last_verified_at
      FROM owned_accounts WHERE owner = ?1 AND label > ?2 ORDER BY label LIMIT ?3`,
    )
    .bind(owner, after ?? '', after === undefined ? -1 : 11)
    .all<Row>();
  return results.map(view);
}

export async function findDuplicate(
  db: D1Database,
  owner: string,
  instance: string,
  accountId: string,
  label: string,
): Promise<'already_connected' | 'label_taken' | null> {
  const row = await db
    .prepare(
      `SELECT instance, account_id, label FROM owned_accounts
       WHERE owner = ?1 AND ((instance = ?2 AND account_id = ?3) OR label = ?4) LIMIT 1`,
    )
    .bind(owner, instance, accountId, label)
    .first<{ instance: string; account_id: string; label: string }>();
  if (row === null) return null;
  return row.instance === instance && row.account_id === accountId
    ? 'already_connected'
    : 'label_taken';
}

/** Active approver accounts: the only enrolled accounts that may sign in. */
export async function approverHandles(
  db: D1Database,
  owner: string,
): Promise<{ handle: string; instance: string; accountId: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT handle, instance, account_id FROM owned_accounts
       WHERE owner = ?1 AND approver = 1 AND status = 'active'`,
    )
    .bind(owner)
    .all<{ handle: string; instance: string; account_id: string }>();
  return results.map((r) => ({ handle: r.handle, instance: r.instance, accountId: r.account_id }));
}

export interface AccountPatch {
  label?: string;
  purpose?: string;
  approver?: boolean;
  courier_ok?: boolean;
  secondary_attention?: boolean;
  discovery?: boolean;
  reading_history?: boolean;
}

export async function patchAccount(
  db: D1Database,
  owner: string,
  id: string,
  p: AccountPatch,
  now: number,
): Promise<AccountView | null> {
  const current = await getRow(db, owner, id);
  if (current === null) return null;
  await db
    .prepare(
      `UPDATE owned_accounts SET label = ?3, purpose = ?4, approver = ?5, courier_ok = ?6, updated_at = ?7, secondary_attention=?8, discovery=?9, reading_history=COALESCE(?10,reading_history)
       WHERE owner = ?1 AND id = ?2`,
    )
    .bind(
      owner,
      id,
      p.label ?? current.label,
      p.purpose ?? current.purpose,
      p.approver === undefined ? current.approver : Number(p.approver),
      p.courier_ok === undefined ? current.courier_ok : Number(p.courier_ok),
      now,
      Number(p.secondary_attention ?? current.secondary_attention),
      Number(p.discovery ?? current.discovery),
      p.reading_history === undefined ? null : Number(p.reading_history),
    )
    .run();
  return getAccount(db, owner, id);
}

/** Decrypted credentials for one account; null if revoked or missing. */
export async function credentials(
  db: D1Database,
  master: CryptoKey,
  owner: string,
  id: string,
): Promise<{
  row: AccountView;
  token: string;
  client: { clientId: string; clientSecret: string } | null;
} | null> {
  const r = await getRow(db, owner, id);
  if (r?.token_sealed == null) return null;
  const token = await open(master, aad(owner, id, 'token'), r.token_sealed);
  const client =
    r.client_id !== null && r.client_secret_sealed !== null
      ? {
          clientId: r.client_id,
          clientSecret: await open(master, aad(owner, id, 'client_secret'), r.client_secret_sealed),
        }
      : null;
  return { row: view(r), token, client };
}

export async function setHealth(
  db: D1Database,
  owner: string,
  id: string,
  health: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE owned_accounts SET health = ?3, last_verified_at = ?4, updated_at = ?4
       WHERE owner = ?1 AND id = ?2`,
    )
    .bind(owner, id, health, now)
    .run();
}

/** Forgets the credentials but keeps the row (and its history) as revoked. */
export async function markRevoked(
  db: D1Database,
  owner: string,
  id: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE owned_accounts SET status = 'revoked', health = 'revoked', token_sealed = NULL,
         client_secret_sealed = NULL, approver = 0, updated_at = ?3
       WHERE owner = ?1 AND id = ?2`,
    )
    .bind(owner, id, now)
    .run();
}

export async function purgeAccount(db: D1Database, owner: string, id: string): Promise<boolean> {
  const res = await db
    .prepare(`DELETE FROM owned_accounts WHERE owner = ?1 AND id = ?2`)
    .bind(owner, id)
    .run();
  return res.meta.changes > 0;
}
