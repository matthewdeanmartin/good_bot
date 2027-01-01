/**
 * What Good Bot may do on an owned account: read. Nothing here posts, follows,
 * mutes or edits anything. Only the separate courier can write, and only DMs.
 */
export const READ_SCOPES = [
  'read:accounts',
  'read:statuses',
  'read:notifications',
  'read:lists',
  'read:follows',
  'read:bookmarks',
  'read:search',
  'read:mutes',
  'read:blocks',
  'read:favourites',
  // Lets Mastodon ring Good Bot's doorbell. It gives no access to content.
  'push',
] as const;

/** Requested, but accounts connected before they existed keep working without them. */
const OPTIONAL_SCOPES: readonly string[] = ['read:favourites', 'push'];

export type ScopeCheck =
  { ok: true } | { ok: false; reason: 'excess_scopes' | 'missing_scopes'; scopes: string[] };

/** Refuses a token that can do anything more, or that can't read what is needed. */
export function checkScopes(granted: readonly string[]): ScopeCheck {
  const expected: readonly string[] = READ_SCOPES;
  const excess = [...new Set(granted)].filter((s) => !expected.includes(s));
  if (excess.length > 0) return { ok: false, reason: 'excess_scopes', scopes: excess.sort() };
  const missing = expected.filter((s) => !granted.includes(s) && !OPTIONAL_SCOPES.includes(s));
  if (missing.length > 0) return { ok: false, reason: 'missing_scopes', scopes: missing };
  return { ok: true };
}
