/**
 * Mirror of worker/src/capabilities.ts: everything Good Bot may do on an owned
 * account, which is read. The Worker checks the granted scopes against its own
 * copy, so drift here fails closed (the connect is refused).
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

/** Signing in only needs to prove who you are. */
export const SIGN_IN_SCOPES = ['read:accounts'] as const;
