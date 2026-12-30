import { createdAt } from './conversation';
import { match } from './filters';
import { object } from './format';
import type { Row } from './format';

export const DAY = 86400;
export const seconds = (s: Row) => Math.floor(Date.parse(createdAt(s['created_at']) ?? '') / 1000);

// Mentions of the owner in somebody else's conversation do not count.
export function replyEvent(raw: Row, self: string, now: number, incoming: boolean) {
  const s = incoming ? object(raw['status']) : raw;
  const author = object(s['account'])['id'];
  const target = s['in_reply_to_account_id'];
  const peer = incoming ? author : target;
  const at = seconds(s);
  const id = s['id'];
  if (
    typeof peer !== 'string' ||
    !/^\d{1,40}$/.test(peer) ||
    peer === self ||
    typeof id !== 'string' ||
    !/^\d{1,40}$/.test(id) ||
    !s['in_reply_to_id'] ||
    s['reblog'] ||
    !['public', 'unlisted', 'private'].includes(String(s['visibility'])) ||
    !(at >= now - 90 * DAY && at <= now) ||
    (incoming
      ? raw['type'] !== 'mention' ||
        target !== self ||
        object(raw['account'])['id'] !== author ||
        match(s, 'notifications').hide
      : author !== self)
  )
    return [];
  return [{ id, peer, incoming: Number(incoming), at }];
}

export const insertReplies = `INSERT OR IGNORE INTO reply_events(owner,account,status_id,peer,incoming,at)
  SELECT ?1,?2,value->>'id',value->>'peer',value->>'incoming',value->>'at' FROM json_each(?3)`;

// Only check relationships for people who already pass the conversation test.
export const conversations = `SELECT owner,account,peer,max(at) AS last_reply,
  sum(incoming) AS received, sum(1-incoming) AS sent
  FROM reply_events WHERE owner=?1 AND at>=?2
  GROUP BY owner,account,peer HAVING min(incoming)=0 AND max(incoming)=1`;
