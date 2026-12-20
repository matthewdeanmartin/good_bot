import { randomToken, sha256Hex } from '../util/b64';

/** Remember the owner on a personal browser. MCP grants have separate limits. */
const DAY = 86400;
export const MAX_SECONDS = 365 * DAY;

export interface Session {
  readonly owner: string;
  readonly handle: string;
  readonly expiresAt: number;
}

/** Creates a session and returns the bearer token (only its hash is stored). */
export async function createSession(
  db: D1Database,
  owner: string,
  handle: string,
  now: number,
): Promise<{ token: string; expiresAt: number }> {
  await db
    .prepare('DELETE FROM owner_sessions WHERE owner=? AND expires_at<=?')
    .bind(owner, now)
    .run();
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

/** Loads a live session and records its last use; expired ones are deleted. */
export async function loadSession(
  db: D1Database,
  token: string,
  now: number,
): Promise<Session | null> {
  const hash = await sha256Hex(token);
  const row = await db
    .prepare(`SELECT owner, handle, expires_at FROM owner_sessions WHERE token_hash = ?1`)
    .bind(hash)
    .first<{ owner: string; handle: string; expires_at: number }>();
  if (row === null) return null;
  if (now >= row.expires_at) {
    await db.prepare(`DELETE FROM owner_sessions WHERE token_hash = ?1`).bind(hash).run();
    return null;
  }
  await db
    .prepare(`UPDATE owner_sessions SET last_seen_at = ?2 WHERE token_hash = ?1`)
    .bind(hash, now)
    .run();
  return { owner: row.owner, handle: row.handle, expiresAt: row.expires_at };
}

export async function deleteSession(db: D1Database, token: string): Promise<void> {
  await db
    .prepare(`DELETE FROM owner_sessions WHERE token_hash = ?1`)
    .bind(await sha256Hex(token))
    .run();
}

// Upgrade the former 30-day policy only after the owner gate succeeds.
// Never revive an expired session or slide its original anniversary.
export async function resumeExpiry(db: D1Database, token: string, session: Session, now: number) {
  if (session.expiresAt > now + 30 * DAY) return session.expiresAt;
  const upgraded = await db
    .prepare(
      `UPDATE owner_sessions SET expires_at=created_at+?1 WHERE token_hash=?2 AND expires_at>?3 AND expires_at=created_at+?4 RETURNING expires_at`,
    )
    .bind(MAX_SECONDS, await sha256Hex(token), now, 30 * DAY)
    .first<number>('expires_at');
  return upgraded ?? session.expiresAt;
}
