/**
 * Mirror of worker/src/capabilities.ts: what the owner can let good_bot do on an
 * account, and the scopes that needs. The Worker re-checks the granted scopes
 * against its own copy, so drift here fails closed (the connect is refused).
 */
export const CAPABILITIES = [
  { id: 'mutes_blocks', label: 'Mutes and blocks', scopes: ['write:blocks', 'write:mutes'] },
  { id: 'favourites', label: 'Favourites', scopes: ['write:favourites'] },
  { id: 'follows', label: 'Follows and follow requests', scopes: ['write:follows'] },
  { id: 'lists', label: 'Lists', scopes: ['write:lists'] },
] as const;

export type Capability = (typeof CAPABILITIES)[number]['id'];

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

/** Signing in only needs to prove who you are. */
export const SIGN_IN_SCOPES = ['read:accounts'] as const;

export function scopesFor(capabilities: readonly Capability[]): string[] {
  const writes = new Set<string>();
  for (const c of CAPABILITIES) {
    if (capabilities.includes(c.id)) for (const s of c.scopes) writes.add(s);
  }
  return [...READ_SCOPES, ...[...writes].sort()];
}
