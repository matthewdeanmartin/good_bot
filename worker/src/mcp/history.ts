import type { AccountView } from '../owner/accounts';
import type { Get, WindowArgs } from './browse';
import { position } from './browse';
import { array, fenced, object, packet, Refusal, size, visible } from './format';
import type { Row } from './format';
import { permalink } from './post';
import { cursor } from './refs';

const retention = 30 * 86400;
const refPattern = /^r_[A-Za-z0-9_-]{16}$/;

// Walk only the returned projection, after paging, budgets and compact rendering.
// The SQL checks reference kind, ownership and the current opt-in at insert time.
export async function remember(
  db: D1Database,
  owner: string,
  grant: string,
  now: number,
  rows: unknown,
) {
  const refs = new Set<string>();
  function visit(value: unknown) {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const row = object(value);
    if (row['withheld'] || row['visibility'] === 'direct') return;
    if (
      typeof row['ref'] === 'string' &&
      refPattern.test(row['ref']) &&
      (row['text'] || row['excerpt'] || row['focus'] || row['boost'])
    )
      refs.add(row['ref']);
    Object.values(row).forEach(visit);
  }
  visit(rows);
  if (!refs.size) return;
  await db
    .prepare(
      `INSERT OR REPLACE INTO surfaced_posts(grant_id,account,ref,at)
    SELECT g.id,a.id,r.ref,?3 FROM mcp_refs r JOIN owned_accounts a ON a.id=r.account AND a.owner=r.owner
    JOIN mcp_grants g ON g.id=?2 AND g.owner=a.owner WHERE r.owner=?1 AND r.kind='status'
    AND a.status='active' AND a.reading_history=1 AND r.ref IN (SELECT value FROM json_each(?4))`,
    )
    .bind(owner, grant, now, JSON.stringify([...refs]))
    .run();
}

export async function searchHistory(
  env: Env,
  owner: string,
  grant: string,
  now: number,
  accounts: AccountView[],
  reader: (account: AccountView) => Promise<Get>,
  query: string,
  via: string | undefined,
  window: WindowArgs,
  token?: string,
) {
  const scope = [
    owner,
    grant,
    'surfaced',
    query,
    via ?? '',
    window.since ?? '',
    window.until ?? '',
  ];
  const before = await position(env.TOKEN_MASTER_KEY, scope, token);
  const { results } = await env.DB.prepare(
    `SELECT h.seq,h.at,h.account,h.ref,r.remote_id FROM surfaced_posts h
    JOIN mcp_refs r ON r.ref=h.ref JOIN owned_accounts a ON a.id=h.account AND a.owner=r.owner
    WHERE a.owner=? AND h.grant_id=? AND a.status='active' AND a.reading_history=1 AND (?='' OR a.label=?)
    AND h.at>? AND h.at>=? AND h.at<? AND (?=0 OR h.seq<?) ORDER BY h.seq DESC LIMIT 21`,
  )
    .bind(
      owner,
      grant,
      via ?? '',
      via ?? '',
      now - retention,
      window.since ? Date.parse(window.since) / 1000 : 0,
      window.until ? Date.parse(window.until) / 1000 : 253402300799,
      before,
      before,
    )
    .all<{ seq: number; at: number; account: string; ref: string; remote_id: string }>();
  const candidates = results.slice(0, 20);
  const found = new Map<string, Row>();
  for (const account of accounts) {
    const hits = candidates.filter((h) => h.account === account.id);
    if (!hits.length) continue;
    const get = await reader(account);
    const params = new URLSearchParams(hits.map((h) => ['id[]', h.remote_id]));
    const posts = await get('/api/v1/statuses', params);
    if (!Array.isArray(posts)) throw new Refusal('instance_unavailable');
    for (const raw of posts) {
      const post = object(raw);
      const hit = hits.find((h) => h.remote_id === post['id']);
      if (!hit) continue;
      const original = object(post['reblog'] ?? post);
      if (
        [post, original].some(
          (p) =>
            !['public', 'unlisted', 'private'].includes(String(p['visibility'])) ||
            Boolean(p['spoiler_text']) ||
            array(p['filtered']).length,
        )
      )
        continue;
      const author = object(original['account'])['acct'];
      const text = visible(original['content'], 8000);
      const haystack = (String(author) + ' ' + text).toLowerCase();
      if (
        !query
          .toLowerCase()
          .split(/\s+/)
          .every((word) => haystack.includes(word))
      )
        continue;
      found.set(hit.ref, {
        via: account.label,
        ref: hit.ref,
        surfaced_at: new Date(hit.at * 1000).toISOString(),
        author: fenced(author, 80),
        text: fenced(original['content'], 250),
        ...permalink(original, account.instance),
      });
    }
  }
  // Opting out clears these exact entries, even if history is re-enabled while
  // Mastodon is answering. Never return results from an earlier opt-in.
  const retained = found.size
    ? await env.DB.prepare(
        'SELECT seq FROM surfaced_posts WHERE grant_id=? AND seq IN (SELECT value FROM json_each(?))',
      )
        .bind(grant, JSON.stringify(candidates.map((hit) => hit.seq)))
        .all<{ seq: number }>()
    : { results: [] };
  const allowed = new Set(retained.results.map((entry) => entry.seq));
  const rows: Row[] = [];
  let last = before;
  let more = results.length > 20;
  for (const hit of candidates) {
    const row = allowed.has(hit.seq) ? found.get(hit.ref) : undefined;
    if (
      row &&
      size(packet([...rows, row], true, '0'.repeat(84), undefined, { scanned: 20 })) > 4000
    ) {
      if (!rows.length) throw new Refusal('row_too_large');
      more = true;
      break;
    }
    if (row) rows.push(row);
    last = hit.seq;
  }
  return packet(
    rows,
    more,
    more ? await cursor(env.TOKEN_MASTER_KEY, scope, String(last)) : undefined,
    undefined,
    {
      scanned: candidates.filter((h) => h.seq >= last).length,
      enabled_accounts: accounts.filter(
        (a) => a.status === 'active' && a.reading_history && (!via || a.label === via),
      ).length,
    },
  );
}
