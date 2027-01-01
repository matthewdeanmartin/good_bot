import { MAX_BYTES } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { ACCT, USERNAME } from '../util/handle';
import { object, visible } from './format';
import type { Row } from './format';

const LINK = new RegExp(`^https://([a-z0-9.-]+)/@(${USERNAME})/(\\d{1,40})$`, 'i');

// Use Mastodon's presentation URL, never HTML links, the local database ID
// of a federated post, or the ActivityPub object URI.
export function permalink(s: Row, instance: string) {
  const raw = s['url'];
  const acct = object(s['account'])['acct'];
  if (
    s['visibility'] !== 'public' ||
    s['reblog'] ||
    typeof raw !== 'string' ||
    typeof acct !== 'string' ||
    raw.length > 400
  )
    return {};
  const link = LINK.exec(raw);
  if (!ACCT.test(acct) || !link) return {};
  const [username, server] = acct.toLowerCase().split('@');
  const host = link[1]?.toLowerCase();
  if (
    !host ||
    host !== (server ?? instance.toLowerCase()) ||
    username !== link[2]?.toLowerCase() ||
    parseInstance(host, false)?.host !== host ||
    host.endsWith('.local') ||
    host.endsWith('.localhost') ||
    !URL.canParse(raw) ||
    new URL(raw).hostname !== host
  )
    return {};
  return { permalink: raw };
}

const preview = 600;
export function body(s: Row, part: 'post' | 'rest' | 'full' = 'post') {
  const text = visible(s['content'], MAX_BYTES, MAX_BYTES);
  const chars = Array.from(text);
  const more = part === 'post' && chars.length > preview;
  const value =
    part === 'rest'
      ? chars.slice(preview).join('')
      : more
        ? chars.slice(0, preview).join('')
        : text;
  return {
    text: { untrusted: value },
    ...(more ? { more_text: true, characters: chars.length } : {}),
  };
}
