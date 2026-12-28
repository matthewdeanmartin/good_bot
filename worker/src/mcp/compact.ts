import { clip, object } from './format';
import type { Row } from './format';

const blank = (value: unknown) =>
  value === null ||
  value === false ||
  (Array.isArray(value) && !value.length) ||
  object(value)['untrusted'] === '';

/**
 * The same post in fewer tokens. Removes named repetition and empty values
 * instead of picking fields to keep, so a new warning survives by default.
 * An absent `cw` means the post has none.
 */
export function compact(row: Row): Row {
  // Accounts, hashtags and links are already short.
  if (!('reply_kind' in row)) return row;
  const { boost, ...outer } = row;
  if (boost) {
    // A boost has no text of its own. Keep the original and who shared it.
    const { ref: _ref, author, created_at, watch, quote } = outer;
    return {
      ...compact({ ...(quote ? { quote } : {}), ...object(boost) }),
      boosted_by: [author],
      boosted_at: created_at,
      ...(watch ? { watch } : {}),
    };
  }
  const {
    via: _via,
    instance: _instance,
    author_ref: _author,
    parent_author_ref: _parent,
    kind: _kind,
    // `rest:` starts after the longer preview, so do not invite it here.
    more_text: _more,
    characters: _characters,
    reply_kind,
    created_at,
    text,
    quote,
    ...rest
  } = outer;
  return {
    ...Object.fromEntries(Object.entries(rest).filter(([, value]) => !blank(value))),
    at: created_at,
    ...(reply_kind === 'original' ? {} : { reply: reply_kind }),
    ...(text ? { text: { untrusted: clip(String(object(text)['untrusted'])) } } : {}),
    ...(quote ? { quote: compact(object(quote)) } : {}),
  };
}
