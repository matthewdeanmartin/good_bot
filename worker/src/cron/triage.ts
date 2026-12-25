import { Parser } from 'htmlparser2';
import { UpstreamError } from '../mastodon/client';
import { match } from '../mcp/filters';
import { object, visible } from '../mcp/format';

export const RULE_VERSION = 1;
/** Only newly inserted rows get classified. JSON contains their opaque refs. */
export const historyRules = `UPDATE items AS target SET bucket=CASE
  WHEN (SELECT count(*) FROM items p WHERE p.owner=target.owner AND p.account=target.account
    AND p.sender_id=target.sender_id AND p.kind IN ('dm','mention','reply') AND p.rowid<=target.rowid
    AND p.received_at BETWEEN target.received_at-3600 AND target.received_at)>=3 THEN 'hostile_candidate'
  WHEN target.body<>'' AND EXISTS(SELECT 1 FROM items p WHERE p.owner=target.owner AND p.account=target.account
    AND p.sender_id<>target.sender_id AND p.body=target.body AND p.rowid<target.rowid
    AND p.received_at BETWEEN target.received_at-86400 AND target.received_at) THEN 'noise'
  ELSE target.bucket END
  WHERE owner=? AND account=? AND kind IN ('dm','mention','reply') AND ref IN (SELECT value FROM json_each(?))`;
export const notificationTypes = [
  'mention',
  'follow',
  'follow_request',
  'favourite',
  'reblog',
  'poll',
  'update',
] as const;
export type Stream = 'notifications' | 'conversations';
export function id(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,39})$/.test(value))
    throw new UpstreamError('bad_response');
  return value;
}
export type Bucket = 'needs_you' | 'routine' | 'noise' | 'hostile_candidate';
export interface Item {
  key: string;
  kind: string;
  sender: string | null;
  status: string | null;
  visibility: string | null;
  body: string | null;
  cw: string | null;
  snippet: string | null;
  bucket: Bucket;
  received: number;
  parent: string | null;
  review: string | null;
}
function followerReview(actor: Record<string, unknown>): string {
  const bio = typeof actor['note'] === 'string' ? actor['note'].slice(0, 8192) : '';
  const reasons: string[] = [];
  const phrases =
    visible(bio, 2048)
      .toLowerCase()
      .match(/\b(?:buy now|click here|subscribe now|sign up now)\b/g) ?? [];
  if (new Set(phrases).size < phrases.length) reasons.push('repeated_solicitation');
  let href = '',
    label = '';
  new Parser({
    onopentag(name, attrs) {
      if (name === 'a') {
        href = attrs['href'] ?? '';
        label = '';
      }
    },
    ontext(text) {
      if (href) label += text;
    },
    onclosetag(name) {
      if (name !== 'a') return;
      const displayed = label.trim();
      if (
        /^https?:\/\//i.test(displayed) &&
        URL.canParse(displayed) &&
        URL.canParse(href) &&
        new URL(displayed).hostname !== new URL(href).hostname &&
        !reasons.includes('link_host_mismatch')
      )
        reasons.push('link_host_mismatch');
      href = '';
    },
  }).end(bio);
  return reasons.join(',');
}
export function project(
  raw: unknown,
  stream: Stream,
  ownedId: string,
  tick: number,
  now: number,
): Item | null {
  const event = object(raw);
  const conversation = stream === 'conversations';
  const rawStatus = conversation ? event['last_status'] : event['status'];
  if (conversation && rawStatus == null) return null;
  const status = object(rawStatus);
  const type = conversation ? 'dm' : event['type'];
  if (typeof type !== 'string' || (!conversation && !notificationTypes.some((t) => t === type)))
    return null;
  let kind = type;
  // The outer notification actor performed the action. Quoted and boosted authors have no authority.
  const actor = object(conversation ? status['account'] : event['account']);
  const sender = id(actor['id']);
  const visibility = status['visibility'];
  if (
    rawStatus != null &&
    (typeof visibility !== 'string' ||
      !['direct', 'private', 'public', 'unlisted'].includes(visibility))
  )
    throw new UpstreamError('bad_response');
  if (conversation && (sender === ownedId || visibility !== 'direct')) return null;
  if (kind === 'mention' && visibility === 'direct') kind = 'dm';
  if (kind === 'mention' && status['in_reply_to_id'] != null) kind = 'reply';
  const reaction = kind === 'favourite' || kind === 'reblog';
  const statusId = rawStatus == null ? null : id(status['id']);
  // The owner's own notification filters. `hide` keeps only the fact that
  // something arrived. `warn` keeps the text for whoever opens the item.
  const filter = match(status, 'notifications');
  const body =
    reaction || rawStatus == null || filter.hide
      ? null
      : visible(status['content'], 256 * 1024, 256 * 1024);
  const instant = Date.parse(String((conversation ? status : event)['created_at']));
  const received = Number.isFinite(instant) ? Math.min(now, Math.floor(instant / 1000)) : now;
  let bucket: Bucket = 'routine';
  if (!reaction && (filter.hide || actor['bot'] === true)) bucket = 'noise';
  else if (
    kind === 'follow_request' ||
    kind === 'dm' ||
    (status['in_reply_to_account_id'] === ownedId && body?.includes('?'))
  )
    bucket = 'needs_you';
  else if (
    kind === 'mention' &&
    Array.isArray(status['mentions']) &&
    status['mentions'].length >= 5
  )
    bucket = 'noise';
  return {
    key: reaction
      ? `${kind}:${tick}`
      : kind === 'dm'
        ? 'dm:' + id(status['id'])
        : 'notification:' + id(event['id']),
    kind,
    sender: reaction ? null : sender,
    status: reaction ? null : statusId,
    visibility: typeof visibility === 'string' ? visibility : null,
    cw: body === null ? null : visible(status['spoiler_text'], 500),
    body,
    snippet:
      filter.hide || filter.titles.length
        ? 'Hidden by a Mastodon filter' + filter.titles.map((t) => ': ' + t.slice(0, 60)).join('')
        : body === null
          ? null
          : Array.from(body).slice(0, 140).join(''),
    received,
    parent: typeof status['in_reply_to_id'] === 'string' ? id(status['in_reply_to_id']) : null,
    review: kind === 'follow' ? followerReview(actor) : null,
    bucket,
  };
}
