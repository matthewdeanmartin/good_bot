import { array, clip, object } from './format';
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

/**
 * A sweep row already has one copy and a short preview, so only values the
 * reader can infer go: usual ones, seconds, and a count that `from` repeats.
 * Anything unusual, and every warning, stays.
 */
export function compactPick(row: Row, sources: number): Row {
  const { at, boosted_at, visibility, from, why, counts, tone, ...rest } = row;
  const minute = (time: unknown) =>
    typeof time === 'string' ? time.replace(/:\d\d\.\d{3}Z$/, 'Z') : time;
  const reasons = array(why).filter((reason) => !String(reason).startsWith('in_sources:'));
  const numbers = [...array(counts)];
  while (numbers.at(-1) === 0) numbers.pop();
  return {
    ...rest,
    at: minute(at),
    ...(boosted_at ? { boosted_at: minute(boosted_at) } : {}),
    ...(visibility === 'public' ? {} : { visibility }),
    ...(sources > 1 ? { from } : {}),
    ...(reasons.length ? { why: reasons } : {}),
    ...(numbers.length ? { counts: numbers } : {}),
    ...(tone === 'calm' ? {} : { tone }),
  };
}
