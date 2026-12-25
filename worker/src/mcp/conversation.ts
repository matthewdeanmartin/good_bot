import { array, object, Refusal } from './format';
import type { Row } from './format';

export function remoteId(v: unknown): string {
  if (typeof v !== 'string' || !/^\d{1,40}$/.test(v)) throw new Refusal('instance_unavailable');
  return v;
}

/** A handle with its server, the way owned accounts are stored. */
export const qualified = (acct: string, instance: string) =>
  (acct.includes('@') ? acct : acct + '@' + instance).toLowerCase();

export function replyKind(post: Row) {
  const parent = post['in_reply_to_account_id'];
  if (parent == null) return post['in_reply_to_id'] == null ? 'original' : 'unknown';
  return remoteId(parent) === object(post['account'])['id'] ? 'self' : 'other';
}

export function includePost(post: Row, replies: string, boosts: string) {
  if (post['reblog'] && boosts === 'exclude') return false;
  const kind = replyKind(object(post['reblog'] ?? post));
  return replies === 'all' || kind === 'original' || (replies === 'self' && kind === 'self');
}

export function createdAt(raw: unknown) {
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(raw)) return null;
  const time = Date.parse(raw);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

// Build the thread from one Mastodon context. Never follow a parent with another GET.
export function conversation(focus: Row, context: Row, self: boolean) {
  const id = remoteId(focus['id']);
  const author = remoteId(object(focus['account'])['id']);
  const eligible = (row: Row) => !self || object(row['account'])['id'] === author;
  const ancestors = array(context['ancestors']).map(object);
  const descendants = array(context['descendants']).map(object);
  const byId = new Map(ancestors.map((row) => [remoteId(row['id']), row]));
  const seen = new Set([id]);
  const before: Row[] = [];
  let current = focus;
  while (current['in_reply_to_id'] != null) {
    const parentId = remoteId(current['in_reply_to_id']);
    const parent = byId.get(parentId);
    if (!parent || seen.has(parentId) || !eligible(parent)) break;
    seen.add(parentId);
    before.push(parent);
    current = parent;
  }
  const children = new Map<string, Row[]>();
  for (const row of descendants) {
    if (!eligible(row) || row['in_reply_to_id'] == null) continue;
    const parent = remoteId(row['in_reply_to_id']);
    const group = children.get(parent) ?? [];
    group.push(row);
    children.set(parent, group);
  }
  const result = [...before.reverse(), focus];
  // Preserve sibling order while walking each branch parent-first. Guard cycles.
  const stack = [...(children.get(id) ?? [])].reverse();
  for (let row = stack.pop(); row; row = stack.pop()) {
    const child = remoteId(row['id']);
    if (seen.has(child)) continue;
    seen.add(child);
    result.push(row);
    stack.push(...(children.get(child) ?? []).reverse());
  }
  // A deleted or hidden parent can break a branch. Retain detached context
  // in the general view without claiming it belongs to a self-thread.
  if (!self) {
    for (const row of [...ancestors, ...descendants]) {
      const key = remoteId(row['id']);
      if (!seen.has(key)) result.push(row);
      seen.add(key);
    }
  }
  return result;
}
