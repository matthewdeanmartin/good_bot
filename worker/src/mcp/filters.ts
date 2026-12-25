import { array, fenced, object } from './format';
import type { Row } from './format';

/**
 * Mastodon matches the account's own filters but leaves the hiding to the
 * client: a `hide` match still arrives in full, tagged in `filtered`.
 * https://docs.joinmastodon.org/entities/FilterResult/
 */
export type Context = 'home' | 'public' | 'thread' | 'account' | 'notifications';

/** Where the owner's client would show this source. Saved and liked posts are never filtered. */
export function sourceContext(source: string): Context | null {
  if (source === 'home' || source.startsWith('list:')) return 'home';
  if (source === 'bookmarks' || source === 'favourites') return null;
  if (source.startsWith('account:')) return 'account';
  if (source.startsWith('thread:') || source.startsWith('quotes:')) return 'thread';
  return 'public';
}

export interface Match {
  hide: boolean;
  blur: boolean;
  titles: string[];
}
/** Matches on the wrapper and on the boosted original both count. */
export function match(status: Row, context: Context | null): Match {
  const result: Match = { hide: false, blur: false, titles: [] };
  if (!context) return result;
  for (const raw of [
    ...array(status['filtered']),
    ...array(object(status['reblog'])['filtered']),
  ]) {
    const filter = object(object(raw)['filter']);
    if (!array(filter['context']).includes(context)) continue;
    if (filter['filter_action'] === 'hide') result.hide = true;
    else if (filter['filter_action'] === 'blur') result.blur = true;
    // An unknown future action is treated as a warning, never as permission.
    else result.titles.push(String(filter['title']));
  }
  return result;
}

/**
 * Fields that replace a post's text when the owner filtered it or its author
 * put it behind a content warning. Null means the text may be shown.
 * Opening the post by ref is the deliberate "show anyway".
 *
 * A filter can match only the boost that carried a post. Callers that unwrap a
 * boost pass the titles they saw on the wrapper as `carried`.
 */
export function withheld(status: Row, context: Context | null, carried: string[] = []) {
  const titles = [...new Set([...carried, ...match(status, context).titles])];
  if (titles.length)
    return { withheld: 'filter', filters: titles.slice(0, 3).map((t) => fenced(t, 60)) };
  const cw = object(status['reblog'] ?? status)['spoiler_text'];
  return typeof cw === 'string' && cw.trim() ? { withheld: 'cw' } : null;
}
