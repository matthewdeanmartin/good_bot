import { randomToken, sha256Hex } from '../util/b64';

/** 15 minutes idle, 8 hours at most (README §7). */
export const IDLE_SECONDS = 15 * 60;
export const MAX_SECONDS = 8 * 60 * 60;

export interface Session {
  readonly owner: string;
  readonly handle: string;
}

/** Creates a session and returns the bearer token (only its hash is stored). */
export async function createSession(
  db: D1Database,
  owner: string,
  handle: string,
  now: number,
): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken();
  const expiresAt = now + MAX_SECONDS;
  await db
    .prepare(
      `INSERT INTO owner_sessions (token_hash, owner, handle, created_at, last_seen_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?4, ?5)`,
    )
    .bind(await sha256Hex(token), owner, handle, now, expiresAt)
    .run();
  return { token, expiresAt };
}

/** Loads a live session and slides its idle window; expired ones are deleted. */
export async function loadSession(
  db: D1Database,
  token: string,
  now: number,
): Promise<Session | null> {
  const hash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT owner, handle, last_seen_at, expires_at FROM owner_sessions WHERE token_hash = ?1`,
    )
    .bind(hash)
    .first<{ owner: string; handle: string; last_seen_at: number; expires_at: number }>();
  if (row === null) return null;
  if (now >= row.expires_at || now - row.last_seen_at >= IDLE_SECONDS) {
    await db.prepare(`DELETE FROM owner_sessions WHERE token_hash = ?1`).bind(hash).run();
    return null;
  }
  await db
    .prepare(`UPDATE owner_sessions SET last_seen_at = ?2 WHERE token_hash = ?1`)
    .bind(hash, now)
    .run();
  return { owner: row.owner, handle: row.handle };
}

export async function deleteSession(db: D1Database, token: string): Promise<void> {
  await db
    .prepare(`DELETE FROM owner_sessions WHERE token_hash = ?1`)
    .bind(await sha256Hex(token))
    .run();
}
