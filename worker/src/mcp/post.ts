import { MAX_BYTES } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { object, visible } from './format';
import type { Row } from './format';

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
  const parts = /^([a-z0-9_]+)(?:@([a-z0-9.-]+))?$/i.exec(acct);
  const link = /^https:\/\/([a-z0-9.-]+)\/@([a-z0-9_]+)\/(\d{1,40})$/i.exec(raw);
  if (!parts || !link) return {};
  const host = link[1]?.toLowerCase();
  if (
    !host ||
    host !== (parts[2] ?? instance).toLowerCase() ||
    parts[1]?.toLowerCase() !== link[2]?.toLowerCase() ||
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
