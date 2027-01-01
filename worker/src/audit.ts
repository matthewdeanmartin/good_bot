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

function auditRow(db: D1Database, now: number, e: AuditEntry, afterChange = false) {
  return db
    .prepare(
      `INSERT INTO audit_log (at, owner, actor, action, target, outcome, detail)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 ${afterChange ? 'WHERE changes() > 0' : ''}`,
    )
    .bind(now, e.owner, e.actor, e.action, e.target ?? null, e.outcome, e.detail ?? null);
}

export async function audit(db: D1Database, now: number, e: AuditEntry): Promise<void> {
  await auditRow(db, now, e).run();
}

// Persist the event in the same transaction as the conditional approval change.
export async function auditChange(
  db: D1Database,
  update: D1PreparedStatement,
  now: number,
  e: AuditEntry,
) {
  const [changed] = await db.batch([update, auditRow(db, now, e, true)]);
  return changed?.meta.changes;
}

export const auditSources = ['all', 'agent', 'owner', 'background', 'other'] as const;
export type AuditSource = (typeof auditSources)[number];
export interface AuditRow {
  source: Exclude<AuditSource, 'all'>;
  id: number;
  at: number;
  actor: string;
  action: string;
  target: string | null;
  outcome: string;
  detail: string | null;
}

// Derive attribution from existing records so historical entries get the
// same treatment. MCP endpoint names alone include probes and token refreshes.
export async function recentAudit(
  db: D1Database,
  owner: string,
  limit: number,
  source: AuditSource,
  before: number,
) {
  const { results } = await db
    .prepare(
      `WITH events AS (
        SELECT id, at, actor, action, target, outcome, detail,
          CASE
            WHEN actor = 'owner' OR actor GLOB 'owner:*'
              OR (actor GLOB 'courier:*' AND action='courier.pause') THEN 'owner'
            WHEN actor IN ('cron','system') THEN 'background'
            WHEN actor GLOB 'mcp:*' AND (
              action IN ('mcp.tools.call','shift.served','item.read','courier.message','courier.reply','courier.mute','courier.unmute','courier.approve_follow','courier.check','courier.suspend','courier.approval','watch.add','watch.remove','event.subscribe','event.unsubscribe')
              OR (action='mcp.refusal' AND target IS NOT NULL AND
                detail NOT IN ('authentication_required','invalid_token','bad_origin'))
            ) THEN 'agent'
            ELSE 'other'
          END AS source
        FROM audit_log WHERE owner=?1 AND id < ?2
      )
      SELECT * FROM events WHERE ?3='all' OR source=?3 ORDER BY id DESC LIMIT ?4`,
    )
    .bind(owner, before, source, limit + 1)
    .all<AuditRow>();
  const entries = results.slice(0, limit);
  return { entries, source, nextBefore: results.length > limit ? entries.at(-1)?.id : null };
}
