import { z } from 'zod';
import { visible } from './format';
import type { Row } from './format';
import { optedOut } from './review';
import { signals } from './signals';

const integer = (max: number, min = 0) => z.number().int().min(min).max(max);
export const settings = z.strictObject({
  days: integer(90, 1).default(30),
  activeDays: integer(365, 1).default(30),
  age: integer(3650).default(30),
  originals: integer(10).default(5),
  boosts: integer(100).default(80),
  links: integer(100, 1).default(90),
  volume: integer(50).default(50),
  languages: z
    .string()
    .max(100)
    .regex(/^([a-zA-Z]{2,3}(, *[a-zA-Z]{2,3})*)?$/)
    .default(''),
  avoidBio: z.string().max(300).default(''),
  avoidPosts: z.string().max(300).default(''),
  followersOnly: z.boolean().default(false),
  ratio: z.boolean().default(false),
  bots: z.boolean().default(false),
  bridges: z.boolean().default(false),
});
export const defaults = settings.extend({ daily: integer(10).default(3) });
export type Rules = z.infer<typeof settings>;
export async function rulesFor(db: D1Database, owner: string, account = '') {
  const rows = (
    await db
      .prepare(
        "SELECT account,settings FROM discovery_settings WHERE owner=? AND account IN ('',?)",
      )
      .bind(owner, account)
      .all<{ account: string; settings: string }>()
  ).results;
  const global = defaults.parse(JSON.parse(rows.find((r) => !r.account)?.settings ?? '{}'));
  const { daily, ...base } = global;
  const custom = account && rows.find((r) => r.account === account);
  return {
    rules: custom ? settings.parse(JSON.parse(custom.settings)) : base,
    daily,
    inherited: !custom,
  };
}
const day = 86400;
function timestamp(raw: unknown) {
  return typeof raw === 'string' ? Date.parse(raw) / 1000 : NaN;
}
function matches(text: string, words: string) {
  return words
    .toLowerCase()
    .split(',')
    .some((w) => !!w.trim() && text.toLowerCase().includes(w.trim()));
}
export function profileFilter(a: Row, handle: string, r: Rules, now: number, include: boolean) {
  if (a['moved'] || a['suspended'] || optedOut(a)) return 'unavailable_or_opted_out';
  if (include) return null;
  if (!r.bots && a['bot']) return 'declared_bot';
  if (r.bridges && /(?:^|\.)(?:brid\.gy|bird\.makeup)$/.test(handle.split('@')[1] ?? ''))
    return 'bridge';
  if (r.age && !(timestamp(a['created_at']) <= now - r.age * day)) return 'new_or_undated';
  if (matches(visible(a['note'], 2000), r.avoidBio)) return 'bio_keyword';
  const followers = Number(a['followers_count']),
    following = Number(a['following_count']);
  if (r.ratio && followers > 5000 && following > 5000 && followers / following < 0.25)
    return 'low_ratio';
  return null;
}
export function evaluate(a: Row, activity: Row[], rules: Rules, now: number, include = false) {
  const posts = activity.slice(0, 10);
  const authored = posts.filter((p) => !p['reblog']);
  const originals = authored.filter((p) => !p['in_reply_to_id']);
  const replies = authored.length - originals.length;
  const boosts = posts.length - authored.length;
  const texts = authored.map((p) => visible(p['content'], 2000));
  const found = signals(a, authored, now);
  const languages = originals
    .map((p) => p['language'])
    .filter((l): l is string => typeof l === 'string' && !!l);
  const recent = activity.filter((p) => timestamp(p['created_at']) >= now - day);
  const volume = recent.filter((p) => !p['in_reply_to_id']).length;
  const metrics = {
    originals: originals.length,
    replies,
    boosts,
    ...found.metrics,
    feed_24h: volume,
    replies_24h: recent.length - volume,
    empty_bio: !visible(a['note']),
  };
  const score = (volume > 30 ? -8 : volume > 15 ? -4 : 0) + found.score;
  function reason() {
    if (boosts * 100 > rules.boosts * posts.length) return 'mostly_boosts';
    if (
      !authored.some(
        (p) =>
          timestamp(p['created_at']) >= now - rules.activeDays * day &&
          timestamp(p['created_at']) <= now,
      )
    )
      return 'inactive_or_undated';
    if (rules.volume && volume > rules.volume) return 'high_volume';

    // Spammers broadcast and people answer. So talking with several people counts
    // as their own voice, and a feed for one site does not.
    const voice = metrics.talks_to >= 2 ? authored.length : originals.length;
    if (voice < rules.originals) return 'few_originals';
    if (metrics.link_only * 100 >= rules.links * authored.length) return 'link_only';
    if (
      !metrics.writing &&
      ['links_mostly_one_site', 'no_conversation'].every((s) => found.signs.spam_signs.includes(s))
    )
      return 'link_feed';
    if (
      rules.languages &&
      languages.length >= 3 &&
      !languages.some((l) => rules.languages.toLowerCase().split(/, */).includes(l.toLowerCase()))
    )
      return 'language';
    if (texts.some((t) => matches(t, rules.avoidPosts))) return 'post_keyword';
    return 'qualified';
  }
  return {
    metrics,
    signs: found.signs,
    score,
    screening: include && authored.length ? 'qualified' : reason(),
    posts,
    authored,
  };
}

// All readers use the same clock, eligibility checks and exclusion precedence.
export const pool = `WITH pool AS (SELECT c.*, CASE
 WHEN last_touch<?2-86400*coalesce(json_extract(rules,'$.days'),30) OR last_touch>?2 THEN 'stale'
 WHEN day=?3 THEN 'issued'
 WHEN eligible_at IS NULL OR eligible_at>?2 THEN 'resting'
 WHEN preference='exclude' THEN 'owner_excluded'
 WHEN EXISTS (SELECT 1 FROM reader_decisions d JOIN mcp_refs m USING(owner,account,ref)
    WHERE d.owner=c.owner AND d.account=c.account AND d.kind='pass' AND m.kind='account' AND m.remote_id=c.remote_id) THEN 'passed'
 WHEN EXISTS (SELECT 1 FROM owned_accounts o WHERE o.owner=c.owner AND o.instance=c.instance AND o.account_id=c.remote_id) THEN 'own_account'
 WHEN checked IS NULL OR checked<=?2-86400 THEN 'pending'
 ELSE screening END AS state
 FROM discovery_pool c WHERE owner=?1 AND (?4='' OR account=?4)) `;
export const priority = ` ORDER BY (state='qualified') DESC, (last_touch + (strength+min(touches-1,3)+score)*21600) DESC,seq DESC`;
export async function counts(
  db: D1Database,
  owner: string,
  now: number,
  today: string,
  account = '',
) {
  const rows = (
    await db
      .prepare(pool + 'SELECT state,count(*) n FROM pool GROUP BY state')
      .bind(owner, now, today, account)
      .all<{ state: string; n: number }>()
  ).results;
  const reasons: Record<string, number> = {};
  for (const row of rows)
    if (!['pending', 'qualified', 'issued', 'resting'].includes(row.state))
      reasons[row.state] = row.n;
  const total = await db
    .prepare(
      `SELECT count(DISTINCT a.id) accounts,count(c.reviewed_at) reviewed,count(CASE WHEN c.day=?3 THEN 1 END) issued_today
 FROM owned_accounts a LEFT JOIN follow_candidates c ON c.account=a.id AND c.owner=a.owner
 WHERE a.owner=?1 AND a.discovery=1 AND a.status='active' AND (?2='' OR a.id=?2)`,
    )
    .bind(owner, account, today)
    .first();
  return {
    ...total,
    raw: rows.reduce((s, r) => s + r.n, 0),
    awaiting_screening: rows.find((r) => r.state === 'pending')?.n ?? 0,
    qualified: rows.find((r) => r.state === 'qualified')?.n ?? 0,
    excluded: Object.values(reasons).reduce((s, n) => s + n, 0),
    reasons,
  };
}
