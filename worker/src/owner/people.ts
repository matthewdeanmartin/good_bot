import { z } from 'zod';
import { counts, defaults, pool, rulesFor, settings } from '../mcp/discovery';
import { budgetWindow, initial } from '../mcp/follow-review';
import { getAccount } from './accounts';
import { audit } from '../audit';

const id = z.string().min(1).max(80);
const seq = z.number().int().positive();
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('view'), account: id.optional(), before: seq.optional() }),
  z.strictObject({ action: z.literal('defaults'), rules: defaults }),
  z.strictObject({
    action: z.literal('settings'),
    account: id,
    rules: settings.nullable(),
    rubric: z.string().trim().min(1).max(400),
  }),
  z.strictObject({
    action: z.literal('preference'),
    account: id,
    seq,
    preference: z.enum(['include', 'exclude']).nullable(),
  }),
]);
export async function people(
  db: D1Database,
  owner: string,
  actor: string,
  now: number,
  input: unknown,
) {
  const parsed = command.safeParse(input);
  if (!parsed.success) return null;
  const cmd = parsed.data;
  const account = cmd.action === 'defaults' ? '' : (cmd.account ?? '');
  if (account) {
    const a = await getAccount(db, owner, account);
    if (!a?.discovery || a.status !== 'active') return null;
  }
  if (cmd.action === 'preference') {
    const result = await db
      .prepare(
        'UPDATE follow_candidates SET preference=?,revision=revision+1,screening=NULL,checked=NULL,metrics=NULL,score=0 WHERE owner=? AND account=? AND seq=?',
      )
      .bind(cmd.preference, owner, account, cmd.seq)
      .run();
    if (!result.meta.changes) return null;
  }
  if (cmd.action === 'settings' || cmd.action === 'defaults') {
    const ops = [
      cmd.rules
        ? db
            .prepare('INSERT OR REPLACE INTO discovery_settings VALUES(?,?,?)')
            .bind(owner, account, JSON.stringify(cmd.rules))
        : db
            .prepare('DELETE FROM discovery_settings WHERE owner=? AND account=?')
            .bind(owner, account),
      db
        .prepare(
          `UPDATE follow_candidates SET revision=revision+1,screening=NULL,checked=NULL,score=0,metrics=NULL WHERE owner=?1 AND (account=?2 OR (?2='' AND account NOT IN (SELECT account FROM discovery_settings WHERE owner=?1)))`,
        )
        .bind(owner, account),
    ];
    if (cmd.action === 'settings')
      ops.push(
        db
          .prepare('INSERT OR REPLACE INTO follow_rubrics VALUES(?,?,?,?)')
          .bind(owner, account, cmd.rubric, now),
      );
    await db.batch(ops);
  }
  if (cmd.action !== 'view')
    await audit(db, now, {
      owner,
      actor: 'owner:' + actor,
      action: 'discovery.' + cmd.action,
      target: account,
      outcome: 'ok',
    });
  const { today, reset } = await budgetWindow(db, owner, now);
  const info = await rulesFor(db, owner, account);
  const stats = await counts(db, owner, now, today, account);
  const used = await db
    .prepare('SELECT count(*) n FROM follow_candidates WHERE owner=? AND day=?')
    .bind(owner, today)
    .first<number>('n');
  const rubric = await db
    .prepare('SELECT rubric FROM follow_rubrics WHERE owner=? AND account=?')
    .bind(owner, account)
    .first<string>('rubric');
  const rows = account
    ? (
        await db
          .prepare(
            pool +
              `SELECT seq,handle,kind,last_touch,state,preference,metrics FROM pool WHERE seq<?5 ORDER BY seq DESC LIMIT 21`,
          )
          .bind(
            owner,
            now,
            today,
            account,
            cmd.action === 'view' && cmd.before ? cmd.before : Number.MAX_SAFE_INTEGER,
          )
          .all<{ seq: number; metrics: string | null }>()
      ).results
    : [];
  return {
    ...info,
    stats,
    reset,
    used,
    rubric: rubric ?? initial,
    rows: rows
      .slice(0, 20)
      .map((r) => ({ ...r, metrics: r.metrics ? (JSON.parse(r.metrics) as unknown) : null })),
    before: rows.length > 20 ? rows[19]?.seq : null,
  };
}
