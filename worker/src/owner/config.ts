import { importMasterKey } from '../crypto/vault';
import { USERNAME } from '../util/handle';

/** Single tenant (README D1). Every row is still keyed by owner. */
export const OWNER_ID = 'owner';

export interface OwnerConfig {
  /** Bootstrap owner handles from the OWNER_ACTORS secret, `user@host`, lowercase. */
  readonly ownerHandles: ReadonlySet<string>;
  readonly masterKey: CryptoKey;
  readonly uiOrigin: string;
  readonly allowHttpLoopback: boolean;
}

const HANDLE_RE = new RegExp(`^${USERNAME}@[a-z0-9.-]+(?::\\d{1,5})?$`);

/**
 * Parses OWNER_ACTORS: handles separated by commas or whitespace, an optional
 * leading `@`. Invalid entries are dropped. Callers treat an empty set as
 * "not configured".
 */
export function parseOwnerHandles(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of (raw ?? '').split(/[\s,]+/)) {
    const h = part.trim().toLowerCase().replace(/^@/, '');
    if (HANDLE_RE.test(h)) out.add(h);
  }
  return out;
}

export function hostOf(handle: string): string {
  return handle.slice(handle.indexOf('@') + 1);
}

/** Reads owner config from the environment, or null if it isn't set up. */
export async function readOwnerConfig(env: Env): Promise<OwnerConfig | null> {
  const ownerHandles = parseOwnerHandles(env.OWNER_ACTORS);
  if (ownerHandles.size === 0 || !env.TOKEN_MASTER_KEY) return null;
  let masterKey: CryptoKey;
  try {
    masterKey = await importMasterKey(env.TOKEN_MASTER_KEY);
  } catch {
    return null;
  }
  return {
    ownerHandles,
    masterKey,
    uiOrigin: env.OWNER_UI_ORIGIN,
    allowHttpLoopback: env.ALLOW_HTTP_LOOPBACK === 'true',
  };
}
