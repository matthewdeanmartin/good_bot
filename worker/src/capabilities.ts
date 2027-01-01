/**
 * What the owner lets good_bot do on one owned account, and the Mastodon scopes
 * that requires. Read is always granted; everything else is opt-in per account
 * (spec/sprints/sprint02.md, "Capability → scope map").
 */
export const CAPABILITIES = ['mutes_blocks', 'favourites', 'follows', 'lists'] as const;
export type Capability = (typeof CAPABILITIES)[number];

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

/** Requested, but accounts connected before it existed keep working without it. */
const OPTIONAL_SCOPES: readonly string[] = ['read:favourites', 'push'];

const WRITE_SCOPES: Readonly<Record<Capability, readonly string[]>> = {
  mutes_blocks: ['write:mutes', 'write:blocks'],
  favourites: ['write:favourites'],
  follows: ['write:follows'],
  lists: ['write:lists'],
};

/**
 * Scopes no owned account may ever hold. Umbrella `read`/`write` are here too:
 * they silently include the dangerous ones.
 */
export const FORBIDDEN_SCOPES = [
  'read',
  'write',
  'follow',
  'admin',
  'write:statuses',
  'write:accounts',
  'write:media',
  'write:conversations',
  'write:reports',
  'write:filters',
  'write:notifications',
  'write:bookmarks',
] as const;

export function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && (CAPABILITIES as readonly string[]).includes(value);
}

/** Exact scope list for a capability set, sorted, read scopes first. */
export function scopesFor(capabilities: readonly Capability[]): string[] {
  const writes = new Set<string>();
  for (const c of capabilities) {
    for (const s of WRITE_SCOPES[c]) writes.add(s);
  }
  return [...READ_SCOPES, ...[...writes].sort()];
}

export type ScopeCheck =
  { ok: true } | { ok: false; reason: 'excess_scopes' | 'missing_scopes'; scopes: string[] };

/**
 * Compares what the instance says the app holds with what the capabilities need.
 * Any forbidden or unexpected scope fails; so does a missing one.
 */
export function checkScopes(
  granted: readonly string[],
  capabilities: readonly Capability[],
): ScopeCheck {
  const expected = new Set(scopesFor(capabilities));
  const have = new Set(granted);
  const excess = [...have].filter(
    (s) =>
      !expected.has(s) ||
      (FORBIDDEN_SCOPES as readonly string[]).includes(s) ||
      s.startsWith('admin:'),
  );
  if (excess.length > 0) return { ok: false, reason: 'excess_scopes', scopes: excess.sort() };
  const missing = [...expected].filter((s) => !have.has(s) && !OPTIONAL_SCOPES.includes(s));
  if (missing.length > 0) return { ok: false, reason: 'missing_scopes', scopes: missing };
  return { ok: true };
}
