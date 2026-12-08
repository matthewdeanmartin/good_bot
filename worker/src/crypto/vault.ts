import { fromB64, toB64u } from '../util/b64';

/**
 * Envelope encryption for Mastodon tokens at rest (SECURITY.md §4.1).
 *
 * Each secret gets its own random 256-bit data key (DEK). The secret is sealed
 * with the DEK, and the DEK is sealed with the master key (a Worker secret).
 * Both seals use AES-GCM with associated data that binds the envelope to the
 * row and field it belongs to, so a ciphertext copied into another row fails
 * to open. A D1 export alone yields nothing usable.
 */
export interface Envelope {
  readonly v: 1;
  readonly dek: string;
  readonly dekIv: string;
  readonly iv: string;
  readonly ct: string;
}

export class VaultError extends Error {}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Imports the master key from base64 (exactly 32 bytes). */
export async function importMasterKey(b64: string): Promise<CryptoKey> {
  let raw: Uint8Array;
  try {
    raw = fromB64(b64.trim());
  } catch {
    throw new VaultError('master key is not base64');
  }
  if (raw.length !== 32) throw new VaultError('master key must be 32 bytes');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function gcm(
  mode: 'encrypt' | 'decrypt',
  key: CryptoKey,
  iv: Uint8Array,
  aad: string,
  data: Uint8Array,
): Promise<Uint8Array> {
  const params = { name: 'AES-GCM', iv, additionalData: enc.encode(aad) };
  const out =
    mode === 'encrypt'
      ? await crypto.subtle.encrypt(params, key, data)
      : await crypto.subtle.decrypt(params, key, data);
  return new Uint8Array(out);
}

/** Seals `plaintext`; `aad` must identify where the envelope is stored. */
export async function seal(master: CryptoKey, aad: string, plaintext: string): Promise<string> {
  const dekRaw = crypto.getRandomValues(new Uint8Array(32));
  const dek = await crypto.subtle.importKey('raw', dekRaw, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const dekIv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await gcm('encrypt', dek, iv, aad, enc.encode(plaintext));
  const wrapped = await gcm('encrypt', master, dekIv, `dek|${aad}`, dekRaw);
  dekRaw.fill(0);
  const envelope: Envelope = {
    v: 1,
    dek: toB64u(wrapped),
    dekIv: toB64u(dekIv),
    iv: toB64u(iv),
    ct: toB64u(ct),
  };
  return JSON.stringify(envelope);
}

/** Opens an envelope sealed with the same master key and `aad`. */
export async function open(master: CryptoKey, aad: string, sealed: string): Promise<string> {
  let env: Partial<Envelope>;
  try {
    env = JSON.parse(sealed) as Partial<Envelope>;
  } catch {
    throw new VaultError('envelope is not JSON');
  }
  if (
    env.v !== 1 ||
    typeof env.dek !== 'string' ||
    typeof env.dekIv !== 'string' ||
    typeof env.iv !== 'string' ||
    typeof env.ct !== 'string'
  ) {
    throw new VaultError('unsupported envelope');
  }
  try {
    const dekRaw = await gcm('decrypt', master, fromB64(env.dekIv), `dek|${aad}`, fromB64(env.dek));
    const dek = await crypto.subtle.importKey('raw', dekRaw, 'AES-GCM', false, ['decrypt']);
    dekRaw.fill(0);
    return dec.decode(await gcm('decrypt', dek, fromB64(env.iv), aad, fromB64(env.ct)));
  } catch {
    throw new VaultError('envelope does not open');
  }
}
