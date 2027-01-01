/** Mastodon's own rule. Dots and hyphens are fine inside a name, as in `mary-ann`. */
export const USERNAME = '[a-z0-9_]+(?:[.-]+[a-z0-9_]+)*';
const HOST = '[a-z0-9.-]+';
/** `user` on this server or `user@host`. */
export const ACCT = new RegExp(`^${USERNAME}(?:@${HOST})?$`, 'i');
/** Always with its server. */
export const FULL_HANDLE = new RegExp(`^${USERNAME}@${HOST}$`, 'i');
/** What a person or an agent types: an optional `@` and, in development, a port. */
export const TYPED_HANDLE = new RegExp(`^@?${USERNAME}(?:@${HOST}(?::\\d{1,5})?)?$`, 'i');
