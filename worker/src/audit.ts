/**
 * Append-only record of what happened. Never pass tokens, message bodies or
 * upstream error text here (SECURITY.md §3); `detail` is for fixed codes.
 */
export interface AuditEntry {
  readonly owner: string;
  readonly actor: string;
  readonly action: string;
  readonly target?: string;
  readonly outcome: string;
  readonly detail?: string;
}

export async function audit(db: D1Database, now: number, e: AuditEntry): Promise<void> {
  await db
    .prepare(
      `INSERT INTO audit_log (at, owner, actor, action, target, outcome, detail)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    )
    .bind(now, e.owner, e.actor, e.action, e.target ?? null, e.outcome, e.detail ?? null)
    .run();
}

export interface AuditRow {
  id: number;
  at: number;
  actor: string;
  action: string;
  target: string | null;
  outcome: string;
  detail: string | null;
}

export async function recentAudit(
  db: D1Database,
  owner: string,
  limit: number,
): Promise<AuditRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, at, actor, action, target, outcome, detail FROM audit_log
       WHERE owner = ?1 ORDER BY id DESC LIMIT ?2`,
    )
    .bind(owner, limit)
    .all<AuditRow>();
  return results;
}
